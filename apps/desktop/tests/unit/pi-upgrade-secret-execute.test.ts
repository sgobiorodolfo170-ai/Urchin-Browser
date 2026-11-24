// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync, linkSync, renameSync } from 'node:fs';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { resolveUpgradePaths } from '../../src/main/storage/pi-upgrade-inspect';
import { upgradeScope } from '../../src/main/storage/pi-upgrade-files';
import { PI_HISTORY_PROOFS } from '../../src/main/storage/pi-upgrade-provenance';
import {
  executePiSecretUpgrade,
  reviewPiSecretUpgrade,
  type PiUpgradeCrypto,
} from '../../src/main/storage/pi-upgrade-secret-execute';

/** 合成AES测试后端；不把它冒充OS保护验证，真实DPAPI另由Electron集成验证。 */
function fixture() {
  const sample = createPiUpgradeFixture('legacy-only');
  sample.close();
  const roots = { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
  const key = randomBytes(32);
  const crypto: PiUpgradeCrypto = {
    isEncryptionAvailable: () => Promise.resolve(true),
    isOsProtectionAvailable: () => Promise.resolve(true),
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return Promise.resolve(Buffer.concat([iv, cipher.getAuthTag(), data]));
    },
    decryptString: (data) => {
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Promise.resolve(
        Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'),
      );
    },
  };
  const source = join(roots.userData, 'pi', 'secrets', 'settings', 'ai_apiKey.enc');
  const target = join(dirname(source), 'pi_apiKey.enc');
  const origin = (bytes: Buffer) => ({
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'synthetic-secret-review',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    location: 'pi-secrets',
    scopeDigest: upgradeScope(resolveUpgradePaths(roots)),
    archiveDigest: createHash('sha256').update(bytes).digest('hex'),
  });
  const seed = async () => {
    const bytes = await crypto.encryptString('synthetic-key-canary');
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, bytes);
    return { bytes, attestation: origin(bytes) };
  };
  return { ...sample, roots, crypto, source, target, seed };
}
async function execute(s: ReturnType<typeof fixture>, attestation: unknown) {
  const review = await reviewPiSecretUpgrade(s.roots, s.crypto, attestation);
  if (!review.ok) throw Error('synthetic review failed');
  return executePiSecretUpgrade(s.roots, s.crypto, {
    maintenance: 'offline',
    attestation,
    expectedReviewHash: review.reviewHash,
  });
}
describe('reviewed encrypted credential execution', () => {
  it('detects an unsupported Pi credential at the legacy data location instead of reporting absent', async () => {
    const s = fixture();
    try {
      const { attestation } = await s.seed();
      const oldPath = join(s.roots.userData, 'data', 'secrets', 'settings', 'pi_apiKey.enc');
      mkdirSync(dirname(oldPath), { recursive: true });
      renameSync(s.source, oldPath);
      const result = await execute(s, attestation);
      expect(result.status).toBe('blocked');
      expect(existsSync(s.target)).toBe(false);
      expect(existsSync(oldPath)).toBe(true);
    } finally {
      s.cleanup();
    }
  });
  it('re-encrypts only into an absent Pi target, verifies persisted bytes, retains source and repeats', async () => {
    const s = fixture();
    try {
      const { bytes, attestation } = await s.seed();
      const review = await reviewPiSecretUpgrade(s.roots, s.crypto, attestation);
      expect(JSON.stringify(review)).not.toContain('synthetic-key-canary');
      expect((await execute(s, attestation)).status).toBe('completed');
      expect(await s.crypto.decryptString(readFileSync(s.target))).toBe('synthetic-key-canary');
      expect(readFileSync(s.source)).toEqual(bytes);
      expect(readFileSync(s.target)).not.toEqual(bytes);
      expect((await execute(s, attestation)).status).toBe('no-op');
    } finally {
      s.cleanup();
    }
  });
  it('leaves an independently verified existing target unchanged', async () => {
    const s = fixture();
    try {
      const { attestation } = await s.seed();
      const current = await s.crypto.encryptString('existing-target');
      writeFileSync(s.target, current);
      expect((await execute(s, attestation)).code).toBe('existing-pi-credential-retained');
      expect(readFileSync(s.target)).toEqual(current);
    } finally {
      s.cleanup();
    }
  });
  it.each(['source', 'target', 'origin'] as const)(
    'rejects a changed %s after review',
    async (change) => {
      const s = fixture();
      try {
        const { attestation } = await s.seed();
        const review = await reviewPiSecretUpgrade(s.roots, s.crypto, attestation);
        if (!review.ok) throw Error('review failed');
        if (change === 'source') writeFileSync(s.source, await s.crypto.encryptString('changed'));
        if (change === 'target')
          writeFileSync(s.target, await s.crypto.encryptString('concurrent'));
        const result = await executePiSecretUpgrade(s.roots, s.crypto, {
          maintenance: 'offline',
          expectedReviewHash: review.reviewHash,
          attestation: change === 'origin' ? { ...attestation, reviewId: 'changed' } : attestation,
        });
        expect(result.code).toBe('secret-review-changed');
      } finally {
        s.cleanup();
      }
    },
  );
  it.each([
    'os-unavailable',
    'decryption-failed',
    'two-sources',
    'unknown-provenance',
    'bad-target',
  ] as const)('blocks %s without replacing source or target', async (kind) => {
    const s = fixture();
    try {
      const { bytes, attestation } = await s.seed();
      if (kind === 'os-unavailable')
        s.crypto.isOsProtectionAvailable = () => Promise.resolve(false);
      if (kind === 'decryption-failed')
        s.crypto.decryptString = () => Promise.reject(Error('private-backend-details'));
      if (kind === 'two-sources') {
        const other = join(s.roots.userData, 'data', 'secrets', 'settings', 'ai_apiKey.enc');
        mkdirSync(dirname(other), { recursive: true });
        writeFileSync(other, bytes);
      }
      if (kind === 'bad-target') writeFileSync(s.target, Buffer.from('broken encrypted content'));
      const result = await execute(s, kind === 'unknown-provenance' ? undefined : attestation);
      expect(result.status).toBe('blocked');
      expect(JSON.stringify(result)).not.toContain('private-backend-details');
      expect(readFileSync(s.source)).toEqual(bytes);
    } finally {
      s.cleanup();
    }
  });
  it('refuses a target created during asynchronous encryption', async () => {
    const s = fixture();
    try {
      const { attestation } = await s.seed();
      const original = s.crypto.encryptString;
      s.crypto.encryptString = async (plain) => {
        const concurrent = await original('concurrent-target');
        writeFileSync(s.target, concurrent);
        return original(plain);
      };
      expect((await execute(s, attestation)).status).toBe('blocked');
      expect(await s.crypto.decryptString(readFileSync(s.target))).toBe('concurrent-target');
    } finally {
      s.cleanup();
    }
  });
  it('blocks a failed encrypt/decrypt roundtrip before publishing', async () => {
    const s = fixture();
    try {
      const { attestation } = await s.seed();
      const original = s.crypto.encryptString;
      s.crypto.encryptString = () => original('wrong-roundtrip');
      expect((await execute(s, attestation)).code).toBe('secret-roundtrip-failed');
      expect(existsSync(s.target)).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it('rejects multiply-linked source files before decrypting', async () => {
    const s = fixture();
    try {
      const { attestation } = await s.seed();
      linkSync(s.source, join(s.root, 'other-link'));
      const decrypt = vi.spyOn(s.crypto, 'decryptString');
      expect((await reviewPiSecretUpgrade(s.roots, s.crypto, attestation)).ok).toBe(false);
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      s.cleanup();
    }
  });
  it('no-ops without a credential even when OS encryption is unavailable', async () => {
    const s = fixture();
    try {
      s.crypto.isOsProtectionAvailable = () => Promise.resolve(false);
      expect((await execute(s, undefined)).status).toBe('no-op');
    } finally {
      s.cleanup();
    }
  });
});
