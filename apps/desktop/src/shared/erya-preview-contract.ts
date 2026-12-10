import { eryaAttachmentsSchema } from './erya-attachments';
import { dialogueKindSchema, dialogueInputSchema, dialogueRequestSchema } from './erya-dialogue';
/** 二丫产品的单通道UI合同；模型配置限可信助手，不开放任意工具、SQL或调用者身份。 */
import { z } from 'zod';
import { calendarEventSchema, calendarEventInputSchema } from '@urchin/ipc-contract';
import {
  taskStateSchema,
  stickyGeometrySchema,
  canvasSelectionRefsSchema,
  selectedStickyListContextSchema,
  stickyLayoutArgsSchema,
  calendarRangeSchema,
  mailSourceRefSchema,
  mailDraftInputSchema,
  toolIdSchema,
  webApprovalSummarySchema,
  webHandoffSchema,
} from './erya-contract';
import { workflowInputSchema, workflowSchema } from './erya-workflow';
import { modelSettingsSchema } from './erya-model-settings';
import { eryaChatMessageSchema, eryaConversationSummarySchema } from './erya-chat';
import {
  eryaPolicyConfigSchema,
  eryaPolicySnapshotSchema,
  eryaPolicyCatalogSchema,
} from './erya-policy';
import {
  eryaProviderConfigSchema,
  eryaProviderSnapshotSchema,
  eryaCredentialChangesSchema,
} from './erya-providers';
import {
  memorySnapshotSchema,
  memoryTextSchema,
  memorySelectionSchema,
  memoryBackupSchema,
} from './erya-memory';
const id = z.string().min(1).max(80),
  rev = z.number().int().positive();
