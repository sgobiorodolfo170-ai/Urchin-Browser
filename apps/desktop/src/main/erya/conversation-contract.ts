import { z } from 'zod';
import { eryaChatMessageSchema, eryaConversationSummarySchema } from '../../shared/erya-chat';
import { journalOwnerSchema } from './owner-contract';

const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const storedConversationMessageSchema = eryaChatMessageSchema
  .extend({
    historyKey: z.string().min(1).max(200),
    clientMessageId: z.string().uuid(),
    requestHash: digest,
  })
  .strict();
export type StoredConversationMessage = z.infer<typeof storedConversationMessageSchema>;

export const conversationStateSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(80),
    createdAt: timestamp,
    updatedAt: timestamp,
    messages: z.array(storedConversationMessageSchema).max(256),
  })
  .strict()
  .superRefine((state, ctx) => {
    if (new Set(state.messages.map((message) => message.id)).size !== state.messages.length)
      ctx.addIssue({ code: 'custom', message: 'duplicate-message-id' });
    if (
      new Set(state.messages.map((message) => message.clientMessageId)).size !==
      state.messages.length
    )
      ctx.addIssue({ code: 'custom', message: 'duplicate-client-message-id' });
  });
export type ConversationState = z.infer<typeof conversationStateSchema>;

export type ConversationSummary = z.infer<typeof eryaConversationSummarySchema>;

export const conversationRecordSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    state: conversationStateSchema,
  })
  .strict()
  .refine((record) => record.id === record.state.id);
export type ConversationRecord = z.infer<typeof conversationRecordSchema>;

export const conversationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('conversation.list'), owner: journalOwnerSchema }).strict(),
  z
    .object({
      action: z.literal('conversation.create'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('conversation.ensure'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('conversation.load'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
      recover: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('conversation.save'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
      expectedRevision: z.number().int().nonnegative(),
      state: conversationStateSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('conversation.delete'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('conversation.pin'),
      owner: journalOwnerSchema,
      conversationId: z.string().uuid(),
      pinned: z.boolean(),
    })
    .strict(),
]);
export type ConversationAction = z.infer<typeof conversationActionSchema>;

export function summarizeConversation(
  record: ConversationRecord,
  pinned = false,
): ConversationSummary {
  return {
    id: record.state.id,
    title: record.state.title,
    createdAt: record.state.createdAt,
    updatedAt: record.state.updatedAt,
    messageCount: record.state.messages.length,
    revision: record.revision,
    pinned,
  };
}
