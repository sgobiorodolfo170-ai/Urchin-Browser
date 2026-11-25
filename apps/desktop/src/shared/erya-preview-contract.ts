/** 本地收藏预览的单通道UI合同；不开放任意工具、SQL、模型配置或调用者身份。 */
import { z } from 'zod';
import { taskStateSchema } from './erya-contract';
const id = z.string().min(1).max(80),
  rev = z.number().int().positive();
const scope = { workspaceId: id };
const task = { ...scope, taskId: id, expectedRevision: rev };
export const eryaPreviewRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('context') }).strict(),
  z.object({ action: z.literal('show'), ...scope }).strict(),
  z.object({ action: z.literal('hide'), ...scope, role: z.enum(['user', 'assistant']) }).strict(),
  z
    .object({
      action: z.literal('send'),
      ...scope,
      goal: z.string().trim().min(1).max(4096),
      folderId: id,
      pageRevision: id,
      folderRevision: id,
      idempotencyKey: z.string().uuid(),
      consent: z.literal(true),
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
  z.object({ action: z.literal('resume'), ...task, consent: z.literal(true) }).strict(),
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
export const eryaPreviewDataSchema = z
  .object({
    workspaceId: id,
    mode: z.literal('local-bookmark-preview'),
    theme: z.enum(['light', 'dark']),
    page: z
      .object({ title: z.string().max(512), url: z.string().max(4096), revision: id })
      .strict()
      .nullable(),
    folders: z.array(z.object({ id, title: z.string().max(512), revision: id }).strict()).max(100),
    tasks: z
      .array(
        z
          .object({
            id,
            goal: z.string().max(4096),
            state: taskStateSchema,
            revision: rev,
            unknown: z.boolean(),
            approval: z
              .object({
                id,
                revision: rev,
                title: z.string().max(512),
                url: z.string().max(4096),
                folder: z.string().max(512),
              })
              .strict()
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
      ]),
    })
    .strict(),
]);
