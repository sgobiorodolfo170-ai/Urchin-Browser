import { EryaMarkdown } from './markdown';
import { EryaTaskHistoryControls } from './task-history-controls';
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Copy, MoreHorizontal, Pencil, Pin, PinOff, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import {
  normalizeSessionListWidth,
  resizeSessionListWidth,
  sessionListBounds,
  SESSION_SPLITTER_WIDTH,
} from './conversation-layout';
import './conversation-history.css';
import './raised-surface.css';

const SESSION_LIST_WIDTH_KEY = 'erya.sessionListWidth';
function readSessionListWidth(): number {
  try {
    const raw = localStorage.getItem(SESSION_LIST_WIDTH_KEY);
    return normalizeSessionListWidth(raw === null ? undefined : Number(raw), 800);
  } catch {
    return normalizeSessionListWidth(undefined, 800);
  }
}

interface Turn {
  id: string;
  messageId: string;
  prompt: string;
  reply: string;
}

function HistoryAction({
  label,
  title,
  icon,
  onClick,
  disabled = false,
  copied = false,
}: {
  label: string;
  title: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  copied?: boolean;
}) {
  return (
    <button
      type="button"
      className="erya-history-action"
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      {copied && <small>已复制</small>}
    </button>
  );
}

export function EryaConversationHistory({
  data,
  onChange,
  onSessionChange,
  onEditPrompt,
  onRetry,
  onDeleteMessage,
  onSessionDelete,
  onSessionPin,
  sessionChanging = false,
}: {
  data?: EryaPreviewData | null;
  onChange?: (data: EryaPreviewData) => void;
  onSessionChange?: (sessionId?: string) => Promise<void>;
  onEditPrompt?: (prompt: string) => void;
  onRetry?: (prompt: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void>;
  onSessionDelete?: (sessionId: string) => Promise<void>;
  onSessionPin?: (sessionId: string, pinned: boolean) => Promise<void>;
  sessionChanging?: boolean;
}) {
  // 会话列表保持即时更新；正文 Markdown 较重时由 React 延迟渲染，避免切换时整块卡住。
  const deferredData = useDeferredValue(data);
  const turns: Turn[] = (deferredData?.chats ?? []).map((m) => ({
    id: 'chat:' + m.id,
    messageId: m.id,
    prompt: m.prompt,
    reply:
      m.response ??
      m.error ??
      (m.state === 'awaiting_approval'
        ? '等待外发确认'
        : m.state === 'running'
          ? '正在回复…'
          : '已取消'),
  }));
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const turnRefs = useRef(new Map<string, HTMLElement>());
  const [active, setActive] = useState(0);
  const [lens, setLens] = useState<number | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [previewStyle, setPreviewStyle] = useState<CSSProperties>({});
  const [listWidth, setListWidth] = useState(readSessionListWidth);
  const [containerWidth, setContainerWidth] = useState(800);
  const [dragging, setDragging] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState('');
  const [sessionMenuId, setSessionMenuId] = useState<string | null>(null);
  const [sessionActionId, setSessionActionId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [turnError, setTurnError] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;
  const sessions = data?.chatSessions ?? [];
  const activeSessionId = data?.activeChatSessionId;
  const activeSessionTitle =
    sessions.find((session) => session.id === activeSessionId)?.title ?? '会话';
  const highlightedSessionId = pendingSessionId ?? activeSessionId;
  useEffect(() => {
    if (pendingSessionId && activeSessionId === pendingSessionId) setPendingSessionId(null);
  }, [activeSessionId, pendingSessionId]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepPreview = () => clearTimeout(closeTimer.current);
  const closePreview = () => {
    keepPreview();
    closeTimer.current = setTimeout(() => {
      setLens(null);
      setPreviewIndex(null);
    }, 180);
  };
  useEffect(
    () => () => {
      clearTimeout(closeTimer.current);
      clearTimeout(copyTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!sessionMenuId) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest('.erya-session-row')) setSessionMenuId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSessionMenuId(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [sessionMenuId]);
  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width <= 0) return;
      setContainerWidth(width);
      setListWidth((current) => normalizeSessionListWidth(current, width));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setActive(0);
    setLens(null);
    setPreviewIndex(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeSessionId]);
  const saveListWidth = (width: number) => {
    try {
      localStorage.setItem(SESSION_LIST_WIDTH_KEY, String(width));
    } catch {
      /* 存储不可用时仅在本次展开期间生效。 */
    }
  };
  const finishResize = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    saveListWidth(listWidthRef.current);
  };
  const changeSession = async (sessionId?: string) => {
    if (!onSessionChange || sessionBusy || sessionChanging || data?.chatBusy) return;
    setSessionBusy(true);
    setSessionError('');
    setPendingSessionId(sessionId ?? null);
    try {
      await onSessionChange(sessionId);
    } catch {
      setPendingSessionId(null);
      setSessionError('操作未完成，请重试。');
    } finally {
      setSessionBusy(false);
    }
  };
  const turnBusy = !!data?.chatBusy || sessionChanging || !!deletingId;
  const copyText = (text: string, key: string) => {
    if (!navigator.clipboard?.writeText) {
      setTurnError('当前环境不支持复制到剪贴板。');
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setTurnError('');
        setCopiedKey(key);
        clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedKey(null), 1600);
      },
      () => setTurnError('复制失败，请手动选择文本。'),
    );
  };
  const removeTurn = async (messageId: string) => {
    if (!onDeleteMessage || deletingId) return;
    setDeletingId(messageId);
    setTurnError('');
    try {
      await onDeleteMessage(messageId);
    } catch {
      setTurnError('删除失败，请重试。');
    } finally {
      setDeletingId(null);
    }
  };
  const removeSession = async (sessionId: string) => {
    if (!onSessionDelete || sessionBusy) return;
    setSessionBusy(true);
    setSessionActionId(sessionId);
    setSessionError('');
    try {
      await onSessionDelete(sessionId);
      setSessionMenuId(null);
    } catch {
      setSessionError('删除会话失败，请重试。');
    } finally {
      setSessionActionId(null);
      setSessionBusy(false);
    }
  };
  const toggleSessionPin = async (sessionId: string, pinned: boolean) => {
    if (!onSessionPin || sessionBusy) return;
    setSessionBusy(true);
    setSessionActionId(sessionId);
    setSessionError('');
    try {
      await onSessionPin(sessionId, pinned);
      setSessionMenuId(null);
    } catch {
      setSessionError('置顶操作失败，请重试。');
    } finally {
      setSessionActionId(null);
      setSessionBusy(false);
    }
  };
  const current = previewIndex === null ? undefined : turns[previewIndex];
  useLayoutEffect(() => {
    if (previewIndex === null) return;
    const rail = railRef.current;
    // 会话区已并入输入弹窗：预览相对弹窗本体右缘定位（落在气泡预留带内）。
    const panel = rail?.closest('.erya-composer');
    if (!rail || !panel) return;
    const bounds = rail.getBoundingClientRect(),
      panelBounds = panel.getBoundingClientRect();
    setPreviewStyle({
      left: panelBounds.right + 8,
      top: Math.max(
        8,
        Math.min(
          window.innerHeight - 248,
          bounds.top + ((previewIndex + 0.5) / Math.max(1, turns.length)) * bounds.height - 60,
        ),
      ),
    });
  }, [previewIndex, turns.length]);
  const reveal = (index: number) => {
    keepPreview();
    setLens(index);
    setPreviewIndex(index);
  };
  const jump = (index: number) => {
    setActive(index);
    turnRefs.current.get(turns[index]!.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const neighbors =
    lens === null
      ? []
      : turns
          .map((turn, index) => ({ turn, index }))
          .slice(
            Math.max(0, Math.min(lens - 2, turns.length - 5)),
            Math.max(0, Math.min(lens - 2, turns.length - 5)) + 5,
          );
  const bounds = sessionListBounds(containerWidth);
  return (
    <div
      ref={bodyRef}
      className={`erya-history-body${dragging ? ' erya-history-resizing' : ''}`}
      style={{
        gridTemplateColumns: `${listWidth}px ${SESSION_SPLITTER_WIDTH}px minmax(${bounds.historyMinimum}px, 1fr)`,
      }}
    >
      <aside
        className="erya-session-list"
        aria-label="会话列表"
        aria-busy={sessionBusy || sessionChanging}
      >
        <header className="erya-session-list-header">
          <span>会话</span>
          <button
            type="button"
            aria-label="新建会话"
            title="新建会话"
            disabled={
              !data || !onSessionChange || sessionBusy || sessionChanging || !!data.chatBusy
            }
            onClick={() => void changeSession()}
          >
            <Plus size={16} />
          </button>
        </header>
        <div className="erya-session-list-scroll">
          {!sessions.length && <p>暂无会话</p>}
          {!!sessions.length && (
            <ul>
              {sessions.map((session) => (
                <li className="erya-session-row" key={session.id}>
                  <button
                    type="button"
                    className="erya-session-item"
                    aria-label={`切换到会话：${session.title}`}
                    aria-current={session.id === highlightedSessionId ? 'true' : undefined}
                    aria-disabled={
                      sessionBusy || sessionChanging || !!data?.chatBusy ? 'true' : undefined
                    }
                    onClick={() => void changeSession(session.id)}
                  >
                    <span>
                      {session.pinned && <Pin size={11} aria-label="已置顶" />}
                      {session.title}
                    </span>
                    <small>
                      {session.messageCount ? `${session.messageCount} 条消息` : '暂无消息'}
                    </small>
                  </button>
                  <button
                    type="button"
                    className="erya-session-more"
                    aria-label={`会话操作：${session.title}`}
                    title="更多操作"
                    aria-expanded={sessionMenuId === session.id ? 'true' : undefined}
                    disabled={sessionBusy || sessionChanging || !!data?.chatBusy}
                    onClick={() =>
                      setSessionMenuId((current) => (current === session.id ? null : session.id))
                    }
                  >
                    <MoreHorizontal size={15} />
                  </button>
                  {sessionMenuId === session.id && (
                    <div className="erya-session-menu" role="menu" aria-label="会话操作">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!onSessionDelete || sessionActionId === session.id}
                        onClick={() => void removeSession(session.id)}
                      >
                        <Trash2 size={13} />
                        删除
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!onSessionPin || sessionActionId === session.id}
                        onClick={() => void toggleSessionPin(session.id, !session.pinned)}
                      >
                        {session.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                        {session.pinned ? '取消置顶' : '置顶'}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {sessionError && (
            <p role="alert" className="erya-session-error">
              {sessionError}
            </p>
          )}
        </div>
      </aside>
      <div
        role="separator"
        aria-label="调整会话列表宽度"
        aria-orientation="vertical"
        aria-valuemin={bounds.minimum}
        aria-valuemax={bounds.maximum}
        aria-valuenow={listWidth}
        tabIndex={0}
        className="erya-session-splitter"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: listWidthRef.current,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (drag?.pointerId !== event.pointerId) return;
          const next = resizeSessionListWidth(
            drag.startWidth,
            event.clientX - drag.startX,
            containerWidth,
          );
          listWidthRef.current = next;
          setListWidth(next);
        }}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onLostPointerCapture={finishResize}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 48 : 16;
          const delta =
            event.key === 'ArrowLeft'
              ? -step
              : event.key === 'ArrowRight'
                ? step
                : event.key === 'Home'
                  ? -containerWidth
                  : event.key === 'End'
                    ? containerWidth
                    : 0;
          if (!delta) return;
          event.preventDefault();
          const next = resizeSessionListWidth(listWidthRef.current, delta, containerWidth);
          listWidthRef.current = next;
          setListWidth(next);
          saveListWidth(next);
        }}
      >
        <span />
      </div>
      <div className="erya-history-content">
        <header className="erya-history-title">
          <h1>{activeSessionTitle}</h1>
        </header>
        <div
          className="erya-history-scroll"
          ref={scrollRef}
          onScroll={() => {
            const scroller = scrollRef.current;
            if (!scroller) return;
            const index = turns.findIndex((turn) => {
              const node = turnRefs.current.get(turn.id);
              return node && node.offsetTop + node.offsetHeight > scroller.scrollTop + 8;
            });
            if (index >= 0) setActive(index);
          }}
        >
          {deferredData && <EryaTaskHistoryControls data={deferredData} onChange={onChange} />}
          {!turns.length && <p>暂无会话</p>}
          {turns.map((turn, index) => (
            <article
              className="erya-history-turn"
              key={turn.id}
              aria-label={`第 ${index + 1} 轮会话`}
              ref={(node) => {
                if (node) turnRefs.current.set(turn.id, node);
                else turnRefs.current.delete(turn.id);
              }}
            >
              <div className="erya-history-group erya-history-group-user">
                <div className="erya-history-message erya-history-user" aria-label="用户消息">
                  <EryaMarkdown source={turn.prompt} />
                </div>
                <div className="erya-history-actions" aria-label={`第 ${index + 1} 轮用户消息操作`}>
                  <HistoryAction
                    label={`删除第 ${index + 1} 轮对话`}
                    title="删除这一轮对话"
                    icon={<Trash2 size={14} />}
                    disabled={turnBusy || !onDeleteMessage}
                    onClick={() => void removeTurn(turn.messageId)}
                  />
                  <HistoryAction
                    label={`编辑第 ${index + 1} 轮提示词`}
                    title="编辑并重新发送"
                    icon={<Pencil size={14} />}
                    disabled={turnBusy || !onEditPrompt}
                    onClick={() => onEditPrompt?.(turn.prompt)}
                  />
                  <HistoryAction
                    label={`复制第 ${index + 1} 轮提示词`}
                    title="复制提示词"
                    icon={<Copy size={14} />}
                    copied={copiedKey === `prompt:${turn.messageId}`}
                    onClick={() => copyText(turn.prompt, `prompt:${turn.messageId}`)}
                  />
                </div>
              </div>
              <div className="erya-history-group erya-history-group-assistant">
                <div className="erya-history-message erya-history-assistant" aria-label="二丫回复">
                  <EryaMarkdown source={turn.reply} />
                </div>
                <div className="erya-history-actions" aria-label={`第 ${index + 1} 轮二丫回复操作`}>
                  <HistoryAction
                    label={`删除第 ${index + 1} 轮对话`}
                    title="删除这一轮对话"
                    icon={<Trash2 size={14} />}
                    disabled={turnBusy || !onDeleteMessage}
                    onClick={() => void removeTurn(turn.messageId)}
                  />
                  <HistoryAction
                    label={`重试第 ${index + 1} 轮回复`}
                    title="用同一提示词重新生成"
                    icon={<RotateCcw size={14} />}
                    disabled={turnBusy || !onRetry}
                    onClick={() => onRetry?.(turn.prompt)}
                  />
                  <HistoryAction
                    label={`复制第 ${index + 1} 轮回复`}
                    title="复制回复"
                    icon={<Copy size={14} />}
                    copied={copiedKey === `reply:${turn.messageId}`}
                    onClick={() => copyText(turn.reply, `reply:${turn.messageId}`)}
                  />
                </div>
              </div>
            </article>
          ))}
          {turnError && (
            <p role="alert" className="erya-history-error">
              {turnError}
            </p>
          )}
        </div>
        {turns.length > 0 && (
          <nav
            className="erya-prompt-rail"
            aria-label="提示词定位"
            ref={railRef}
            style={{ height: `${Math.min(160, turns.length * 5)}px` }}
            onMouseLeave={closePreview}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) {
                closePreview();
              }
            }}
            onMouseMove={(e) => {
              if ((e.target as HTMLElement).closest('.erya-prompt-lens')) return;
              const bounds = e.currentTarget.getBoundingClientRect();
              const index = Math.max(
                0,
                Math.min(
                  turns.length - 1,
                  Math.floor(
                    ((e.clientY - bounds.top) / Math.max(1, bounds.height)) * turns.length,
                  ),
                ),
              );
              reveal(index);
            }}
          >
            <div className="erya-prompt-bars">
              {turns.map((turn, index) => (
                <button
                  type="button"
                  className="erya-prompt-bar"
                  key={turn.id}
                  aria-label={`定位第 ${index + 1} 条提示词`}
                  aria-current={active === index ? 'location' : undefined}
                  onFocus={() => reveal(index)}
                  onClick={() => jump(index)}
                >
                  <span style={{ width: `${Math.min(100, 35 + turn.prompt.length)}%` }} />
                </button>
              ))}
            </div>
            {lens !== null && (
              <div
                className="erya-prompt-lens"
                aria-label="放大提示词定位"
                style={{
                  top:
                    turns.length * 5 < 116
                      ? '50%'
                      : `clamp(58px, ${((lens + 0.5) / turns.length) * 100}%, calc(100% - 58px))`,
                }}
              >
                {neighbors.map(({ turn, index }) => (
                  <button
                    type="button"
                    key={turn.id}
                    aria-label={`跳转第 ${index + 1} 条提示词`}
                    aria-current={active === index ? 'location' : undefined}
                    onMouseEnter={() => setPreviewIndex(index)}
                    onFocus={() => setPreviewIndex(index)}
                    onClick={() => jump(index)}
                  >
                    <small>{index + 1}</small>
                    <span style={{ width: `${Math.min(100, 35 + turn.prompt.length)}%` }} />
                  </button>
                ))}
              </div>
            )}
          </nav>
        )}
      </div>
      {current &&
        createPortal(
          <aside
            className="erya-prompt-preview"
            role="tooltip"
            aria-label="提示词预览"
            style={previewStyle}
            tabIndex={0}
            onMouseEnter={keepPreview}
            onMouseLeave={closePreview}
            onFocus={keepPreview}
            onBlur={closePreview}
          >
            <small>第 {previewIndex! + 1} 条提示词</small>
            <EryaMarkdown source={current.prompt} />
          </aside>,
          document.body,
        )}
    </div>
  );
}
