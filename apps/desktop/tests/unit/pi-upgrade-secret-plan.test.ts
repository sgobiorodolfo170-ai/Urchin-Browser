// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  planPiSecretUpgrade,
  type PiSecretUpgradeInventory,
} from '../../src/main/storage/pi-upgrade-secret-plan';
import {
  PI_HISTORY_PROOFS,
  type PiProvenanceAttestation,
} from '../../src/main/storage/pi-upgrade-provenance';
function input(): PiSecretUpgradeInventory {
  return {
    version: 1,
    scopeDigest: 'a'.repeat(64),
    archiveDigest: 'b'.repeat(64),
    sourceCandidateCount: 1,
    source: {
      state: 'encrypted',
      name: 'settings/ai_apiKey',
      location: 'pi-secrets',
      ciphertextDigest: 'c'.repeat(64),
      decryption: 'verified',
    },
    target: { state: 'absent' },
    encryption: 'os-protected',
  };
}
function origin(): PiProvenanceAttestation {
  return {
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'synthetic-secret-review',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    location: 'pi-secrets',
    scopeDigest: 'a'.repeat(64),
    archiveDigest: 'b'.repeat(64),
  };
}
describe('secret upgrade metadata policy (no decryption or IO)', () => {
  it('does not choose between multiple historical credentials', () => {
    const i = input();
    i.sourceCandidateCount = 2;
    expect(planPiSecretUpgrade(i, origin())).toEqual({
      decision: 'quarantine',
      code: 'ambiguous-secret-sources',
    });
  });
  it('rejects incomplete candidate counts rather than assuming a unique source', () => {
    const i = input();
    i.sourceCandidateCount = 0;
    expect(planPiSecretUpgrade(i, origin()).code).toBe('inconsistent-secret-inventory');
  });
  it.each(['pi-secrets', 'legacy-data-secrets'] as const)(
    'plans re-encryption of an explicitly proven %s source and retains it',
    (location) => {
      const i = input();
      if (i.source.state !== 'encrypted') throw new Error('test input');
      i.source.location = location;
      const plan = planPiSecretUpgrade(i, { ...origin(), location });
      expect(plan.decision).toBe('re-encrypt');
      expect(plan.operation).toMatchObject({
        targetOwner: 'pi',
        targetName: 'settings/pi_apiKey',
        retainSource: true,
        targetMustBeAbsent: true,
        requireOsProtection: true,
        verifyDecryptedRoundTrip: true,
      });
    },
  );
  it('preserves an independently verified current Pi credential even when the old origin is unknown', () => {
    const i = input();
    i.target = { state: 'encrypted', ciphertextDigest: 'd'.repeat(64), decryption: 'verified' };
    expect(planPiSecretUpgrade(i, undefined)).toEqual({
      decision: 'preserve-existing',
      code: 'existing-pi-credential-retained',
    });
  });
  it('does nothing when both source and destination are absent', () => {
    const i = input();
    i.source = { state: 'absent' };
    i.sourceCandidateCount = 0;
    expect(planPiSecretUpgrade(i, undefined).decision).toBe('no-op');
  });
  it.each(['unavailable', 'unverified'] as const)(
    'never falls back to plaintext for %s encryption',
    (encryption) => {
      const i = input();
      i.encryption = encryption;
      expect(planPiSecretUpgrade(i, origin())).toEqual({
        decision: 'quarantine',
        code: 'os-protection-required',
      });
    },
  );
  it.each(['failed', 'unverified'] as const)('rejects %s decryption proof', (decryption) => {
    const i = input();
    if (i.source.state !== 'encrypted') throw new Error('test input');
    i.source.decryption = decryption;
    expect(planPiSecretUpgrade(i, origin()).operation).toBeUndefined();
    expect(planPiSecretUpgrade(i, origin()).decision).toBe('quarantine');
  });
  it.each(['failed', 'unverified'] as const)(
    'does not overwrite %s existing destination',
    (decryption) => {
      const i = input();
      i.target = { state: 'encrypted', ciphertextDigest: 'd'.repeat(64), decryption };
      expect(planPiSecretUpgrade(i, origin()).operation).toBeUndefined();
    },
  );
  it.each(['sqlite-plaintext', 'retired-provider-profiles'] as const)(
    'keeps %s for separate review',
    (state) => {
      const i = input();
      i.source = { state };
      expect(planPiSecretUpgrade(i, origin()).decision).toBe('quarantine');
    },
  );
  it.each(['unknown', 'other-profile', 'wrong-location', 'wrong-name', 'same-target'] as const)(
    'blocks %s provenance or source',
    (change) => {
      const i = input();
      let o: unknown = origin();
      if (change === 'unknown') o = undefined;
      if (change === 'other-profile') o = { ...origin(), scopeDigest: 'd'.repeat(64) };
      if (change === 'wrong-location') o = { ...origin(), location: 'main-settings' };
      if (change === 'wrong-name' && i.source.state === 'encrypted')
        i.source.name = 'settings/pi_apiKey';
      if (change === 'same-target') {
        if (i.source.state === 'encrypted') i.source.name = 'settings/pi_apiKey';
        o = { ...origin(), buildCommit: PI_HISTORY_PROOFS[3].commit, writer: 'pi-namespace' };
      }
      expect(planPiSecretUpgrade(i, o).decision).toBe('quarantine');
      expect(planPiSecretUpgrade(i, o).operation).toBeUndefined();
    },
  );
  it.each([
    null,
    {},
    { ...input(), plaintext: 'private-canary' },
    { ...input(), targetOwner: 'erya' },
    { ...input(), source: { ...input().source, path: '../secrets' } },
  ])('never accepts plaintext, arbitrary paths, or an Erya destination', (raw) => {
    const plan = planPiSecretUpgrade(raw, origin());
    expect(plan).toEqual({ decision: 'quarantine', code: 'invalid-secret-inventory' });
    expect(JSON.stringify(plan)).not.toContain('private-canary');
  });
});
