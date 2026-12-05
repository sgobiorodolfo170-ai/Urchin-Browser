/** 二丫原型合同；独立于Pi配置与旧AI RPC，尚未注册公共IPC。 */
import { z } from 'zod';
import { calendarToolContracts } from '@urchin/ipc-contract';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const resourceRefSchema = z
  .object({
    resourceType: z.enum([
      'mail-account',
      'mail-message',
      'mail-draft',
      'calendar',
      'tab',
      'bookmark-folder',
      'notebook',
      'note',
      'task-list',
      'task-item',
      'canvas',
      'sticky',
      'notebook-collection',
      'notebook-name',
    ]),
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
  'notebook.create',
  'notebook.rename',
  'calendar_list_calendars',
  'calendar_list_events',
  'calendar_get_event',
  'calendar_check_conflicts',
  'calendar_find_free_slots',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'mail.read',
  'mail.draft.get',
  'mail.draft.create',
  'mail.draft.update',
  'mail.send',
  'page.read',
  'bookmark.create',
  'note.create',
  'note.read',
  'note.update',
  'task.create',
  'task.read',
  'task.update',
  'task.complete',
  'sticky.read',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'sticky.layout',
]);
export const isEryaWriteTool = (id: string) =>
  ![
    'mail.read',
    'mail.draft.get',
    'page.read',
    'note.read',
    'task.read',
    'sticky.read',
    'calendar_list_calendars',
    'calendar_list_events',
    'calendar_get_event',
    'calendar_check_conflicts',
    'calendar_find_free_slots',
  ].includes(id);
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
export const mailDraftInputSchema = z
  .object({
    to: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .min(1)
      .max(100),
    cc: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .max(100)
      .default([]),
    bcc: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .max(100)
      .default([]),
    subject: z
      .string()
      .max(512)
      .regex(/^[^\r\n]*$/),
    text: z.string().max(16000),
  })
  .strict();
const mailSourceResource = resourceRefSchema.refine(
  (r) =>
    (r.resourceType === 'mail-account' || r.resourceType === 'mail-message') &&
    r.scope === 'profile',
);
const mailDraftResource = resourceRefSchema.refine(
  (r) => r.resourceType === 'mail-draft' && r.scope === 'profile',
);
const calendarResource = resourceRefSchema.refine(
  (ref) => ref.resourceType === 'calendar' && ref.scope === 'profile',
);
export const notebookCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook-collection' && ref.scope === 'profile',
    ),
    name: z.string().trim().min(1).max(512),
  })
  .strict();
export const notebookRenameArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook-name' && ref.scope === 'profile',
    ),
    name: z.string().trim().min(1).max(512),
  })
  .strict();
export const mailSourceRefSchema = resourceRefSchema.refine(
  (r) => r.resourceType === 'mail-message' && r.scope === 'profile',
);
/** 邮件只读参数：正文消息与草稿上下文都只接受精确资源引用。 */
export const mailReadArgsSchema = z.object({ resource: mailSourceRefSchema }).strict();
export const mailDraftReadArgsSchema = z.object({ resource: mailDraftResource }).strict();
/** 邮件写参数：创建绑定来源消息/账户，更新与发送绑定已有草稿。 */
export const mailDraftCreateArgsSchema = z
  .object({ resource: mailSourceResource, draft: mailDraftInputSchema })
  .strict();
export const mailDraftUpdateArgsSchema = z
  .object({ resource: mailDraftResource, draft: mailDraftInputSchema })
  .strict();
export const mailSendArgsSchema = z.object({ resource: mailDraftResource }).strict();
/** 日历写参数：请求复用日历通道合同，创建不携带模型可自填的幂等键。 */
export const calendarCreateEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_create_event.req.omit({ idempotencyKey: true }),
  })
  .strict();
export const calendarUpdateEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_update_event.req,
  })
  .strict();
export const calendarDeleteEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_delete_event.req,
  })
  .strict();
export const noteCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook' && ref.scope === 'profile',
    ),
    title: z.string().trim().min(1).max(512),
    content: z.string().max(16000),
    mailSource: mailSourceRefSchema.optional(),
  })
  .strict();
export const taskItemCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'task-list' && ref.scope === 'profile',
    ),
    text: z.string().trim().min(1).max(16000),
    mailSource: mailSourceRefSchema.optional(),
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
export const stickyGeometrySchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    color: z.enum(['amber', 'pink', 'sky', 'emerald', 'violet']),
  })
  .strict();
const coordinate = z.number().finite().min(-1000000).max(1000000);
export const stickyReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'sticky' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
const stickyExisting = stickyReadArgsSchema.extend({
  expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const stickyUpdateArgsSchema = stickyExisting
  .extend({ text: z.string().max(16000) })
  .strict();
export const stickyMoveArgsSchema = stickyExisting
  .extend({ x: coordinate, y: coordinate })
  .strict();
export const stickyCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'canvas' && ref.scope === 'profile',
    ),
    text: z.string().max(16000),
    x: coordinate,
    y: coordinate,
    width: z.number().finite().min(120).max(1200),
    height: z.number().finite().min(80).max(1200),
    color: stickyGeometrySchema.shape.color,
  })
  .strict();
