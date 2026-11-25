import { z } from 'zod';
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
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export type EryaMemorySnapshot = z.infer<typeof memorySnapshotSchema>;
