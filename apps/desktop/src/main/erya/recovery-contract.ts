import { z } from 'zod';
import { eryaPrincipalSchema, sessionRecordSchema } from './state-contract';
export const recoveryActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('recovery.list'), owner: eryaPrincipalSchema }).strict(),
  z
    .object({
      action: z.literal('recovery.claim'),
      owner: eryaPrincipalSchema,
      sessionId: z.string().uuid(),
      expectedRevision: z.number().int().positive(),
    })
    .strict(),
]);
export type RecoveryAction = z.infer<typeof recoveryActionSchema>;
export const recoveryResultSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            sessionId: z.string().uuid(),
            revision: z.number().int().positive(),
            pendingCount: z.number().int().min(1).max(100),
          })
          .strict(),
      )
      .max(100),
    claimed: sessionRecordSchema.nullable(),
  })
  .strict();
export type RecoveryResult = z.infer<typeof recoveryResultSchema>;
