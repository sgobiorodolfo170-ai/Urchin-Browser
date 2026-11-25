/** 离线凭据复核/执行：固定候选、独占发布、保留来源；明文只在可信加密适配器内存中短暂存在。 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  acquireUpgradeLock,
  releaseUpgradeLock,
  upgradeScope,
  type UpgradeLock,
} from './pi-upgrade-files';
import {
  checkedUpgradePath,
  resolveUpgradePaths,
  upgradeHash,
  type UpgradePaths,
  type UpgradeRoots,
} from './pi-upgrade-inspect';
import { planPiSecretUpgrade, type PiSecretUpgradeInventory } from './pi-upgrade-secret-plan';
import type { ISafeStorage } from './types';

/** OS保护探针由主进程提供，不接受renderer/模型传入verified标记。 */
export interface PiUpgradeCrypto extends ISafeStorage {
  isOsProtectionAvailable(): Promise<boolean>;
}
const ciphertextHash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
function readCandidate(paths: UpgradePaths, path: string) {
  checkedUpgradePath(paths.userData, path);
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size < 1n || stat.size > 65536n)
    throw new Error('credential-file-invalid');
  const bytes = readFileSync(path);
  return { path, bytes, digest: ciphertextHash(bytes), identity: `${stat.dev}:${stat.ino}` };
}
const validPlaintext = (value: string) => value.length > 0 && value.length <= 16384;
async function inspectSecrets(roots: UpgradeRoots, crypto: PiUpgradeCrypto, attestation: unknown) {
  const paths = resolveUpgradePaths(roots);
  const definitions = [
    {
      name: 'settings/pi_apiKey' as const,
      location: 'legacy-data-secrets' as const,
      path: join(paths.userData, 'data', 'secrets', 'settings', 'pi_apiKey.enc'),
    },
    {
      name: 'settings/ai_apiKey' as const,
      location: 'legacy-data-secrets' as const,
      path: join(paths.userData, 'data', 'secrets', 'settings', 'ai_apiKey.enc'),
    },
    {
      name: 'settings/ai_apiKey' as const,
      location: 'pi-secrets' as const,
      path: join(paths.userData, 'pi', 'secrets', 'settings', 'ai_apiKey.enc'),
    },
  ];
  const candidates = definitions.flatMap((definition) => {
    const file = readCandidate(paths, definition.path);
    return file ? [{ ...definition, ...file }] : [];
  });
  const targetPath = join(paths.userData, 'pi', 'secrets', 'settings', 'pi_apiKey.enc');
  const target = readCandidate(paths, targetPath);
  const available =
    (await crypto.isEncryptionAvailable()) && (await crypto.isOsProtectionAvailable());
  const verification = async (
    file: typeof target,
  ): Promise<'verified' | 'failed' | 'unverified'> => {
    if (!file || !available) return 'unverified';
    try {
      return validPlaintext(await crypto.decryptString(file.bytes)) ? 'verified' : 'failed';
    } catch {
      return 'failed';
    }
  };
  const source = candidates[0];
  const inventory: PiSecretUpgradeInventory = {
    version: 1,
    scopeDigest: upgradeScope(paths),
    archiveDigest: source?.digest ?? upgradeHash('absent'),
    sourceCandidateCount: candidates.length,
    source: source
      ? {
          state: 'encrypted',
          name: source.name,
          location: source.location,
          ciphertextDigest: source.digest,
          decryption: await verification(source),
        }
      : { state: 'absent' },
    target: target
      ? {
          state: 'encrypted',
          ciphertextDigest: target.digest,
          decryption: await verification(target),
        }
      : { state: 'absent' },
    encryption: available ? 'os-protected' : 'unavailable',
  };
  const plan = planPiSecretUpgrade(inventory, attestation);
  const reviewHash = upgradeHash(
    JSON.stringify([
      inventory,
      attestation ?? null,
      candidates.map((file) => [file.digest, file.identity]),
      target?.identity ?? null,
    ]),
  );
  return { paths, plan, reviewHash, source, targetPath, candidates };
}

export async function reviewPiSecretUpgrade(
  roots: UpgradeRoots,
  crypto: PiUpgradeCrypto,
  attestation: unknown,
) {
  try {
    const review = await inspectSecrets(roots, crypto, attestation);
    return {
      ok: true as const,
      decision: review.plan.decision,
      code: review.plan.code,
      reviewHash: review.reviewHash,
      sources: review.candidates.map((file) => ({
        name: file.name,
        location: file.location,
        ciphertextDigest: file.digest,
      })),
    };
  } catch {
    return { ok: false as const, code: 'secret-review-unavailable' };
  }
}

export async function executePiSecretUpgrade(
  roots: UpgradeRoots,
  crypto: PiUpgradeCrypto,
  options: { maintenance: 'offline'; expectedReviewHash: string; attestation: unknown },
) {
  let paths: UpgradePaths | undefined;
  let lease: UpgradeLock | undefined;
  const blocked = (code: string) => ({ status: 'blocked' as const, code });
  try {
    if (options?.maintenance !== 'offline') return blocked('offline-maintenance-required');
    paths = resolveUpgradePaths(roots);
    lease = acquireUpgradeLock(paths);
    const current = await inspectSecrets(roots, crypto, options.attestation);
    if (current.reviewHash !== options.expectedReviewHash) return blocked('secret-review-changed');
    if (current.plan.decision === 'quarantine') return blocked(current.plan.code);
    if (current.plan.decision !== 're-encrypt')
      return { status: 'no-op' as const, code: current.plan.code };
    if (!current.source || !current.plan.operation) return blocked('secret-source-unavailable');
    const plaintext = await crypto.decryptString(current.source.bytes);
    if (!validPlaintext(plaintext)) return blocked('source-credential-unverified');
    const encrypted = await crypto.encryptString(plaintext);
    if (
      encrypted.length < 1 ||
      encrypted.length > 65536 ||
      (await crypto.decryptString(encrypted)) !== plaintext
    )
      return blocked('secret-roundtrip-failed');
    // 异步OS调用后重检文件与系统保护；在合作式离线停写约束下才可发布。
    if (!(await crypto.isOsProtectionAvailable()) || !(await crypto.isEncryptionAvailable()))
      return blocked('os-protection-required');
    const latest = await inspectSecrets(roots, crypto, options.attestation);
    if (latest.reviewHash !== current.reviewHash) return blocked('secret-review-changed');
    checkedUpgradePath(paths.userData, current.targetPath);
    mkdirSync(dirname(current.targetPath), { recursive: true });
    checkedUpgradePath(paths.userData, current.targetPath);
    const fd = openSync(current.targetPath, 'wx', 0o600);
    try {
      writeFileSync(fd, encrypted);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const stored = readCandidate(paths, current.targetPath);
    if (
      stored?.digest !== ciphertextHash(encrypted) ||
      (await crypto.decryptString(stored.bytes)) !== plaintext
    )
      return blocked('secret-publication-unverified');
    return { status: 'completed' as const, code: 'encrypted-target-verified-source-retained' };
  } catch {
    // 失败或硬退出可能留下部分目标，绝不覆盖重试或删除；来源始终保留供显式复核。
    return blocked('secret-upgrade-interrupted');
  } finally {
    if (paths && lease) {
      try {
        releaseUpgradeLock(paths, lease);
      } catch {
        /* 不抢占归属未知的锁。 */
      }
    }
  }
}
