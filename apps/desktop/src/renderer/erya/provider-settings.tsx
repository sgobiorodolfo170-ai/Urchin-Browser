import { ERYA_CONTEXT_LENGTHS, ERYA_PROTOCOLS } from '../../shared/erya-model-settings';
import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2, Server, Check, KeyRound, Boxes, SlidersHorizontal } from 'lucide-react';
import './provider-settings.css';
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
  const [selectedId, setSelectedId] = useState(data.providers?.config.selection?.providerId ?? '');
  const [tab, setTab] = useState<'keys' | 'models' | 'advanced'>('keys');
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
      setSelectedId(id);
      setTab('keys');
      next.providers.push({
        id,
        name: '自定义提供商',
        endpoint: '',
        protocol: ERYA_PROTOCOLS[0],
        allowLoopbackHttp: false,
        keys: [{ id: keyId, name: 'Key 1', hasCredential: false }],
        models: [{ id: modelId, model: '', maxOutputTokens: 1024, timeoutMs: 15000 }],
      });
      next.selection ??= { providerId: id, keyId, modelId };
    });
  const index = Math.max(
    0,
    config.providers.findIndex((p) => p.id === selectedId),
  );
  const provider = config.providers[index];
  const active = provider?.id === config.selection?.providerId;
  const update = (change: (p: EryaProviderConfig['providers'][number]) => void) =>
    edit((next) => change(next.providers[index]!));
  return (
    <div className="erya-provider-settings">
      <header className="provider-toolbar">
        <div>
          <p>连接兼容 OpenAI 的模型服务</p>
          <span role="status" className="provider-save-status">
            {status}
          </span>
        </div>
        <button
          type="button"
          className="provider-add"
          disabled={config.providers.length >= 20}
          onClick={addProvider}
        >
          <Plus size={14} />
          新增提供商
        </button>
      </header>
      {error && (
        <div role="alert" className="provider-error">
          <p>{error}</p>
          <button type="button" onClick={() => void run.current()}>
            重试自动保存
          </button>
        </div>
      )}
      {!provider ? (
        <div className="provider-empty">
          <Server size={26} />
          <p>尚未添加提供商。</p>
          <span>添加服务地址、密钥和模型，即可与二丫对话。</span>
        </div>
      ) : (
        <div className="provider-layout">
          <nav aria-label="提供商列表" className="provider-list">
            {config.providers.map((p, i) => (
              <button
                type="button"
                key={p.id}
                aria-pressed={p.id === provider.id}
                onClick={() => setSelectedId(p.id)}
              >
                <Server size={15} />
                <span>{p.name || `提供商 ${i + 1}`}</span>
                {config.selection?.providerId === p.id && <Check size={14} aria-label="已启用" />}
              </button>
            ))}
          </nav>
          <section className="provider-editor" aria-label={`提供商 ${index + 1}`}>
            <div className="provider-editor-heading">
              <strong>{provider.name || '未命名提供商'}</strong>
              <div>
                <button
                  type="button"
                  className={active ? 'provider-active' : 'provider-use'}
                  disabled={active || !provider.keys.length || !provider.models.length}
                  onClick={() =>
                    edit((next) => {
                      next.selection = {
                        providerId: provider.id,
                        keyId: (provider.keys.find((k) => k.hasCredential) ?? provider.keys[0])!.id,
                        modelId: (provider.models.find((m) => m.model) ?? provider.models[0])!.id,
                      };
                    })
                  }
                >
                  {active ? (
                    <>
                      <Check size={13} />
                      当前使用
                    </>
                  ) : (
                    '使用此提供商'
                  )}
                </button>
                <button
                  type="button"
                  className="provider-delete"
                  aria-label="删除提供商"
                  title="删除提供商"
                  onClick={() =>
                    edit((next) => {
                      next.providers.splice(index, 1);
                      if (active) next.selection = null;
                    })
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
            <div className="provider-basics">
              <label>
                名称
                <input
                  aria-label={`提供商名称 ${index + 1}`}
                  maxLength={100}
                  value={provider.name}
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
                  value={provider.endpoint}
                  onChange={(e) =>
                    update((p) => {
                      p.endpoint = e.target.value;
                    })
                  }
                />
              </label>
              <label>
                接口协议
                <select
                  aria-label={`接口协议 ${index + 1}`}
                  value={provider.protocol ?? ERYA_PROTOCOLS[0]}
                  onChange={(e) =>
                    update((p) => {
                      p.protocol = e.target.value === 'responses' ? 'responses' : ERYA_PROTOCOLS[0];
                    })
                  }
                >
                  <option value="chat-completions">OpenAI Chat Completions</option>
                  <option value="responses">OpenAI Responses</option>
                </select>
              </label>
            </div>
            {active && (
              <div className="provider-current">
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
                    {provider.keys.map((k, i) => (
                      <option key={k.id} value={k.id}>
                        {k.name || `Key ${i + 1}`}
                        {k.hasCredential ? '' : '（待配置）'}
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
                    {provider.models.map((m, i) => (
                      <option key={m.id} value={m.id}>
                        {m.model || `模型 ${i + 1}（待配置）`}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            <div className="provider-tabs" role="tablist" aria-label="提供商选项">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'keys'}
                onClick={() => setTab('keys')}
              >
                <KeyRound size={14} />
                密钥 <span>{provider.keys.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'models'}
                onClick={() => setTab('models')}
              >
                <Boxes size={14} />
                模型 <span>{provider.models.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'advanced'}
                onClick={() => setTab('advanced')}
              >
                <SlidersHorizontal size={14} />
                高级
              </button>
            </div>
            {tab === 'keys' && (
              <div className="provider-tab-content" role="tabpanel" aria-label="密钥">
                <p className="provider-hint">密钥加密保存；留空保留已存密钥，输入新值替换。</p>
                {provider.keys.map((key, keyIndex) => (
                  <div className="provider-key-row" key={key.id}>
                    <label>
                      名称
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
                      API Key
                      <input
                        aria-label={`API 密钥 ${keyIndex + 1}`}
                        type="password"
                        autoComplete="off"
                        maxLength={8192}
                        value={credentials[key.id] ?? ''}
                        placeholder={key.hasCredential ? '已安全保存 · 输入以替换' : '输入 API Key'}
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
                      className="provider-delete"
                      aria-label="删除 Key"
                      title="删除 Key"
                      onClick={() =>
                        edit((next) => {
                          const p = next.providers[index]!;
                          p.keys.splice(keyIndex, 1);
                          if (next.selection?.keyId === key.id)
                            next.selection = p.keys.length
                              ? { ...next.selection, keyId: p.keys[0]!.id }
                              : null;
                        })
                      }
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="provider-inline-add"
                  disabled={provider.keys.length >= 20}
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
                  <Plus size={14} />
                  新增 Key
                </button>
              </div>
            )}
            {tab === 'models' && (
              <div className="provider-tab-content" role="tabpanel" aria-label="模型">
                <p className="provider-hint">模型 ID 以服务商提供的名称为准。</p>
                {provider.models.map((model, modelIndex) => (
                  <div className="provider-model-row" key={model.id}>
                    <div>
                      <label>
                        模型 ID
                        <input
                          aria-label={`模型 ID ${modelIndex + 1}`}
                          maxLength={128}
                          placeholder="例如 deepseek-chat"
                          value={model.model}
                          onChange={(e) =>
                            update((p) => {
                              p.models[modelIndex]!.model = e.target.value;
                            })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        className="provider-delete"
                        aria-label="删除模型"
                        title="删除模型"
                        onClick={() =>
                          edit((next) => {
                            const p = next.providers[index]!;
                            p.models.splice(modelIndex, 1);
                            if (next.selection?.modelId === model.id)
                              next.selection = p.models.length
                                ? { ...next.selection, modelId: p.models[0]!.id }
                                : null;
                          })
                        }
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                    <details>
                      <summary>模型参数</summary>
                      <div className="provider-model-options">
                        <label>
                          上下文长度
                          <select
                            aria-label={`上下文长度 ${modelIndex + 1}`}
                            value={model.contextLength ?? ''}
                            onChange={(e) =>
                              update((p) => {
                                p.models[modelIndex]!.contextLength = e.target.value
                                  ? Number(e.target.value)
                                  : undefined;
                              })
                            }
                          >
                            <option value="">未指定</option>
                            {model.contextLength &&
                              !(ERYA_CONTEXT_LENGTHS as readonly number[]).includes(
                                model.contextLength,
                              ) && (
                                <option value={model.contextLength}>
                                  {model.contextLength.toLocaleString()} tokens
                                </option>
                              )}
                            {ERYA_CONTEXT_LENGTHS.map((length) => (
                              <option key={length} value={length}>
                                {length >= 1048576 ? `${length / 1048576}M` : `${length / 1024}K`}{' '}
                                tokens
                              </option>
                            ))}
                          </select>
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
                          超时（毫秒）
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
                      </div>
                    </details>
                  </div>
                ))}
                <button
                  type="button"
                  className="provider-inline-add"
                  disabled={provider.models.length >= 50}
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
                  <Plus size={14} />
                  新增模型
                </button>
              </div>
            )}
            {tab === 'advanced' && (
              <div className="provider-tab-content" role="tabpanel" aria-label="高级">
                <label className="provider-http">
                  <input
                    type="checkbox"
                    checked={provider.allowLoopbackHttp}
                    onChange={(e) =>
                      update((p) => {
                        p.allowLoopbackHttp = e.target.checked;
                      })
                    }
                  />
                  允许本机 HTTP（仅回环 IP）
                </label>
                <p className="provider-hint">用于连接本机模型服务。其他地址使用 HTTPS。</p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
