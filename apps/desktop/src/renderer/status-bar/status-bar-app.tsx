import { EryaPolicyControls } from '../erya/policy-controls';
import { EryaModelPanel } from '../erya/model-panel';
import { EryaTaskApprovals } from '../erya/task-approvals';
import { EryaDialogueCard } from '../erya/dialogue-card';
/**
 * 标题栏地址栏渲染入口（独立透明子窗口加载 ?view=statusbar）。
 *
 * 不挂载完整 App——状态由主渲染进程经主进程中转同步；用户动作回传主渲染进程。
 * 页面背景透明，仅渲染地址栏卡片与其下方展开的面板，透出底层主窗口。
 */
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { StatusBar } from './status-bar';
import type { StatusBarState, StatusBarAction } from '@urchin/ipc-contract';
import { createLogger } from '../lib/logger';
import { preview, previewError } from '../erya/preview-client';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import '../erya/erya.css';

const log = createLogger('status-bar');

/** 建议面板额外高度（与主进程 computeStatusBarBounds 常量对齐） */
const SUGGESTIONS_PANEL_HEIGHT = 332;
/** toast 额外高度 */
const TOAST_PANEL_HEIGHT = 44;

const DEFAULT_STATE: StatusBarState = {
  visible: false,
  url: '',
  loading: false,
  securityState: 'insecure',
  canGoBack: false,
  canGoForward: false,
  reloadDisabled: true,
  bookmarkSaved: false,
  bookmarkable: false,
  screenshotDisabled: true,
  clipDisabled: true,
  translateActive: false,
  translateDisabled: true,
  searchEngine: 'duckduckgo',
  suggestions: [],
  toast: null,
  theme: 'light',
};

