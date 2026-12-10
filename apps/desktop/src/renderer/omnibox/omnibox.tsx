import { EryaMarkdownEditor } from '../erya/markdown-editor';
import { EryaConversationTools } from '../erya/conversation-tools';
import { EryaConversationHistory } from '../erya/conversation-history';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
/**
 * M4 Omnibox · 地址栏与独立二丫指令草稿
 *
 * 依据：契约 J §5 OM6-OM9 决策
 * 职责：
 * 1. URL 输入解析 → 导航
 * 2. 150ms debounce 补全建议
 * 3. 安全状态指示（锁/Globe 图标）
 * 4. 获得焦点全选（OM7 决策）
 * 5. Escape 恢复原始 URL
 * 6. 加载进度条（OM8 决策）
 * 7. 收藏按钮 + 收藏夹面板（收藏夹 / 历史记录）与资源下载面板
 *
 * 阶段2 解耦决策：
 * 移除 AI 模式（mode 切换 / onAiSend / aiStreaming / submitAi）。
 * pi 模块作为独立标签页（pi-web-host 托管的 http 页），不再融合到地址栏。
 * 普通模式保持 URL 输入；二丫本地预览使用独立草稿与显式发送回调，不复用 Pi。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { eryaAttachmentsSchema, type EryaAttachment } from '../../shared/erya-attachments';
import './erya-composer.css';
import {
  Lock,
  Globe,
  AlertTriangle,
  Star,
  Bookmark as BookmarkIcon,
  Sparkles,
  Scissors,
  NotebookPen,
  Download,
  Languages,
  Plus,
  ArrowUp,
  BookOpen,
  Network,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { parseInput } from './parse-input';
import { validateUrlBeforeNavigation } from './validate-url';
import type { Suggestion } from './types';
import { createLogger } from '../lib/logger';

const log = createLogger('omnibox');
const EMPTY_ATTACHMENTS: EryaAttachment[] = [];
/** 会话区展开状态持久化键（localStorage；悬浮层窗口默认分区，重启后仍生效）。 */
const SESSION_EXPANDED_KEY = 'erya.sessionExpanded';

/** 读取持久化的会话区展开状态；localStorage 不可用时回退折叠（等同旧弹窗关闭态）。 */
function readSessionExpanded(): boolean {
  try {
    return localStorage.getItem(SESSION_EXPANDED_KEY) === '1';
  } catch {
    return false;
  }
}

