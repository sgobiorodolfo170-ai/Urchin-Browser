// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { renameSync, readFileSync } from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';
import {
  reviewPiInPlaceRollback,
  restorePiInPlaceUpgrade,
} from '../../src/main/storage/pi-upgrade-in-place';
import {
  inspectPiUpgrade,
  upgradeHash,
  type UpgradeDatabaseFactory,
} from '../../src/main/storage/pi-upgrade-inspect';

function fixture() {
  const sample = createPiUpgradeFixture('conflict');
  sample.close();
  renameSync(sample.legacyPath, join(sample.root, 'retained-fixture.db'));
  const roots = { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
  const ownershipEvidence = ['model', 'providerId'].map((name) => ({
    key: `settings:ai.${name}`,
    evidenceId: 'synthetic-v1',
    valueDigest: upgradeHash(
      JSON.stringify(name === 'model' ? 'fixture-legacy-model' : 'fixture-provider'),
    ),
  }));
  return { ...sample, roots, options: { maintenance: 'offline' as const, ownershipEvidence } };
}
type Phase = NonNullable<Parameters<typeof executePiUpgrade>[2]['afterPhase']>;
const execute = (
  s: ReturnType<typeof fixture>,
  afterPhase?: Phase,
  factory: UpgradeDatabaseFactory = upgradeTestFactory,
) => executePiUpgrade(s.roots, factory, { ...s.options, afterPhase });
async function restore(
  s: ReturnType<typeof fixture>,
  afterPhase?: Parameters<typeof restorePiInPlaceUpgrade>[2]['afterPhase'],
) {
  const review = reviewPiInPlaceRollback(s.roots, upgradeTestFactory);
  if (!review.ok) throw new Error('rollback review failed');
  return restorePiInPlaceUpgrade(s.roots, upgradeTestFactory, {
    maintenance: 'offline',
    expectedReviewHash: review.reviewHash,
    afterPhase,
  });
}
describe('CUT-B in-place transaction with retained backup', () => {
  it('compares rollback preconditions again inside the write transaction', async () => {
    const s = fixture();
    try {
      await execute(s);
      const review = reviewPiInPlaceRollback(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      let changed = false;
      const racing: UpgradeDatabaseFactory = (path, ro) => {
        if (path === s.targetPath && !ro && !changed) {
          changed = true;
          const editor = upgradeTestFactory(path, false);
          try {
            editor
              .prepare('UPDATE settings SET value=? WHERE key=?')
              .run('"late-concurrent-edit"', 'settings:pi.model');
          } finally {
            editor.close();
          }
        }
        return upgradeTestFactory(path, ro);
      };
      expect(
        (
          await restorePiInPlaceUpgrade(s.roots, racing, {
            maintenance: 'offline',
            expectedReviewHash: review.reviewHash,
          })
        ).status,
      ).toBe('blocked');
      expect(changed).toBe(true);
      const db = upgradeTestFactory(s.targetPath, true);
      try {
        expect(
          db.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.model'),
        ).toEqual([{ value: '"late-concurrent-edit"' }]);
      } finally {
        db.close();
      }
    } finally {
      s.cleanup();
    }
  });
  it('preserves existing choices, verifies a preimage backup, and explicitly restores it', async () => {
    const s = fixture();
    try {
      const before = inspectPiUpgrade(s.roots, upgradeTestFactory, s.options.ownershipEvidence);
      if (!before.ok) throw new Error('inspection failed');
      expect(await execute(s)).toEqual({ status: 'completed', code: 'in-place-backup-preserved' });
      expect((await execute(s)).status).toBe('no-op');
      const db = upgradeTestFactory(s.targetPath, true);
      try {
        expect(
          db.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.model'),
        ).toEqual([{ value: '"fixture-target-model"' }]);
      } finally {
        db.close();
      }
      expect(await restore(s)).toEqual({ status: 'completed', code: 'original-target-restored' });
      const after = inspectPiUpgrade(s.roots, upgradeTestFactory);
      if (!after.ok) throw new Error('inspection failed');
      expect(after.inventory.databases.piTarget).toEqual(before.inventory.databases.piTarget);
      expect((await restore(s)).code).toBe('already-rolled-back');
      expect((await execute(s)).code).toBe('rollback-review-required');
    } finally {
      s.cleanup();
    }
  });
  it.each(['prepared', 'snapshotted', 'applying', 'committed', 'validated', 'completed'] as const)(
    'recovers after %s without duplicate writes',
    async (phase) => {
      const s = fixture();
      try {
        let hit = false;
        expect(
          (
            await execute(s, (p) => {
              if (p === phase) {
                hit = true;
                throw new Error('fault');
              }
            })
          ).status,
        ).toBe('blocked');
        expect(hit).toBe(true);
        expect(['completed', 'no-op']).toContain((await execute(s)).status);
        const db = upgradeTestFactory(s.targetPath, true);
        try {
          expect(
            db
              .prepare('SELECT COUNT(*) AS count FROM settings WHERE key=?')
              .all('settings:pi.providerId'),
          ).toEqual([{ count: 1 }]);
        } finally {
          db.close();
        }
      } finally {
        s.cleanup();
      }
    },
  );
  it.each(['restoring', 'restored', 'rolled-back'] as const)(
    'recovers explicit rollback after %s',
    async (phase) => {
      const s = fixture();
      try {
        expect((await execute(s)).status).toBe('completed');
        expect(
          (
            await restore(s, (p) => {
              if (p === phase) throw new Error('stop');
            })
          ).status,
        ).toBe('blocked');
        expect(['completed', 'no-op']).toContain((await restore(s)).status);
      } finally {
        s.cleanup();
      }
    },
  );
  it('refuses rollback over a newer user edit or a stale review', async () => {
    const s = fixture();
    try {
      await execute(s);
      const review = reviewPiInPlaceRollback(s.roots, upgradeTestFactory);
      if (!review.ok) throw new Error('review failed');
      const db = upgradeTestFactory(s.targetPath, false);
      try {
        db.prepare('UPDATE settings SET value=? WHERE key=?').run(
          '"newer-user-model"',
          'settings:pi.model',
        );
      } finally {
        db.close();
      }
      expect(
        (
          await restorePiInPlaceUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            expectedReviewHash: review.reviewHash,
          })
        ).status,
      ).toBe('blocked');
      expect(reviewPiInPlaceRollback(s.roots, upgradeTestFactory)).toMatchObject({
        ok: false,
        code: 'target-changed',
      });
    } finally {
      s.cleanup();
    }
  });
  it('rolls back a failed SQL transaction before commit and can retry', async () => {
    const s = fixture();
    try {
      const original = readFileSync(s.targetPath);
      const fail: UpgradeDatabaseFactory = (path, ro) => {
        const db = upgradeTestFactory(path, ro);
        return {
          ...db,
          exec: (sql) => {
            if (!ro && sql.startsWith('CREATE TABLE pi_upgrade_metadata'))
              throw new Error('synthetic SQL failure');
            db.exec(sql);
          },
        };
      };
      expect((await execute(s, undefined, fail)).status).toBe('blocked');
      const db = upgradeTestFactory(s.targetPath, true);
      try {
        expect(
          db.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.providerId'),
        ).toEqual([]);
      } finally {
        db.close();
      }
      expect(original.length).toBeGreaterThan(0);
      expect((await execute(s)).status).toBe('completed');
    } finally {
      s.cleanup();
    }
  });
});
