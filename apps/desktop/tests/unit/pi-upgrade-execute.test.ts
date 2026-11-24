// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import {
  inspectPiUpgrade,
  upgradeHash,
  type UpgradeDatabaseFactory,
} from '../../src/main/storage/pi-upgrade-inspect';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';
import { planPiUpgrade } from '../../src/main/storage/pi-upgrade-plan';

const rules = ['model', 'providerId'].map((name) => ({
  key: `settings:ai.${name}`,
  evidenceId: 'synthetic-v1',
  valueDigest: upgradeHash(
    JSON.stringify(name === 'model' ? 'fixture-legacy-model' : 'fixture-provider'),
  ),
}));
const roots = (s: ReturnType<typeof createPiUpgradeFixture>) => ({
  userData: join(s.root, 'userData'),
  data: join(s.root, 'data'),
});
type Hook = NonNullable<Parameters<typeof executePiUpgrade>[2]['afterPhase']>;
const run = (
  s: ReturnType<typeof createPiUpgradeFixture>,
  afterPhase?: Hook,
  factory: UpgradeDatabaseFactory = upgradeTestFactory,
) =>
  executePiUpgrade(roots(s), factory, {
    maintenance: 'offline',
    ownershipEvidence: rules,
    afterPhase,
  });

describe('CUT-B offline new-target execution', () => {
  it('requires an explicit offline call and has no default write-enabled mode', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const result = await executePiUpgrade(
        roots(sample),
        upgradeTestFactory,
        {} as Parameters<typeof executePiUpgrade>[2],
      );
      expect(result).toEqual({ status: 'blocked', code: 'offline-maintenance-required' });
      expect(existsSync(join(roots(sample).userData, 'pi', '.cut01'))).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('does not fabricate databases for an empty archive', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const empty = join(sample.root, 'empty');
      mkdirSync(empty);
      expect(
        await executePiUpgrade({ userData: empty, data: empty }, upgradeTestFactory, {
          maintenance: 'offline',
        }),
      ).toEqual({ status: 'no-op', code: 'nothing-to-upgrade' });
      expect(existsSync(join(empty, 'pi', 'pi.db'))).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('backs up an existing target while preserving its valid model', async () => {
    const sample = createPiUpgradeFixture('conflict');
    try {
      sample.close();
      renameSync(sample.legacyPath, join(sample.root, 'retained-fixture-ai.db'));
      expect(await run(sample)).toEqual({
        status: 'completed',
        code: 'in-place-backup-preserved',
      });
      const target = upgradeTestFactory(sample.targetPath, true);
      try {
        expect(
          target.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.model'),
        ).toEqual([{ value: '"fixture-target-model"' }]);
      } finally {
        target.close();
      }
    } finally {
      sample.cleanup();
    }
  });

  it('recovers a committed stage whose acknowledgement was interrupted', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      let injected = false;
      const factory: UpgradeDatabaseFactory = (path, readOnly) => {
        const db = upgradeTestFactory(path, readOnly);
        return {
          ...db,
          exec: (sql) => {
            db.exec(sql);
            if (!readOnly && sql.startsWith('COMMIT;') && !injected) {
              injected = true;
              throw new Error('lost-acknowledgement');
            }
          },
        };
      };
      expect((await run(sample, undefined, factory)).status).toBe('blocked');
      expect(injected).toBe(true);
      expect((await run(sample)).status).toBe('completed');
    } finally {
      sample.cleanup();
    }
  });

  it('backs up WAL, preserves authoritative values and source, and is repeatable', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const original = sample.main.prepare('SELECT * FROM settings ORDER BY key').all();
      expect(await run(sample)).toEqual({ status: 'completed', code: 'source-preserved' });
      expect(existsSync(sample.legacyPath)).toBe(true);
      expect(sample.main.prepare('SELECT * FROM settings ORDER BY key').all()).toEqual(original);
      const target = upgradeTestFactory(sample.targetPath, true);
      try {
        expect(target.prepare('SELECT content FROM conversation_messages').all()).toEqual([
          { content: 'synthetic migration canary' },
        ]);
        expect(
          target.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.model'),
        ).toEqual([{ value: '"fixture-existing-model"' }]);
        expect(
          target.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.providerId'),
        ).toEqual([{ value: '"fixture-provider"' }]);
      } finally {
        target.close();
      }
      const inspection = inspectPiUpgrade(roots(sample), upgradeTestFactory, rules);
      if (!inspection.ok) throw new Error('inspection failed');
      expect(planPiUpgrade(inspection.inventory).decision).toBe('no-op');
      expect(
        inspection.snapshots.piTarget.receipts.every((r) => r.evidenceId === 'synthetic-v1'),
      ).toBe(true);
      expect(await run(sample)).toEqual({ status: 'no-op', code: 'already-completed' });
    } finally {
      sample.cleanup();
    }
  });

  it.each(['prepared', 'snapshotted', 'validated', 'linked', 'published', 'completed'] as const)(
    'resumes after a persisted %s interruption without duplicate settings',
    async (phase) => {
      const sample = createPiUpgradeFixture('legacy-only');
      try {
        let fired = false;
        const interrupted = await run(sample, (current) => {
          if (current === phase) {
            fired = true;
            throw new Error('injected-stop');
          }
        });
        expect(fired).toBe(true);
        expect(interrupted.status).toBe('blocked');
        expect(existsSync(sample.legacyPath)).toBe(true);
        const recovered = await run(sample);
        expect(['completed', 'no-op']).toContain(recovered.status);
        const target = upgradeTestFactory(sample.targetPath, true);
        try {
          expect(
            target.prepare('SELECT COUNT(*) AS count FROM conversation_messages').all(),
          ).toEqual([{ count: 1 }]);
          expect(
            target
              .prepare('SELECT COUNT(*) AS count FROM settings WHERE key=?')
              .all('settings:pi.providerId'),
          ).toEqual([{ count: 1 }]);
        } finally {
          target.close();
        }
      } finally {
        sample.cleanup();
      }
    },
  );

  it.each(['conflict', 'unknown', 'malformed-value'] as const)(
    'keeps blocked %s input untouched',
    async (scenario) => {
      const sample = createPiUpgradeFixture(scenario);
      try {
        const rows = sample.main.prepare('SELECT * FROM settings ORDER BY key').all();
        const beforeTarget = existsSync(sample.targetPath) ? readFileSync(sample.targetPath) : null;
        expect((await run(sample)).status).toBe('blocked');
        expect(sample.main.prepare('SELECT * FROM settings ORDER BY key').all()).toEqual(rows);
        if (beforeTarget) expect(readFileSync(sample.targetPath)).toEqual(beforeTarget);
        else expect(existsSync(sample.targetPath)).toBe(false);
      } finally {
        sample.cleanup();
      }
    },
  );

  it('rejects changes to source WAL between snapshot and publication', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const result = await run(sample, (phase) => {
        if (phase === 'validated')
          sample.legacy.prepare('UPDATE conversation_messages SET content=?').run('newer source');
      });
      expect(result).toEqual({ status: 'blocked', code: 'source-changed' });
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('rejects changed old settings before recovery', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      await run(sample, (phase) => {
        if (phase === 'snapshotted') throw new Error('stop');
      });
      sample.main
        .prepare('UPDATE settings SET value=? WHERE key=?')
        .run('"changed"', 'settings:ai.model');
      expect((await run(sample)).status).toBe('blocked');
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('does not overwrite a target created by a competing writer', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      expect(
        (
          await run(sample, (phase) => {
            if (phase === 'validated') writeFileSync(sample.targetPath, 'competitor-canary');
          })
        ).status,
      ).toBe('blocked');
      expect(readFileSync(sample.targetPath, 'utf8')).toBe('competitor-canary');
    } finally {
      sample.cleanup();
    }
  });

  it('preserves incomplete snapshots on disk-full and refuses blind overwrite on retry', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const failBackup: UpgradeDatabaseFactory = (path, readOnly) => {
        const db = upgradeTestFactory(path, readOnly);
        return {
          ...db,
          backup: (dest) => {
            writeFileSync(dest, 'partial-canary');
            return Promise.reject(
              Object.assign(new Error('sensitive-backend-detail'), { code: 'ENOSPC' }),
            );
          },
        };
      };
      expect(await run(sample, undefined, failBackup)).toEqual({
        status: 'blocked',
        code: 'no-space',
      });
      expect(await run(sample)).toEqual({
        status: 'blocked',
        code: 'partial-snapshot-requires-review',
      });
      expect(existsSync(sample.legacyPath)).toBe(true);
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('does not steal a live or stale lock automatically', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const state = join(roots(sample).userData, 'pi', '.cut01');
      mkdirSync(state);
      const lock = join(state, 'lock.json');
      writeFileSync(lock, '{"token":"other-owner","pid":999999}');
      expect(await run(sample)).toEqual({ status: 'blocked', code: 'busy-or-target-exists' });
      expect(readFileSync(lock, 'utf8')).toContain('other-owner');
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('allows normal target writes after completion but blocks changed pending legacy values', async () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      expect((await run(sample)).status).toBe('completed');
      const target = upgradeTestFactory(sample.targetPath, false);
      try {
        target
          .prepare('UPDATE settings SET value=? WHERE key=?')
          .run('"new-user-choice"', 'settings:pi.model');
      } finally {
        target.close();
      }
      expect((await run(sample)).status).toBe('no-op');
      sample.main
        .prepare('UPDATE settings SET value=? WHERE key=?')
        .run('"late-legacy-write"', 'settings:ai.model');
      expect(await run(sample)).toEqual({ status: 'blocked', code: 'journal-mismatch' });
    } finally {
      sample.cleanup();
    }
  });
});
