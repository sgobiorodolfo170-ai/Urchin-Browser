import { z } from 'zod';
import { mailSourceRefSchema, calendarRangeSchema } from './erya-contract';
export const workflowInputSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    source: mailSourceRefSchema,
    notebookId: z.string().min(1).max(80),
    calendarId: z.string().min(1).max(80),
    calendarRange: calendarRangeSchema,
    goal: z.string().trim().min(1).max(4096),
    modelRevision: z.string().uuid(),
    pageRevision: z.string().min(1).max(80),
  })
  .strict();
export const workflowStageSchema = z
  .object({
    kind: z.enum(['note', 'task', 'calendar']),
    key: z.string().uuid(),
    status: z.enum(['pending', 'active', 'verified', 'failed', 'cancelled']),
    taskId: z.string().optional(),
    artifactId: z.string().optional(),
  })
  .strict();
export const workflowSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    input: workflowInputSchema,
    sessionId: z.string().uuid().optional(),
    index: z.number().int().min(0).max(3),
    status: z.enum(['active', 'completed', 'cancelled']),
    stages: z.array(workflowStageSchema).length(3),
    notice: z.string().max(512),
  })
  .strict();
export type EryaWorkflow = z.infer<typeof workflowSchema>;
