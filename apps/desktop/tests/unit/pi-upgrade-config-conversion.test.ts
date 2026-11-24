// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { renameSync } from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import {
  inspectPiUpgrade,
  type OwnershipEvidence,
} from '../../src/main/storage/pi-upgrade-inspect';
import {
  buildPiOwnershipEvidence,
  PI_HISTORY_PROOFS,
} from '../../src/main/storage/pi-upgrade-provenance';
import { upgradeScope } from '../../src/main/storage/pi-upgrade-files';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';
import {
  reviewPiInPlaceRollback,
  restorePiInPlaceUpgrade,
} from '../../src/main/storage/pi-upgrade-in-place';
import { ordinaryPiProviderConfig } from '../../src/main/storage/pi-upgrade-config';

function fixture(inPlace = false) {
  const s = createPiUpgradeFixture('legacy-only');
  s.legacy
    .prepare('INSERT INTO settings VALUES (?,?,?)')
    .run('settings:ai.model', '"old-db-model"', 7);
  s.legacy
    .prepare('INSERT INTO settings VALUES (?,?,?)')
    .run('settings:ai.providerId', '"fixture-provider"', 8);
  s.legacy
    .prepare('INSERT INTO settings VALUES (?,?,?)')
    .run('settings:ai.baseUrl', '"https://example.invalid/v1"', 9);
  s.close();
  if (inPlace) renameSync(s.legacyPath, s.targetPath);
  const roots = { userData: join(s.root, 'userData'), data: join(s.root, 'data') };
  const inspection = inspectPiUpgrade(roots, upgradeTestFactory);
  if (!inspection.ok) throw Error('inspection failed');
  const slot = inPlace ? 'piTarget' : 'piLegacy';
  const source = inspection.snapshots[slot].state;
  if (source.state !== 'readable') throw Error('source unreadable');
  const base = {
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'synthetic-combined-review',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    scopeDigest: upgradeScope(inspection.paths),
  };
  const main = buildPiOwnershipEvidence(inspection, {
    ...base,
    location: 'main-settings',
    archiveDigest: inspection.mainFingerprint,
  });
  const database = buildPiOwnershipEvidence(inspection, {
    ...base,
    location: 'pi-database-settings',
    archiveDigest: source.fingerprint,
  });
  if (!main.ok || !database.ok) throw Error('evidence failed');
  return { ...s, roots, slot, source, ownershipEvidence: [...main.evidence, ...database.evidence] };
}