export function StatusBarRoot() {
  const [state, setState] = useState<StatusBarState>(DEFAULT_STATE);
  const [focused, setFocused] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatches, setFindMatches] = useState<number | null>(null);
  const [eryaMode, setEryaMode] = useState(false),
    [erya, setErya] = useState<EryaPreviewData | null>(null),
    [eryaError, setEryaError] = useState('');
  const [modelChoice, setModelChoice] = useState<{ revision: string | null; enabled: boolean }>({
    revision: null,
    enabled: false,
  });
  const [sessionChanging, setSessionChanging] = useState(false);
  // 普通模式下地址栏宿主（含卡片）的像素宽度。二丫模式会让原生窗口向右扩展 248px
  // 承载提示词预览，此值用于把卡片布局宽度钉在普通模式的基准上，避免点击二丫按钮
  // 时因窗口加宽导致卡片重排而闪动（2026-12-09 用户指令）。
  const [chromeWidth, setChromeWidth] = useState<number | null>(null);
  const hadEryaModeRef = useRef(false);
  const eryaMutation = useRef(0);
  const sessionActionPending = useRef(false);
  const modelRevision = erya?.model?.revision ?? null;
  const useModel = modelChoice.revision === modelRevision ? modelChoice.enabled : !!modelRevision;
  const setUseModel = (enabled: boolean) => setModelChoice({ revision: modelRevision, enabled });
  useEffect(() => {
    if (!eryaMode) return;
    let alive = true,
      pending = false;
    const refresh = async () => {
      if (pending || sessionActionPending.current) return;
      pending = true;
      const mutation = eryaMutation.current;
      try {
        const next = await preview({ action: 'context' });
        if (alive && mutation === eryaMutation.current)
          setErya((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
          );
      } catch (e) {
        if (alive) setEryaError(previewError(e));
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [eryaMode]);
  const toggleErya = () => {
    setEryaMode((mode) => !mode);
    setEryaError('');
  };
  const sendErya = async (
    prompt: string,
    key: string,
    attachments?: import('../../shared/erya-attachments').EryaAttachment[],
  ) => {
    if (!erya) throw Error('STATE');
    if (sessionActionPending.current) throw Error('STATE');
    sessionActionPending.current = true;
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview({
        action: 'chat.send',
        attachments,
        chatSessionId: erya.activeChatSessionId,
        workspaceId: erya.workspaceId,
        policyRevision: erya.policy?.revision,
        modelRevision: useModel ? erya.model?.revision : undefined,
        localOnly: !useModel,
        prompt,
        idempotencyKey: key,
      });
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
      throw error;
    } finally {
      sessionActionPending.current = false;
    }
  };
  const changeEryaSession = async (sessionId?: string) => {
    if (!erya || sessionActionPending.current) throw Error('STATE');
    sessionActionPending.current = true;
    setSessionChanging(true);
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview(
        sessionId
          ? {
              action: 'chat.session.select',
              workspaceId: erya.workspaceId,
              chatSessionId: sessionId,
            }
          : { action: 'chat.session.create', workspaceId: erya.workspaceId },
      );
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
      throw error;
    } finally {
      sessionActionPending.current = false;
      setSessionChanging(false);
    }
  };
  const retryErya = async (prompt: string) => {
    if (!erya || sessionActionPending.current) return;
    sessionActionPending.current = true;
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview({
        action: 'chat.send',
        chatSessionId: erya.activeChatSessionId,
        workspaceId: erya.workspaceId,
        policyRevision: erya.policy?.revision,
        modelRevision: useModel ? erya.model?.revision : undefined,
        localOnly: !useModel,
        prompt,
        idempotencyKey: crypto.randomUUID(),
      });
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
    } finally {
      sessionActionPending.current = false;
    }
  };
  const deleteEryaMessage = async (messageId: string) => {
    if (!erya || sessionActionPending.current) throw Error('STATE');
    sessionActionPending.current = true;
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview({
        action: 'chat.message.delete',
        chatSessionId: erya.activeChatSessionId,
        workspaceId: erya.workspaceId,
        messageId,
      });
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
      throw error;
    } finally {
      sessionActionPending.current = false;
    }
  };
  const deleteEryaSession = async (sessionId: string) => {
    if (!erya || sessionActionPending.current) throw Error('STATE');
    sessionActionPending.current = true;
    setSessionChanging(true);
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview({
        action: 'chat.session.delete',
        workspaceId: erya.workspaceId,
        chatSessionId: sessionId,
      });
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
      throw error;
    } finally {
      sessionActionPending.current = false;
      setSessionChanging(false);
    }
  };
  const pinEryaSession = async (sessionId: string, pinned: boolean) => {
    if (!erya || sessionActionPending.current) throw Error('STATE');
    sessionActionPending.current = true;
    setEryaError('');
    const mutation = ++eryaMutation.current;
    try {
      const next = await preview({
        action: 'chat.session.pin',
        workspaceId: erya.workspaceId,
        chatSessionId: sessionId,
        pinned,
      });
      if (mutation === eryaMutation.current) setErya(next);
    } catch (error) {
      setEryaError(previewError(error));
      throw error;
    } finally {
      sessionActionPending.current = false;
    }
  };

  // 取缓存状态 + 订阅后续更新
  useEffect(() => {
    let cancelled = false;
    void window.urchin
      .invoke('ui.statusbar.getState', {})
      .then((res) => {
        if (!cancelled && res) {
          setState(res as StatusBarState);
        }
      })
      .catch((e) => {
        log.error('statusbar getState failed:', e);
      });
    const off = window.urchin.on('ui.statusbar.state', (payload) => {
      if (cancelled) return;
      setState(payload as StatusBarState);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  useEffect(() => {
    const off = window.urchin.on('ui.find.state', (payload) => {
      const open = (payload as { open?: boolean }).open === true;
      setFindOpen(open);
      if (open) {
        setFindQuery('');
        setFindMatches(null);
      }
    });
    return off;
  }, []);

  // 主进程要求打开二丫模式（右键「问二丫」）：外发确认卡与回复进度只在二丫输入区展示。
  // error 为主进程同步的失败错误码（如未配置模型、二丫忙碌），在输入区提示。
  useEffect(() => {
    const off = window.urchin.on('ui.statusbar.erya.open', (payload) => {
      setEryaMode(true);
      const code = (payload as { error?: string } | undefined)?.error;
      setEryaError(code ? previewError(Error(code)) : '');
    });
    return off;
  }, []);

  // 主题：直接设置 <html data-theme>，使 globals/tokens 变量生效
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.theme);
  }, [state.theme]);

  // 窗口标题（便于 E2E / a11y 识别悬浮层）
  useEffect(() => {
    document.title = 'Urchin Status Bar';
    document.documentElement.dataset.window = 'statusbar';
  }, []);

  // 记录普通模式下的宿主宽度并钉住卡片布局（见 chromeWidth 注释）。
  // - 普通模式：跟随窗口 resize 更新（用户拖动主窗口时地址栏仍贴合）。
  // - 二丫模式：不监听、不更新，保持进入前的基准宽度，于是卡片宽度不随窗口右扩 248px 变化。
  // - 退出二丫后延迟再校准，等待主进程把窗口缩回基准宽度（IPC 异步），避免读到尚未缩回的宽度。
  useEffect(() => {
    if (eryaMode) {
      hadEryaModeRef.current = true;
      return;
    }
    const measure = () => setChromeWidth(window.innerWidth);
    if (!hadEryaModeRef.current) measure();
    const timer = setTimeout(measure, 260);
    window.addEventListener('resize', measure);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', measure);
    };
  }, [eryaMode]);

  const runFind = async (forward: boolean, query = findQuery): Promise<void> => {
    const result = (await window.urchin.invoke('ui.find.query', { query, forward })) as {
      matches: number;
    };
    setFindMatches(result.matches);
  };

  const closeFind = (): void => {
    setFindOpen(false);
    setFindQuery('');
    setFindMatches(null);
    void window.urchin.invoke('ui.find.close', {}).catch((e) => {
      log.error('find close failed:', e);
    });
  };

  const displayState = findOpen || eryaMode ? { ...state, suggestions: [], toast: null } : state;
  const suggestionsOpen = focused && displayState.suggestions.length > 0;
  const toast = suggestionsOpen ? null : displayState.toast;
  const hasPermissions =
    !!erya?.inputRequest ||
    !!erya?.sourceView ||
    !!erya?.outbound ||
    !!erya?.tasks.some((task) => task.state === 'awaiting_approval' && task.approval);
  // 输入区打开时一次性预留工具提示空间，悬停不再改变原生窗口高度。
  const panelHeight = eryaMode
    ? 480
    : findOpen
      ? 44
      : suggestionsOpen
        ? SUGGESTIONS_PANEL_HEIGHT
        : toast
          ? TOAST_PANEL_HEIGHT
          : 0;

  // 上报额外面板高度，主进程据此调整窗口高度（向上展开）
  useEffect(() => {
    void window.urchin
      // 会话开关只切换可见内容；原生承载区域在进入二丫模式时一次性就位。
      .invoke('ui.statusbar.setExpanded', { panelHeight, pagePanel: eryaMode })
      .catch((e) => {
        log.error('statusbar setExpanded failed:', e);
      });
  }, [panelHeight, eryaMode]);

  const handleAction = (action: StatusBarAction): void => {
    void window.urchin.invoke('ui.statusbar.action', action).catch((e) => {
      log.error('statusbar action failed:', e);
    });
  };

  return (
    <div
      className="status-bar-host flex h-full w-full flex-col p-2"
      style={chromeWidth ? { width: chromeWidth } : undefined}
    >
      <StatusBar
        erya={{
          policyControls: erya ? (
            <EryaPolicyControls key={'policy:' + erya.workspaceId} data={erya} onChange={setErya} />
          ) : undefined,
          permissions:
            hasPermissions && erya ? (
              <>
                <EryaDialogueCard
                  key={erya.inputRequest?.id ?? 'none'}
                  data={erya}
                  onChange={setErya}
                />
                <EryaModelPanel key={erya.workspaceId} data={erya} onChange={setErya} />
                <EryaTaskApprovals
                  key={erya.workspaceId + ':tasks'}
                  data={erya}
                  onChange={setErya}
                />
              </>
            ) : undefined,
          data: erya,
          onDataChange: setErya,
          localMode: !useModel,
          onLocalModeChange: (local) => setUseModel(!local),
          modelLabel: useModel ? erya?.model?.settings.model : '本地模式',
          error: eryaError,
          active: eryaMode,
          scope: erya?.activeChatSessionId ?? erya?.workspaceId ?? 'pending',
          canSend: !!erya && !erya.chatBusy && !sessionChanging,
          onToggle: toggleErya,
          onSend: sendErya,
          onSessionChange: changeEryaSession,
          onRetry: (prompt) => {
            void retryErya(prompt);
          },
          onDeleteMessage: deleteEryaMessage,
          onSessionDelete: deleteEryaSession,
          onSessionPin: pinEryaSession,
          sessionChanging,
        }}
        state={displayState}
        focused={focused}
        onAction={handleAction}
        onFocusChange={setFocused}
      />
      {findOpen && (
        <div className="mt-1 flex items-center gap-1 rounded-md border border-border bg-surface p-1 shadow-md">
          <Search className="ml-1 h-4 w-4 shrink-0 text-text-secondary" />
          <input
            autoFocus
            aria-label="页内查找"
            value={findQuery}
            onChange={(event) => {
              const query = event.target.value;
              setFindQuery(query);
              void runFind(true, query).catch((error: unknown) => {
                log.error('find query failed:', error);
              });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void runFind(!event.shiftKey).catch((error: unknown) => {
                  log.error('find query failed:', error);
                });
              } else if (event.key === 'Escape') {
                event.preventDefault();
                closeFind();
              }
            }}
            className="min-w-0 flex-1 bg-transparent px-1 text-sm text-text outline-none"
            placeholder="页内查找"
          />
          <span className="shrink-0 text-xs text-text-secondary">
            {findMatches !== null && findMatches > 0 ? `${findMatches} 项` : ''}
          </span>
          <button
            type="button"
            aria-label="上一个匹配"
            onClick={() => void runFind(false).catch(() => undefined)}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="下一个匹配"
            onClick={() => void runFind(true).catch(() => undefined)}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="关闭页内查找"
            onClick={closeFind}
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
