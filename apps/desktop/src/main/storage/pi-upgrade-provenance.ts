/** 固定历史代码证据目录；不能从键前缀或SQLite schema版本推定档案来源。 */
import { z } from 'zod';
import { upgradeHash, type InspectionResult, type OwnershipEvidence } from './pi-upgrade-inspect';
import { upgradeScope } from './pi-upgrade-files';

export const PI_HISTORY_PROOFS = [
  {
    id: 'st6-secret-name',
    commit: '01932996de6da9f2657045f9aaf711df81a45fc2',
    path: 'apps/desktop/src/main/settings/settings-manager.ts',
    blobOid: '7c630f8e31b387f2067d5c3d56b9b29e13cface7',
  },
  {
    id: 'legacy-pi-writer',
    commit: '86dece7749f140c66ed475b1196c2371f714af95',
    path: 'apps/desktop/src/renderer/omnibox/pi-settings-dialog.tsx',
    blobOid: 'c89d3a442947548e56b7041f1a63158b5f29f2ec',
  },
  {
    id: 'legacy-pi-consumer',
    commit: '86dece7749f140c66ed475b1196c2371f714af95',
    path: 'apps/desktop/src/main/index.ts',
    blobOid: '8e0cd2d1d9383da64299bc93d7b739145d67a1b3',
  },
  {
    id: 'pi-namespace-cutover',
    commit: '05c1b51c1bcae0925bba1497e68a4ba5e85a7366',
    path: 'apps/desktop/src/main/settings/settings-manager.ts',
    blobOid: 'c55340fe7cb517efd852ea3e60379ebd329e3f01',
  },
  {
    id: 'pi-namespace-consumer',
    commit: '05c1b51c1bcae0925bba1497e68a4ba5e85a7366',
    path: 'apps/desktop/src/main/index.ts',
    blobOid: '691753e25bb2c6ef5a5d9fcb8a70702c5ac7ec08',
  },
] as const;
const epochs = [
  {
    id: 'legacy-pi-dialog',
    commit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    prefix: 'ai',
    secretName: 'settings/ai_apiKey',
    secretLocations: ['legacy-data-secrets', 'pi-secrets'],
  },
  {
    id: 'pi-namespace',
    commit: PI_HISTORY_PROOFS[3].commit,
    writer: 'pi-namespace',
    prefix: 'pi',
    secretName: 'settings/pi_apiKey',
    secretLocations: ['pi-secrets'],
  },
] as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const attestationSchema = z
  .object({
    version: z.literal(1),
    verification: z.literal('reviewed-export'),
    reviewId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    buildCommit: z.string().regex(/^[a-f0-9]{40}$/),
    writer: z.enum(['pi-dialog', 'pi-namespace', 'unknown']),
    location: z.enum([
      'main-settings',
      'pi-database-settings',
      'legacy-data-secrets',
      'pi-secrets',
    ]),
    scopeDigest: digest,
    archiveDigest: digest,
  })
  .strict();
export type PiProvenanceAttestation = z.infer<typeof attestationSchema>;
/** “已复核导出”须由可信维护层验证；此函数不验签，不对外暴露为授权接口。 */
export function resolvePiProvenance(
  raw: unknown,
  observed: { scopeDigest: string; archiveDigest: string },
) {
  const checked = attestationSchema.safeParse(raw);
  if (!checked.success) return { ok: false as const, code: 'unverified-provenance' };
  const origin = checked.data;
  if (
    origin.scopeDigest !== observed.scopeDigest ||
    origin.archiveDigest !== observed.archiveDigest
  )
    return { ok: false as const, code: 'provenance-snapshot-mismatch' };
  const epoch = epochs.find((item) => item.commit === origin.buildCommit);
  if (!epoch) return { ok: false as const, code: 'unsupported-build' };
  if (epoch.writer !== origin.writer) return { ok: false as const, code: 'unverified-pi-writer' };
  return { ok: true as const, epoch, origin };
}

/** 主库与Pi库分别绑定指纹；两处普通配置证据不可互换。 */
export function buildPiOwnershipEvidence(
  inspection: Extract<InspectionResult, { ok: true }>,
  raw: unknown,
) {
  const slot =
    inspection.snapshots.piTarget.state.state === 'readable'
      ? 'piTarget'
      : inspection.snapshots.piLegacy.state.state === 'readable'
        ? 'piLegacy'
        : 'legacyData';
  const parsed = attestationSchema.safeParse(raw);
  const database =
    parsed.success && parsed.data.location === 'pi-database-settings' ? slot : undefined;
  const snapshot = database ? inspection.snapshots[database] : undefined;
  const archiveDigest =
    snapshot?.state.state === 'readable' ? snapshot.state.fingerprint : inspection.mainFingerprint;
  const provenance = resolvePiProvenance(raw, {
    scopeDigest: upgradeScope(inspection.paths),
    archiveDigest,
  });
  if (!provenance.ok)
    return { ok: false as const, code: provenance.code, evidence: [] as OwnershipEvidence[] };
  if (provenance.origin.location !== 'main-settings' && !database)
    return {
      ok: false as const,
      code: 'source-location-not-supported',
      evidence: [] as OwnershipEvidence[],
    };
  const allowed = new Set(
    ['model', 'providerId', 'baseUrl'].map((name) => `settings:${provenance.epoch.prefix}.${name}`),
  );
  const evidence: OwnershipEvidence[] = [];
  const deferred: { entryId: string; reason: 'secret-or-retired-key' | 'unlisted-key' }[] = [];
  const rows = snapshot
    ? snapshot.settings.map((row) => ({ key: row.key, value: row.rawJson }))
    : inspection.mainRows;
  for (const row of rows) {
    if (!allowed.has(row.key)) {
      deferred.push({
        entryId: upgradeHash(row.key),
        reason:
          /(?:apiKey|providerProfiles)$/.test(row.key) || row.key.startsWith('settings:summary.')
            ? 'secret-or-retired-key'
            : 'unlisted-key',
      });
      continue;
    }
    const valueDigest = upgradeHash(row.value);
    evidence.push({
      key: row.key,
      valueDigest,
      ...(database ? { database } : {}),
      evidenceId:
        'pv1-' +
        upgradeHash(
          JSON.stringify([
            provenance.epoch.id,
            provenance.origin.reviewId,
            provenance.origin.scopeDigest,
            provenance.origin.archiveDigest,
            ...(database ? [database] : []),
            row.key,
            valueDigest,
          ]),
        ),
    });
  }
  return { ok: true as const, catalogId: provenance.epoch.id, evidence, deferred };
}
