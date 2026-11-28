import { getCurrentWindowId } from '../lib/current-window';
import { EryaConversationHistory } from './conversation-history';
import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronRight, ChevronDown, X, ListChecks, Check, Search } from 'lucide-react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { ERYA_CHAT_SYSTEM } from '../../shared/erya-chat';
import { preview, previewError } from './preview-client';

export function contextParts(data: EryaPreviewData | null | undefined, draft: string) {
  if (data?.outbound) {
    try {
      const body = JSON.parse(data.outbound.body) as {
        messages?: { role: string; content: unknown }[];
      };
      if (body.messages?.length)
        return body.messages.map((m, i, all) => ({
          name:
            m.role === 'system'
              ? '系统指令'
              : i === all.length - 1
                ? '本次输入与所选资料'
                : '历史对话',
          chars:
            typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length,
        }));
    } catch {
      /* 非普通对话请求仍展示实际待发载荷大小。 */
    }
    return [{ name: '本次完整外发载荷', chars: data.outbound.body.length }];
  }
  return [
    { name: '系统指令', chars: ERYA_CHAT_SYSTEM.length },
    {
      name: '最近 4 轮已完成对话',
      chars: (data?.chats ?? [])
        .filter((m) => m.state === 'completed' && m.response)
        .slice(-4)
        .reduce((n, m) => n + m.prompt.length + (m.response?.length ?? 0), 0),
    },
    { name: '当前输入草稿', chars: draft.length },
  ];
}