describe('combined ordinary Pi configuration upgrade', () => {
  it.each([false, true])(
    'converts old database keys, preserves configured values and repeats (inPlace=%s)',
    async (inPlace) => {
      const s = fixture(inPlace);
      try {
        const options = { maintenance: 'offline' as const, ownershipEvidence: s.ownershipEvidence };
        expect((await executePiUpgrade(s.roots, upgradeTestFactory, options)).status).toBe(
          'completed',
        );
        const db = upgradeTestFactory(s.targetPath, true);
        try {
          expect(
            db.prepare("SELECT key FROM settings WHERE key LIKE 'settings:ai.%'").all(),
          ).toEqual([]);
          expect(
            db.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.model'),
          ).toEqual([{ value: '"fixture-existing-model"' }]);
          expect(
            db.prepare('SELECT value FROM settings WHERE key=?').all('settings:pi.baseUrl'),
          ).toEqual([{ value: '"https://example.invalid/v1"' }]);
        } finally {
          db.close();
        }
        expect((await executePiUpgrade(s.roots, upgradeTestFactory, options)).status).toBe('no-op');
        if (inPlace) {
          const review = reviewPiInPlaceRollback(s.roots, upgradeTestFactory);
          if (!review.ok) throw Error('rollback review failed');
          expect(
            (
              await restorePiInPlaceUpgrade(s.roots, upgradeTestFactory, {
                maintenance: 'offline',
                expectedReviewHash: review.reviewHash,
              })
            ).status,
          ).toBe('completed');
          const restored = inspectPiUpgrade(s.roots, upgradeTestFactory);
          if (!restored.ok) throw Error('restored inspection failed');
          expect(restored.snapshots.piTarget.state).toEqual(s.source);
        } else {
          const original = inspectPiUpgrade(s.roots, upgradeTestFactory);
          if (!original.ok) throw Error('source inspection failed');
          expect(original.snapshots.piLegacy.state).toEqual(s.source);
        }
      } finally {
        s.cleanup();
      }
    },
  );
  it.each(['snapshotted', 'committed', 'validated', 'linked'] as const)(
    'resumes ordinary conversion after %s without replaying deletions',
    async (phase) => {
      const s = fixture(phase === 'committed');
      try {
        const options = { maintenance: 'offline' as const, ownershipEvidence: s.ownershipEvidence };
        expect(
          (
            await executePiUpgrade(s.roots, upgradeTestFactory, {
              ...options,
              afterPhase: (p) => {
                if (p === phase) throw Error('synthetic stop');
              },
            })
          ).status,
        ).toBe('blocked');
        expect((await executePiUpgrade(s.roots, upgradeTestFactory, options)).status).toBe(
          'completed',
        );
      } finally {
        s.cleanup();
      }
    },
  );
  it.each(['missing', 'wrong-slot', 'changed-value'] as const)(
    'requires independent database ownership: %s',
    async (change) => {
      const s = fixture();
      try {
        const evidence: OwnershipEvidence[] = s.ownershipEvidence.flatMap((item) =>
          !item.database
            ? [item]
            : change === 'missing'
              ? []
              : [
                  {
                    ...item,
                    ...(change === 'wrong-slot'
                      ? { database: 'legacyData' as const }
                      : { valueDigest: '0'.repeat(64) }),
                  },
                ],
        );
        expect(
          (
            await executePiUpgrade(s.roots, upgradeTestFactory, {
              maintenance: 'offline',
              ownershipEvidence: evidence,
            })
          ).status,
        ).toBe('blocked');
      } finally {
        s.cleanup();
      }
    },
  );
});
describe('provider ordinary config boundary', () => {
  it('blocks provider credential indexes until a provider-specific adapter exists', async () => {
    const s = createPiUpgradeFixture('legacy-only');
    try {
      s.legacy
        .prepare('INSERT INTO provider_secrets_index VALUES (?,?)')
        .run('synthetic-provider', 'synthetic-secret-name');
      const roots = { userData: join(s.root, 'userData'), data: join(s.root, 'data') };
      const inspected = inspectPiUpgrade(roots, upgradeTestFactory);
      if (!inspected.ok) throw Error('inspection failed');
      expect(
        inspected.snapshots.piLegacy.legacyKeys.some((key) => key.startsWith('provider-secret/')),
      ).toBe(true);
      expect(JSON.stringify(inspected.inventory)).not.toContain('synthetic-secret-name');
      expect(
        (await executePiUpgrade(roots, upgradeTestFactory, { maintenance: 'offline' })).status,
      ).toBe('blocked');
    } finally {
      s.cleanup();
    }
  });
  it.each([
    {},
    { model: 'x', baseUrl: 'https://example.invalid/v1', temperature: 0, maxTokens: 100, topP: 1 },
  ])('retains registered ordinary fields %j', (value) =>
    expect(ordinaryPiProviderConfig(JSON.stringify(value))).toBe(true),
  );
  it.each([
    { apiKey: 'synthetic-secret' },
    { headers: { Authorization: 'synthetic-secret' } },
    { custom: 'unknown' },
    { baseUrl: 'https://example.invalid/?key=synthetic' },
    { baseUrl: 'https://user:pass@example.invalid' },
    { maxTokens: -1 },
    [],
    null,
  ])('blocks unknown, credential or invalid config %j', (value) =>
    expect(ordinaryPiProviderConfig(JSON.stringify(value))).toBe(false),
  );
});
