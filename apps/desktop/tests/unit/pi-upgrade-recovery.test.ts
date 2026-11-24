// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';
import {
  recoverPiUpgrade,
  reviewPiUpgradeRecovery,
} from '../../src/main/storage/pi-upgrade-recovery';
import { acquireUpgradeLock, releaseUpgradeLock } from '../../src/main/storage/pi-upgrade-files';
import {
  resolveUpgradePaths,
  upgradeHash,
  type UpgradeDatabaseFactory,
} from '../../src/main/storage/pi-upgrade-inspect';

function fixture() {
  const sample = createPiUpgradeFixture('legacy-only');
  const roots = { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
  const options = {
    maintenance: 'offline' as const,
    ownershipEvidence: ['model', 'providerId'].map((name) => ({
      key: `settings:ai.${name}`,
      evidenceId: 'synthetic-v1',
      valueDigest: upgradeHash(
        JSON.stringify(name === 'model' ? 'fixture-legacy-model' : 'fixture-provider'),
      ),
    })),
  };
  return { ...sample, roots, options };
}
async function prepared(s: ReturnType<typeof fixture>) {
  await executePiUpgrade(s.roots, upgradeTestFactory, {
    ...s.options,
    afterPhase: (phase) => {
      if (phase === 'prepared') throw new Error('stop');
    },
  });
}
describe('CUT-B reviewed recovery under shared gate', () => {
  it('promotes a complete backup when its acknowledgement was lost', async () => {
    const s = fixture();
    try {
      const fail: UpgradeDatabaseFactory = (path, ro) => {
        const db = upgradeTestFactory(path, ro);
        return {
          ...db,
          backup: async (dest) => {
            await db.backup(dest);
            throw new Error('lost acknowledgement');
          },
        };
      };
      await executePiUpgrade(s.roots, fail, s.options);
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      expect(review.actions).toContain('resume-complete-snapshot');
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'resume-complete-snapshot',
          expectedReviewHash: review.reviewHash,
        }).ok,
      ).toBe(true);
      expect((await executePiUpgrade(s.roots, upgradeTestFactory, s.options)).status).toBe(
        'completed',
      );
    } finally {
      s.cleanup();
    }
  });
  it('rejects an artifact changed after review and preserves the changed bytes', async () => {
    const s = fixture();
    try {
      const fail: UpgradeDatabaseFactory = (path, ro) => {
        const db = upgradeTestFactory(path, ro);
        return {
          ...db,
          backup: (dest) => {
            writeFileSync(dest, 'first-partial');
            return Promise.reject(new Error('stop'));
          },
        };
      };
      await executePiUpgrade(s.roots, fail, s.options);
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      const paths = resolveUpgradePaths(s.roots);
      writeFileSync(paths.stage, 'newer-partial');
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'archive-partial-snapshot',
          expectedReviewHash: review.reviewHash,
        }).ok,
      ).toBe(false);
      expect(readFileSync(paths.stage, 'utf8')).toBe('newer-partial');
    } finally {
      s.cleanup();
    }
  });
  it('does not guess how to remove a residual gate', async () => {
    const s = fixture();
    try {
      await prepared(s);
      const paths = resolveUpgradePaths(s.roots);
      writeFileSync(join(paths.stateDir, 'gate.json'), 'unproven-gate');
      expect(reviewPiUpgradeRecovery(s.roots, upgradeTestFactory)).toEqual({
        ok: false,
        code: 'recovery-gate-present',
      });
    } finally {
      s.cleanup();
    }
  });
  it('archives only a proven dead scoped lock, retaining its bytes', async () => {
    const s = fixture();
    try {
      await prepared(s);
      const paths = resolveUpgradePaths(s.roots);
      const lease = acquireUpgradeLock(paths);
      const child = spawnSync(
        process.execPath,
        ['-e', 'process.stdout.write(String(process.pid))'],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(child.status).toBe(0);
      const pid = Number(child.stdout);
      expect(pid).toBeGreaterThan(0);
      const raw = JSON.stringify({ ...lease, pid });
      writeFileSync(paths.lock, raw);
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      expect(review.actions).toContain('archive-dead-lock');
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'archive-dead-lock',
          expectedReviewHash: review.reviewHash,
        }),
      ).toEqual({ ok: true, code: 'dead-lock-archived' });
      const archive = readdirSync(paths.stateDir).find((n) => n.startsWith('recovered-lock-'))!;
      expect(readFileSync(join(paths.stateDir, archive), 'utf8')).toBe(raw);
      expect(existsSync(paths.lock)).toBe(false);
      expect((await executePiUpgrade(s.roots, upgradeTestFactory, s.options)).status).toBe(
        'completed',
      );
    } finally {
      s.cleanup();
    }
  });
  it('never steals a live lock or accepts a stale review', async () => {
    const s = fixture();
    try {
      await prepared(s);
      const paths = resolveUpgradePaths(s.roots);
      const before = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!before.ok) throw new Error('review failed');
      const lease = acquireUpgradeLock(paths);
      const live = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      expect(live).toMatchObject({ ok: true, lockState: 'live' });
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'archive-dead-lock',
          expectedReviewHash: before.reviewHash,
        }).ok,
      ).toBe(false);
      releaseUpgradeLock(paths, lease);
    } finally {
      s.cleanup();
    }
  });
  it('preserves legacy unrecognized locks instead of guessing ownership', async () => {
    const s = fixture();
    try {
      await prepared(s);
      const paths = resolveUpgradePaths(s.roots);
      writeFileSync(paths.lock, '{"pid":999999,"token":"old"}');
      expect(reviewPiUpgradeRecovery(s.roots, upgradeTestFactory)).toMatchObject({
        ok: true,
        lockState: 'unrecognized',
        actions: [],
      });
    } finally {
      s.cleanup();
    }
  });
  it('archives a bound partial snapshot before retrying and never overwrites it', async () => {
    const s = fixture();
    try {
      const fail: UpgradeDatabaseFactory = (path, ro) => {
        const db = upgradeTestFactory(path, ro);
        return {
          ...db,
          backup: (dest) => {
            writeFileSync(dest, 'partial-canary');
            return Promise.reject(new Error('no space'));
          },
        };
      };
      await executePiUpgrade(s.roots, fail, s.options);
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      expect(review.actions).toContain('archive-partial-snapshot');
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'archive-partial-snapshot',
          expectedReviewHash: review.reviewHash,
        }).ok,
      ).toBe(true);
      const paths = resolveUpgradePaths(s.roots);
      const archive = readdirSync(paths.stateDir).find((n) => n.startsWith('partial-snapshot-'))!;
      expect(readFileSync(join(paths.stateDir, archive), 'utf8')).toBe('partial-canary');
      expect((await executePiUpgrade(s.roots, upgradeTestFactory, s.options)).status).toBe(
        'completed',
      );
    } finally {
      s.cleanup();
    }
  });
  it('does not archive a snapshot without a proven reservation', async () => {
    const s = fixture();
    try {
      await prepared(s);
      const paths = resolveUpgradePaths(s.roots);
      writeFileSync(paths.stage, 'unproven-canary');
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      expect(review.actions).toEqual([]);
      expect(
        recoverPiUpgrade(s.roots, upgradeTestFactory, {
          maintenance: 'offline',
          action: 'archive-partial-snapshot',
          expectedReviewHash: review.reviewHash,
        }).ok,
      ).toBe(false);
      expect(readFileSync(paths.stage, 'utf8')).toBe('unproven-canary');
    } finally {
      s.cleanup();
    }
  });
  it('retains a partial snapshot and its sidecars as one unresolved scene', async () => {
    const s = fixture();
    try {
      const fail: UpgradeDatabaseFactory = (path, ro) => {
        const db = upgradeTestFactory(path, ro);
        return {
          ...db,
          backup: (dest) => {
            writeFileSync(dest, 'partial');
            writeFileSync(dest + '-wal', 'unresolved-wal');
            return Promise.reject(new Error('stop'));
          },
        };
      };
      await executePiUpgrade(s.roots, fail, s.options);
      const review = reviewPiUpgradeRecovery(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      expect(review.actions).toEqual([]);
      expect(readFileSync(resolveUpgradePaths(s.roots).stage + '-wal', 'utf8')).toBe(
        'unresolved-wal',
      );
    } finally {
      s.cleanup();
    }
  });
});
