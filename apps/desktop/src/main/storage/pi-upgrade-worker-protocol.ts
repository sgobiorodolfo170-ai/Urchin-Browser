/** 维护worker只传根、摘要和复核动作，不传正文或解密凭据；无公共IPC注册。 */
import { z } from 'zod';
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
  z.object({ action: z.literal('execute'), roots, ownershipEvidence: evidence }).strict(),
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
    actions: z
      .array(z.enum(['archive-dead-lock', 'archive-partial-snapshot', 'resume-complete-snapshot']))
      .optional(),
  })
  .strict();
export type PiWorkerResult = z.infer<typeof piWorkerResultSchema>;
