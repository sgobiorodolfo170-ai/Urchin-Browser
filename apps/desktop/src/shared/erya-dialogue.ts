import { z } from 'zod';
import { calendarRangeSchema } from './erya-contract';
export const dialogueKindSchema = z.enum([
  'bookmark',
  'calendar-read',
  'calendar-write',
  'canvas-layout',
  'canvas-summary',
  'mail-workflow',
]);
export const dialogueInputSchema = z
  .object({
    targetId: z.string().min(1).max(80).optional(),
    notebookId: z.string().min(1).max(80).optional(),
    calendarId: z.string().min(1).max(80).optional(),
    sourceId: z.string().min(1).max(80).optional(),
    sourceIds: z.array(z.string().min(1).max(80)).min(2).max(4).optional(),
    calendarRange: calendarRangeSchema.optional(),
  })
  .strict();
export const dialogueRequestSchema = z
  .object({
    id: z.string().uuid(),
    kind: dialogueKindSchema,
    goal: z.string().min(1).max(4096),
    policyRevision: z.string().uuid(),
    targetId: z.string().max(80).optional(),
  })
  .strict();
export type EryaDialogueRequest = z.infer<typeof dialogueRequestSchema>;
export type EryaDialogueInput = z.infer<typeof dialogueInputSchema>;
