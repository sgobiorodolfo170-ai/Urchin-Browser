/** UI与宿主共用的非敏感模型设置；密钥单独传递，不出现在响应中。 */
import { z } from 'zod';
export const contextLengthSchema = z.number().int().min(4096).max(2097152).optional();
/** 旧配置没有协议字段，缺省一律按 Chat Completions 处理，避免升级后外发格式突变。 */
export const ERYA_PROTOCOLS = ['chat-completions', 'responses'] as const;
export const eryaProtocolSchema = z.enum(ERYA_PROTOCOLS);
export type EryaProtocol = z.infer<typeof eryaProtocolSchema>;
export function resolveEryaProtocol(value: unknown): EryaProtocol {
  return value === 'responses' ? 'responses' : 'chat-completions';
}
export const ERYA_CONTEXT_LENGTHS = [
  8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152,
] as const;
export const modelSettingsSchema = z
  .object({
    endpoint: z.string().url().max(2048),
    model: z.string().trim().min(1).max(128),
    protocol: eryaProtocolSchema.optional(),
    allowLoopbackHttp: z.boolean(),
    maxOutputTokens: z.number().int().min(128).max(4096),
    contextLength: contextLengthSchema,
    timeoutMs: z.number().int().min(100).max(60000),
  })
  .strict()
  .superRefine((value, ctx) => {
    const u = new URL(value.endpoint);
    const local = value.allowLoopbackHttp && ['127.0.0.1', '[::1]'].includes(u.hostname);
    if (
      (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !u.pathname.endsWith('/')
    )
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'INVALID_ENDPOINT' });
  });
