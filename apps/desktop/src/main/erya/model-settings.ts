/** 宿主内部模型配置；秘密独立存放，绝不读取Pi或通用settings凭据。 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { modelSettingsSchema } from '../../shared/erya-model-settings';
export { modelSettingsSchema } from '../../shared/erya-model-settings';
import type { DatabaseFacade, SecretStore } from '../storage/types';
const recordSchema = z
  .object({ revision: z.string().uuid(), settings: modelSettingsSchema })
  .strict();
export type EryaModelSettings = z.infer<typeof modelSettingsSchema>;
export type EryaModelRecord = z.infer<typeof recordSchema>;
const key = 'erya.model';
const secretName = (revision: string) => 'erya/model-' + revision;
export class EryaModelSettingsStore {
  constructor(
    private readonly db: Pick<DatabaseFacade, 'get' | 'set'>,
    private readonly secrets: SecretStore,
  ) {}
  read(): EryaModelRecord | null {
    const value = this.db.get<unknown>(key);
    return value === null ? null : recordSchema.parse(value);
  }
  /** 新秘密先落盘，再CAS发布配置；失败最多留下不可引用的密文，不退回明文。 */
  async save(
    raw: unknown,
    credential: string,
    expectedRevision: string | null,
    live: () => boolean = () => true,
  ) {
    const settings = modelSettingsSchema.parse(raw);
    const token = z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[\x21-\x7e]+$/)
      .parse(credential);
    if (!live() || (this.read()?.revision ?? null) !== expectedRevision)
      throw Error('REVISION_CONFLICT');
    const revision = randomUUID();
    await this.secrets.set(secretName(revision), token);
    if (!live() || (this.read()?.revision ?? null) !== expectedRevision)
      throw Error('REVISION_CONFLICT');
    const record = { revision, settings };
    this.db.set(key, record);
    return recordSchema.parse(record);
  }
  async credential(revision: string) {
    if (this.read()?.revision !== revision) throw Error('REVISION_CONFLICT');
    const token = await this.secrets.get(secretName(z.string().uuid().parse(revision)));
    if (this.read()?.revision !== revision) throw Error('REVISION_CONFLICT');
    if (!token) throw Error('MODEL_NOT_CONFIGURED');
    return z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[\x21-\x7e]+$/)
      .parse(token);
  }
}
