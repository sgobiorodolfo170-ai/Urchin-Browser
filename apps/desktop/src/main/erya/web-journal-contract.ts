/** F005 D2：web 写回执的持久化合同；只由宿主与 erya.db worker 使用。 */
import { z } from 'zod';
import { webDocumentSnapshotSchema, webRoleSchema } from '../../shared/erya-contract';
import { bookmarkReceiptSchema } from '../bookmarks/approved-create';
import { journalOwnerSchema, type JournalOwner } from './owner-contract';

export const WEB_RECEIPT_TTL_MS = 7 * 86400000;
export const WEB_RECEIPT_MAX_ROWS = 4096;
export const WEB_RECEIPT_SWEEP_LIMIT = 256;

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const webElementRecordSchema = z
  .object({
    ref: z.string().regex(/^el-[a-z0-9]{8,40}$/),
    role: webRoleSchema,
    name: z.string().max(160),
    tag: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
    interactive: z.boolean(),
    disabled: z.boolean().optional(),
    checked: z.enum(['true', 'false', 'mixed']).optional(),
    expanded: z.boolean().optional(),
    headingLevel: z.number().int().min(1).max(6).optional(),
    fingerprint: digest,
    path: z.string().min(1).max(4000),
  })
  .strict();
export type WebElementRecordV1 = z.infer<typeof webElementRecordSchema>;
export const webJournalToolIdSchema = z.enum([
  'web.click',
  'web.fill',
  'web.select',
  'web.handleDialog',
  'web.upload',
  'web.expectDownload',
  'web.submitApproved',
  'web.cdp',
]);
export const webJournalPhaseSchema = z.enum(['prepared', 'committed', 'aborted']);
export const webJournalStatusSchema = z.enum([
  'applied',
  'navigated',
  'opened_tab',
  'dialog_open',
  'download_started',
  'blocked',
  'unknown',
]);
const fillEvidenceSchema = z
  .object({ expectedHash: digest, expectedLength: z.number().int().min(0).max(2000) })
  .strict();
const selectEvidenceSchema = z
  .object({
    expectedValue: z.string().max(200),
    expectedLabel: z.string().max(200).optional(),
  })
  .strict();
const dialogEvidenceSchema = z
  .object({
    dialogRef: z.string().regex(/^dlg-[a-z0-9]{8,40}$/),
    type: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']),
    message: z.string().max(400),
    decision: z.enum(['accept', 'dismiss']).optional(),
  })
  .strict();
const uploadEvidenceSchema = z
  .object({
    files: z
      .array(z.object({ name: z.string().min(1).max(255), size: z.number().int().min(0) }).strict())
      .max(10),
  })
  .strict();
const downloadEvidenceSchema = z
  .object({
    downloadId: id,
    filename: z.string().min(1).max(255),
    state: z.enum(['progressing', 'completed', 'cancelled', 'interrupted']),
    receivedBytes: z.number().int().min(0),
    totalBytes: z.number().int().min(0),
  })
  .strict();
const submitEvidenceSchema = z
  .object({
    formDigest: digest,
    signature: z.string().min(1).max(128),
    actionOrigin: z.string().max(2048),
    method: z.string().max(16),
    enctype: z.string().max(64),
    fieldCount: z.number().int().min(0).max(50),
  })
  .strict();
export const webJournalRecordSchema = z
  .object({
    v: z.literal(1),
    operationId: z.string().uuid(),
    owner: journalOwnerSchema,
    taskId: id,
    workspaceId: id,
    toolId: webJournalToolIdSchema,
    phase: webJournalPhaseSchema,
    effectStarted: z.boolean(),
    receipt: bookmarkReceiptSchema.nullable(),
    status: webJournalStatusSchema,
    documentBefore: webDocumentSnapshotSchema,
    documentAfter: webDocumentSnapshotSchema.optional(),
    targetDigest: digest,
    record: webElementRecordSchema.optional(),
    submitter: webElementRecordSchema.optional(),
    result: z.unknown().optional(),
    fill: fillEvidenceSchema.optional(),
    select: selectEvidenceSchema.optional(),
    dialog: dialogEvidenceSchema.optional(),
    upload: uploadEvidenceSchema.optional(),
    download: downloadEvidenceSchema.optional(),
    submit: submitEvidenceSchema.optional(),
    errorCode: z.string().max(64).optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((record) =>
    record.phase === 'prepared'
      ? record.receipt === null && record.result === undefined
      : record.phase === 'committed'
        ? record.receipt !== null &&
          record.receipt.operationId === record.operationId &&
          record.result !== undefined
        : record.receipt === null && record.result === undefined,
  );
export type WebJournalRecord = z.infer<typeof webJournalRecordSchema>;
export const webJournalIntentSchema = z
  .object({
    operationId: z.string().uuid(),
    owner: journalOwnerSchema,
    taskId: id,
    workspaceId: id,
    toolId: webJournalToolIdSchema,
    documentBefore: webDocumentSnapshotSchema,
    targetDigest: digest,
    record: webElementRecordSchema.optional(),
    submitter: webElementRecordSchema.optional(),
    fill: fillEvidenceSchema.optional(),
    select: selectEvidenceSchema.optional(),
    dialog: dialogEvidenceSchema.optional(),
    submit: submitEvidenceSchema.optional(),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
  })
  .strict();
export type WebJournalIntent = z.infer<typeof webJournalIntentSchema>;
export const webJournalActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('web.prepare'), intent: webJournalIntentSchema }).strict(),
  z
    .object({
      action: z.literal('web.effectStarted'),
      owner: journalOwnerSchema,
      operationId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal('web.commit'), record: webJournalRecordSchema }).strict(),
  z
    .object({
      action: z.literal('web.abort'),
      owner: journalOwnerSchema,
      operationId: z.string().uuid(),
      reason: z.string().min(1).max(64),
    })
    .strict(),
  z
    .object({
      action: z.literal('web.get'),
      owner: journalOwnerSchema,
      operationId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal('web.sweep'), now: z.number().int().nonnegative() }).strict(),
]);
export type WebJournalAction = z.infer<typeof webJournalActionSchema>;
export type WebJournalOutcome =
  | { readonly kind: 'committed'; readonly receipt: z.infer<typeof bookmarkReceiptSchema> }
  | { readonly kind: 'effect_started' }
  | { readonly kind: 'not_started' }
  | { readonly kind: 'missing' };
export interface WebJournalPort {
  prepare(intent: WebJournalIntent): Promise<WebJournalRecord>;
  markEffectStarted(operationId: string, owner: JournalOwner): Promise<WebJournalRecord>;
  commit(record: WebJournalRecord): Promise<WebJournalRecord>;
  abort(operationId: string, owner: JournalOwner, reason: string): Promise<WebJournalRecord>;
  get(operationId: string, owner: JournalOwner): Promise<WebJournalRecord | null>;
  sweep(now: number): Promise<{ deleted: number }>;
}