export function EryaConversationTools({
  data,
  draft,
  label,
  onChange,
  onHistoryExpanded,
  localMode = false,
  onLocalModeChange,
}: {
  data?: EryaPreviewData | null;
  draft: string;
  label?: string;
  onChange?: (data: EryaPreviewData) => void;
  onHistoryExpanded?: (expanded: boolean) => void;
  localMode?: boolean;
  onLocalModeChange?: (local: boolean) => void;
}) {
  const [open, setOpen] = useState<'model' | 'history' | 'actions' | null>(null);
  const [providerMenu, setProviderMenu] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [providerId, setProviderId] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open && !contextOpen) return;
    const close = () => {
      setOpen(null);
      setContextOpen(false);
    };
    const outside = (event: Event) => {
      const target = event.target as Element;
      if (!rootRef.current?.contains(target) && !target.closest('.erya-tools-popup')) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', close);
    };
  }, [open, contextOpen]);
  const [historyStyle, setHistoryStyle] = useState<CSSProperties>({});
  useEffect(() => {
    onHistoryExpanded?.(open === 'history');
    return () => onHistoryExpanded?.(false);
  }, [open, onHistoryExpanded]);
  useLayoutEffect(() => {
    if (open !== 'history') return;
    const composer = rootRef.current?.closest('.erya-composer');
    if (!composer) return;
    const measure = () => {
      const bounds = composer.getBoundingClientRect();
      setHistoryStyle({
        left: bounds.left,
        width: bounds.width,
        bottom: window.innerHeight - bounds.top,
        top: 8,
      });
    };
    measure();
    window.addEventListener('resize', measure);
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(composer);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [open]);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!contextOpen && open !== 'model' && open !== 'actions') return;
    const anchor = rootRef.current;
    if (!anchor) return;
    const measure = () => {
      const bounds = anchor.getBoundingClientRect();
      setFloatingStyle({
        position: 'fixed',
        right: Math.max(8, window.innerWidth - bounds.right),
        bottom: window.innerHeight - bounds.top + 8,
        maxHeight: Math.max(64, Math.min(300, bounds.top - 8)),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    const scroller = anchor.closest('.erya-composer');
    scroller?.addEventListener('scroll', measure);
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(anchor);
    return () => {
      window.removeEventListener('resize', measure);
      scroller?.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [open, contextOpen]);
  const parts = contextParts(data, draft);
  const total = parts.reduce((n, p) => n + p.chars, 0);
  const capacity = data?.model?.settings.contextLength;
  const estimatedTokens = Math.ceil(total / 2);
  const usage = capacity ? Math.min(100, (estimatedTokens / capacity) * 100) : 100;
  const providers = data?.providers?.config.providers ?? [];
  const selected = data?.providers?.config.selection;
  const provider = providers.find((p) => p.id === providerId);
  const select = async (modelId: string) => {
    if (!data?.providers || !provider || busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await preview({
        action: 'model.select',
        workspaceId: data.workspaceId,
        expectedRevision: data.providers.revision,
        providerId: provider.id,
        modelId,
      });
      onChange?.(next);
      onLocalModeChange?.(false);
      setOpen(null);
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      ref={rootRef}
      className="erya-conversation-tools"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (open || contextOpen)) {
          e.stopPropagation();
          setOpen(null);
          setContextOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="erya-session-pill"
        aria-label="查看完整会话"
        aria-expanded={open === 'history'}
        onClick={() => setOpen(open === 'history' ? null : 'history')}
      >
        会话
      </button>
      <button
        type="button"
        aria-label="选择协作内容"
        aria-haspopup="menu"
        aria-expanded={open === 'actions'}
        onClick={() => setOpen(open === 'actions' ? null : 'actions')}
      >
        <ListChecks size={16} />
      </button>
      {open === 'actions' &&
        createPortal(
          <div
            role="menu"
            aria-label="协作内容"
            style={floatingStyle}
            className="erya-tools-popup erya-action-menu"
          >
            {([['bookmark', '选择书签位置']] as const).map(([kind, name]) => (
              <button
                type="button"
                role="menuitem"
                key={kind}
                disabled={busy || !!data?.chatBusy || (localMode && kind !== 'bookmark')}
                onClick={() => {
                  if (!data || !draft.trim()) {
                    setError('请先输入这次需要二丫完成的事项。');
                    return;
                  }
                  setBusy(true);
                  setError('');
                  void preview({
                    action: 'dialogue.prepare',
                    localOnly: localMode,
                    workspaceId: data.workspaceId,
                    kind,
                    goal: draft,
                  })
                    .then((next) => {
                      onChange?.(next);
                      setOpen(null);
                    })
                    .catch((e: unknown) => setError(previewError(e)))
                    .finally(() => setBusy(false));
                }}
              >
                {name}
              </button>
            ))}
          </div>,
          document.body,
        )}
      <div
        className="erya-context-anchor"
        onMouseEnter={() => setContextOpen(true)}
        onMouseLeave={(e) => {
          if (!e.currentTarget.contains(document.activeElement)) setContextOpen(false);
        }}
      >
        <button
          type="button"
          className="erya-context-ring"
          aria-label="上下文使用情况"
          aria-expanded={contextOpen}
          onFocus={() => setContextOpen(true)}
          onBlur={() => setContextOpen(false)}
          onClick={() => setContextOpen(!contextOpen)}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <circle
              cx="12"
              cy="12"
              r="9"
              fill="none"
              stroke="var(--color-border)"
              strokeWidth="3"
            />
            {parts.map((p, i) => (
              <circle
                key={i}
                cx="12"
                cy="12"
                r="9"
                fill="none"
                stroke={['#7c83ef', '#53b6a5', '#e6ad58'][i % 3]}
                strokeWidth="3"
                pathLength="100"
                strokeDasharray={`${total ? (p.chars / total) * 100 : 0} 100`}
                strokeDashoffset={
                  (-parts.slice(0, i).reduce((n, x) => n + x.chars, 0) / (total || 1)) * 100
                }
                transform="rotate(-90 12 12)"
              />
            ))}
          </svg>
        </button>
        {contextOpen &&
          createPortal(
            <div
              style={floatingStyle}
              className="erya-tools-popup erya-context-popup"
              role="tooltip"
            >
              <header>
                <strong>上下文容量</strong>
                <span>
                  ≈{estimatedTokens.toLocaleString()} /{' '}
                  {capacity ? capacity.toLocaleString() : '未知'}
                  {capacity ? ` (${((estimatedTokens / capacity) * 100).toFixed(1)}%)` : ''}
                </span>
              </header>
              <div className="erya-context-bar" aria-label="当前上下文构成">
                {parts.map((p, i) => (
                  <span
                    key={i}
                    style={{
                      width: `${total ? (p.chars / total) * usage : 0}%`,
                      background: ['#1685ff', '#559fff', '#89bcff', '#b1d2ff'][i % 4],
                    }}
                  />
                ))}
              </div>
              <ul>
                {parts.map((p, i) => (
                  <li key={i}>
                    <span
                      className="erya-context-dot"
                      style={{ background: ['#1685ff', '#559fff', '#89bcff', '#b1d2ff'][i % 4] }}
                    />
                    <span>{p.name}</span>
                    <b>{total ? ((p.chars / total) * 100).toFixed(1) : '0.0'}%</b>
                  </li>
                ))}
              </ul>
              <footer>
                <span>平均缓存命中率</span>
                <span>—</span>
              </footer>
              <small>Token 数为估算</small>
            </div>,
            document.body,
          )}
      </div>
      <button
        type="button"
        className="erya-composer-model"
        aria-label="选择二丫模型"
        aria-haspopup="menu"
        aria-expanded={open === 'model'}
        onClick={() => {
          setOpen(open === 'model' ? null : 'model');
          setProviderId(selected?.providerId ?? providers[0]?.id ?? '');
          setProviderMenu(false);
          setModelQuery('');
        }}
        disabled={busy}
      >
        {label ?? '本地模式'}
        <ChevronDown size={12} />
      </button>
      {open === 'model' &&
        createPortal(
          <div
            style={floatingStyle}
            className="erya-tools-popup erya-model-menu"
            aria-label="提供商与模型"
          >
            <div className="erya-model-main">
              <button
                type="button"
                className="erya-provider-trigger"
                aria-label="切换模型提供商"
                aria-haspopup="menu"
                aria-expanded={providerMenu}
                onClick={() => setProviderMenu((value) => !value)}
              >
                <span>{localMode ? '本地收藏模式' : (provider?.name ?? '选择提供商')}</span>
                <ChevronRight size={14} />
              </button>
              <hr />
              <label className="erya-model-search">
                <span>模型</span>
                <Search size={13} />
                <input
                  aria-label="搜索模型"
                  placeholder="搜索模型…"
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                />
              </label>
              <div
                role="menu"
                aria-label={`${provider?.name ?? ''}模型`}
                className="erya-model-options"
              >
                {provider?.models
                  .filter((m) => m.model.toLowerCase().includes(modelQuery.toLowerCase()))
                  .map((m) => {
                    const checked =
                      !localMode &&
                      selected?.providerId === provider.id &&
                      selected.modelId === m.id;
                    return (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={checked}
                        key={m.id}
                        disabled={
                          busy ||
                          !!data?.chatBusy ||
                          !!data?.outbound ||
                          !m.model.trim() ||
                          !provider.keys.some((k) => k.hasCredential)
                        }
                        onClick={() => void select(m.id)}
                      >
                        <span>{m.model || '未配置模型'}</span>
                        {checked && <Check size={14} />}
                      </button>
                    );
                  })}
                {!provider?.models.some((m) =>
                  m.model.toLowerCase().includes(modelQuery.toLowerCase()),
                ) && <p>暂无模型</p>}
              </div>
            </div>
            {providerMenu && (
              <div className="erya-provider-menu" role="menu" aria-label="提供商">
                {onLocalModeChange && (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={localMode}
                    disabled={!!data?.chatBusy || !!data?.outbound}
                    onClick={() => {
                      onLocalModeChange(true);
                      setOpen(null);
                    }}
                  >
                    本地收藏模式{localMode && <Check size={14} />}
                  </button>
                )}
                {providers.map((p) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={p.id}
                    aria-haspopup="menu"
                    aria-expanded={provider?.id === p.id}
                    onClick={() => {
                      setProviderId(p.id);
                      setProviderMenu(false);
                      setModelQuery('');
                    }}
                  >
                    <span>
                      {p.name || '未命名提供商'} <small>API</small>
                    </span>
                    {selected?.providerId === p.id && !localMode && <Check size={14} />}
                  </button>
                ))}
                <hr />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void (async () => {
                      await window.urchin.invoke('tab.create', {
                        windowId: await getCurrentWindowId(),
                        url: 'urchin://settings?tab=ai',
                        active: true,
                      });
                      setOpen(null);
                    })().catch((e) => setError(previewError(e)));
                  }}
                >
                  管理模型
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
      {open === 'history' &&
        createPortal(
          <section
            style={historyStyle}
            className="erya-tools-popup erya-history-popup"
            role="dialog"
            aria-label="完整会话"
          >
            <header>
              <strong>完整会话</strong>
              <button type="button" aria-label="关闭完整会话" onClick={() => setOpen(null)}>
                <X size={16} />
              </button>
            </header>
            <EryaConversationHistory data={data} onChange={onChange} />
          </section>,
          document.body,
        )}
      {error && (
        <p role="alert" className="erya-composer-error">
          {error}
        </p>
      )}
    </div>
  );
}
