import { useEffect, useRef, useState } from 'react';
import {
  eryaProviderConfigSchema,
  eryaCredentialChangesSchema,
  type EryaProviderConfig,
} from '../../shared/erya-providers';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';

/** 自动保存串行化；保存响应只推进版本和密钥状态，不覆盖保存期间的新输入。 */
export function EryaProviderSettings({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [config, setConfig] = useState<EryaProviderConfig>(
    data.providers?.config ?? { providers: [], selection: null },
  );
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState('配置自动保存');
  const [error, setError] = useState('');
  const current = useRef(config),
    tokens = useRef(credentials),
    revision = useRef(data.providers?.revision ?? null);
  const serial = useRef(0),
    saved = useRef(0),
    running = useRef(false),
    alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestOnChange = useRef(onChange);
  latestOnChange.current = onChange;
  const run = useRef<() => Promise<void>>(() => Promise.resolve());
  run.current = async () => {
    if (running.current || saved.current === serial.current) return;
    const sentVersion = serial.current;
    const checked = eryaProviderConfigSchema.safeParse(current.current);
    const keyIds = new Set(current.current.providers.flatMap((p) => p.keys.map((k) => k.id)));
    const sentTokens = Object.entries(tokens.current).filter(
      ([id, value]) => keyIds.has(id) && value.trim(),
    );
    const checkedTokens = eryaCredentialChangesSchema.safeParse(
      sentTokens.map(([keyId, credential]) => ({ keyId, credential })),
    );
    if (!checked.success || !checkedTokens.success) {
      if (alive.current) {
        setStatus('待补全，尚未自动保存');
        setError(
          !checked.success
            ? (checked.error.issues[0]?.message ?? '请检查提供商配置。')
            : '密钥需为有效的非空文本，请检查粘贴内容。',
        );
      }
      return;
    }
    running.current = true;
    if (alive.current) {
      setStatus('正在自动保存…');
      setError('');
    }
    let failed = false;
    try {
      const next = await preview({
        action: 'providers.save',
        workspaceId: data.workspaceId,
        expectedRevision: revision.current,
        config: checked.data,
        credentials: checkedTokens.data,
      });
      if (!next.providers) throw Error('VALIDATION');
      revision.current = next.providers.revision;
      saved.current = sentVersion;
      const nextTokens = { ...tokens.current };
      for (const [id, value] of sentTokens) if (nextTokens[id] === value) delete nextTokens[id];
      tokens.current = nextTokens;
      const configured = new Map(
        next.providers.config.providers.flatMap((p) =>
          p.keys.map((k) => [k.id, k.hasCredential] as const),
        ),
      );
      current.current = {
        ...current.current,
        providers: current.current.providers.map((p) => ({
          ...p,
          keys: p.keys.map((k) => ({ ...k, hasCredential: configured.get(k.id) ?? false })),
        })),
      };
      if (alive.current) {
        setCredentials(nextTokens);
        setConfig(current.current);
        latestOnChange.current(next);
        setStatus(serial.current === sentVersion ? '已自动保存' : '等待自动保存…');
      }
    } catch (reason) {
      failed = true;
      if (alive.current) {
        setStatus('自动保存失败');
        setError(previewError(reason));
      }
    } finally {
      running.current = false;
      if (!failed && saved.current !== serial.current) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void run.current(), 800);
      }
    }
  };
  useEffect(() => {
    if (version === 0) return;
    timer.current = setTimeout(() => void run.current(), 800);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [version]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      void run.current();
    };
  }, []);
  const changed = () => {
    serial.current++;
    setVersion(serial.current);
    setStatus('等待自动保存…');
    setError('');
  };
  const edit = (change: (next: EryaProviderConfig) => void) => {
    const next = JSON.parse(JSON.stringify(current.current)) as EryaProviderConfig;
    change(next);
    current.current = next;
    setConfig(next);
    changed();
  };
  const addProvider = () =>
    edit((next) => {
      const id = crypto.randomUUID(),
        keyId = crypto.randomUUID(),
        modelId = crypto.randomUUID();
      next.providers.push({
        id,
        name: '自定义提供商',
        endpoint: '',
        allowLoopbackHttp: false,
        keys: [{ id: keyId, name: 'Key 1', hasCredential: false }],
        models: [{ id: modelId, model: '', maxOutputTokens: 1024, timeoutMs: 15000 }],
      });
      next.selection ??= { providerId: id, keyId, modelId };
    });
  return (
    <div className="erya-provider-settings">
      <p className="mb-3 text-sm text-text-secondary">
        自定义 OpenAI 兼容提供商。输入后自动保存；API 地址自动补齐末尾斜杠。保存不会请求模型。
      </p>
      <p role="status" className="text-sm">
        {status}
      </p>
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => void run.current()}>
            重试自动保存
          </button>
        </div>
      )}
      <button type="button" disabled={config.providers.length >= 20} onClick={addProvider}>
        新增提供商
      </button>
      {config.providers.length === 0 && <p>尚未添加提供商。</p>}
      {config.providers.map((p, index) => {
        const active = config.selection?.providerId === p.id;
        const update = (change: (provider: EryaProviderConfig['providers'][number]) => void) =>
          edit((next) => change(next.providers[index]!));
        return (
          <fieldset
            key={p.id}
            className="my-4 min-w-0 rounded-md border border-border p-4"
            aria-label={`提供商 ${index + 1}`}
          >
            <legend>
              {p.name || `提供商 ${index + 1}`}
              {active ? ' · 当前使用' : ''}
            </legend>
            <label>
              提供商名称
              <input
                aria-label={`提供商名称 ${index + 1}`}
                maxLength={100}
                value={p.name}
                onChange={(e) =>
                  update((p) => {
                    p.name = e.target.value;
                  })
                }
              />
            </label>
            <label>
              API 基础地址
              <input
                aria-label={`API 基础地址 ${index + 1}`}
                type="url"
                placeholder="https://api.example.com/v1"
                value={p.endpoint}
                onChange={(e) =>
                  update((p) => {
                    p.endpoint = e.target.value;
                  })
                }
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={p.allowLoopbackHttp}
                onChange={(e) =>
                  update((p) => {
                    p.allowLoopbackHttp = e.target.checked;
                  })
                }
              />
              允许本机 HTTP（仅回环 IP）
            </label>
            <button
              type="button"
              disabled={active || !p.keys.length || !p.models.length}
              onClick={() =>
                edit((next) => {
                  next.selection = {
                    providerId: p.id,
                    keyId: p.keys[0]!.id,
                    modelId: p.models[0]!.id,
                  };
                })
              }
            >
              {active ? '当前提供商' : '使用此提供商'}
            </button>
            <button
              type="button"
              onClick={() =>
                edit((next) => {
                  next.providers.splice(index, 1);
                  if (active) next.selection = null;
                })
              }
            >
              删除提供商
            </button>
            <h3 className="mt-4 font-medium">API 密钥</h3>
            {p.keys.map((key, keyIndex) => (
              <div key={key.id} className="my-3 rounded border border-border p-3">
                <label>
                  Key 名称
                  <input
                    aria-label={`Key 名称 ${keyIndex + 1}`}
                    maxLength={100}
                    value={key.name}
                    onChange={(e) =>
                      update((p) => {
                        p.keys[keyIndex]!.name = e.target.value;
                      })
                    }
                  />
                </label>
                <label>
                  API 密钥
                  <input
                    aria-label={`API 密钥 ${keyIndex + 1}`}
                    type="password"
                    autoComplete="off"
                    maxLength={8192}
                    value={credentials[key.id] ?? ''}
                    placeholder={
                      key.hasCredential ? '已保存；留空保留，输入新值替换' : '请输入 API Key'
                    }
                    onChange={(e) => {
                      const next = { ...tokens.current, [key.id]: e.target.value };
                      tokens.current = next;
                      setCredentials(next);
                      changed();
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    edit((next) => {
                      const provider = next.providers[index]!;
                      provider.keys.splice(keyIndex, 1);
                      if (next.selection?.keyId === key.id)
                        next.selection =
                          provider.keys.length && next.selection
                            ? { ...next.selection, keyId: provider.keys[0]!.id }
                            : null;
                    })
                  }
                >
                  删除 Key
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={p.keys.length >= 20}
              onClick={() =>
                update((p) => {
                  p.keys.push({
                    id: crypto.randomUUID(),
                    name: `Key ${p.keys.length + 1}`,
                    hasCredential: false,
                  });
                })
              }
            >
              新增 Key
            </button>
            <h3 className="mt-4 font-medium">模型</h3>
            {p.models.map((model, modelIndex) => (
              <div key={model.id} className="my-3 rounded border border-border p-3">
                <label>
                  模型 ID
                  <input
                    aria-label={`模型 ID ${modelIndex + 1}`}
                    maxLength={128}
                    value={model.model}
                    onChange={(e) =>
                      update((p) => {
                        p.models[modelIndex]!.model = e.target.value;
                      })
                    }
                  />
                </label>
                <label>
                  最大输出 tokens
                  <input
                    aria-label={`最大输出 tokens ${modelIndex + 1}`}
                    type="number"
                    min={128}
                    max={4096}
                    value={model.maxOutputTokens}
                    onChange={(e) =>
                      update((p) => {
                        p.models[modelIndex]!.maxOutputTokens = Number(e.target.value);
                      })
                    }
                  />
                </label>
                <label>
                  请求超时（毫秒）
                  <input
                    aria-label={`请求超时 ${modelIndex + 1}`}
                    type="number"
                    min={100}
                    max={60000}
                    value={model.timeoutMs}
                    onChange={(e) =>
                      update((p) => {
                        p.models[modelIndex]!.timeoutMs = Number(e.target.value);
                      })
                    }
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    edit((next) => {
                      const provider = next.providers[index]!;
                      provider.models.splice(modelIndex, 1);
                      if (next.selection?.modelId === model.id)
                        next.selection =
                          provider.models.length && next.selection
                            ? { ...next.selection, modelId: provider.models[0]!.id }
                            : null;
                    })
                  }
                >
                  删除模型
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={p.models.length >= 50}
              onClick={() =>
                update((p) => {
                  p.models.push({
                    id: crypto.randomUUID(),
                    model: '',
                    maxOutputTokens: 1024,
                    timeoutMs: 15000,
                  });
                })
              }
            >
              新增模型
            </button>
            {active && (
              <div className="mt-4">
                <label>
                  当前 Key
                  <select
                    aria-label="当前 Key"
                    value={config.selection!.keyId}
                    onChange={(e) =>
                      edit((next) => {
                        next.selection!.keyId = e.target.value;
                      })
                    }
                  >
                    {p.keys.map((key, i) => (
                      <option key={key.id} value={key.id}>
                        {key.name || `Key ${i + 1}`}
                        {key.hasCredential ? '' : '（待配置）'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  当前模型
                  <select
                    aria-label="当前模型"
                    value={config.selection!.modelId}
                    onChange={(e) =>
                      edit((next) => {
                        next.selection!.modelId = e.target.value;
                      })
                    }
                  >
                    {p.models.map((model, i) => (
                      <option key={model.id} value={model.id}>
                        {model.model || `模型 ${i + 1}（待配置）`}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
