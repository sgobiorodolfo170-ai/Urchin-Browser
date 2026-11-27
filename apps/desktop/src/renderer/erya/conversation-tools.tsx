import { EryaConversationHistory } from './conversation-history';
import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { FileText, ChevronRight, ChevronDown, X, ListChecks } from 'lucide-react';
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
  const [providerId, setProviderId] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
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
        bottom: window.innerHeight - bounds.top + 8,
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
        aria-label="查看完整会话"
        aria-expanded={open === 'history'}
        onClick={() => setOpen(open === 'history' ? null : 'history')}
      >
        <FileText size={16} />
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
            {(
              [
                ['bookmark', '选择书签位置'],
                ['calendar-read', '日历读取范围'],
                ['calendar-write', '日历操作范围'],
                ['canvas-layout', '便签布局选区'],
                ['canvas-summary', '便签总结来源'],
                ['mail-workflow', '邮件生成笔记、任务与日程'],
              ] as const
            ).map(([kind, name]) => (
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
              <strong>当前上下文构成</strong>
              <p>
                {data?.outbound
                  ? '本次待批准请求的实际内容'
                  : '下次普通对话预估（发送时按大小裁剪）'}
              </p>
              <ul>
                {parts.map((p, i) => (
                  <li key={i}>
                    {p.name}：{p.chars.toLocaleString()} 字符
                  </li>
                ))}
              </ul>
              <p>
                合计 {total.toLocaleString()} 字符，约 {Math.ceil(total / 2).toLocaleString()}{' '}
                tokens（粗估）。模型容量未知，环形表示内容占比。
              </p>
              <p>项目资料按当前模式与授权范围读取；日期和选区在对话选择卡中补充。</p>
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
          setProviderId(selected?.providerId ?? '');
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
            <div role="menu" aria-label="提供商">
              {onLocalModeChange && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={localMode}
                  disabled={!!data?.chatBusy}
                  onClick={() => {
                    onLocalModeChange(true);
                    setOpen(null);
                  }}
                >
                  本地收藏模式
                </button>
              )}
              {providers.length ? (
                providers.map((p) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={p.id}
                    aria-haspopup="menu"
                    aria-expanded={provider?.id === p.id}
                    onClick={() => setProviderId(p.id)}
                  >
                    {p.name || '未命名提供商'}
                    <ChevronRight size={12} />
                  </button>
                ))
              ) : (
                <p>请在设置 → 二丫中添加提供商。</p>
              )}
            </div>
            {provider && (
              <div role="menu" aria-label={`${provider.name}模型`}>
                {provider.models.map((m) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={
                      !localMode &&
                      selected?.providerId === provider.id &&
                      selected.modelId === m.id
                    }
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
                    {m.model || '未配置模型'}
                  </button>
                ))}
                {!provider.keys.some((k) => k.hasCredential) && <p>请先配置此提供商密钥。</p>}
                {(data?.chatBusy === true || data?.outbound != null) && (
                  <p>当前请求结束后可切换模型。</p>
                )}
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
