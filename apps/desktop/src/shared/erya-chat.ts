import { z } from 'zod';
export const eryaChatMessageSchema = z
  .object({
    id: z.string().uuid(),
    prompt: z.string().max(4096),
    state: z.enum(['awaiting_approval', 'running', 'completed', 'failed', 'cancelled']),
    response: z.string().max(32768).optional(),
    error: z.string().max(200).optional(),
  })
  .strict();
export type EryaChatMessage = z.infer<typeof eryaChatMessageSchema>;
