/** 离线复制提供商配置只接受已登记普通字段；未知扩展及凭据留在原库待复核。 */
import { z } from 'zod';

const endpoint = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  });
const config = z
  .object({
    baseUrl: endpoint.optional(),
    model: z.string().min(1).max(2048).optional(),
    temperature: z.number().min(0).max(2).optional(),
    maxTokens: z.number().int().positive().max(1000000).optional(),
    topP: z.number().min(0).max(1).optional(),
  })
  .strict();

export function ordinaryPiProviderConfig(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  try {
    return config.safeParse(JSON.parse(raw)).success;
  } catch {
    return false;
  }
}
