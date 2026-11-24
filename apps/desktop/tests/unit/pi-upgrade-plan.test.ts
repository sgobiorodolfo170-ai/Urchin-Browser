// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import {
  PI_UPGRADE_ID,
  planPiUpgrade,
  type PiUpgradeInventory,
} from '../../src/main/storage/pi-upgrade-plan';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';

type Db = PiUpgradeInventory['databases']['piLegacy'];
const readable = (seed = 'a'): Db => ({
  state: 'readable',
  schemaVersion: 1,
  consistentSnapshot: true,
  fingerprint: seed.repeat(64),
  instanceId: `fixture-${seed}`,
});
function inventory(): PiUpgradeInventory {
  return {
    databases: {
      legacyData: { state: 'absent' },
      piLegacy: readable(),
      piTarget: { state: 'absent' },
    },
    journal: { state: 'absent' },
    legacySettings: [],
    currentSettings: [],
  };
}
function entry(entryId = 'model', key = 'settings:ai.model', value = 'fixture-model') {
  return {
    entryId,
    key,
    rawJson: JSON.stringify(value),
    attribution: { owner: 'pi' as const, evidenceId: 'synthetic-v1' },
  };
}
function expectBlocked(plan: ReturnType<typeof planPiUpgrade>) {
  expect(['conflict', 'quarantine']).toContain(plan.decision);
  expect(plan.settingsOperations).toEqual([]);
  expect(plan.databaseOperation).toBeUndefined();
}

