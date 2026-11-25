/** 二丫原型合同；独立于Pi配置与旧AI RPC，尚未注册公共IPC。 */
import { z } from 'zod';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const resourceRefSchema = z
  .object({
    resourceType: z.enum(['tab', 'bookmark-folder', 'notebook', 'note', 'task-list', 'task-item']),
    resourceId: id,
    scope: z.enum(['workspace', 'profile']),
    resourceRevision: id,
  })
  .strict();
export type EryaResourceRef = z.infer<typeof resourceRefSchema>;
export const taskStateSchema = z.enum([
  'draft',
  'planning',
  'awaiting_approval',
  'running',
  'verifying',
  'paused',
  'completed',
  'cancelled',
  'failed',
]);
export const stepStateSchema = z.enum([
  'prepared',
  'running',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
  'outcome_unknown',
]);
export const toolIdSchema = z.enum([
  'page.read',
  'bookmark.create',
  'note.create',
  'note.read',
  'note.update',
  'task.create',
  'task.read',
  'task.update',
  'task.complete',
]);
export const isEryaWriteTool = (id: string) =>
  !['page.read', 'note.read', 'task.read'].includes(id);
export type EryaToolId = z.infer<typeof toolIdSchema>;
export const pageReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'tab' && ref.scope === 'workspace',
    ),
  })
  .strict();
const bookmarkUrl = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  });
export const bookmarkCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'bookmark-folder' && ref.scope === 'profile',
    ),
    title: z.string().trim().min(1).max(512),
    url: bookmarkUrl,
  })
  .strict();
export const noteCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook' && ref.scope === 'profile',
    ),
    title: z.string().trim().min(1).max(512),
    content: z.string().max(16000),
  })
  .strict();
export const taskItemCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'task-list' && ref.scope === 'profile',
    ),
    text: z.string().trim().min(1).max(16000),
  })
  .strict();
export const taskItemReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'task-item' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
const taskItemExisting = taskItemReadArgsSchema.extend({
  expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const taskItemUpdateArgsSchema = taskItemExisting
  .extend({ text: z.string().trim().min(1).max(16000) })
  .strict();
export const taskItemCompleteArgsSchema = taskItemExisting.extend({ done: z.boolean() }).strict();
export const selectedTaskContextSchema = taskItemReadArgsSchema
  .extend({
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    text: z.string().max(16000),
    done: z.boolean(),
  })
  .strict();
export const noteReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'note' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
export const noteUpdateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'note' && ref.scope === 'profile',
    ),
    notebookId: id,
    expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().trim().min(1).max(512),
    content: z.string().max(16000),
  })
  .strict();
export const selectedNoteContextSchema = noteReadArgsSchema
  .extend({
    title: z.string().max(512),
    content: z.string().max(16000),
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const proposalSchema = z.discriminatedUnion('toolId', [
  z
    .object({
      toolId: z.literal('task.read'),
      toolVersion: z.literal(1),
      arguments: taskItemReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.update'),
      toolVersion: z.literal(1),
      arguments: taskItemUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.complete'),
      toolVersion: z.literal(1),
      arguments: taskItemCompleteArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.create'),
      toolVersion: z.literal(1),
      arguments: taskItemCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.read'),
      toolVersion: z.literal(1),
      arguments: noteReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.update'),
      toolVersion: z.literal(1),
      arguments: noteUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.create'),
      toolVersion: z.literal(1),
      arguments: noteCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('page.read'),
      toolVersion: z.literal(1),
      arguments: pageReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('bookmark.create'),
      toolVersion: z.literal(1),
      arguments: bookmarkCreateArgsSchema,
    })
    .strict(),
]);
export const validNoteSequence = (steps: { toolId: string }[]) => {
  const notes = steps.filter((step) =>
    ['note.create', 'note.update', 'task.create', 'task.update', 'task.complete'].includes(
      step.toolId,
    ),
  );
  return (
    notes.length === 0 ||
    (notes.length === 1 &&
      ['note.create', 'note.update', 'task.create', 'task.update', 'task.complete'].includes(
        steps.at(-1)!.toolId,
      ))
  );
};
export const modelPlanSchema = z
  .object({
    schemaVersion: z.literal(1),
    steps: z.array(proposalSchema).min(1).max(8).refine(validNoteSequence),
  })
  .strict();
export type EryaProposal = z.infer<typeof proposalSchema>;
export const grantCreateSchema = z
  .object({
    level: z.enum(['L1', 'L2']),
    tools: z.array(toolIdSchema).min(1).max(4),
    resources: z.array(resourceRefSchema).min(1).max(16),
    maxToolCalls: z.number().int().min(1).max(32),
    expiresAt: z.number().int().nonnegative(),
    idempotencyKey: id,
  })
  .strict();
export const taskCreateSchema = z
  .object({
    modelRevision: z.string().uuid().optional(),
    goal: z.string().trim().min(1).max(4096),
    contextRefs: z.array(resourceRefSchema).min(1).max(16),
    grantIds: z.array(id).min(1).max(8),
    budget: z
      .object({
        maxToolCalls: z.number().int().min(1).max(16),
        maxModelCalls: z.number().int().min(1).max(4),
      })
      .strict(),
    idempotencyKey: id,
  })
  .strict();
export function eryaRequestSchema<T extends z.ZodTypeAny>(payload: T) {
  return z
    .object({ schemaVersion: z.literal(1), requestId: id, workspaceId: id, payload })
    .strict();
}
export const approvalDecisionSchema = z
  .object({
    approvalId: id,
    decision: z.enum(['approve', 'reject']),
    expectedRevision: z.number().int().positive(),
    idempotencyKey: id,
  })
  .strict();
export const eryaErrorCodeSchema = z.enum([
  'VALIDATION',
  'PERMISSION_DENIED',
  'REVISION_CONFLICT',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'IDEMPOTENCY_CONFLICT',
  'BUDGET_EXCEEDED',
  'MODEL_CAPABILITY_UNSUPPORTED',
  'OUTCOME_UNKNOWN',
  'CANCELLED',
  'STATE',
  'TOOL_FAILED',
]);
export type EryaErrorCode = z.infer<typeof eryaErrorCodeSchema>;
export const eryaEventSchema = z
  .object({
    schemaVersion: z.literal(1),
    taskId: id,
    sequence: z.number().int().positive(),
    timestamp: z.number().int().nonnegative(),
    type: z.enum([
      'task.state_changed',
      'approval.required',
      'step.started',
      'step.verified',
      'step.outcome_unknown',
    ]),
    state: taskStateSchema,
    stepId: id.optional(),
    code: eryaErrorCodeSchema.optional(),
  })
  .strict();
export type EryaEvent = z.infer<typeof eryaEventSchema>;
