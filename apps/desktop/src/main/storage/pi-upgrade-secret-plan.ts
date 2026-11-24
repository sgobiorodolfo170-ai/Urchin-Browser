/** 凭据仅做元数据决策，不接收明文、不解密、不读写SecretStore。 */
import { z } from 'zod';
import { resolvePiProvenance } from './pi-upgrade-provenance';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const encrypted = z
  .object({
    state: z.literal('encrypted'),
    ciphertextDigest: digest,
    decryption: z.enum(['verified', 'failed', 'unverified']),
  })
  .strict();
const secretSchema = z
  .object({
    version: z.literal(1),
    scopeDigest: digest,
    archiveDigest: digest,
    sourceCandidateCount: z.number().int().min(0).max(100),
    source: z.discriminatedUnion('state', [
      z.object({ state: z.literal('absent') }).strict(),
      encrypted
        .extend({
          name: z.enum(['settings/ai_apiKey', 'settings/pi_apiKey']),
          location: z.enum(['legacy-data-secrets', 'pi-secrets']),
        })
        .strict(),
      z.object({ state: z.enum(['sqlite-plaintext', 'retired-provider-profiles']) }).strict(),
    ]),
    target: z.discriminatedUnion('state', [
      z.object({ state: z.literal('absent') }).strict(),
      encrypted,
    ]),
    encryption: z.enum(['os-protected', 'unavailable', 'unverified']),
  })
  .strict();
export type PiSecretUpgradeInventory = z.infer<typeof secretSchema>;
export interface PiSecretUpgradePlan {
  readonly decision: 'no-op' | 'preserve-existing' | 're-encrypt' | 'quarantine';
  readonly code: string;
  readonly operation?: {
    readonly targetOwner: 'pi';
    readonly sourceName: 'settings/ai_apiKey' | 'settings/pi_apiKey';
    readonly targetName: 'settings/pi_apiKey';
    readonly sourceLocation: 'legacy-data-secrets' | 'pi-secrets';
    readonly expectedCiphertextDigest: string;
    readonly targetMustBeAbsent: true;
    readonly retainSource: true;
    readonly requireOsProtection: true;
    readonly verifyDecryptedRoundTrip: true;
  };
}
/** 元数据必须来自可信维护层；decryption=verified不是允许模型自报的字段。 */
export function planPiSecretUpgrade(raw: unknown, attestation: unknown): PiSecretUpgradePlan {
  const checked = secretSchema.safeParse(raw);
  if (!checked.success) return { decision: 'quarantine', code: 'invalid-secret-inventory' };
  const input = checked.data;
  if ((input.source.state === 'absent') !== (input.sourceCandidateCount === 0))
    return { decision: 'quarantine', code: 'inconsistent-secret-inventory' };
  // 已有可用Pi凭据优先；不以旧值覆盖，也不因此删除未知来源。
  if (input.target.state === 'encrypted')
    return input.target.decryption === 'verified'
      ? { decision: 'preserve-existing', code: 'existing-pi-credential-retained' }
      : { decision: 'quarantine', code: 'target-credential-unverified' };
  if (input.source.state === 'absent') return { decision: 'no-op', code: 'no-legacy-credential' };
  if (input.sourceCandidateCount > 1)
    return { decision: 'quarantine', code: 'ambiguous-secret-sources' };
  if (input.source.state !== 'encrypted')
    return {
      decision: 'quarantine',
      code:
        input.source.state === 'sqlite-plaintext'
          ? 'plaintext-secret-requires-review'
          : 'retired-profile-requires-review',
    };
  const provenance = resolvePiProvenance(attestation, {
    scopeDigest: input.scopeDigest,
    archiveDigest: input.archiveDigest,
  });
  if (!provenance.ok) return { decision: 'quarantine', code: provenance.code };
  if (
    provenance.origin.location !== input.source.location ||
    !(provenance.epoch.secretLocations as readonly string[]).includes(input.source.location) ||
    provenance.epoch.secretName !== input.source.name
  )
    return { decision: 'quarantine', code: 'secret-source-not-proven' };
  if (input.encryption !== 'os-protected')
    return { decision: 'quarantine', code: 'os-protection-required' };
  if (input.source.decryption !== 'verified')
    return { decision: 'quarantine', code: 'source-credential-unverified' };
  if (input.source.location === 'pi-secrets' && input.source.name === 'settings/pi_apiKey')
    return { decision: 'quarantine', code: 'source-target-alias' };
  return {
    decision: 're-encrypt',
    code: 'explicit-secret-executor-required',
    operation: {
      targetOwner: 'pi',
      sourceName: input.source.name,
      targetName: 'settings/pi_apiKey',
      sourceLocation: input.source.location,
      expectedCiphertextDigest: input.source.ciphertextDigest,
      targetMustBeAbsent: true,
      retainSource: true,
      requireOsProtection: true,
      verifyDecryptedRoundTrip: true,
    },
  };
}