export interface OmniboxProps {
  readonly erya?: {
    policyControls?: ReactNode;
    permissions?: ReactNode;
    localMode?: boolean;
    onLocalModeChange?: (local: boolean) => void;
    modelLabel?: string;
    data?: EryaPreviewData | null;
    onDataChange?: (data: EryaPreviewData) => void;
    error?: string;
    active: boolean;
    scope: string;
    canSend: boolean;
    onToggle: () => void;
    onSend: (goal: string, key: string, attachments?: EryaAttachment[]) => Promise<void>;
    onSessionChange?: (sessionId?: string) => Promise<void>;
    onRetry?: (prompt: string) => void;
    onDeleteMessage?: (messageId: string) => Promise<void>;
    onSessionDelete?: (sessionId: string) => Promise<void>;
    onSessionPin?: (sessionId: string, pinned: boolean) => Promise<void>;
    sessionChanging?: boolean;
  };
  /** 当前 URL */
  readonly currentUrl: string;
  /** 是否正在加载 */
  readonly loading: boolean;
  /** 页面安全状态 */
  readonly securityState: 'secure' | 'insecure' | 'mixed';
  /** 补全建议列表 */
  readonly suggestions: readonly Suggestion[];
  /** 导航回调 */
  readonly onNavigate: (url: string) => void;
  /** 补全查询回调 */
  readonly onSuggestionQuery: (query: string) => void;
  /** 当前 URL 是否已收藏（用于星标填充状态） */
  readonly bookmarkSaved?: boolean;
  /** 当前 URL 是否可收藏（http/https） */
  readonly bookmarkable?: boolean;
  /** 收藏按钮点击回调 */
  readonly onBookmarkToggle?: () => void;
  /** 截图当前页面回调（截图保存到 <数据目录>/screenshots/） */
  readonly onScreenshot?: () => void;
  /** 截图按钮是否禁用（如无活跃网页可截） */
  readonly screenshotDisabled?: boolean;
  /** 剪藏当前页面回调（弹出剪藏面板） */
  readonly onDownload?: () => void;
  readonly onClip?: () => void;
  /** 剪藏按钮是否禁用（无活跃网页或非 http/https） */
  readonly clipDisabled?: boolean;
  /** 翻译当前页面回调（M24 dev.81：未激活→整页翻译；激活→恢复原文） */
  readonly onTranslate?: () => void;
  /** 当前页面是否处于翻译激活态（按钮高亮 + title 切换） */
  readonly translateActive?: boolean;
  /** 翻译按钮是否禁用（非 http(s) 页面） */
  readonly translateDisabled?: boolean;
  /** 当前搜索引擎标识（searchEngine 设置；供搜索词生成搜索 URL） */
  readonly searchEngine?: string;
  /** 焦点变化透传（悬浮层据此展开/收起建议面板高度） */
  readonly onFocusChange?: (focused: boolean) => void;
  /**
   * 翻译按钮外部渲染：为 true 时 Omnibox 不渲染翻译按钮，
   * 由调用方在导航按钮区（刷新后）自行渲染，以便按需排版。
   */
  readonly translateExternal?: boolean;
}

/** 安全状态图标。 */
function SecurityIcon({ state }: { readonly state: OmniboxProps['securityState'] }) {
  if (state === 'secure') {
    return <Lock className="h-4 w-4 text-success" />;
  }
  if (state === 'mixed') {
    return <AlertTriangle className="h-4 w-4 text-warning" />;
  }
  return <Globe className="h-4 w-4 text-text-secondary" />;
}

