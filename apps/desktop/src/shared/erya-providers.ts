import { z } from 'zod';
import {
  modelSettingsSchema,
  contextLengthSchema,
  eryaProtocolSchema,
} from './erya-model-settings';

export function normalizeEryaEndpoint(value: string): string {
  const trimmed = value.trim();
  return trimmed && !trimmed.endsWith('/') ? trimmed + '/' : trimmed;
}
const id = z.string().uuid();
const keySchema = z.object({ id, name: z.string().max(100), hasCredential: z.boolean() }).strict();
const modelSchema = z
  .object({
    id,
    model: z.string().trim().max(128),
    maxOutputTokens: z.number().int().min(128).max(4096),
    contextLength: contextLengthSchema,
    timeoutMs: z.number().int().min(100).max(60000),
  })
  .strict();
export const eryaProviderSchema = z
  .object({
    id,
    name: z.string().max(100),
    endpoint: z.string().trim().max(2048),
    protocol: eryaProtocolSchema.optional(),
    allowLoopbackHttp: z.boolean(),
    keys: z.array(keySchema).max(20),
    models: z.array(modelSchema).max(50),
  })
  .strict();
export const eryaProviderConfigSchema = z
  .object({
    providers: z.array(eryaProviderSchema).max(20),
    selection: z.object({ providerId: id, keyId: id, modelId: id }).strict().nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = value.providers.flatMap((p) => [
      p.id,
      ...p.keys.map((k) => k.id),
      ...p.models.map((m) => m.id),
    ]);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: '配置 ID 重复' });
    for (const p of value.providers) {
      if (
        p.endpoint &&
        !modelSettingsSchema.safeParse({
          endpoint: normalizeEryaEndpoint(p.endpoint),
          model: 'validation',
          allowLoopbackHttp: p.allowLoopbackHttp,
          maxOutputTokens: 1024,
          timeoutMs: 15000,
        }).success
      )
        ctx.addIssue({
          code: 'custom',
          message: 'API 地址需为 HTTPS 基础地址；本机 HTTP 需单独允许，地址不能包含参数或凭据。',
        });
    }
    if (value.selection) {
      const p = value.providers.find((p) => p.id === value.selection!.providerId);
      if (
        !p?.keys.some((k) => k.id === value.selection!.keyId) ||
        !p.models.some((m) => m.id === value.selection!.modelId)
      )
        ctx.addIssue({ code: 'custom', message: '请选择有效的提供商、Key 和模型。' });
    }
  });
export const eryaProviderSnapshotSchema = z
  .object({
    revision: id.nullable(),
    config: eryaProviderConfigSchema,
  })
  .strict();
export const eryaCredentialChangesSchema = z
  .array(
    z
      .object({
        keyId: id,
        credential: z
          .string()
          .trim()
          .min(1)
          .max(8192)
          .regex(/^[\x21-\x7e]+$/),
      })
      .strict(),
  )
  .max(400);
export type EryaProviderConfig = z.infer<typeof eryaProviderConfigSchema>;
export type EryaProviderSnapshot = z.infer<typeof eryaProviderSnapshotSchema>;
