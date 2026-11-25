/** 维护worker只传根、摘要和复核动作，不传正文或解密凭据；无公共IPC注册。 */
import { z } from 'zod';
import { attestationSchema } from './pi-upgrade-provenance';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const roots = z
  .object({ userData: z.string().min(1).max(4096), data: z.string().min(1).max(4096) })
  .strict();
const evidence = z
  .array(
    z
      .object({
        key: z.string().min(1).max(128),
        valueDigest: digest,
        evidenceId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
        database: z.enum(['legacyData', 'piLegacy', 'piTarget']).optional(),
      })
      .strict(),
  )
  .max(1000);
export const piWorkerRequestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('execute'),
      roots,
      ownershipEvidence: evidence,
      expectedInspectionHash: digest.optional(),
    })
    .strict(),
  z.object({ action: z.literal('select-startup'), roots }).strict(),
  z.object({ action: z.literal('activate'), roots }).strict(),
  z
    .object({
      action: z.literal('prepare-maintenance'),
      roots,
      attestations: attestationSchema.array().max(2),
    })
    .strict(),
  z.object({ action: z.literal('maintenance-inventory'), roots }).strict(),
  z.object({ action: z.literal('review-recovery'), roots }).strict(),
  z
    .object({
      action: z.literal('recover'),
      roots,
      expectedReviewHash: digest,
      recoveryAction: z.enum([
        'archive-dead-lock',
        'archive-partial-snapshot',
        'resume-complete-snapshot',
      ]),
    })
    .strict(),
  z.object({ action: z.literal('review-rollback'), roots }).strict(),
  z.object({ action: z.literal('rollback'), roots, expectedReviewHash: digest }).strict(),
]);
export type PiWorkerRequest = z.infer<typeof piWorkerRequestSchema>;
export const piWorkerResultSchema = z
  .object({
    status: z.enum(['completed', 'no-op', 'blocked', 'reviewed']),
    code: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
    reviewHash: digest.optional(),
    startupSlot: z.enum(['legacyData', 'piLegacy', 'piTarget']).optional(),
    maintenance: z
      .object({
        inspectionHash: digest,
        ownershipEvidence: evidence,
        decision: z.enum(['no-op', 'migrate', 'conflict', 'quarantine']),
        activationRequired: z.boolean(),
        reasons: z.array(z.string().regex(/^[a-z-]{1,80}$/)).max(30),
      })
      .strict()
      .optional(),
    inventory: z
      .object({
        scopeDigest: digest,
        mainFingerprint: digest,
        databases: z
          .object({
            legacyData: digest.nullable(),
            piLegacy: digest.nullable(),
            piTarget: digest.nullable(),
          })
          .strict(),
      })
      .strict()
      .optional(),
    actions: z
      .array(z.enum(['archive-dead-lock', 'archive-partial-snapshot', 'resume-complete-snapshot']))
      .optional(),
  })
  .strict();
export type PiWorkerResult = z.infer<typeof piWorkerResultSchema>;