export function Omnibox({
  currentUrl,
  loading,
  securityState,
  suggestions,
  onNavigate,
  onSuggestionQuery,
  bookmarkSaved = false,
  bookmarkable = false,
  onBookmarkToggle,
  onScreenshot,
  onClip,
  onDownload,
  clipDisabled = false,
  onTranslate,
  translateActive = false,
  translateDisabled = false,
  searchEngine,
  onFocusChange,
  translateExternal = false,
  erya,
}: OmniboxProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // 会话区并入输入弹窗（2026-11-29 用户指令）：「会话」按钮只折叠/展开弹窗内的
  // 会话区；展开状态持久化，重开对话框乃至重启应用后保持上次的展开/折叠选择。
  const [sessionExpanded, setSessionExpanded] = useState(readSessionExpanded);
  useEffect(() => {
    try {
      localStorage.setItem(SESSION_EXPANDED_KEY, sessionExpanded ? '1' : '0');
    } catch {
      /* 写不进去（如存储被禁）就只在当前会话内生效。 */
    }
  }, [sessionExpanded]);
  const [addOpen, setAddOpen] = useState(false);
  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, EryaAttachment[]>>({});
  const attachments = attachmentDrafts[erya?.scope ?? ''] ?? EMPTY_ATTACHMENTS;
  const latestAttachments = useRef(attachmentDrafts);
  latestAttachments.current = attachmentDrafts;
  const addAttachments = (files: EryaAttachment[], scope: string) => {
    const next = eryaAttachmentsSchema.parse([
      ...(latestAttachments.current[scope] ?? []),
      ...files,
    ]);
    latestAttachments.current = { ...latestAttachments.current, [scope]: next };
    setAttachmentDrafts(latestAttachments.current);
    messageKeys.current.delete(scope);
  };
  const addRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!addOpen) return;
    const close = () => setAddOpen(false);
    const outside = (event: Event) => {
      if (!addRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', close);
    };
  }, [addOpen]);
  const [importError, setImportError] = useState('');
  const composerRef = useRef<HTMLDivElement>(null);
  const [importing, setImporting] = useState(false);
  const importInFlight = useRef(false);
  const textFileRef = useRef<HTMLInputElement>(null);
  // 失焦折叠的防误判标记：原生文件选择对话框与截图框选覆盖窗会短暂夺走系统焦点，
  // 期间不折叠对话框；窗口重新拿到焦点（对话框关闭）后解除文件选择抑制。
  const fileDialogOpen = useRef(false);
  const captureInFlight = useRef(false);
  const latestDrafts = useRef(drafts);
  latestDrafts.current = drafts;
  const importEpoch = useRef(0);
  const importScope = useRef('');
  const currentImportScope = erya?.active ? erya.scope : '';
  if (importScope.current !== currentImportScope) {
    importScope.current = currentImportScope;
    importEpoch.current++;
  }
  const [sending, setSending] = useState(false);
  const latestErya = useRef(erya);
  latestErya.current = erya;
  const sendingRef = useRef(false),
    messageKeys = useRef(new Map<string, { text: string; key: string }>());
  const aiDraft = drafts[erya?.scope ?? ''] ?? '';
  const [input, setInput] = useState(currentUrl);
  const [isFocused, setIsFocused] = useState(false);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectOnMouseUp = useRef(false);
  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    if (erya?.active) composerRef.current?.focus();
    else setAddOpen(false);
  }, [erya?.active]);
  // 对话框失焦自动折叠（2026-11-28 用户指令）：指针点在对话框与其弹层之外，
  // 或悬浮层窗口失去系统焦点（点击网页/其他应用）时收起。例外：
  // ① 二丫开关按钮自带 toggle，折叠会与点击各折叠一次导致重新展开，故排除；
  // ② 门控弹层（模型/会话/权限/提示词预览）虽 portal 到 body，仍属于对话框交互；
  // ③ 文件选择与截图框选期间的系统焦点转移是流程内环节，不折叠；
  // ④ 纯 DOM blur（脚本 blur/Tab 移焦）不代表用户离开，不折叠。
  const composerLive = useRef({ active: false, toggle: undefined as (() => void) | undefined });
  composerLive.current = { active: erya?.active ?? false, toggle: erya?.onToggle };
  useEffect(() => {
    if (!erya?.active) return;
    const collapse = () => {
      const live = composerLive.current;
      if (!live.active || !live.toggle) return;
      live.active = false; // 防抖：同帧内 pointerdown 与 blur 连发只折叠一次
      live.toggle();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          '.erya-composer, .erya-tools-popup, .erya-policy-dialog, .erya-prompt-preview, .erya-toggle',
        )
      )
        return;
      collapse();
    };
    const blur = () => {
      if (!fileDialogOpen.current && !captureInFlight.current) collapse();
    };
    const focus = () => {
      fileDialogOpen.current = false;
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  }, [erya?.active]);
  const sendErya = useCallback(() => {
    if (
      !erya?.active ||
      !erya.canSend ||
      (!aiDraft.trim() && !attachments.length) ||
      sendingRef.current ||
      importInFlight.current
    )
      return;
    const scope = erya.scope,
      text = aiDraft || '请分析所附文件。';
    const currentKey = messageKeys.current.get(scope);
    if (currentKey?.text !== text)
      messageKeys.current.set(scope, { text, key: crypto.randomUUID() });
    const key = messageKeys.current.get(scope)!.key;
    sendingRef.current = true;
    setSending(true);
    void erya
      .onSend(text, key, attachments)
      .then(() => {
        messageKeys.current.delete(scope);
        setAttachmentDrafts((previous) => ({ ...previous, [scope]: [] }));
        setDrafts((previous) =>
          (previous[scope] ?? '') === aiDraft ? { ...previous, [scope]: '' } : previous,
        );
        if (document.hasFocus() && latestErya.current?.active && latestErya.current.scope === scope)
          composerRef.current?.focus();
      })
      .catch(() => {
        /* 可见错误由composer展示，保留草稿与幂等键。 */
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  }, [erya, aiDraft, attachments]);

  // 外部 URL 变化时同步输入（非焦点状态）
  useEffect(() => {
    if (!isFocused) {
      setInput(currentUrl);
    }
  }, [currentUrl, isFocused]);

  // debounce 查询补全建议（OM2 决策：150ms）
  const handleInputChange = useCallback(
    (value: string) => {
      setInput(value);

      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }

      debounceTimer.current = setTimeout(() => {
        if (value.trim().length > 0) {
          onSuggestionQuery(value.trim());
        }
      }, 150);
    },
    [onSuggestionQuery],
  );

  // 回车处理：导航
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        const parsed = parseInput(input, searchEngine);
        const validation = validateUrlBeforeNavigation(parsed.url);
        if (validation.valid) {
          onNavigate(parsed.url);
          inputRef.current?.blur();
        }
      } else if (e.key === 'Escape') {
        setInput(currentUrl);
        inputRef.current?.blur();
      }
    },
    [input, currentUrl, onNavigate, searchEngine],
  );

  // 获得焦点全选（OM7 决策）
  const handleFocus = useCallback(
    (e: React.FocusEvent<HTMLInputElement>) => {
      setIsFocused(true);
      onFocusChange?.(true);
      e.target.select();
    },
    [onFocusChange],
  );

  const handleBlur = useCallback(() => {
    setIsFocused(false);
    onFocusChange?.(false);
    setInput(currentUrl);
  }, [currentUrl, onFocusChange]);

  // 子窗口失去系统焦点时结束编辑，避免再次点击时残留 DOM 焦点跳过全选。
  useEffect(() => {
    const blurInput = (): void => inputRef.current?.blur();
    window.addEventListener('blur', blurInput);
    return () => window.removeEventListener('blur', blurInput);
  }, []);

  // 清理 debounce timer
  useEffect(() => {
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
    };
  }, []);

  // 收藏夹按钮点击：切换悬浮面板（独立子窗口，由主进程 BookmarkPanel 管理）。
  //
  // 2026-08-14 设计（用户原始意图）：面板是"由下往上弹出、悬浮置顶在网页之上"的
  // 小窗口，只覆盖网页右下角弹窗面积。Electron BrowserView（网页）永远渲染在主窗口
  // webContents（React）之上，React 浮层无法盖住网页，因此面板由主进程以独立
  // frameless 子窗口实现（天然悬浮于网页之上），渲染层仅发 ui.panel.toggle 通知。
  // 面板数据（书签/历史/下载）由面板窗口内联 JS 经 preload 的 window.urchin 拉取，
  // 无需渲染层中转。
  const handlePanelToggle = useCallback(() => {
    void window.urchin.invoke('ui.panel.toggle', {}).catch((e) => {
      log.error('Failed to toggle bookmark panel:', e);
    });
  }, []);

  // 功能按钮锚点（2026-12-08 用户指令）：收藏夹 / 星标 / 剪藏 / 下载弹窗由主进程
  // 以子窗口创建，位置需跟随地址栏上对应按钮的下方，故每次布局后上报按钮矩形。
  const bookmarkPickerRef = useRef<HTMLButtonElement>(null);
  const bookmarksRef = useRef<HTMLButtonElement>(null);
  const clipRef = useRef<HTMLButtonElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const anchorsSent = useRef('');
  useEffect(() => {
    // 仅地址栏悬浮层窗口需要上报（Omnibox 也可能被其它视图复用）。
    if (document.documentElement.dataset.window !== 'statusbar') return;
    const rectOf = (el: HTMLElement | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const report = () => {
      const payload = {
        bookmarkPicker: rectOf(bookmarkPickerRef.current),
        bookmarks: rectOf(bookmarksRef.current),
        clip: rectOf(clipRef.current),
        download: rectOf(downloadRef.current),
      };
      const serialized = JSON.stringify(payload);
      if (serialized === anchorsSent.current) return;
      anchorsSent.current = serialized;
      void window.urchin.invoke('ui.statusbar.anchors', payload).catch((e) => {
        log.error('Failed to report panel anchors:', e);
      });
    };
    report();
    // 悬浮层窗口自身尺寸变化（侧栏拖宽、窗口缩放）不触发 React 重渲染，需单独补报。
    window.addEventListener('resize', report);
    return () => window.removeEventListener('resize', report);
  });

  return (
    <div
      className={cn(
        'omnibox-root relative flex min-w-0 flex-1 items-center gap-1.5',
        erya?.active && 'erya-composer-open',
      )}
    >
      <div
        className={cn(
          'inline-flex h-[34px] min-w-0 flex-1 items-center gap-1.5 rounded-lg px-3 text-sm',
          'transition-colors duration-fast',
          'focus-within:ring-2 focus-within:ring-primary focus-within:ring-offset-1 dark:focus-within:ring-offset-0',
        )}
      >
        {/* 安全状态图标 */}
        <div className="flex shrink-0 items-center p-0.5">
          <SecurityIcon state={securityState} />
        </div>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={handleFocus}
          // 仅首次点击进入编辑时全选；已聚焦时保留原生光标定位与自由选择。
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            selectOnMouseUp.current =
              document.activeElement !== e.currentTarget || !document.hasFocus();
            if (!selectOnMouseUp.current) return;
            e.preventDefault();
            e.currentTarget.focus();
            e.currentTarget.select();
          }}
          onMouseUp={(e) => {
            if (!selectOnMouseUp.current) return;
            e.preventDefault();
            e.currentTarget.select();
            selectOnMouseUp.current = false;
          }}
          onBlur={handleBlur}
          className="h-full w-full rounded-md bg-transparent text-[16px] text-text outline-none placeholder:text-text-secondary"
          aria-label="地址栏"
        />
        {/* 加载指示器 */}
        {loading && (
          <div className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        )}
        {/* 收藏按钮：嵌入地址输入框最右边 */}
        <button
          ref={bookmarkPickerRef}
          type="button"
          className="flex shrink-0 items-center rounded p-0.5 hover:bg-surface-secondary disabled:opacity-40"
          onClick={() => onBookmarkToggle?.()}
          disabled={!bookmarkable}
          aria-label={bookmarkSaved ? '已收藏' : '收藏到书签'}
          title={bookmarkSaved ? '已收藏' : '收藏到书签'}
        >
          <Star className={cn('h-4 w-4', bookmarkSaved && 'fill-current text-warning')} />
        </button>
      </div>

      {erya?.active && (
        <section
          className={cn('erya-composer', sessionExpanded && 'erya-composer-expanded')}
          role="dialog"
          aria-label="二丫对话输入框"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              setAddOpen(false);
              erya.onToggle();
              inputRef.current?.focus();
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
              e.preventDefault();
              erya.onToggle();
              inputRef.current?.focus();
              inputRef.current?.select();
            }
          }}
        >
          {/* 会话区：与输入区同一弹窗，展开时占据输入区上方剩余高度（内部滚动）。 */}
          {sessionExpanded && (
            <section className="erya-composer-history" aria-label="完整会话">
              <EryaConversationHistory
                data={erya.data}
                onChange={erya.onDataChange}
                onSessionChange={erya.onSessionChange}
                onEditPrompt={(prompt) => {
                  if (!erya?.active) return;
                  messageKeys.current.delete(erya.scope);
                  setDrafts((previous) => ({ ...previous, [erya.scope]: prompt }));
                  composerRef.current?.focus();
                }}
                onRetry={erya.onRetry}
                onDeleteMessage={erya.onDeleteMessage}
                onSessionDelete={erya.onSessionDelete}
                onSessionPin={erya.onSessionPin}
                sessionChanging={erya.sessionChanging}
              />
            </section>
          )}
          <div className="erya-composer-input">
            {erya.permissions && (
              <div className="erya-permissions" role="region" aria-label="二丫权限请求">
                {erya.permissions}
              </div>
            )}
            {attachments.length > 0 && (
              <div className="erya-attachments" aria-label="待发送附件">
                {attachments.map((file, index) => (
                  <span key={index}>
                    {file.kind === 'image' && <img src={file.content} alt="" />}
                    {file.name}
                    <button
                      type="button"
                      disabled={sending}
                      aria-label={`移除附件 ${file.name}`}
                      onClick={() => {
                        messageKeys.current.delete(erya.scope);
                        setAttachmentDrafts((previous) => ({
                          ...previous,
                          [erya.scope]: attachments.filter((_, i) => i !== index),
                        }));
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <EryaMarkdownEditor
              ref={composerRef}
              aria-label="给二丫下达指令"
              disabled={erya.scope === 'pending'}
              value={aiDraft}
              onChange={(value) => {
                importEpoch.current++;
                const currentKey = messageKeys.current.get(erya.scope);
                if (currentKey && currentKey.text !== value) messageKeys.current.delete(erya.scope);
                setDrafts((previous) => ({ ...previous, [erya.scope]: value }));
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendErya();
                }
              }}
            />
            <input
              ref={textFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.json,.xml,.yaml,.yml,.log,.ts,.tsx,.js,.jsx,.py,.html,.css,.sql,.sh,.rs,.go,.java,.c,.cpp,.h"
              multiple
              className="hidden"
              aria-label="二丫附件"
              onChange={(e) => {
                fileDialogOpen.current = false;
                void (async () => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  if (!files.length || importInFlight.current || sendingRef.current) return;
                  importInFlight.current = true;
                  const scope = erya.scope,
                    original = aiDraft;
                  const epoch = importEpoch.current;
                  setImporting(true);
                  setImportError('');
                  try {
                    const next = await Promise.all(
                      files.map(async (file): Promise<EryaAttachment> => {
                        if (file.size > 20 * 1024 * 1024) throw Error('单个附件不能超过20MB。');
                        if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
                          const content = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () =>
                              typeof reader.result === 'string'
                                ? resolve(reader.result)
                                : reject(Error('图片读取失败'));
                            reader.onerror = () => reject(Error('图片读取失败'));
                            reader.readAsDataURL(file);
                          });
                          return { name: file.name, kind: 'image', content };
                        }
                        if (
                          !/\.(txt|md|csv|json|xml|ya?ml|log|tsx?|jsx?|py|html|css|sql|sh|rs|go|java|c|cpp|h)$/i.test(
                            file.name,
                          )
                        )
                          throw Error('请选择图片、文本或代码文件。');
                        const content = new TextDecoder('utf-8', { fatal: true }).decode(
                          await file.arrayBuffer(),
                        );
                        if (content.includes('\0')) throw Error('不支持二进制文件。');
                        return { name: file.name, kind: 'text', content };
                      }),
                    );
                    eryaAttachmentsSchema.parse([...attachments, ...next]);
                    if (
                      !latestErya.current?.active ||
                      epoch !== importEpoch.current ||
                      latestErya.current.scope !== scope ||
                      (latestDrafts.current[scope] ?? '') !== original ||
                      sendingRef.current
                    )
                      throw Error('草稿或工作区已变化，请重新选择文件。');
                    messageKeys.current.delete(scope);
                    addAttachments(next, scope);
                  } catch (error) {
                    setImportError(error instanceof Error ? error.message : '无法读取UTF-8文本。');
                  } finally {
                    importInFlight.current = false;
                    setImporting(false);
                  }
                })();
              }}
            />

            {(importError || erya.error) && (
              <p role="alert" className="erya-composer-error">
                {importError || erya.error}
              </p>
            )}
            <div className="erya-composer-toolbar">
              <div ref={addRef}>
                <button
                  type="button"
                  className="erya-composer-add"
                  aria-label="截图和添加附件"
                  aria-expanded={addOpen}
                  onClick={() => setAddOpen((open) => !open)}
                >
                  <Plus size={18} />
                </button>
                {addOpen && (
                  <div className="erya-composer-add-menu" aria-label="添加内容">
                    <button
                      type="button"
                      disabled={importing || sending}
                      onClick={() => {
                        setAddOpen(false);
                        const scope = erya.scope;
                        setImportError('');
                        captureInFlight.current = true;
                        void window.urchin
                          .invoke('screenshot.capture', { attachment: true })
                          .then((result) => {
                            const capture = result as { dataUri?: string };
                            if (capture.dataUri && latestErya.current?.scope === scope) {
                              const file: EryaAttachment = {
                                name: `截图-${Date.now()}.png`,
                                kind: 'image',
                                content: capture.dataUri,
                              };
                              eryaAttachmentsSchema.parse([...attachments, file]);
                              addAttachments([file], scope);
                            }
                          })
                          .catch((error) =>
                            setImportError(error instanceof Error ? error.message : '截图失败'),
                          )
                          .finally(() => {
                            captureInFlight.current = false;
                          });
                      }}
                    >
                      <Scissors size={14} />
                      截图
                    </button>
                    <button
                      type="button"
                      aria-label="添加附件到草稿"
                      disabled={importing || sending}
                      onClick={() => {
                        setAddOpen(false);
                        fileDialogOpen.current = true;
                        textFileRef.current?.click();
                      }}
                    >
                      <Plus size={14} />
                      添加附件 <small>图片 / 文本 / 代码 · 单文件20MB</small>
                    </button>
                  </div>
                )}
              </div>
              {erya.policyControls}
              <button type="button" disabled title="知识库（开发中）">
                <BookOpen size={14} />
                知识库
              </button>
              <button type="button" disabled title="Agent 集群（开发中）">
                <Network size={14} />
                Agent 集群
              </button>
              <EryaConversationTools
                data={erya.data}
                draft={aiDraft}
                label={erya.modelLabel}
                onChange={erya.onDataChange}
                localMode={erya.localMode}
                onLocalModeChange={erya.onLocalModeChange}
                sessionExpanded={sessionExpanded}
                onSessionToggle={() => setSessionExpanded((value) => !value)}
              />
              <button
                type="button"
                className="erya-composer-send"
                aria-label="发送给二丫"
                title="发送（Enter）；Shift+Enter 换行"
                disabled={
                  sending || importing || !erya.canSend || (!aiDraft.trim() && !attachments.length)
                }
                onClick={sendErya}
              >
                <ArrowUp size={18} />
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 收藏夹按钮：点击切换悬浮面板（独立子窗口，由主进程 BookmarkPanel 管理，
       *  悬浮置顶于网页之上，位置跟随本按钮下方） */}
      <button
        ref={bookmarksRef}
        type="button"
        className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-secondary hover:bg-surface-secondary hover:text-text"
        onClick={handlePanelToggle}
        aria-label="收藏夹"
        title="收藏夹"
      >
        <BookmarkIcon className="h-4 w-4" />
      </button>

      {/* 截图按钮：截取当前网页保存到 <数据目录>/screenshots/（地址栏收藏夹按钮之后） */}
      <button
        type="button"
        className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-secondary hover:bg-surface-secondary hover:text-text disabled:opacity-40 disabled:hover:bg-transparent"
        onClick={() => onScreenshot?.()}
        disabled={importing || sending}
        aria-label="截图当前网页"
        title="截图当前网页"
      >
        {/* -scale-x-100：剪刀图标左右翻转，让剪刀口朝左 */}
        <Scissors className="h-4 w-4 -scale-x-100" />
      </button>

      {/* 剪藏按钮：截图之后（M26）。点击打开独立剪藏面板，支持 Markdown / MHTML / PDF / 截图 */}
      <button
        ref={clipRef}
        type="button"
        className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-secondary hover:bg-surface-secondary hover:text-text disabled:opacity-40 disabled:hover:bg-transparent"
        onClick={() => onClip?.()}
        disabled={clipDisabled || !onClip}
        aria-label="剪藏"
        title="剪藏（Clipper）"
      >
        <NotebookPen className="h-4 w-4" />
      </button>

      <button
        ref={downloadRef}
        type="button"
        className="flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-secondary hover:bg-surface-secondary hover:text-text"
        onClick={() => onDownload?.()}
        disabled={!onDownload}
        aria-label="下载"
        title="探索网页资源与下载"
        aria-haspopup="dialog"
      >
        <Download className="h-4 w-4" />
      </button>

      {/* 二丫按钮：切换地址栏上方的独立对话框。erya-toggle：失焦折叠时排除此按钮，
       *  其点击自身完成开/关，折叠再折叠会抵消成重新展开。 */}
      <button
        type="button"
        className="erya-toggle flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-secondary hover:bg-surface-secondary hover:text-text"
        onClick={() => erya?.onToggle()}
        aria-label={erya ? '切换二丫模式' : 'AI 助手（开发中）'}
        aria-pressed={erya?.active ?? false}
        title={erya ? '二丫 · 对话' : 'AI 助手（开发中）'}
        aria-haspopup="dialog"
        aria-expanded={erya?.active ?? false}
      >
        <Sparkles className="h-4 w-4" />
      </button>

      {/* 翻译按钮（M24 dev.81）：未激活→整页翻译，激活→恢复原文；激活态高亮。
       * translateExternal=true 时由调用方在导航区渲染，此处跳过。 */}
      {!translateExternal && (
        <button
          type="button"
          className={cn(
            'flex shrink-0 items-center justify-center rounded-md p-1.5 hover:bg-surface-secondary disabled:opacity-40 disabled:hover:bg-transparent',
            translateActive ? 'text-primary' : 'text-text-secondary hover:text-text',
          )}
          onClick={() => onTranslate?.()}
          disabled={translateDisabled || !onTranslate}
          aria-label={translateActive ? '恢复原文' : '翻译网页'}
          title={translateActive ? '恢复原文' : '翻译网页'}
        >
          <Languages className="h-4 w-4" />
        </button>
      )}

      {/* 加载进度条（OM8 决策） */}
      {loading && (
        <div className="absolute bottom-0 left-0 right-0 h-0.5 overflow-hidden rounded-b-md">
          <div className="h-full w-1/3 animate-pulse bg-primary" />
        </div>
      )}

      {/* 补全建议面板（地址栏位于标题栏，向下弹出） */}
      {!erya?.active && isFocused && suggestions.length > 0 && (
        <div className="ui-omnibox-suggestions absolute left-0 right-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-surface shadow-dropdown">
          {suggestions.map((sug, idx) => (
            <button
              key={`${sug.type}-${idx}`}
              className={cn(
                'flex w-full items-center gap-3 px-3 py-2 text-left text-sm',
                'hover:bg-surface-secondary',
                'focus:bg-surface-secondary focus:outline-none',
              )}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onNavigate(sug.url);
                inputRef.current?.blur();
              }}
            >
              <span className="text-text-secondary">
                {sug.type === 'history' ? '🕐' : sug.type === 'bookmark' ? '⭐' : '🔍'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-text">{sug.title}</div>
                <div className="truncate text-xs text-text-secondary">{sug.url}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