describe('CUT-B pure upgrade planning', () => {
  it('plans a consistent legacy snapshot without deleting source or emitting values', () => {
    const input = inventory();
    input.legacySettings.push(entry());
    const before = JSON.stringify(input);
    const plan = planPiUpgrade(input);
    expect(plan.decision).toBe('migrate');
    expect(plan.databaseOperation).toEqual({
      kind: 'snapshot-and-switch',
      source: 'piLegacy',
      target: 'piTarget',
      expectedSourceFingerprint: 'a'.repeat(64),
    });
    expect(plan.settingsOperations[0]?.targetKey).toBe('settings:pi.model');
    expect(plan.settingsOperations[0]?.targetMustBeAbsent).toBe(true);
    expect(plan.databasePreconditions?.piTarget).toEqual({ state: 'absent' });
    expect(plan.settingsOperations[0]?.expectedValueDigest).toBe(
      createHash('sha256').update(JSON.stringify('fixture-model')).digest('hex'),
    );
    expect(JSON.stringify(plan)).not.toContain('fixture-model');
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each(['legacyData', 'piLegacy'] as const)(
    'recognizes only the explicit %s source slot',
    (slot) => {
      const input = inventory();
      input.databases.piLegacy = { state: 'absent' };
      input.databases[slot] = readable();
      expect(planPiUpgrade(input).databaseOperation?.source).toBe(slot);
    },
  );

  it.each(['empty', 'current'] as const)(
    'does nothing for %s layout with no pending settings',
    (layout) => {
      const input = inventory();
      input.databases.piLegacy = { state: 'absent' };
      if (layout === 'current') input.databases.piTarget = readable();
      expect(planPiUpgrade(input)).toMatchObject({ decision: 'no-op', settingsOperations: [] });
    },
  );

  it('rejects two source directories even when their digests agree', () => {
    const input = inventory();
    input.databases.legacyData = readable();
    expect(planPiUpgrade(input).reasons).toEqual(['multiple-sources']);
    expectBlocked(planPiUpgrade(input));
  });

  it('does not overwrite or merge an existing target', () => {
    const input = inventory();
    input.databases.piTarget = readable('b');
    expect(planPiUpgrade(input).reasons).toEqual(['source-target-conflict']);
    expectBlocked(planPiUpgrade(input));
  });

  it.each(['invalid', 'unsupported', 'unverified'] as const)(
    'blocks %s database inspection',
    (state) => {
      const input = inventory();
      input.databases.piLegacy =
        state === 'invalid'
          ? { state: 'invalid' }
          : {
              ...readable(),
              state: 'readable',
              schemaVersion: state === 'unsupported' ? 2 : 1,
              fingerprint: 'a'.repeat(64),
              consistentSnapshot: state !== 'unverified',
            };
      expectBlocked(planPiUpgrade(input));
    },
  );

  it.each(['in-progress', 'failed'] as const)(
    'requires recovery of %s journal instead of replay',
    (state) => {
      const input = inventory();
      input.journal = { state, migrationId: PI_UPGRADE_ID };
      expect(planPiUpgrade(input).reasons).toEqual(['recovery-required']);
      expectBlocked(planPiUpgrade(input));
    },
  );

  it('accepts a completed verified target with retained legacy backup', () => {
    const input = inventory();
    input.databases.piTarget = readable('b');
    input.journal = {
      state: 'completed',
      migrationId: PI_UPGRADE_ID,
      targetInstanceId: 'fixture-b',
    };
    expect(planPiUpgrade(input).decision).toBe('no-op');
  });

  it.each(['wrong-id', 'wrong-target', 'missing-target', 'pending-settings'] as const)(
    'rejects completed journal with %s',
    (change) => {
      const input = inventory();
      input.databases.piTarget = readable('b');
      input.journal = {
        state: 'completed',
        migrationId: change === 'wrong-id' ? 'future-version' : PI_UPGRADE_ID,
        targetInstanceId: change === 'wrong-target' ? 'fixture-a' : 'fixture-b',
      };
      if (change === 'missing-target') input.databases.piTarget = { state: 'absent' };
      if (change === 'pending-settings') input.legacySettings.push(entry());
      expect(planPiUpgrade(input).reasons).toEqual(['journal-mismatch']);
      expectBlocked(planPiUpgrade(input));
    },
  );

  it('preserves valid existing Pi values despite conflicting legacy candidates', () => {
    const input = inventory();
    input.legacySettings.push(entry('one'), entry('two', 'settings:pi.model', 'other'));
    input.currentSettings.push({ key: 'settings:pi.model', rawJson: '"existing"' });
    const plan = planPiUpgrade(input);
    expect(plan.decision).toBe('migrate');
    expect(plan.settingsOperations).toEqual([]);
    expect(plan.entries.every((e) => e.disposition === 'preserve-existing')).toBe(true);
  });

  it('never derives ownership from a recognized key alone', () => {
    const input = inventory();
    input.legacySettings.push({ ...entry(), attribution: { owner: 'unknown' } });
    expect(planPiUpgrade(input).reasons).toEqual(['unknown-owner']);
    expectBlocked(planPiUpgrade(input));
  });

  it.each([
    'settings:ai.unowned',
    'settings:ai.providerProfiles',
    'settings:summary.model',
    'settings:erya.model',
  ])('quarantines unlisted %s without returning its value', (key) => {
    const input = inventory();
    input.legacySettings.push(entry('unknown', key, 'private-canary'));
    const plan = planPiUpgrade(input);
    expect(plan.reasons).toEqual(['unknown-setting']);
    expect(JSON.stringify(plan)).not.toContain('private-canary');
    expectBlocked(plan);
  });

  it.each(['settings:ai.apiKey', 'settings:pi.apiKey'])(
    'never plans credential %s in the settings copy path',
    (key) => {
      const input = inventory();
      input.legacySettings.push(entry('secret', key, 'secret-canary'));
      const plan = planPiUpgrade(input);
      expect(plan.reasons).toEqual(['secret-requires-separate-upgrade']);
      expect(JSON.stringify(plan)).not.toContain('secret-canary');
      expectBlocked(plan);
    },
  );

  it.each(['{bad', 'null', '12', '[]', '"   "'])('rejects invalid model JSON %s', (rawJson) => {
    const input = inventory();
    input.legacySettings.push({ ...entry(), rawJson });
    expect(planPiUpgrade(input).reasons).toEqual(['invalid-setting']);
    expectBlocked(planPiUpgrade(input));
  });

  it.each(['file:///tmp/model', 'https://user:password@example.test', 'broken-url'])(
    'rejects unsafe or invalid baseUrl %s',
    (url) => {
      const input = inventory();
      input.legacySettings.push(entry('url', 'settings:ai.baseUrl', url));
      expectBlocked(planPiUpgrade(input));
    },
  );

  it('deduplicates equal candidates and produces deterministic plans under input permutation', () => {
    const input = inventory();
    input.legacySettings.push(entry('b'), entry('a', 'settings:pi.model'));
    const plan = planPiUpgrade(input);
    input.legacySettings.reverse();
    expect(planPiUpgrade(input)).toEqual(plan);
    expect(plan.settingsOperations).toHaveLength(1);
    expect(plan.settingsOperations[0]?.entryId).toBe('a');
    expect(plan.entries).toContainEqual({ entryId: 'b', disposition: 'duplicate-source' });
  });

  it('blocks distinct candidate values without an existing authoritative value', () => {
    const input = inventory();
    input.legacySettings.push(entry('a'), entry('b', 'settings:pi.model', 'different'));
    expect(planPiUpgrade(input).reasons).toEqual(['conflicting-settings']);
    expectBlocked(planPiUpgrade(input));
  });

  it('does not initialize a database implicitly for orphan settings', () => {
    const input = inventory();
    input.databases.piLegacy = { state: 'absent' };
    input.legacySettings.push(entry());
    expect(planPiUpgrade(input).reasons).toEqual(['settings-without-database']);
    expectBlocked(planPiUpgrade(input));
  });

  it('allows normal post-upgrade writes without invalidating completed database identity', () => {
    const input = inventory();
    input.databases.piTarget = {
      state: 'readable',
      schemaVersion: 1,
      consistentSnapshot: true,
      fingerprint: 'c'.repeat(64),
      instanceId: 'fixture-b',
    };
    input.journal = {
      state: 'completed',
      migrationId: PI_UPGRADE_ID,
      targetInstanceId: 'fixture-b',
    };
    expect(planPiUpgrade(input).decision).toBe('no-op');
  });

  it.each([
    'settings:ai.model',
    'settings:pi.model',
    'settings:ai.providerId',
    'settings:pi.providerId',
    'settings:ai.baseUrl',
    'settings:pi.baseUrl',
  ])('handles explicitly attributed whitelist key %s', (key) => {
    const input = inventory();
    input.legacySettings.push(
      entry('candidate', key, key.endsWith('baseUrl') ? 'http://127.0.0.1:9' : 'model'),
    );
    expect(planPiUpgrade(input).settingsOperations).toHaveLength(1);
  });

  it('blocks all operations when one otherwise valid candidate has an unknown companion', () => {
    const input = inventory();
    input.legacySettings.push(entry('a'), entry('b', 'settings:ai.unknown'));
    expectBlocked(planPiUpgrade(input));
  });

  it('quarantines an invalid authoritative setting rather than overwriting it', () => {
    const input = inventory();
    input.currentSettings.push({ key: 'settings:pi.model', rawJson: '{bad' });
    expect(planPiUpgrade(input).reasons).toEqual(['invalid-setting']);
    expectBlocked(planPiUpgrade(input));
  });

  it('rejects settings attributed to a database that is missing', () => {
    const input = inventory();
    input.databases.piLegacy = { state: 'absent' };
    input.currentSettings.push({ key: 'settings:pi.model', rawJson: '"existing"' });
    expect(planPiUpgrade(input).reasons).toEqual(['settings-without-database']);
    expectBlocked(planPiUpgrade(input));
  });

  it('can plan a settings-only upgrade against an already existing target', () => {
    const input = inventory();
    input.databases.piLegacy = { state: 'absent' };
    input.databases.piTarget = readable();
    input.legacySettings.push(entry());
    const plan = planPiUpgrade(input);
    expect(plan.decision).toBe('migrate');
    expect(plan.databaseOperation).toBeUndefined();
    expect(plan.settingsOperations).toHaveLength(1);
  });

  it.each(['source', 'current'] as const)('blocks duplicate %s identities', (type) => {
    const input = inventory();
    if (type === 'source') input.legacySettings.push(entry(), entry());
    else
      input.currentSettings.push(
        { key: 'settings:pi.model', rawJson: '"a"' },
        { key: 'settings:pi.model', rawJson: '"b"' },
      );
    expect(planPiUpgrade(input).reasons).toEqual(['duplicate-entry']);
    expectBlocked(planPiUpgrade(input));
  });

  it.each([null, {}, { unexpected: 'secret-canary' }])(
    'blocks malformed inventories without echoing their input',
    (input) => {
      const plan = planPiUpgrade(input);
      expect(plan.reasons).toEqual(['invalid-inventory']);
      expect(JSON.stringify(plan)).not.toContain('secret-canary');
      expectBlocked(plan);
    },
  );
});

// 真实SQLite样本仅由测试读取；生产计划器没有数据库或文件系统依赖。
const NativeDatabase = (
  createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
).DatabaseSync;
describe('CUT-B plans against frozen upgrade fixtures', () => {
  it.each(['legacy-only', 'conflict', 'unknown', 'malformed-value'] as const)(
    '%s does not mutate its source or create target',
    (scenario) => {
      const sample = createPiUpgradeFixture(scenario);
      try {
        const settings = sample.main
          .prepare("SELECT key,value FROM settings WHERE key LIKE 'settings:ai.%' ORDER BY key")
          .all();
        const before = JSON.stringify(settings);
        const input = inventory();
        input.currentSettings = sample.legacy
          .prepare('SELECT key,value FROM settings ORDER BY key')
          .all()
          .map((row) => ({ key: row.key as string, rawJson: row.value as string }));
        input.legacySettings = settings.map((row, index) => ({
          entryId: `fixture-${index}`,
          key: row.key as string,
          rawJson: row.value as string,
          attribution: { owner: 'pi', evidenceId: 'synthetic-v1' },
        }));
        if (scenario === 'conflict') {
          const target = new NativeDatabase(sample.targetPath);
          try {
            expect(target.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
          } finally {
            target.close();
          }
          input.databases.piTarget = readable('b');
        }
        const plan = planPiUpgrade(input);
        expect(plan.decision).toBe(
          scenario === 'legacy-only'
            ? 'migrate'
            : scenario === 'conflict'
              ? 'conflict'
              : 'quarantine',
        );
        expect(plan.entries).not.toContainEqual({
          entryId: 'fixture-0',
          disposition: 'copy-candidate',
        });
        if (scenario !== 'legacy-only') expectBlocked(plan);
        expect(
          JSON.stringify(
            sample.main
              .prepare("SELECT key,value FROM settings WHERE key LIKE 'settings:ai.%' ORDER BY key")
              .all(),
          ),
        ).toBe(before);
        expect(
          sample.legacy.prepare('SELECT content FROM conversation_messages').get()?.content,
        ).toBe('synthetic migration canary');
        expect(existsSync(sample.targetPath)).toBe(scenario === 'conflict');
      } finally {
        sample.cleanup();
      }
    },
  );
});