export const stickyLayoutArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'canvas' && ref.scope === 'profile',
    ),
    items: z
      .array(
        z
          .object({
            resource: resourceRefSchema.refine(
              (ref) => ref.resourceType === 'sticky' && ref.scope === 'profile',
            ),
            x: coordinate,
            y: coordinate,
          })
          .strict(),
      )
      .min(2)
      .max(4)
      .refine(
        (items) => new Set(items.map((item) => item.resource.resourceId)).size === items.length,
      ),
  })
  .strict();
export const selectedStickyContextSchema = stickyReadArgsSchema
  .extend({
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    text: z.string().max(16000),
    geometry: stickyGeometrySchema,
  })
  .strict();
export const canvasSelectionRefsSchema = z
  .array(
    resourceRefSchema.refine((ref) => ref.resourceType === 'sticky' && ref.scope === 'profile'),
  )
  .min(2)
  .max(4)
  .refine((refs) => new Set(refs.map((ref) => ref.resourceId)).size === refs.length);
export const selectedStickyListContextSchema = z
  .array(selectedStickyContextSchema)
  .min(2)
  .max(4)
  .refine(
    (items) =>
      new Set(items.map((item) => item.resource.resourceId)).size === items.length &&
      items.every(
        (item) =>
          item.notebookId === items[0]!.notebookId &&
          item.snapshotRevision === items[0]!.snapshotRevision,
      ) &&
      items.reduce((sum, item) => sum + item.text.length, 0) <= 16000,
  );
export const proposalSchema = z.discriminatedUnion('toolId', [
  z
    .object({
      toolId: z.literal('mail.read'),
      toolVersion: z.literal(1),
      arguments: mailReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.get'),
      toolVersion: z.literal(1),
      arguments: mailDraftReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.create'),
      toolVersion: z.literal(1),
      arguments: mailDraftCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.update'),
      toolVersion: z.literal(1),
      arguments: mailDraftUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.send'),
      toolVersion: z.literal(1),
      arguments: mailSendArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_list_calendars'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_list_calendars.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_list_events'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_list_events.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_get_event'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_get_event.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_check_conflicts'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_check_conflicts.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_find_free_slots'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_find_free_slots.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_create_event'),
      toolVersion: z.literal(1),
      arguments: calendarCreateEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_update_event'),
      toolVersion: z.literal(1),
      arguments: calendarUpdateEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_delete_event'),
      toolVersion: z.literal(1),
      arguments: calendarDeleteEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('notebook.create'),
      toolVersion: z.literal(1),
      arguments: notebookCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('notebook.rename'),
      toolVersion: z.literal(1),
      arguments: notebookRenameArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.layout'),
      toolVersion: z.literal(1),
      arguments: stickyLayoutArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.read'),
      toolVersion: z.literal(1),
      arguments: stickyReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.create'),
      toolVersion: z.literal(1),
      arguments: stickyCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.update'),
      toolVersion: z.literal(1),
      arguments: stickyUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.move'),
      toolVersion: z.literal(1),
      arguments: stickyMoveArgsSchema,
    })
    .strict(),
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
    [
      'mail.draft.create',
      'mail.draft.update',
      'mail.send',
      'calendar_create_event',
      'calendar_update_event',
      'calendar_delete_event',
      'notebook.create',
      'notebook.rename',
      'note.create',
      'note.update',
      'task.create',
      'task.update',
      'task.complete',
      'sticky.create',
      'sticky.update',
      'sticky.move',
      'sticky.layout',
    ].includes(step.toolId),
  );
  return (
    notes.length === 0 ||
    (notes.length === 1 &&
      [
        'mail.draft.create',
        'mail.draft.update',
        'mail.send',
        'calendar_create_event',
        'calendar_update_event',
        'calendar_delete_event',
        'notebook.create',
        'notebook.rename',
        'note.create',
        'note.update',
        'task.create',
        'task.update',
        'task.complete',
        'sticky.create',
        'sticky.update',
        'sticky.move',
        'sticky.layout',
      ].includes(steps.at(-1)!.toolId))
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
    tools: z.array(toolIdSchema).min(1).max(12),
    resources: z.array(resourceRefSchema).min(1).max(16),
    maxToolCalls: z.number().int().min(1).max(32),
    expiresAt: z.number().int().nonnegative().nullable(),
    idempotencyKey: id,
  })
  .strict();
export const calendarRangeSchema = z
  .object({
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine(
    (r) =>
      Date.parse(r.endAt) > Date.parse(r.startAt) &&
      Date.parse(r.endAt) - Date.parse(r.startAt) <= 366 * 86400000,
  );
export const taskCreateSchema = z
  .object({
    mailSource: mailSourceRefSchema.optional(),
    workflowId: z.string().uuid().optional(),
    workflowArtifacts: z.object({ noteId: id, taskId: id }).strict().optional(),
    calendarRange: calendarRangeSchema.optional(),
    canvasMode: z.enum(['summary', 'layout']).optional(),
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
/** 写工具统一操作回执：适配器原子提交业务写入与回执，核验据此对账。 */
export const eryaOperationReceiptSchema = z
  .object({
    operationId: z.string().uuid(),
    resourceId: z.string().min(1).max(80),
    beforeRevision: z.string().min(1).max(80),
    afterRevision: z.string().min(1).max(80),
  })
  .strict();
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