const scope = { workspaceId: id };
const task = { ...scope, taskId: id, expectedRevision: rev };
export const eryaPreviewRequestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('dialogue.prepare'),
      localOnly: z.boolean().optional(),
      ...scope,
      kind: dialogueKindSchema,
      goal: z.string().trim().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal('dialogue.submit'),
      ...scope,
      requestId: z.string().uuid(),
      input: dialogueInputSchema,
    })
    .strict(),
  z
    .object({ action: z.literal('dialogue.cancel'), ...scope, requestId: z.string().uuid() })
    .strict(),
  z
    .object({
      action: z.literal('mail.refreshSources'),
      ...scope,
      accountId: id,
      folder: z
        .string()
        .trim()
        .min(1)
        .max(255)
        .regex(/^[^\r\n\0]+$/),
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('source.open'),
      ...scope,
      sourceId: z.string().regex(/^[a-f0-9]{64}$/),
      confirmed: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal('source.close'), ...scope }).strict(),
  z
    .object({
      action: z.literal('workflow.start'),
      policyRevision: z.string().uuid().optional(),
      ...scope,
      input: workflowInputSchema,
      consent: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('workflow.next'),
      policyRevision: z.string().uuid().optional(),
      ...scope,
      workflowId: z.string().uuid(),
      expectedRevision: rev,
    })
    .strict(),
  z
    .object({
      action: z.literal('workflow.retry'),
      policyRevision: z.string().uuid().optional(),
      ...scope,
      workflowId: z.string().uuid(),
      expectedRevision: rev,
    })
    .strict(),
  z
    .object({
      action: z.literal('workflow.cancel'),
      ...scope,
      workflowId: z.string().uuid(),
      expectedRevision: rev,
    })
    .strict(),
  z.object({ action: z.literal('memory.export'), ...scope }).strict(),
  z
    .object({
      action: z.literal('memory.restore'),
      ...scope,
      expectedRevision: z.number().int().nonnegative(),
      backup: memoryBackupSchema,
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({ action: z.literal('memory.startFresh'), ...scope, confirmed: z.literal(true) })
    .strict(),
  z
    .object({
      action: z.literal('memory.correct'),
      ...scope,
      expectedRevision: z.number().int().nonnegative(),
      memoryId: z.string().uuid(),
      content: memoryTextSchema,
      expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('memory.select'),
      ...scope,
      selection: memorySelectionSchema,
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('memory.save'),
      ...scope,
      expectedRevision: z.number().int().nonnegative(),
      content: memoryTextSchema,
      expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('memory.delete'),
      ...scope,
      expectedRevision: z.number().int().nonnegative(),
      memoryId: z.string().uuid(),
      confirmed: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal('context') }).strict(),
  z
    .object({
      action: z.literal('policy.set'),
      ...scope,
      expectedRevision: z.string().uuid(),
      config: eryaPolicyConfigSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('model.select'),
      ...scope,
      expectedRevision: z.string().uuid().nullable(),
      providerId: z.string().uuid(),
      modelId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('bubble.resize'),
      ...scope,
      width: z.number().min(80).max(640),
      height: z.number().min(40).max(1200),
    })
    .strict(),
  z
    .object({
      action: z.literal('chat.send'),
      attachments: eryaAttachmentsSchema.optional(),
      chatSessionId: z.string().uuid().optional(),
      localOnly: z.boolean().optional(),
      policyRevision: z.string().uuid().optional(),
      ...scope,
      modelRevision: z.string().uuid().optional(),
      prompt: z.string().trim().min(1).max(4096),
      idempotencyKey: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      /** 右键「问二丫」：仅主进程内部入口可发起，渲染层直接调用一律拒绝。 */
      action: z.literal('chat.ask'),
      ...scope,
      prompt: z.string().trim().min(1).max(4096),
      idempotencyKey: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('chat.session.create'),
      ...scope,
    })
    .strict(),
  z
    .object({
      action: z.literal('chat.session.select'),
      ...scope,
      chatSessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('chat.session.delete'),
      ...scope,
      chatSessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('chat.session.pin'),
      ...scope,
      chatSessionId: z.string().uuid(),
      pinned: z.boolean(),
    })
    .strict(),
  z
    .object({
      /** 删除一轮会话（提示词 + 对应回复同属一条持久化消息）。 */
      action: z.literal('chat.message.delete'),
      ...scope,
      chatSessionId: z.string().uuid().optional(),
      messageId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('providers.save'),
      ...scope,
      expectedRevision: z.string().uuid().nullable(),
      config: eryaProviderConfigSchema,
      credentials: eryaCredentialChangesSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('model.save'),
      ...scope,
      expectedRevision: z.string().uuid().nullable(),
      settings: modelSettingsSchema,
      credential: z
        .string()
        .min(1)
        .max(8192)
        .regex(/^[\x21-\x7e]+$/),
    })
    .strict(),
  z
    .object({
      action: z.literal('outbound.decide'),
      ...scope,
      ticketId: z.string().uuid(),
      payloadHash: z.string().length(64),
      approve: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('show'), ...scope }).strict(),
  z.object({ action: z.literal('hide'), ...scope, role: z.literal('assistant') }).strict(),
  z
    .object({
      action: z.literal('send'),
      policyRevision: z.string().uuid().optional(),
      targetKind: z
        .enum([
          'mail-account',
          'mail-message',
          'mail-draft',
          'calendar',
          'notebook-create',
          'notebook-rename',
          'notebook',
          'note',
          'tasks',
          'task-item',
          'canvas',
          'sticky',
          'canvas-summary',
          'canvas-layout',
        ])
        .optional(),
      mailSource: mailSourceRefSchema.optional(),
      workflowId: z.string().uuid().optional(),
      mailConsent: z.literal(true).optional(),
      calendarConsent: z.literal(true).optional(),
      calendarRange: calendarRangeSchema.optional(),
      stickySelection: canvasSelectionRefsSchema.optional(),
      stickyConsent: z.literal(true).optional(),
      taskConsent: z.literal(true).optional(),
      notebookId: id.optional(),
      noteSnapshotRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      noteConsent: z.literal(true).optional(),
      ...scope,
      goal: z.string().trim().min(1).max(4096),
      folderId: id,
      pageRevision: id,
      folderRevision: id,
      idempotencyKey: z.string().uuid(),
      consent: z.literal(true),
      modelRevision: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('approve'),
      ...task,
      approvalId: id,
      approvalRevision: rev,
      idempotencyKey: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('reject'),
      ...task,
      approvalId: id,
      approvalRevision: rev,
      idempotencyKey: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal('cancel'), ...task }).strict(),
  z.object({ action: z.literal('reconcile'), ...task }).strict(),
  z
    .object({
      action: z.literal('resume'),
      ...task,
      consent: z.literal(true),
      policyRevision: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('handoff.recheck'),
      ...task,
      handoffRef: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('handoff.resume'),
      ...task,
      handoffRef: z.string().uuid(),
      ticketId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('claim'),
      ...scope,
      sessionId: z.string().uuid(),
      expectedRevision: rev,
    })
    .strict(),
]);
export type EryaPreviewRequest = z.infer<typeof eryaPreviewRequestSchema>;
export const eryaToolCapabilitySchema = z
  .object({
    toolId: toolIdSchema,
    toolVersion: z.literal(1),
    capabilityStatus: z.literal('preview'),
    available: z.boolean(),
    unavailableReason: z.literal('not-verified').nullable(),
    actionIds: z.array(z.string().min(1).max(120)).min(1).max(8),
    permissionPolicy: z.enum(['R', 'N', 'W', 'H']),
    schemaVersion: z.literal(1),
    supportedPlatforms: z.array(z.string().min(1).max(32)).min(1).max(8),
    receiptLookup: z.boolean(),
    cancelMode: z.enum(['cooperative', 'best-effort', 'none']),
    adapterVersion: z.literal(1),
    schemas: z
      .object({
        input: z.string().min(1).max(120),
        output: z.string().min(1).max(120),
        resourceResolver: z.string().min(1).max(120),
        receiptQuery: z.string().min(1).max(120).nullable(),
      })
      .strict(),
    schemaReady: z.boolean(),
    verificationStatus: z.enum(['pending', 'schema-verified', 'verified']),
    riskReview: z.enum(['none', 'routine', 'reviewer']),
  })
  .strict();
