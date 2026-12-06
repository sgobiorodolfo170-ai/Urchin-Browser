/** worker双向合同：操作元数据与任务快照分离；没有页面正文、凭据或任意SQL入口。 */
import { z } from 'zod';
import { bookmarkReceiptSchema } from '../bookmarks/approved-create';
import { resourceRefSchema } from '../../shared/erya-contract';
import { sessionActionSchema, sessionRecordSchema, type SessionRecord } from './state-contract';
import {
  recoveryActionSchema,
  recoveryResultSchema,
  type RecoveryResult,
} from './recovery-contract';
import {
  conversationActionSchema,
  conversationRecordSchema,
  type ConversationRecord,
} from './conversation-contract';
import {
  eryaConversationSummarySchema,
  type EryaConversationSummary,
} from '../../shared/erya-chat';
import { journalOwnerSchema, type JournalOwner } from './owner-contract';
import {
  webJournalActionSchema,
  webJournalRecordSchema,
  type WebJournalRecord,
} from './web-journal-contract';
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
      webJournalActionSchema,
    ]),
  })
  .strict();
interface JournalSuccessResponse {
  version: 1;
  id: string;
  ok: true;
  records: JournalRecord[];
  session?: SessionRecord | null;
  recovery?: RecoveryResult;
  conversations?: EryaConversationSummary[];
  conversation?: ConversationRecord | null;
  webRecord?: WebJournalRecord | null;
  webRecords?: WebJournalRecord[];
  webDeleted?: number;
}
interface JournalFailureResponse {
  version: 1;
  id: string;
  ok: false;
  code:
    | 'VALIDATION'
    | 'PERMISSION_DENIED'
    | 'IDEMPOTENCY_CONFLICT'
    | 'BUDGET_EXCEEDED'
    | 'TOOL_FAILED'
    | 'REVISION_CONFLICT'
    | 'STATE';
}
export type JournalResponse = JournalSuccessResponse | JournalFailureResponse;
/** 显式标注响应类型，避免扩展二丫工具合同后推断类型超出编译器的序列化上限。 */
export const journalResponseSchema: z.ZodType<JournalResponse, z.ZodTypeDef, unknown> =
  z.discriminatedUnion('ok', [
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
        webRecord: webJournalRecordSchema.nullable().optional(),
        webRecords: z.array(webJournalRecordSchema).max(100).optional(),
        webDeleted: z.number().int().nonnegative().optional(),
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
export interface OperationJournal {
  request(action: JournalAction): Promise<JournalRecord[]>;
}
