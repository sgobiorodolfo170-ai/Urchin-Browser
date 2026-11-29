import { z } from 'zod';
export const eryaChatMessageSchema = z
  .object({
    id: z.string().uuid(),
    prompt: z.string().max(4096),
    state: z.enum(['awaiting_approval', 'running', 'completed', 'failed', 'cancelled']),
    response: z.string().max(32768).optional(),
    error: z.string().max(200).optional(),
  })
  .strict();
export type EryaChatMessage = z.infer<typeof eryaChatMessageSchema>;

export const eryaConversationSummarySchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(80),
    createdAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    messageCount: z.number().int().nonnegative().max(256),
    revision: z.number().int().positive(),
  })
  .strict();
export type EryaConversationSummary = z.infer<typeof eryaConversationSummarySchema>;

export const ERYA_CHAT_SYSTEM =
  '你是二丫，一位中文 AI 助手。直接回答用户的问题。当前为普通对话，没有网页读取或业务操作工具；不要声称已读取页面、创建文件或执行操作。';
