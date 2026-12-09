/** 宿主内部模型配置；秘密独立存放，绝不读取Pi或通用settings凭据。 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { modelSettingsSchema, resolveEryaProtocol } from '../../shared/erya-model-settings';
export { modelSettingsSchema } from '../../shared/erya-model-settings';
import type { DatabaseFacade, SecretStore } from '../storage/types';
import {
  eryaProviderConfigSchema,
  eryaCredentialChangesSchema,
  eryaProviderSnapshotSchema,
  normalizeEryaEndpoint,
  type EryaProviderSnapshot,
} from '../../shared/erya-providers';
const catalogKey = 'erya.providers';
const legacyIds = {
  providerId: '00000000-0000-4000-8000-000000000101',
  keyId: '00000000-0000-4000-8000-000000000102',
  modelId: '00000000-0000-4000-8000-000000000103',
};
const storedCatalogSchema = eryaProviderSnapshotSchema.extend({
  refs: z.record(z.string().uuid(), z.string().regex(/^erya\/[a-zA-Z0-9_-]+$/)),
});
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
    if (this.db.get<unknown>(catalogKey) !== null) {
      const snapshot = this.catalog(),
        selection = snapshot.config.selection;
      const provider = snapshot.config.providers.find((p) => p.id === selection?.providerId);
      const model = provider?.models.find((m) => m.id === selection?.modelId);
      if (
        !provider ||
        !model ||
        !snapshot.revision ||
        !provider.keys.some((k) => k.id === selection?.keyId && k.hasCredential)
      )
        return null;
      const parsed = modelSettingsSchema.safeParse({
        endpoint: normalizeEryaEndpoint(provider.endpoint),
        allowLoopbackHttp: provider.allowLoopbackHttp,
        model: model.model,
        protocol: resolveEryaProtocol(provider.protocol),
        maxOutputTokens: model.maxOutputTokens,
        timeoutMs: model.timeoutMs,
        contextLength: model.contextLength,
      });
      return parsed.success ? { revision: snapshot.revision, settings: parsed.data } : null;
    }
    return this.legacy();
  }
  private legacy(): EryaModelRecord | null {
    const value = this.db.get<unknown>(key);
    return value === null ? null : recordSchema.parse(value);
  }
  catalog(): EryaProviderSnapshot {
    const raw = this.db.get<unknown>(catalogKey);
    if (raw !== null) {
      const stored = storedCatalogSchema.parse(raw);
      return { revision: stored.revision, config: stored.config };
    }
    const old = this.legacy();
    if (!old) return { revision: null, config: { providers: [], selection: null } };
    return {
      revision: old.revision,
      config: {
        selection: legacyIds,
        providers: [
          {
            id: legacyIds.providerId,
            name: '自定义提供商',
            endpoint: old.settings.endpoint,
            protocol: resolveEryaProtocol(old.settings.protocol),
            allowLoopbackHttp: old.settings.allowLoopbackHttp,
            keys: [
              {
                id: legacyIds.keyId,
                name: 'Key 1',
                hasCredential: this.secrets.has(secretName(old.revision)),
              },
            ],
            models: [
              {
                id: legacyIds.modelId,
                model: old.settings.model,
                maxOutputTokens: old.settings.maxOutputTokens,
                timeoutMs: old.settings.timeoutMs,
                contextLength: old.settings.contextLength,
              },
            ],
          },
        ],
      },
    };
  }
  private refs(): Record<string, string> {
    const raw = this.db.get<unknown>(catalogKey);
    if (raw !== null) return storedCatalogSchema.parse(raw).refs;
    const old = this.legacy();
    return old ? { [legacyIds.keyId]: secretName(old.revision) } : {};
  }
  async saveCatalog(
    raw: unknown,
    changes: unknown,
    expectedRevision: string | null,
    live: () => boolean = () => true,
  ) {
    const config = eryaProviderConfigSchema.parse(raw);
    const credentials = eryaCredentialChangesSchema.parse(changes);
    const keyIds = new Set(config.providers.flatMap((p) => p.keys.map((k) => k.id)));
    if (
      new Set(credentials.map((c) => c.keyId)).size !== credentials.length ||
      credentials.some((c) => !keyIds.has(c.keyId))
    )
      throw Error('VALIDATION');
    const current = () => live() && this.catalog().revision === expectedRevision;
    if (!current()) throw Error('REVISION_CONFLICT');
    const priorRefs = this.refs(),
      refs: Record<string, string> = {};
    for (const id of keyIds) if (priorRefs[id]) refs[id] = priorRefs[id];
    const created: string[] = [];
    try {
      for (const change of credentials) {
        const name = 'erya/key-' + randomUUID();
        created.push(name);
        try {
          await this.secrets.set(name, change.credential);
        } catch {
          throw Error('CREDENTIAL_STORAGE_UNAVAILABLE');
        }
        refs[change.keyId] = name;
      }
      if (!current()) throw Error('REVISION_CONFLICT');
      for (const p of config.providers) {
        p.endpoint = normalizeEryaEndpoint(p.endpoint);
        for (const k of p.keys) k.hasCredential = !!refs[k.id];
      }
      this.db.set(catalogKey, { revision: randomUUID(), config, refs });
    } catch (error) {
      for (const name of created) await this.secrets.delete(name).catch(() => undefined);
      throw error;
    }
    const published = this.catalog();
    for (const name of Object.values(priorRefs))
      if (!Object.values(refs).includes(name))
        await this.secrets.delete(name).catch(() => undefined);
    return published;
  }
  /** 新秘密先落盘，再CAS发布配置；失败最多留下不可引用的密文，不退回明文。 */
  async save(
    raw: unknown,
    credential: string,
    expectedRevision: string | null,
    live: () => boolean = () => true,
  ) {
    if (this.db.get<unknown>(catalogKey) !== null) throw Error('STATE');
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
    const selection =
      this.db.get<unknown>(catalogKey) !== null ? this.catalog().config.selection : null;
    const name = selection
      ? this.refs()[selection.keyId]
      : secretName(z.string().uuid().parse(revision));
    if (!name) throw Error('MODEL_NOT_CONFIGURED');
    const token = await this.secrets.get(name);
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
