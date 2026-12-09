// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EryaModelSettingsStore } from '../../src/main/erya/model-settings';
import type { EryaProviderConfig } from '../../src/shared/erya-providers';
import type { SecretStore } from '../../src/main/storage/types';
function fixture() {
  const records = new Map<string, unknown>(),
    secrets = new Map<string, string>();
  const secretStore: SecretStore = {
    get: (n) => Promise.resolve(secrets.get(n) ?? null),
    set: (n, v) => {
      secrets.set(n, v);
      return Promise.resolve();
    },
    delete: (n) => {
      secrets.delete(n);
      return Promise.resolve();
    },
    has: (n) => secrets.has(n),
  };
  const store = new EryaModelSettingsStore(
    {
      get: <T>(n: string) => (records.get(n) ?? null) as T | null,
      set: (n, v) => {
        records.set(n, v);
      },
    },
    secretStore,
  );
  const providerId = randomUUID(),
    keyId = randomUUID(),
    modelId = randomUUID();
  const config: EryaProviderConfig = {
    providers: [
      {
        id: providerId,
        name: 'Custom',
        endpoint: 'https://example.invalid/v1',
        allowLoopbackHttp: false,
        keys: [{ id: keyId, name: 'primary', hasCredential: false }],
        models: [{ id: modelId, model: 'first', maxOutputTokens: 1024, timeoutMs: 15000 }],
      },
    ],
    selection: { providerId, keyId, modelId },
  };
  return { store, records, secrets, secretStore, config, keyId, modelId };
}
describe('二丫提供商持久化', () => {
  it('persists model context lengths and keeps old settings without a limit compatible', async () => {
    const f = fixture();
    f.config.providers[0]!.models[0]!.contextLength = 131072;
    const snapshot = await f.store.saveCatalog(
      f.config,
      [{ keyId: f.keyId, credential: 'synthetic-key' }],
      null,
    );
    expect(f.store.read()?.settings.contextLength).toBe(131072);
    expect(snapshot.config.providers[0]!.models[0]!.contextLength).toBe(131072);
    delete snapshot.config.providers[0]!.models[0]!.contextLength;
    await f.store.saveCatalog(snapshot.config, [], snapshot.revision);
    expect(f.store.read()?.settings.contextLength).toBeUndefined();
  });
  it('persists the selected protocol and treats legacy configs as chat completions', async () => {
    const f = fixture();
    f.config.providers[0]!.protocol = 'responses';
    let snapshot = await f.store.saveCatalog(
      f.config,
      [{ keyId: f.keyId, credential: 'synthetic-key' }],
      null,
    );
    expect(snapshot.config.providers[0]!.protocol).toBe('responses');
    expect(f.store.read()?.settings.protocol).toBe('responses');
    delete snapshot.config.providers[0]!.protocol;
    snapshot = await f.store.saveCatalog(snapshot.config, [], snapshot.revision);
    expect(snapshot.config.providers[0]!.protocol).toBeUndefined();
    expect(f.store.read()?.settings.protocol).toBe('chat-completions');
  });
  it('normalizes common base URLs, trims pasted keys and keeps secrets out of config and responses', async () => {
    const f = fixture();
    const snapshot = await f.store.saveCatalog(
      f.config,
      [{ keyId: f.keyId, credential: '  synthetic-key\n' }],
      null,
    );
    expect(f.store.read()?.settings.endpoint).toBe('https://example.invalid/v1/');
    expect(await f.store.credential(snapshot.revision!)).toBe('synthetic-key');
    expect(JSON.stringify([...f.records])).not.toContain('synthetic-key');
    expect(JSON.stringify(snapshot)).not.toContain('key-');
    expect(snapshot.config.providers[0]!.keys[0]!.hasCredential).toBe(true);
  });
  it('supports multiple providers, keys and models with exact selection and deletes removed secrets', async () => {
    const f = fixture(),
      key2 = randomUUID(),
      model2 = randomUUID();
    f.config.providers.push(fixture().config.providers[0]!);
    f.config.providers[0]!.keys.push({ id: key2, name: 'second', hasCredential: false });
    f.config.providers[0]!.models.push({
      id: model2,
      model: 'second-model',
      maxOutputTokens: 512,
      timeoutMs: 3000,
    });
    f.config.selection = { ...f.config.selection!, keyId: key2, modelId: model2 };
    let snapshot = await f.store.saveCatalog(
      f.config,
      [
        { keyId: f.keyId, credential: 'first-key' },
        { keyId: key2, credential: 'second-key' },
      ],
      null,
    );
    expect(snapshot.config.providers).toHaveLength(2);
    expect(f.store.read()?.settings.model).toBe('second-model');
    expect(await f.store.credential(snapshot.revision!)).toBe('second-key');
    snapshot.config.providers[0]!.keys.splice(0, 1);
    snapshot = await f.store.saveCatalog(snapshot.config, [], snapshot.revision);
    expect([...f.secrets.values()]).toEqual(['second-key']);
    expect(await f.store.credential(snapshot.revision!)).toBe('second-key');
    await f.store.saveCatalog({ providers: [], selection: null }, [], snapshot.revision);
    expect(f.store.read()).toBeNull();
    expect(f.secrets.size).toBe(0);
  });
  it('migrates the existing model without re-entering or losing its encrypted key', async () => {
    const f = fixture();
    const legacy = await f.store.save(
      {
        endpoint: 'https://example.invalid/v1/',
        model: 'old',
        allowLoopbackHttp: false,
        maxOutputTokens: 512,
        timeoutMs: 1000,
      },
      'legacy-key',
      null,
    );
    const snapshot = f.store.catalog();
    expect(snapshot.revision).toBe(legacy.revision);
    snapshot.config.providers[0]!.name = 'renamed';
    const next = await f.store.saveCatalog(snapshot.config, [], snapshot.revision);
    expect(await f.store.credential(next.revision!)).toBe('legacy-key');
    expect(f.store.read()?.settings.model).toBe('old');
  });
  it('preserves incomplete provider drafts while keeping model execution disabled', async () => {
    const f = fixture();
    f.config.providers[0]!.endpoint = '';
    f.config.providers[0]!.models[0]!.model = '';
    const snapshot = await f.store.saveCatalog(f.config, [], null);
    expect(snapshot.config.providers).toHaveLength(1);
    expect(f.store.read()).toBeNull();
  });
  it('rejects a stale concurrent credential write and cleans only its unpublished key', async () => {
    const f = fixture();
    let release!: () => void;
    const original = f.secretStore.set;
    f.secretStore.set = async (n, v) => {
      await original(n, v);
      await new Promise<void>((r) => {
        release = r;
      });
    };
    const slow = f.store.saveCatalog(f.config, [{ keyId: f.keyId, credential: 'stale-key' }], null);
    await Promise.resolve();
    const winner = await f.store.saveCatalog(f.config, [], null);
    release();
    await expect(slow).rejects.toThrow('REVISION_CONFLICT');
    expect(f.store.catalog().revision).toBe(winner.revision);
    expect(f.secrets.size).toBe(0);
  });
  it('reports encryption failure without publishing false success or plaintext', async () => {
    const f = fixture();
    f.secretStore.set = () => Promise.reject(Error('system unavailable'));
    await expect(
      f.store.saveCatalog(f.config, [{ keyId: f.keyId, credential: 'not-saved' }], null),
    ).rejects.toThrow('CREDENTIAL_STORAGE_UNAVAILABLE');
    expect(f.store.catalog().revision).toBeNull();
    expect(f.records.size).toBe(0);
  });
  it('returns its own committed revision even when another writer commits during secret cleanup', async () => {
    const f = fixture();
    const first = await f.store.saveCatalog(
      f.config,
      [{ keyId: f.keyId, credential: 'old-key' }],
      null,
    );
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>((r) => {
      started = r;
    });
    const remove = f.secretStore.delete;
    f.secretStore.delete = async (name) => {
      started();
      await new Promise<void>((r) => {
        release = r;
      });
      await remove(name);
    };
    const slow = f.store.saveCatalog(
      first.config,
      [{ keyId: f.keyId, credential: 'new-key' }],
      first.revision,
    );
    await waiting;
    const ownRevision = f.store.catalog().revision;
    const later = await f.store.saveCatalog(f.store.catalog().config, [], ownRevision);
    release();
    const reply = await slow;
    expect(reply.revision).toBe(ownRevision);
    expect(reply.revision).not.toBe(later.revision);
    expect(await f.store.credential(later.revision!)).toBe('new-key');
  });
  it('rejects credential injection, invalid selection and unsafe endpoints', async () => {
    const f = fixture();
    await expect(
      f.store.saveCatalog(f.config, [{ keyId: randomUUID(), credential: 'unbound' }], null),
    ).rejects.toThrow('VALIDATION');
    f.config.providers[0]!.endpoint = 'https://user:pass@example.invalid';
    await expect(f.store.saveCatalog(f.config, [], null)).rejects.toThrow();
    expect(f.records.size).toBe(0);
    expect(f.secrets.size).toBe(0);
  });
});
