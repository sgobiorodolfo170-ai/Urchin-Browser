import { z } from 'zod';
export const memorySelectionSchema = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    ids: z
      .array(z.string().uuid())
      .max(8)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
export const memoryTextSchema = z.string().trim().min(1).max(2000);
export const memorySnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    items: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            content: memoryTextSchema,
            confirmedAt: z.number().int().nonnegative(),
            source: z.literal('user-confirmed'),
            expiresAt: z
              .number()
              .int()
              .nonnegative()
              .max(Number.MAX_SAFE_INTEGER)
              .nullable()
              .optional(),
            supersedesId: z.string().uuid().optional(),
            expired: z.boolean().optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export type EryaMemorySnapshot = z.infer<typeof memorySnapshotSchema>;
export const memoryBackupSchema = z
  .object({
    version: z.literal(1),
    profileId: z.string().uuid(),
    workspaceId: z.string().min(1).max(80),
    generation: z.string().uuid(),
    createdAt: z.number().int().nonnegative(),
    snapshot: memorySnapshotSchema,
  })
  .strict();