export type EryaToolCapability = z.infer<typeof eryaToolCapabilitySchema>;

export const eryaPreviewDataSchema = z
  .object({
    workspaceId: id,
    workflows: z.array(workflowSchema).max(20).optional(),
    sourceView: z
      .object({
        sourceId: z.string(),
        valid: z.boolean(),
        subject: z.string().max(512).optional(),
        from: z.string().max(512).optional(),
        text: z.string().max(16000).optional(),
        verifiedAt: z.number().optional(),
      })
      .strict()
      .optional(),
    memory: memorySnapshotSchema.optional(),
    memoryGuardBlocked: z.boolean().optional(),
    memoryBackup: memoryBackupSchema.optional(),
    memorySelection: memorySelectionSchema.optional(),
    mode: z.literal('local-bookmark-preview'),
    reportedTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    providers: eryaProviderSnapshotSchema.optional(),
    inputRequest: dialogueRequestSchema.optional(),
    policy: eryaPolicySnapshotSchema.optional(),
    policyCatalog: eryaPolicyCatalogSchema.optional(),
    chats: z.array(eryaChatMessageSchema).max(256).optional(),
    chatSessions: z.array(eryaConversationSummarySchema).max(100).optional(),
    activeChatSessionId: z.string().uuid().optional(),
    bubbleSizeLimit: z.object({ width: z.number(), height: z.number() }).strict().optional(),
    capabilities: z.array(eryaToolCapabilitySchema).max(64).optional(),
    latestInteraction: z.enum(['chat', 'task']).optional(),
    chatBusy: z.boolean().optional(),
    model: z
      .object({ revision: z.string().uuid(), settings: modelSettingsSchema })
      .strict()
      .nullable()
      .optional(),
    outbound: z
      .object({
        ticketId: z.string().uuid(),
        revision: z.string().uuid(),
        bytes: z
          .number()
          .int()
          .positive()
          .max(30 * 1024 * 1024),
        endpoint: z.string().max(2048),
        model: z.string().max(128),
        purpose: z.enum(['chat', 'ask']).optional(),
        payloadHash: z.string().length(64),
        body: z.string().max(30 * 1024 * 1024),
        expiresAt: z.number(),
      })
      .strict()
      .nullable()
      .optional(),
    theme: z.enum(['light', 'dark']),
    page: z
      .object({ title: z.string().max(512), url: z.string().max(4096), revision: id })
      .strict()
      .nullable(),
    folders: z.array(z.object({ id, title: z.string().max(512), revision: id }).strict()).max(100),
    mailTargets: z
      .object({
        accounts: z
          .array(z.object({ id, title: z.string().max(512), revision: id }).strict())
          .max(100),
        messages: z
          .array(
            z
              .object({ id, title: z.string().max(512), revision: id, cachedAt: z.number() })
              .strict(),
          )
          .max(100),
        drafts: z
          .array(z.object({ id, title: z.string().max(512), revision: id }).strict())
          .max(100),
      })
      .strict()
      .optional(),
    calendars: z
      .array(z.object({ id, title: z.string().max(512), revision: id }).strict())
      .max(100)
      .optional(),
    notebookCollectionRevision: id.optional(),
    notebooks: z
      .array(z.object({ id, title: z.string().max(512), revision: id }).strict())
      .max(100)
      .optional(),
    notes: z
      .array(
        z
          .object({
            id,
            notebookId: id,
            notebookTitle: z.string().max(512).optional(),
            title: z.string().max(512),
            revision: id,
            snapshotRevision: id,
          })
          .strict(),
      )
      .max(100)
      .optional(),
    stickies: z
      .array(
        z
          .object({
            id,
            notebookId: id,
            notebookTitle: z.string().max(512),
            label: z.string().max(120),
            media: z.boolean(),
            revision: id,
            snapshotRevision: id,
          })
          .strict(),
      )
      .max(100)
      .optional(),
    taskItems: z
      .array(
        z
          .object({
            id,
            notebookId: id,
            notebookTitle: z.string().max(512),
            label: z.string().max(120),
            done: z.boolean(),
            revision: id,
            snapshotRevision: id,
          })
          .strict(),
      )
      .max(100)
      .optional(),
    tasks: z
      .array(
        z
          .object({
            id,
            goal: z.string().max(4096),
            state: taskStateSchema,
            revision: rev,
            unknown: z.boolean(),
            reasonCode: z.literal('handoff_required').optional(),
            handoff: webHandoffSchema.optional(),
            handoffResumeTicket: z
              .object({ ticketId: z.string().uuid(), expiresAt: z.number().int().nonnegative() })
              .strict()
              .optional(),
            bookmarkCreated: z.boolean().optional(),
            noteCreated: z.boolean().optional(),
            noteUpdated: z.boolean().optional(),
            readResult: z
              .object({ valid: z.boolean(), content: z.string().max(16000).optional() })
              .strict()
              .optional(),
            mailSourceId: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
            collaborationResult: z
              .object({
                type: z.enum(['notebook', 'calendar', 'mail-draft', 'mail-send']),
                resourceId: id,
                status: z.enum(['verified', 'smtp-accepted']),
              })
              .strict()
              .optional(),
            layoutResult: z
              .object({ stickyIds: z.array(id).min(2).max(4) })
              .strict()
              .optional(),
            stickyResult: z
              .object({
                stickyId: id,
                action: z.enum(['sticky.create', 'sticky.update', 'sticky.move']),
              })
              .strict()
              .optional(),
            taskItemChanged: z
              .object({
                taskId: id,
                action: z.enum(['task.update', 'task.complete']),
                done: z.boolean().optional(),
              })
              .strict()
              .optional(),
            taskItemResult: z
              .object({ taskId: id, text: z.string().max(16000), notebook: z.string().max(512) })
              .strict()
              .optional(),
            noteResult: z
              .object({ noteId: id, title: z.string().max(512), notebook: z.string().max(512) })
              .strict()
              .optional(),
            approval: z
              .object({
                id,
                revision: rev,
                title: z.string().max(512),
                url: z.string().max(4096),
                folder: z.string().max(512),
                kind: z
                  .enum([
                    'note',
                    'note-update',
                    'task',
                    'task-update',
                    'task-complete',
                    'sticky-create',
                    'sticky-update',
                    'sticky-move',
                    'sticky-summary',
                    'mail-draft',
                    'mail-send',
                    'calendar',
                    'canvas-layout',
                    'notebook-create',
                    'notebook-rename',
                    'web',
                  ])
                  .optional(),
                webDetails: webApprovalSummarySchema.optional(),
                contextDigestShort: z
                  .string()
                  .regex(/^[a-f0-9]{8}$/)
                  .optional(),
                mailDetails: z
                  .object({
                    sender: z.string().max(512),
                    after: mailDraftInputSchema,
                    before: mailDraftInputSchema.nullable().optional(),
                    sourceId: z
                      .string()
                      .regex(/^[a-f0-9]{64}$/)
                      .nullable()
                      .optional(),
                  })
                  .strict()
                  .optional(),
                calendarDetails: z
                  .object({
                    before: calendarEventSchema.nullable(),
                    event: calendarEventInputSchema.optional(),
                    scope: z.enum(['single', 'future', 'series']).optional(),
                    conflicts: z.array(calendarEventSchema).max(100),
                  })
                  .strict()
                  .optional(),
                beforeDone: z.boolean().optional(),
                beforeGeometry: stickyGeometrySchema.optional(),
                sources: selectedStickyListContextSchema.optional(),
                placements: stickyLayoutArgsSchema.shape.items.optional(),
                afterGeometry: stickyGeometrySchema.optional(),
                afterDone: z.boolean().optional(),
                content: z.string().max(65536).optional(),
                beforeTitle: z.string().max(512).optional(),
                beforeContent: z.string().max(16000).optional(),
                valid: z.boolean().optional(),
              })
              .strict()
              .refine(
                (a) =>
                  !a.valid ||
                  !['mail-draft', 'mail-send'].includes(a.kind ?? '') ||
                  a.mailDetails !== undefined,
              )
              .refine((a) => !a.valid || a.kind !== 'calendar' || a.calendarDetails !== undefined)
              .refine((a) => a.kind !== 'web' || a.webDetails !== undefined)
              .refine(
                (approval) =>
                  approval.kind !== 'canvas-layout' ||
                  (approval.valid !== undefined &&
                    approval.placements !== undefined &&
                    (!approval.valid ||
                      (approval.sources !== undefined &&
                        JSON.stringify(approval.sources.map((source) => source.resource)) ===
                          JSON.stringify(approval.placements.map((item) => item.resource))))),
              )
              .refine(
                (approval) =>
                  !approval.kind?.startsWith('sticky-') ||
                  (approval.afterGeometry !== undefined &&
                    approval.valid !== undefined &&
                    (approval.kind === 'sticky-create' ||
                      approval.kind === 'sticky-summary' ||
                      (approval.beforeContent !== undefined &&
                        approval.beforeGeometry !== undefined))),
              )
              .refine(
                (approval) =>
                  approval.kind !== 'sticky-summary' ||
                  !approval.valid ||
                  approval.sources !== undefined,
              )
              .refine(
                (approval) =>
                  !['task-update', 'task-complete'].includes(approval.kind ?? '') ||
                  (approval.beforeDone !== undefined && approval.afterDone !== undefined),
              )
              .refine(
                (approval) =>
                  !approval.kind ||
                  (approval.content !== undefined &&
                    (!['note-update', 'task-update', 'task-complete'].includes(approval.kind) ||
                      (approval.beforeTitle !== undefined &&
                        approval.beforeContent !== undefined &&
                        approval.valid !== undefined))),
              )
              .nullable(),
          })
          .strict(),
      )
      .max(100),
    recoverable: z
      .array(
        z
          .object({
            sessionId: z.string().uuid(),
            revision: rev,
            pendingCount: z.number().int().positive().max(100),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type EryaPreviewData = z.infer<typeof eryaPreviewDataSchema>;
export const eryaPreviewResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: eryaPreviewDataSchema }).strict(),
  z
    .object({
      ok: z.literal(false),
      code: z.enum([
        'VALIDATION',
        'PERMISSION_DENIED',
        'STATE',
        'REVISION_CONFLICT',
        'IDEMPOTENCY_CONFLICT',
        'APPROVAL_EXPIRED',
        'APPROVAL_REQUIRED',
        'BUDGET_EXCEEDED',
        'OUTCOME_UNKNOWN',
        'TOOL_FAILED',
        'CANCELLED',
        'UNSUPPORTED_GOAL',
        'NO_PAGE',
        'NO_FOLDER',
        'SOURCE_LIMIT',
        'CREDENTIAL_STORAGE_UNAVAILABLE',
        'MODEL_NOT_CONFIGURED',
        'OUTBOUND_DENIED',
        'PROVIDER_CONFIRMATION_REQUIRED',
      ]),
    })
    .strict(),
]);
