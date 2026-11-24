// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import { inspectPiUpgrade, upgradeHash } from '../../src/main/storage/pi-upgrade-inspect';
import { planPiUpgrade } from '../../src/main/storage/pi-upgrade-plan';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';

function roots(sample: ReturnType<typeof createPiUpgradeFixture>) {
  return { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
}

describe('CUT-B read-only archive inspection', () => {
  it.each([
    'settings:ai.model',
    'settings:ai.apiKey',
    'settings:pi.apiKey',
    'settings:summary.model',
    'settings:pi.providerProfiles',
  ])('blocks unresolved %s inside a Pi database and redacts secret values', async (key) => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      sample.legacy
        .prepare('INSERT INTO settings VALUES (?,?,?)')
        .run(key, '"database-secret-canary"', 1);
      const ownershipEvidence = ['model', 'providerId'].map((name) => ({
        key: `settings:ai.${name}`,
        evidenceId: 'synthetic-v1',
        valueDigest: upgradeHash(
          JSON.stringify(name === 'model' ? 'fixture-legacy-model' : 'fixture-provider'),
        ),
      }));
      const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory, ownershipEvidence);
      if (!inspected.ok) throw new Error('inspection failed');
      if (key !== 'settings:ai.model')
        expect(JSON.stringify(inspected)).not.toContain('database-secret-canary');
      expect(inspected.snapshots.piLegacy.legacyKeys).toContain(key);
      expect(
        inspected.inventory.legacySettings.find(
          (e) => e.entryId === upgradeHash('settings:ai.providerId'),
        )?.attribution.owner,
      ).toBe('pi');
      expect(planPiUpgrade(inspected.inventory).decision).toBe('quarantine');
      expect(
        (
          await executePiUpgrade(roots(sample), upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence,
          })
        ).status,
      ).toBe('blocked');
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });
  it.each(['settings', 'provider-table'] as const)(
    'blocks credential-bearing %s config without returning raw JSON',
    (location) => {
      const sample = createPiUpgradeFixture('legacy-only');
      try {
        const config = JSON.stringify({ headers: { Authorization: 'private-provider-token' } });
        if (location === 'settings')
          sample.legacy
            .prepare('UPDATE settings SET value=? WHERE key=?')
            .run(config, 'provider_config:fixture-provider');
        else
          sample.legacy
            .prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?)')
            .run('fixture-provider', 'synthetic', '{}', config, 1, 1, null);
        const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory);
        if (!inspected.ok) throw new Error('inspection failed');
        expect(JSON.stringify(inspected)).not.toContain('private-provider-token');
        expect(inspected.snapshots.piLegacy.legacyKeys).toContain(
          location === 'settings'
            ? 'provider_config:fixture-provider'
            : 'provider/fixture-provider',
        );
        expect(planPiUpgrade(inspected.inventory).decision).toBe('quarantine');
      } finally {
        sample.cleanup();
      }
    },
  );
  it('recognizes the physical pre-DD1 source directory without moving it', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      sample.close();
      const oldDir = join(roots(sample).userData, 'data');
      mkdirSync(oldDir);
      const oldPath = join(oldDir, 'ai.db');
      renameSync(sample.legacyPath, oldPath);
      const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory);
      if (!inspected.ok) throw new Error('inspection failed');
      expect(inspected.inventory.databases.legacyData.state).toBe('readable');
      expect(inspected.inventory.databases.piLegacy.state).toBe('absent');
      expect(existsSync(oldPath)).toBe(true);
      expect(existsSync(sample.targetPath)).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it('sees committed WAL and preserves source bytes without implicit attribution', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const before = readFileSync(sample.legacyPath);
      const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory);
      expect(inspected.ok).toBe(true);
      if (!inspected.ok) throw new Error('inspection failed');
      expect(inspected.inventory.databases.piLegacy.state).toBe('readable');
      expect(
        inspected.inventory.legacySettings.every((e) => e.attribution.owner === 'unknown'),
      ).toBe(true);
      expect(planPiUpgrade(inspected.inventory).reasons).toContain('unknown-owner');
      sample.legacy.prepare('UPDATE conversation_messages SET content=?').run('changed WAL canary');
      const changed = inspectPiUpgrade(roots(sample), upgradeTestFactory);
      if (!changed.ok) throw new Error('inspection failed');
      expect(changed.inventory.databases.piLegacy).not.toEqual(
        inspected.inventory.databases.piLegacy,
      );
      expect(readFileSync(sample.legacyPath)).toEqual(before);
      expect(existsSync(sample.targetPath)).toBe(false);
      expect(existsSync(join(roots(sample).userData, 'pi', '.cut01'))).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it.each(['legacy-only', 'conflict', 'unknown', 'malformed-value'] as const)(
    'feeds real %s states into the planner',
    (scenario) => {
      const sample = createPiUpgradeFixture(scenario);
      try {
        const rules = ['model', 'providerId'].map((name) => ({
          key: `settings:ai.${name}`,
          evidenceId: 'synthetic-v1',
          valueDigest: upgradeHash(
            JSON.stringify(name === 'model' ? 'fixture-legacy-model' : 'fixture-provider'),
          ),
        }));
        const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory, rules);
        if (!inspected.ok) throw new Error('inspection failed');
        expect(planPiUpgrade(inspected.inventory).decision).toBe(
          scenario === 'legacy-only'
            ? 'migrate'
            : scenario === 'conflict'
              ? 'conflict'
              : 'quarantine',
        );
      } finally {
        sample.cleanup();
      }
    },
  );

  it('binds evidence to a specific value and never returns plaintext apiKey', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      sample.main
        .prepare('INSERT INTO settings VALUES (?,?,?)')
        .run('settings:ai.apiKey', '"secret-canary"', 1);
      sample.main
        .prepare('INSERT INTO settings VALUES (?,?,?)')
        .run('settings:ai.customToken', '"unknown-secret-canary"', 1);
      const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory, [
        { key: 'settings:ai.model', valueDigest: 'a'.repeat(64), evidenceId: 'wrong-content' },
      ]);
      if (!inspected.ok) throw new Error('inspection failed');
      expect(JSON.stringify(inspected)).not.toContain('secret-canary');
      expect(JSON.stringify(inspected)).not.toContain('unknown-secret-canary');
      expect(
        inspected.inventory.legacySettings.find((e) => e.key === 'settings:ai.model')?.attribution
          .owner,
      ).toBe('unknown');
      expect(planPiUpgrade(inspected.inventory).reasons).toContain(
        'secret-requires-separate-upgrade',
      );
    } finally {
      sample.cleanup();
    }
  });

  it('does not create absent source slots or a missing main database', () => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      const empty = join(sample.root, 'empty');
      mkdirSync(empty);
      const inspected = inspectPiUpgrade({ userData: empty, data: empty }, upgradeTestFactory);
      if (!inspected.ok) throw new Error('inspection failed');
      expect(planPiUpgrade(inspected.inventory).decision).toBe('no-op');
      expect(existsSync(join(empty, 'urchin.db'))).toBe(false);
      expect(existsSync(join(empty, 'pi'))).toBe(false);
    } finally {
      sample.cleanup();
    }
  });

  it.each([
    'corrupt',
    'missing-table',
    'unknown-table',
    'future-schema',
    'orphan-message',
  ] as const)('blocks %s source database', (fault) => {
    const sample = createPiUpgradeFixture('legacy-only');
    try {
      if (fault === 'missing-table') sample.legacy.exec('DROP TABLE providers');
      if (fault === 'unknown-table') sample.legacy.exec('CREATE TABLE unexpected (value TEXT)');
      if (fault === 'future-schema')
        sample.legacy.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(2, 1);
      if (fault === 'orphan-message') {
        sample.legacy.exec('PRAGMA foreign_keys=OFF');
        sample.legacy.prepare('UPDATE conversation_messages SET conversation_id=?').run('missing');
      }
      if (fault === 'corrupt') {
        sample.close();
        writeFileSync(sample.legacyPath, 'invalid sqlite canary');
      }
      const inspected = inspectPiUpgrade(roots(sample), upgradeTestFactory);
      if (!inspected.ok) throw new Error('inspection failed');
      expect(inspected.inventory.databases.piLegacy.state).toBe('invalid');
      expect(planPiUpgrade(inspected.inventory).decision).toBe('quarantine');
    } finally {
      sample.cleanup();
    }
  });

  it.each(['hardlink', 'junction', 'relative-root', 'bad-journal', 'bad-main'] as const)(
    'fails closed for %s',
    (fault) => {
      const sample = createPiUpgradeFixture('legacy-only');
      try {
        const configured = roots(sample);
        if (fault === 'hardlink') linkSync(sample.legacyPath, join(sample.root, 'other-link.db'));
        if (fault === 'junction')
          symlinkSync(configured.data, join(configured.userData, 'data'), 'junction');
        if (fault === 'relative-root') configured.userData = 'relative';
        if (fault === 'bad-journal') {
          const state = join(configured.userData, 'pi', '.cut01');
          mkdirSync(state);
          writeFileSync(join(state, 'journal.json'), '{private-canary');
        }
        if (fault === 'bad-main') {
          sample.close();
          writeFileSync(sample.mainPath, 'private-canary');
        }
        const inspected = inspectPiUpgrade(configured, upgradeTestFactory);
        expect(inspected).toEqual({ ok: false, code: 'inspection-failed' });
      } finally {
        sample.cleanup();
      }
    },
  );
});
