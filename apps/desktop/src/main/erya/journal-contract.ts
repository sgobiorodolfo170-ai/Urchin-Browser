/** worker双向合同：操作元数据与任务快照分离；没有页面正文、凭据或任意SQL入口。 */
import { z } from 'zod';
import { bookmarkReceiptSchema } from '../bookmarks/approved-create';
import { resourceRefSchema } from '../../shared/erya-contract';
import { sessionActionSchema, sessionRecordSchema } from './state-contract';
import { recoveryActionSchema, recoveryResultSchema } from './recovery-contract';
import { conversationActionSchema, conversationRecordSchema } from './conversation-contract';
import { eryaConversationSummarySchema } from '../../shared/erya-chat';
import { journalOwnerSchema, type JournalOwner } from './owner-contract';
export { journalOwnerSchema, type JournalOwner };
export const operationIntentSchema = z
  .object({
    operationId: z.string().uuid(),
    owner: journalOwnerSchema,
    requestHash: z.string().regex(/^[a-f0-9]{64}$/),
    resource: resourceRefSchema.refine(
      (r) =>
        [
          'bookmark-folder',
          'mail-account',
          'mail-message',
          'mail-draft',
          'calendar',
          'notebook',
          'notebook-collection',
          'notebook-name',
          'note',
          'task-list',
          'task-item',
          'canvas',
          'sticky',
        ].includes(r.resourceType) && r.scope === 'profile',
    ),
  })
  .strict();
export type OperationIntent = z.infer<typeof operationIntentSchema>;
export const journalRecordSchema = operationIntentSchema
  .extend({ phase: z.enum(['prepared', 'committed']), receipt: bookmarkReceiptSchema.nullable() })
  .strict()
  .refine((record) =>
    record.phase === 'prepared'
      ? record.receipt === null
      : record.receipt !== null &&
        record.receipt.operationId === record.operationId &&
        record.receipt.beforeRevision === record.resource.resourceRevision &&
        record.receipt.afterRevision !== record.receipt.beforeRevision,
  );
export type JournalRecord = z.infer<typeof journalRecordSchema>;
export const journalActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), intent: operationIntentSchema }).strict(),
  z
    .object({
      action: z.literal('commit'),
      owner: journalOwnerSchema,
      operationId: z.string().uuid(),
      receipt: bookmarkReceiptSchema,
    })
    .strict(),
  z
    .object({ action: z.literal('get'), owner: journalOwnerSchema, operationId: z.string().uuid() })
    .strict(),
  z
    .object({
      action: z.literal('pending'),
      owner: journalOwnerSchema,
      limit: z.number().int().min(1).max(100),
    })
    .strict(),
  z.object({ action: z.literal('close') }).strict(),
]);
export type JournalAction = z.infer<typeof journalActionSchema>;
export const journalRequestSchema = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    payload: z.union([
      journalActionSchema,
      sessionActionSchema,
      recoveryActionSchema,
      conversationActionSchema,
    ]),
  })
  .strict();
export const journalResponseSchema = z.discriminatedUnion('ok', [
  z
    .object({
      version: z.literal(1),
      id: z.string().uuid(),
      ok: z.literal(true),
      records: z.array(journalRecordSchema).max(100),
      session: sessionRecordSchema.nullable().optional(),
      recovery: recoveryResultSchema.optional(),
      conversations: z.array(eryaConversationSummarySchema).max(100).optional(),
      conversation: conversationRecordSchema.nullable().optional(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      id: z.string().uuid(),
      ok: z.literal(false),
      code: z.enum([
        'VALIDATION',
        'PERMISSION_DENIED',
        'IDEMPOTENCY_CONFLICT',
        'BUDGET_EXCEEDED',
        'TOOL_FAILED',
        'REVISION_CONFLICT',
        'STATE',
      ]),
    })
    .strict(),
]);
export type JournalResponse = z.infer<typeof journalResponseSchema>;
export interface OperationJournal {
  request(action: JournalAction): Promise<JournalRecord[]>;
}
