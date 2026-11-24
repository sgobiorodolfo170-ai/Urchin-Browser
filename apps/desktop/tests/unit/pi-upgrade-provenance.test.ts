// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import history from '../fixtures/pi-upgrade/history-evidence.json';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { upgradeTestFactory } from '../helpers/pi-upgrade-native';
import { inspectPiUpgrade, upgradeHash } from '../../src/main/storage/pi-upgrade-inspect';
import { upgradeScope } from '../../src/main/storage/pi-upgrade-files';
import {
  buildPiOwnershipEvidence,
  PI_HISTORY_PROOFS,
  type PiProvenanceAttestation,
} from '../../src/main/storage/pi-upgrade-provenance';
import { executePiUpgrade } from '../../src/main/storage/pi-upgrade-execute';

function fixture() {
  const sample = createPiUpgradeFixture('legacy-only');
  const roots = { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
  const inspected = inspectPiUpgrade(roots, upgradeTestFactory);
  if (!inspected.ok) throw new Error('inspection failed');
  const origin: PiProvenanceAttestation = {
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'synthetic-import-review',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    location: 'main-settings',
    scopeDigest: upgradeScope(inspected.paths),
    archiveDigest: inspected.mainFingerprint,
  };
  return { ...sample, roots, inspected, origin };
}
describe('pinned source history (works in a shallow checkout)', () => {
  it.each(PI_HISTORY_PROOFS)('$id matches its exact Git blob and content hash', (proof) => {
    const frozen = history.evidence.find((item) => item.id === proof.id)!;
    expect(frozen.commit).toBe(proof.commit);
    expect(frozen.path).toBe(proof.path);
    expect(frozen.blobOid).toBe(proof.blobOid);
    const oid = createHash('sha1')
      .update(`blob ${Buffer.byteLength(frozen.source)}\0`)
      .update(frozen.source)
      .digest('hex');
    expect(oid).toBe(proof.blobOid);
    expect(upgradeHash(frozen.source)).toBe(frozen.sha256);
  });
  it('pins an actual Pi writer/consumer, ST6 key mapping and explicit namespace cutover', () => {
    const source = (id: string) => history.evidence.find((item) => item.id === id)!.source;
    expect(source('legacy-pi-writer')).toContain("['ai.model', model]");
    expect(source('legacy-pi-writer')).toContain("invoke('settings.set'");
    expect(source('legacy-pi-consumer')).toContain("settingsManager.get('ai.apiKey')");
    expect(source('legacy-pi-consumer')).toContain('agentConfigProvider');
    expect(source('st6-secret-name')).toContain("key.replace(/\\./g, '_')");
    expect(source('pi-namespace-cutover')).toContain("new Set(['pi.apiKey'])");
    expect(source('pi-namespace-consumer')).toContain("settingsManager.get('pi.apiKey')");
  });
});
describe('scoped and explicit ownership rules', () => {
  it('does not assign ownership without reviewed origin, but can feed bound ordinary evidence to the executor', async () => {
    const s = fixture();
    try {
      expect(buildPiOwnershipEvidence(s.inspected, undefined).ok).toBe(false);
      const resolved = buildPiOwnershipEvidence(s.inspected, s.origin);
      if (!resolved.ok) throw new Error('resolution failed');
      expect(resolved.evidence).toHaveLength(2);
      expect(JSON.stringify(resolved)).not.toContain('fixture-legacy-model');
      expect(resolved.evidence.every((e) => /^pv1-[a-f0-9]{64}$/.test(e.evidenceId))).toBe(true);
      expect(
        (
          await executePiUpgrade(s.roots, upgradeTestFactory, {
            maintenance: 'offline',
            ownershipEvidence: resolved.evidence,
          })
        ).status,
      ).toBe('completed');
    } finally {
      s.cleanup();
    }
  });
  it.each(['scope', 'archive', 'commit', 'writer', 'location', 'verification'] as const)(
    'rejects unsupported %s claims',
    (change) => {
      const s = fixture();
      try {
        const claimed = { ...s.origin };
        if (change === 'scope') claimed.scopeDigest = 'a'.repeat(64);
        if (change === 'archive') claimed.archiveDigest = 'b'.repeat(64);
        if (change === 'commit') claimed.buildCommit = '0'.repeat(40);
        if (change === 'writer') claimed.writer = 'pi-namespace';
        if (change === 'location') claimed.location = 'pi-database-settings';
        const input =
          change === 'verification' ? { ...claimed, verification: 'model-claimed' } : claimed;
        expect(buildPiOwnershipEvidence(s.inspected, input).evidence).toEqual([]);
      } finally {
        s.cleanup();
      }
    },
  );
  it('supports exact post-cutover pi namespace ordinary keys', () => {
    const s = fixture();
    try {
      s.main
        .prepare('UPDATE settings SET key=? WHERE key=?')
        .run('settings:pi.model', 'settings:ai.model');
      s.main
        .prepare('UPDATE settings SET key=? WHERE key=?')
        .run('settings:pi.providerId', 'settings:ai.providerId');
      const inspected = inspectPiUpgrade(s.roots, upgradeTestFactory);
      if (!inspected.ok) throw new Error('inspection failed');
      const result = buildPiOwnershipEvidence(inspected, {
        ...s.origin,
        buildCommit: PI_HISTORY_PROOFS[3].commit,
        writer: 'pi-namespace',
        archiveDigest: inspected.mainFingerprint,
      });
      expect(result.evidence.map((e) => e.key)).toEqual([
        'settings:pi.model',
        'settings:pi.providerId',
      ]);
    } finally {
      s.cleanup();
    }
  });
  it('defers secrets, retired profiles and summary data instead of expanding the allowlist', () => {
    const s = fixture();
    try {
      for (const key of [
        'settings:ai.apiKey',
        'settings:ai.providerProfiles',
        'settings:summary.model',
      ])
        s.main.prepare('INSERT INTO settings VALUES (?,?,?)').run(key, '"secret-canary"', 1);
      const inspected = inspectPiUpgrade(s.roots, upgradeTestFactory);
      if (!inspected.ok) throw new Error('inspection failed');
      const result = buildPiOwnershipEvidence(inspected, {
        ...s.origin,
        archiveDigest: inspected.mainFingerprint,
      });
      if (!result.ok) throw new Error('resolution failed');
      expect(result.evidence).toHaveLength(2);
      expect(result.deferred).toHaveLength(3);
      expect(JSON.stringify(result)).not.toContain('secret-canary');
    } finally {
      s.cleanup();
    }
  });
});
