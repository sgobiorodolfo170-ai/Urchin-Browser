/**
 * Urchin Browser · 根组件
 *
 * 布局：左侧栏 | 中间列(ContentArea + 下侧地址栏) | 右侧栏
 * - 左侧栏：顶部折叠/展开按钮，底部 DeepSeek Harness/pi/文档/邮箱/主页/主题/设置入口
 * - 中间列：上方 ContentArea（BrowserView / SettingsPage / AiChatView），下方下侧边栏（地址栏 + 导航按钮）
 * - 右侧栏：标签页列表，底部折叠/展开按钮
 * - 左右侧栏夹住下侧地址栏
 *
 * 阶段2 解耦决策：
 * - pi 模块作为独立标签页（pi-web-host 托管的 http 页），不再融合到地址栏
 * - 地址栏回归纯 URL 输入职责
 * - 左侧栏底部 pi 入口按钮，点击确保服务运行并直接打开 pi 聊天页
 * - 移除右侧栏的 AI 会话选项卡（会话列表将在阶段3 重构为 pi 标签页内的左区）
 * - 移除 contentViewHidden / omniboxMode / aiStreaming 状态
 * - ADR-014：pi 服务应用级常驻（关标签不停服务）；urchin://ai 释放给未来原生 AI 助手
 *
 * 事件订阅：通过 window.urchin.on('tab:event', ...) 接收主进程推送的 tab 状态变更
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarksBar, useTitlebarBookmarks } from './components/bookmarks-bar';
import { AppTitleBar } from './components/app-titlebar';
import { parseTransitDrag } from './transit/drag-utils';
import { resolveDroppedFilePath } from './transit/file-path';
import { useBookmark, isBookmarkable } from './omnibox/use-bookmark';
import { useTabDrag } from './tabs/use-tab-drag';
import { useModuleOpeners } from './lib/use-module-openers';
import {
  getEditGuardSession,
  closeNeedsGuard,
  switchNeedsGuard,
  type EditorGuardAsk,
} from './lib/edit-guard';
import { ContentArea } from './content/ContentArea';
import { useTheme } from './theme/theme-provider';
import type { StatusBarState, StatusBarAction } from '@urchin/ipc-contract';
import type { Suggestion } from './omnibox/types';
import { buildSuggestions } from './omnibox/build-suggestions';
import { cn } from './lib/utils';
import { getCurrentWindowId } from './lib/current-window';
import type { WorkspaceSwitcherMode } from './workspaces/WorkspaceSwitcher';
import { useWorkspaces } from './workspaces/use-workspaces';
import { cycleShortcutWorkspace, shortcutWorkspaceTargets } from './workspaces/shortcut-workspaces';
import { TabCardContextMenu } from './workspaces/TabCardContextMenu';
import { WorkspaceManagerDialog } from './workspaces/WorkspaceManagerDialog';
import { CalendarReminderToast } from './calendar/CalendarReminderToast';
import { AudioPlayerProvider } from './player/audio-player';
import { MiniPlayer } from './player/MiniPlayer';
import type { Workspace } from './workspaces/types';
import type { SessionLayout, SessionSidebar } from '@urchin/ipc-contract';
import { DEFAULT_WORKSPACE_ID, INCOGNITO_WORKSPACE_ID } from './workspaces/types';
import type { TabEventPayload, TabSnapshot } from './tabs/types';
import { LeftSidebar, type PiServiceState } from './sidebar/LeftSidebar';
import { RightSidebar } from './sidebar/RightSidebar';
import { useWindowDrag } from './lib/use-window-drag';
import { useDoubleTap } from './lib/use-double-tap';
import { createLayoutDeduper } from './lib/layout-dedupe';
import { useSplitPanes } from './panes/use-split-panes';
import { SPLIT_DIVIDER_WIDTH } from '../shared/pane-layout';
import type { BrowserShortcutAction } from '../shared/browser-shortcuts';
import { RightPaneView } from './panes/RightPaneView';
import { PaneFocusRing } from './panes/PaneFocusRing';
import {
  BOTTOM_HEIGHT,
  LEFT_COLLAPSED,
  LEFT_EXPANDED,
  LEFT_MIN,
  LEFT_SIDEBAR_WIDTH_KEY,
  RIGHT_COLLAPSED,
  RIGHT_EXPANDED,
  RIGHT_MAX,
  RIGHT_MIN,
  RIGHT_SIDEBAR_WIDTH_KEY,
} from './lib/layout-constants';
import { createLogger } from './lib/logger';

declare global {
  interface Window {
    readonly urchin: {
      invoke: <C extends string>(channel: C, req: unknown) => Promise<unknown>;
      on: (channel: string, callback: (payload: unknown) => void) => () => void;
      /** 取 OS 拖入文件的真实磁盘路径（Electron 32+ 已移除 File.path） */
      pathForFile: (file: File) => string;
      onMessagePort: (
        channel: string,
        callback: (
          payload: unknown,
          port: { onmessage: ((e: { data: unknown }) => void) | null; start: () => void },
        ) => void,
      ) => () => void;
      readonly platform: string;
      readonly versions: {
        readonly electron: string;
        readonly chrome: string;
        readonly node: string;
      };
    };
  }
}

const log = createLogger('app');

/** URL → 安全状态（地址栏锁图标）：https 视为安全，其余不安全 */
function getSecurityState(url: string): 'secure' | 'insecure' | 'mixed' {
  if (url.startsWith('https://')) return 'secure';
  return 'insecure';
}

/**
 * 应用根：挂 App 级音频播放器（音乐跨标签播放，不随内部页卸载）。
 * 壳层保持原样，只包一层 Provider，避免大面积重排。
 */
export function App() {
  return (
    <AudioPlayerProvider>
      <AppShell />
    </AudioPlayerProvider>
  );
}

function AppShell() {
  const { theme } = useTheme();
  const [tabs, setTabs] = useState<readonly TabSnapshot[]>([]);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const splitRef = useRef<ReturnType<typeof useSplitPanes> | null>(null);
  const [suggestions, setSuggestions] = useState<readonly Suggestion[]>([]);
  // 启动默认折叠：左右侧边栏初始为折叠态，用户可手动展开
  const [leftExpanded, setLeftExpanded] = useState(false);
  const [leftExpandedWidth, setLeftExpandedWidth] = useState(LEFT_MIN);
  const [resizingLeft, setResizingLeft] = useState(false);
  const [rightExpanded, setRightExpanded] = useState(false);
  const [sessionLayoutReady, setSessionLayoutReady] = useState(false);
  const restoredSessionLayoutRef = useRef(false);
  const [rightPaneSidebar, setRightPaneSidebar] = useState<SessionSidebar>({
    expanded: false,
    width: RIGHT_EXPANDED,
  });
  // 右侧栏折叠时的悬停预览展开：鼠标移入自动展开，移出回弹收起
  const [rightHovered, setRightHovered] = useState(false);
  // 回弹动画标记：为 true 时使用带过冲的弹性缓动，营造"有力度"的回弹感
  const [rightRetracting, setRightRetracting] = useState(false);
  const [leftHovered, setLeftHovered] = useState(false);
  const [leftRetracting, setLeftRetracting] = useState(false);
  /** 右侧边栏展开时的宽度（可拖拽调节，默认 RIGHT_EXPANDED；持久化于 settings） */
  const [rightExpandedWidth, setRightExpandedWidth] = useState<number>(RIGHT_EXPANDED);
  /** 右侧边栏拖拽调节中（禁用宽度 transition，保证跟手） */
  const [resizingRight, setResizingRight] = useState(false);
  // 书签状态与 toggle 收拢于 omnibox/use-bookmark.ts（真源仍归 App 域，下方 hook 调用点）
  // 通用操作 toast（截图/翻译/DeepSeek Harness 等反馈，3 秒自动消失）
  const [actionToast, setActionToast] = useState<string | null>(null);
  // DeepSeek Harness 启动中标记：用于显示启动过程中的持久提示，
  // 启动完成（成功/失败）后再消失。
  const [dshStarting, setDshStarting] = useState(false);
  const [dshServiceState, setDshServiceState] = useState<PiServiceState>('stopped');
  // pi 托管服务状态（ADR-014：常驻服务，侧栏 π 按钮状态灯依据）
  // stopped=熄灭 / starting=黄 / running=绿 / error=红
  const [piServiceState, setPiServiceState] = useState<
    'stopped' | 'starting' | 'running' | 'error'
  >('stopped');
  // 编辑器轻提示（保存失败等）：稳定引用（useEditSession 依赖稳定性需要）。
  // showEditorToast / editorGuardAsk / handleCloseTab / handleSelectTab 声明于
  // 上方「编辑守卫」区（tab 事件订阅 effect 之前，供事件路径守卫引用）。

  // ── TP7 工作区状态：收拢于 workspaces/use-workspaces.ts hook（真源仍归 App 域，
  //    见 hook 头注释；下方 hook 调用点接线） ──
  /** 内容区 DOM 引用：整窗快照叠加网页截图时用于取 BrowserView 对应矩形
   *  （ref 传给 ContentArea 挂载、传给 useWorkspaces 采集快照，真源仍在 App）。 */
  const titlebarBookmarks = useTitlebarBookmarks();
  const bookmarksBarHeight = titlebarBookmarks.enabled && titlebarBookmarks.expanded ? 36 : 0;
  const contentAreaRef = useRef<HTMLDivElement>(null);
  const rightContentAreaRef = useRef<HTMLDivElement>(null);
  const getSnapshotAreas = useCallback(() => {
    const split = splitRef.current;
    const right = split?.focusedPane === 'right';
    const focused = right ? rightContentAreaRef.current : contentAreaRef.current;
    const other = right ? contentAreaRef.current : rightContentAreaRef.current;
    return { focused, other: split?.enabled ? other : null, split: split?.enabled ?? false };
  }, []);

  /** 每工作区最近一次激活的标签（切回该工作区时恢复）。 */
  const lastActiveByWorkspaceRef = useRef<Record<string, number>>({});
  const rightLastActiveByWorkspaceRef = useRef<Record<string, number>>({});
  /** 折叠态工作区切换器悬停标记：悬停期间抑制侧栏自动展开（滚轮切换不被打断）。 */
  const workspaceAvatarHoverRef = useRef(false);
  // 标签卡片右键菜单 + 标签拖出窗口（收拢于 tabs/use-tab-drag.ts，真源仍归 App 域：
  // 菜单渲染在 App 根层，跨工作区动作依赖 App 标签生命周期）
  const {
    tabCardMenu,
    setTabCardMenu,
    handleTabPointerDown,
    handleTabPointerMove,
    handleTabPointerEnd,
    handleTabContextMenu,
  } = useTabDrag(setActionToast);
  /** 工作区管理对话框（右键工作区选项卡触发）。 */
  const [workspaceManagerTarget, setWorkspaceManagerTarget] = useState<Workspace | null>(null);
  /** 折叠态工作区切换模式（设置 ui.workspaceSwitcherMode；'wheel'=滚轮循环；'cards'=点击打开工作区总览页）。 */
  const [workspaceSwitcherMode, setWorkspaceSwitcherMode] =
    useState<WorkspaceSwitcherMode>('cards');

  /**
   * 打开本地路径（文件夹/文件统一入口）——只把路径交给主进程，路由不在渲染层。
   *
   * 为什么不在渲染层分流：分界线是**入口**（ADR-021 FA4），外部入口（Ctrl+O /
   * 侧栏按钮 / 拖放）统一走浏览器通道，唯一例外是 Office 三类直进 GenOffice；
   * 这套规则与文件关联/命令行共用一份实现（主进程 `openLocalEntry`），
   * 渲染层自己再判一次类型就会出现两份映射漂移。
   *
   * 主进程侧：目录 → 目录浏览页；文件 → 查看器 / GenOffice / file:// / MHTML 只读。
   */
  const handleOpenFilePath = useCallback(
    (path: string, origin: 'external' | 'genoffice' = 'external') => {
      void (async () => {
        try {
          await window.urchin.invoke('file.openPath', {
            path,
            windowId: await getCurrentWindowId(),
            origin,
          });
        } catch (e) {
          log.error('Failed to open local file:', e);
        }
      })();
    },
    [],
  );

  /** 打开文件选择器：
   *  - 外部入口（当前仅 Ctrl+O；侧栏按钮已收敛为 GenOffice 主页入口）→ 浏览器通道
   *  - GenOffice 主页保底页的「打开文件」→ 编辑器通道（origin='genoffice'）
   * 选中路径统一交给主进程 `file.openPath` 路由。 */
  const handleOpenFilePicker = useCallback(
    async (origin: 'external' | 'genoffice' = 'external') => {
      try {
        const res = (await window.urchin.invoke('file.open', {})) as { path: string | null };
        if (res.path) handleOpenFilePath(res.path, origin);
      } catch (e) {
        log.error('Failed to open file picker:', e);
      }
    },
    [handleOpenFilePath],
  );

  // Ctrl+O 快捷键：打开文件（主进程已 Menu.setApplicationMenu(null) 移除全局菜单，
  // 快捷键需渲染层监听）。仅 Ctrl+O（不含 Shift/Ctrl+P 等组合），防误触。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void handleOpenFilePicker();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOpenFilePicker]);

  // 通用 toast 自动消失（3 秒后清除）
  useEffect(() => {
    if (!actionToast) return;
    const timer = setTimeout(() => setActionToast(null), 3000);
    return () => clearTimeout(timer);
  }, [actionToast]);

  // 标签维护结果提示（2026-12-04 用户指令）：工作区图标右键菜单在主进程执行
  // 「一键关闭 / 一键冷冻 / 一键解冻 / 一键释放」后把统计推回来。释放内存没有
  // 视觉变化，没有这条 toast 用户无法判断动作是否生效。
  useEffect(() => {
    const off = window.urchin.on('tab:maintenance', (payload) => {
      const { action, affected, skipped } = payload as {
        action: 'close-all' | 'freeze-all' | 'unfreeze-all' | 'release-idle';
        affected: number;
        skipped: number;
      };
      const suffix = skipped > 0 ? `，跳过 ${skipped} 个` : '';
      if (action === 'close-all') {
        setActionToast(affected > 0 ? `已关闭 ${affected} 个标签${suffix}` : '没有可关闭的标签');
        return;
      }
      if (action === 'unfreeze-all') {
        setActionToast(affected > 0 ? `已解冻 ${affected} 个标签${suffix}` : '没有已冷冻的标签');
        return;
      }
      if (action === 'freeze-all') {
        setActionToast(
          affected > 0 ? `已冷冻 ${affected} 个标签${suffix}` : '没有可冷冻的后台标签',
        );
        return;
      }
      setActionToast(
        affected > 0 ? `已释放 ${affected} 个标签的内存${suffix}` : '没有可释放的闲置标签',
      );
    });
    return off;
  }, []);

  // 截图当前网页（地址栏截图按钮）：主进程弹出整屏框选覆盖窗口，用户拖拽框选
  // 确认后裁剪保存到 <数据目录>/screenshots/ 并打开所在文件夹。
  const handleScreenshot = useCallback(async () => {
    if (!activeTabId) return;
    try {
      await window.urchin.invoke('screenshot.capture', {});
      // 覆盖窗口已弹出（截图/取消结果由覆盖窗口自身处理，无需 toast）
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setActionToast(`截图失败：${message}`);
    }
  }, [activeTabId]);

  // 剪藏当前网页（地址栏剪藏按钮）：主进程弹出独立剪藏面板，
  // 面板内选择 Markdown / MHTML / PDF / 截图并落盘到 documents/clipper。
  const handleClip = useCallback(async () => {
    if (!activeTabId) return;
    try {
      await window.urchin.invoke('clipper.open', { tabId: activeTabId });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setActionToast(`剪藏失败：${message}`);
    }
  }, [activeTabId]);

  // 右侧边栏悬停展开延迟（ms，从设置读取，默认 60）
  const [sidebarHoverDelay, setSidebarHoverDelay] = useState<number>(60);
  /** 右侧边栏悬停自动展开开关（设置 ui.rightSidebarAutoExpand，默认 false=双击展开） */
  const [rightSidebarAutoExpand, setRightSidebarAutoExpand] = useState<boolean>(false);
  /** 左侧边栏悬停自动展开开关（设置 ui.leftSidebarAutoExpand，默认关闭） */
  const [leftSidebarAutoExpand, setLeftSidebarAutoExpand] = useState<boolean>(false);

  /** 当前搜索引擎（设置 searchEngine，供地址栏搜索词生成搜索 URL；默认 baidu） */
  const [searchEngine, setSearchEngine] = useState<string>('baidu');

  // 右侧栏悬停展开延迟定时器（未触发前可取消）
  const rightHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leftHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeTabIdRef = useRef<number | null>(null);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  // 加载右侧边栏悬停设置（延迟 + 自动展开开关）+ 搜索引擎设置 + 工作区切换模式，并监听设置页变更实时更新
  useEffect(() => {
    async function loadHoverSettings() {
      try {
        const [delayRes, autoRes, leftAutoRes, engineRes, switcherModeRes] = await Promise.all([
          window.urchin.invoke('settings.get', { key: 'debug.sidebarHoverDelay' }),
          window.urchin.invoke('settings.get', { key: 'ui.rightSidebarAutoExpand' }),
          window.urchin.invoke('settings.get', { key: 'ui.leftSidebarAutoExpand' }),
          window.urchin.invoke('settings.get', { key: 'searchEngine' }),
          window.urchin.invoke('settings.get', { key: 'ui.workspaceSwitcherMode' }),
        ]);
        const delay = (delayRes as { value: unknown }).value;
        if (typeof delay === 'number' && Number.isFinite(delay)) {
          setSidebarHoverDelay(delay);
        }
        const auto = (autoRes as { value: unknown }).value;
        // 兼容 boolean（旧 toggle 存储）与字符串（select 存储 'true'/'false'）
        if (typeof auto === 'boolean') {
          setRightSidebarAutoExpand(auto);
        } else if (auto === 'true') {
          setRightSidebarAutoExpand(true);
        } else if (auto === 'false') {
          setRightSidebarAutoExpand(false);
        }
        const leftAuto = (leftAutoRes as { value: unknown }).value;
        if (typeof leftAuto === 'boolean') {
          setLeftSidebarAutoExpand(leftAuto);
        } else if (leftAuto === 'true') {
          setLeftSidebarAutoExpand(true);
        } else if (leftAuto === 'false') {
          setLeftSidebarAutoExpand(false);
        }
        const engine = (engineRes as { value: unknown }).value;
        if (typeof engine === 'string' && engine) {
          setSearchEngine(engine);
        }
        const switcherMode = (switcherModeRes as { value: unknown }).value;
        // 非法值 / 未设置回退 cards（默认模式），保持向后兼容
        if (switcherMode === 'wheel') {
          setWorkspaceSwitcherMode('wheel');
        } else {
          setWorkspaceSwitcherMode('cards');
        }
      } catch {
        // 使用默认值
      }
    }
    void loadHoverSettings();

    // 监听设置页保存事件，实时更新悬停设置 / 搜索引擎 / 工作区切换模式
    const onSettingsChanged = (e: Event): void => {
      const detail = (e as CustomEvent<{ keys: string[] }>).detail;
      if (
        detail?.keys?.includes('debug.sidebarHoverDelay') ||
        detail?.keys?.includes('ui.rightSidebarAutoExpand') ||
        detail?.keys?.includes('ui.leftSidebarAutoExpand') ||
        detail?.keys?.includes('searchEngine') ||
        detail?.keys?.includes('ui.workspaceSwitcherMode')
      ) {
        void loadHoverSettings();
      }
    };
    window.addEventListener('urchin:settings-changed', onSettingsChanged);
    return () => {
      window.removeEventListener('urchin:settings-changed', onSettingsChanged);
    };
  }, []);

  // 两项服务独立查询，捕获外部退出与故障；查询失败不影响另一项状态。
  useEffect(() => {
    let alive = true;
    const refresh = async (
      channel: 'pihost.status' | 'dsh.status',
      setState: (state: PiServiceState) => void,
    ): Promise<void> => {
      try {
        const result = (await window.urchin.invoke(channel, {})) as { state?: string };
        if (alive)
          setState(
            result.state === 'running' || result.state === 'starting' || result.state === 'error'
              ? result.state
              : 'stopped',
          );
      } catch {
        if (alive) setState('error');
      }
    };
    const tick = () => {
      void Promise.all([
        refresh('pihost.status', setPiServiceState),
        refresh('dsh.status', setDshServiceState),
      ]);
    };
    tick();
    const timer = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    void window.urchin
      .invoke('settings.get', { key: LEFT_SIDEBAR_WIDTH_KEY })
      .then((res) => {
        const value = (res as { value: unknown }).value;
        if (typeof value === 'number' && Number.isFinite(value)) {
          setLeftExpandedWidth(Math.min(LEFT_EXPANDED, Math.max(LEFT_MIN, value)));
        }
      })
      .catch((error: unknown) => log.error('Failed to load left sidebar width:', error));
  }, []);

  // 加载持久化的右侧边栏宽度（拖拽调节后记录，重启恢复）
  useEffect(() => {
    async function loadRightWidth() {
      try {
        const res = (await window.urchin.invoke('settings.get', {
          key: RIGHT_SIDEBAR_WIDTH_KEY,
        })) as { value: unknown };
        if (
          typeof res.value === 'number' &&
          Number.isFinite(res.value) &&
          res.value >= RIGHT_MIN &&
          res.value <= RIGHT_MAX &&
          !restoredSessionLayoutRef.current
        ) {
          setRightExpandedWidth(res.value);
        }
      } catch {
        // 使用默认宽度
      }
    }
    void loadRightWidth();
  }, []);

  // TP7：加载工作区列表 / 变更广播 / 跟随活动标签 / 失效回退等 effect 已随工作区
  // 状态收拢进 use-workspaces.ts（见下方 hook 调用点）。

  // ── 编辑守卫：标签关闭/切换拦截 + 确认弹窗状态 ──
  // 声明在 tab 事件订阅 effect 之前：事件路径（新建标签等绕过 handleSelectTab
  // 的激活）的守卫同样要弹此对话框并落位。

  const doCloseTab = useCallback(
    async (tabId: number) => {
      try {
        await window.urchin.invoke('tab.close', { tabId });
      } catch (e) {
        // 关闭失败必须让用户看见（2026-12-01「标签关不掉」修复）：
        // 此前只写 renderer 日志，界面毫无反馈，用户会反复点 ✕ 并判定为卡死。
        log.error('Failed to close tab:', e);
        setActionToast('无法关闭该标签，请重试');
      }
    },
    [setActionToast],
  );

  // 固定/冷冻标签（2026-11-29 用户指令）：右键菜单入口；状态经 tab:event updated
  // 推送回流（TabManager.setPinned/setFrozen → emitUpdated），渲染层无需本地回滚。
  const handleSetTabPinned = useCallback((tabId: number, pinned: boolean) => {
    void window.urchin.invoke('tab.setPinned', { tabId, pinned }).catch((e: unknown) => {
      log.error('Failed to set tab pinned:', e);
    });
  }, []);

  const handleSetTabFrozen = useCallback((tabId: number, frozen: boolean) => {
    void window.urchin.invoke('tab.setFrozen', { tabId, frozen }).catch((e: unknown) => {
      log.error('Failed to set tab frozen:', e);
    });
  }, []);

  /**
   * 激活标签。返回主进程确认后的标签快照（供调用方核对真实 paneId）。
   *
   * 注意：对「已 active 且属于另一栏」的标签，主进程按约定只转移原生焦点、
   * 不迁移 paneId；此时返回快照的 paneId 仍是原栏，调用方不得把该标签记为
   * 请求栏的活动标签（2026-12-01 双栏跨栏缺陷）。
   */
  const doSelectTab = useCallback(
    async (tabId: number, paneId?: 'left' | 'right'): Promise<TabSnapshot | null> => {
      try {
        const { tab } = (await window.urchin.invoke('tab.setActive', {
          tabId,
          ...(paneId === undefined ? {} : { paneId }),
        })) as { tab?: TabSnapshot };
        const split = splitRef.current;
        if (paneId !== undefined && split?.enabled && tab && tab.paneId !== paneId) {
          // 一个网页视图只有一个宿主栏，选到另一栏正在显示的标签时聚焦宿主栏。
          split.focusPane(tab.paneId ?? 'left', tab.id);
        }
        return tab ?? null;
      } catch (e) {
        log.error('Failed to set active tab:', e);
        return null;
      }
    },
    [],
  );

  /** 关闭标签：目标标签处于脏编辑会话时先弹三键确认（保存并关闭/不保存/取消）。 */
  const handleCloseTab = useCallback(
    (tabId: number) => {
      if (closeNeedsGuard(tabId)) {
        setEditorGuardAsk({ kind: 'close', tabId, run: () => void doCloseTab(tabId) });
        return;
      }
      void doCloseTab(tabId);
    },
    [doCloseTab],
  );

  /** 切换标签：将从脏编辑会话所在标签离开时先弹三键确认。 */
  const handleSelectTab = useCallback(
    (tabId: number, paneId?: 'left' | 'right') => {
      if (switchNeedsGuard(tabId)) {
        setEditorGuardAsk({ kind: 'switch', tabId, run: () => void doSelectTab(tabId, paneId) });
        return;
      }
      void doSelectTab(tabId, paneId);
    },
    [doSelectTab],
  );

  const [editorGuardAsk, setEditorGuardAsk] = useState<EditorGuardAsk | null>(null);

  // 编辑器轻提示（保存失败等）：稳定引用（useEditSession 依赖稳定性需要）
  const showEditorToast = useCallback((msg: string): void => {
    if (msg) setActionToast(msg);
  }, []);

  // 窗口整体关闭兜底：存在脏编辑会话时阻止静默关闭（Electron 弹原生确认）。
  // 标签级守卫只覆盖渲染层的关闭/切换入口，覆盖不到窗口 X 按钮/退出。
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent): void => {
      const s = getEditGuardSession();
      if (s?.isDirty()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  // 订阅 tab 事件推送
  // 性能：did-navigate / did-start-loading 等事件在页面加载高峰期高频触发，
  // updated 事件做 16ms 去抖合并（对齐一帧），避免每事件全量 setTabs 重渲染导致的卡顿。
  useEffect(() => {
    let pending: TabEventPayload | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      timer = null;
      const evt = pending;
      pending = null;
      if (!evt?.snapshot) return;
      const snapshot = evt.snapshot;
      const split = splitRef.current;
      // 编辑守卫（事件路径）：新建标签/程序化激活绕过 handleSelectTab，
      // 若将激活事件会把用户从脏编辑标签带离——立即弹回脏标签并弹三键确认，
      // 用户选择后再落位到目标标签。弹回引发的再次 activated 事件
      // （目标即会话标签）不会命中 switchNeedsGuard，无循环。
      if (
        (evt.type === 'activated' || (evt.type === 'created' && snapshot.active)) &&
        switchNeedsGuard(snapshot.id)
      ) {
        const session = getEditGuardSession();
        if (session) {
          void window.urchin.invoke('tab.setActive', { tabId: session.tabId });
          setEditorGuardAsk({
            kind: 'switch',
            tabId: snapshot.id,
            run: () => void doSelectTab(snapshot.id),
          });
          return;
        }
      }
      setTabs((prev) => {
        switch (evt.type) {
          case 'created':
            if (prev.some((t) => t.id === snapshot.id)) return prev;
            // 前插：与右侧边栏倒推排序一致（新建标签置顶，LIFO）
            return snapshot.active && split?.enabled
              ? [
                  snapshot,
                  ...prev.map((t) =>
                    t.active && (t.paneId ?? 'left') === (snapshot.paneId ?? 'left')
                      ? { ...t, active: false }
                      : t,
                  ),
                ]
              : [snapshot, ...prev];
          case 'updated':
            return prev
              .map((t) => (t.id === snapshot.id ? snapshot : t))
              .sort((a, b) => b.indexInWindow - a.indexInWindow || b.id - a.id);
          case 'activated':
            return prev.map((t) =>
              t.id === snapshot.id
                ? snapshot
                : split?.enabled && (t.paneId ?? 'left') !== (snapshot.paneId ?? 'left')
                  ? t
                  : { ...t, active: t.id === snapshot.id },
            );
          case 'removed':
            return prev.filter((t) => t.id !== snapshot.id);
          case 'crashed':
            return prev.map((t) => (t.id === snapshot.id ? snapshot : t));
          default:
            return prev;
        }
      });
      if (
        evt.type === 'activated' ||
        (snapshot.active && (evt.type === 'created' || evt.type === 'removed'))
      ) {
        const tabId = evt.type === 'removed' ? null : snapshot.id;
        if (split?.enabled) {
          split.recordActiveTab(snapshot.paneId ?? 'left', tabId);
        } else {
          setActiveTabId(tabId);
        }
      }
      // TP7：维护每工作区「最近激活标签」（切换工作区时恢复现场）。
      // 排除总览页：它是临时页，激活后不应顶掉该工作区真正的现场标签。
      if (snapshot.active && !snapshot.url.startsWith('urchin://workspaces')) {
        const lastActive =
          snapshot.paneId === 'right'
            ? rightLastActiveByWorkspaceRef.current
            : lastActiveByWorkspaceRef.current;
        const workspaceId = snapshot.workspaceId ?? DEFAULT_WORKSPACE_ID;
        // 功能页跨工作区“穿越”（2026-12-05）：一个标签只归属一个工作区，
        // 清理旧工作区里指向它的陈旧指针，避免切回旧工作区时选中已迁走的标签。
        for (const key of Object.keys(lastActive)) {
          if (key !== workspaceId && lastActive[key] === snapshot.id) delete lastActive[key];
        }
        lastActive[workspaceId] = snapshot.id;
      }
      if (evt.type === 'removed') {
        for (const lastActive of [
          lastActiveByWorkspaceRef.current,
          rightLastActiveByWorkspaceRef.current,
        ]) {
          for (const key of Object.keys(lastActive)) {
            if (lastActive[key] === snapshot.id) delete lastActive[key];
          }
        }
      }
    };
    const unsubscribe = window.urchin.on('tab:event', (payload) => {
      const event = payload as TabEventPayload;
      if (!event?.snapshot) return;
      if (event.type === 'focused') {
        const split = splitRef.current;
        if (split?.enabled) split.focusPane(event.snapshot.paneId ?? 'left', event.snapshot.id);
        return;
      }
      if (event.type !== 'updated') {
        // 结构性事件（创建/激活/移除/崩溃）立即处理，不做合并
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        pending = event;
        flush();
        return;
      }
      // updated 事件合并：仅保留同一 tab 的最新快照
      if (pending && pending.snapshot.id !== event.snapshot.id) {
        flush();
      }
      pending = event;
      timer ??= setTimeout(flush, 16);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
    // doSelectTab 为稳定引用（[] 依赖），守卫落位闭包依赖它
  }, [doSelectTab]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  // ===== 网页翻译（M24 dev.81） =====

  /** 翻译激活态镜像（活跃 tab；地址栏按钮高亮/恢复原文判定，主进程为权威源；
   *  悬浮状态栏快照消费，真源留在 App。划词结果卡在 ContentArea。） */
  const [translateActive, setTranslateActive] = useState(false);

  /**
   * 网页翻译开关（地址栏按钮）：未激活 → translate.start（引擎/目标语言取设置）；
   * 激活 → translate.stop 恢复原文。进度经 translate:progress 事件推送（见下方订阅）。
   */
  const handleTranslate = useCallback(async () => {
    if (!activeTabId) return;
    try {
      if (translateActive) {
        await window.urchin.invoke('translate.stop', { tabId: activeTabId });
        setTranslateActive(false);
        setActionToast('已恢复原文');
      } else {
        const res = (await window.urchin.invoke('translate.start', { tabId: activeTabId })) as {
          status: 'started' | 'skipped';
          message?: string;
          segmentCount?: number;
        };
        if (res.status === 'skipped') {
          setActionToast('页面语言与目标语言一致，无需翻译');
        } else {
          setActionToast(`正在翻译（共 ${res.segmentCount ?? 0} 段）…`);
        }
      }
    } catch (e) {
      setActionToast(`翻译失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [activeTabId, translateActive]);

  // 活跃 tab / URL 变化时刷新翻译激活态（导航自动重译由主进程自持，UI 仅镜像）
  useEffect(() => {
    if (!activeTabId) {
      setTranslateActive(false);
      return;
    }
    let cancelled = false;
    window.urchin
      .invoke('translate.getStatus', { tabId: activeTabId })
      .then((res) => {
        if (!cancelled) setTranslateActive((res as { active: boolean }).active);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeTabId, activeTab?.url]);

  // 翻译进度事件订阅（只响应活跃 tab，避免后台 tab 噪音；划词结果卡订阅在 ContentArea）
  useEffect(() => {
    const offProgress = window.urchin.on('translate:progress', (payload) => {
      const data = payload as {
        tabId: number;
        phase: 'collecting' | 'translating' | 'done' | 'error';
        done?: number;
        total?: number;
        message?: string;
      };
      if (data.tabId !== activeTabIdRef.current) return;
      if (data.phase === 'translating') {
        setActionToast(`正在翻译 ${data.done ?? 0}/${data.total ?? 0} 段…`);
      } else if (data.phase === 'done') {
        setActionToast(
          data.message ?? (data.total ? `翻译完成（共 ${data.total} 段）` : '已恢复原文'),
        );
        window.urchin
          .invoke('translate.getStatus', { tabId: data.tabId })
          .then((res) => {
            setTranslateActive((res as { active: boolean }).active);
          })
          .catch(() => undefined);
      } else if (data.phase === 'error') {
        setActionToast(data.message ?? '翻译失败');
      }
    });
    return () => {
      offProgress();
    };
  }, []);

  // 左侧栏模块入口 handlers（设置/GenOffice 主页/pi/邮箱/笔记/DeepSeek Harness）
  // 收拢于 lib/use-module-openers.ts；调用点下移至工作区/双栏状态之后
  // （功能页唯一性需要 currentWorkspaceId / 右栏工作区，2026-12-05）。

  // doCloseTab / doSelectTab / handleCloseTab / handleSelectTab / editorGuardAsk /
  // beforeunload 兜底声明于上方「编辑守卫」区（tab 事件订阅 effect 之前）。

  // 标签拖出窗口 / 卡片右键菜单 handlers 已收拢于 tabs/use-tab-drag.ts（App 顶部 hook 调用点）。

  const handleNavigate = useCallback(
    async (url: string) => {
      // 主页占位设计（2026-08-15）：打开网站时优先消费主页占位标签——
      // 当前活跃标签是主页（urchin://newtab）→ 就地转为网站标签（不新建）；
      // 当前是网站标签（地址栏/收藏夹输入）→ 当前标签导航。
      // 无活跃标签（关闭最后一个标签后）→ 新建标签。
      if (activeTabId) {
        try {
          await window.urchin.invoke('tab.loadUrl', { tabId: activeTabId, url });
        } catch (e) {
          log.error('Failed to navigate:', e);
        }
        return;
      }
      // 无标签页：新建标签并导航，避免导航静默失效
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url,
          active: true,
        });
      } catch (e) {
        log.error('Failed to navigate (create tab):', e);
      }
    },
    [activeTabId],
  );

  const handleGoBack = useCallback(async () => {
    if (!activeTabId) return;
    try {
      await window.urchin.invoke('tab.goBack', { tabId: activeTabId });
    } catch (e) {
      log.error('Failed to go back:', e);
    }
  }, [activeTabId]);

  const handleGoForward = useCallback(async () => {
    if (!activeTabId) return;
    try {
      await window.urchin.invoke('tab.goForward', { tabId: activeTabId });
    } catch (e) {
      log.error('Failed to go forward:', e);
    }
  }, [activeTabId]);

  const handleReload = useCallback(async () => {
    if (!activeTabId) return;
    try {
      await window.urchin.invoke('tab.reload', { tabId: activeTabId, ignoreCache: false });
    } catch (e) {
      log.error('Failed to reload:', e);
    }
  }, [activeTabId]);

  // 补全建议查询：历史 + 书签混合数据源（OM2 决策：150ms debounce 由 Omnibox 内部处理）
  // v0.1.0-dev.23 修复：此前为空实现 stub（直接 setSuggestions([])），
  // 现并联调用 history.search / bookmark.search，经 buildSuggestions 合并评分。
  // 查询竞态防护：仅采纳最后一次查询的结果，避免慢响应覆盖新输入。
  const suggestionQuerySeq = useRef(0);
  const handleSuggestionQuery = useCallback(
    async (query: string) => {
      const seq = ++suggestionQuerySeq.current;
      try {
        const [historyRes, bookmarkRes] = await Promise.all([
          (activeTab?.workspaceId ?? DEFAULT_WORKSPACE_ID) === INCOGNITO_WORKSPACE_ID
            ? Promise.resolve({ entries: [] })
            : window.urchin.invoke('history.search', { query, limit: 10 }),
          window.urchin.invoke('bookmark.search', { query, limit: 10 }),
        ]);
        if (seq !== suggestionQuerySeq.current) return; // 已有更新的查询，丢弃本次结果
        const history = (
          historyRes as { entries: { url: string; title: string; visitCount: number }[] }
        ).entries;
        const bookmarks = (bookmarkRes as { bookmarks: { url?: string; title: string }[] })
          .bookmarks;
        setSuggestions(
          buildSuggestions(
            query,
            history.map((h) => ({ url: h.url, title: h.title, visitCount: h.visitCount })),
            bookmarks
              .map((b) => ({ url: b.url ?? '', title: b.title }))
              .filter((b) => b.url.length > 0),
          ),
        );
      } catch (e) {
        if (seq !== suggestionQuerySeq.current) return;
        log.error('Failed to load suggestions:', e);
        setSuggestions([]);
      }
    },
    [activeTab?.workspaceId],
  );

  useEffect(() => {
    suggestionQuerySeq.current += 1;
    setSuggestions([]);
  }, [activeTab?.workspaceId]);

  // 通知主进程布局变化
  const layoutDeduperRef = useRef({
    left: createLayoutDeduper(),
    right: createLayoutDeduper(),
  });
  // 解冻加载占位（2026-12-05）：快照保留期间临时隐藏 BrowserView，让 ContentArea
  // 的静态快照可见；加载完成主进程清空快照后自动恢复网页视图。
  const thawingTab = tabs.some((t) => t.active && t.loading && !!t.frozenSnapshot);
  const browserViewHidden = workspaceManagerTarget !== null || tabCardMenu !== null || thawingTab;
  const notifyLayout = useCallback(
    async (left: number, right: number, paneId: 'left' | 'right' = 'left') => {
      // 五元组去重：rAF 与 pointermove 两通道共用，值未变不发 IPC；
      // 主进程侧每帧 appendFileSync 写日志 + 全量刷新视图是拖拽卡顿根因
      const key = `${left}|${right}|${BOTTOM_HEIGHT}|${bookmarksBarHeight}|${browserViewHidden}`;
      const deduper = layoutDeduperRef.current[paneId];
      if (!deduper.shouldSend(key)) return;
      try {
        await window.urchin.invoke('ui.layout.setState', {
          ...(paneId === 'right' ? { paneId } : { leftWidth: left }),
          rightWidth: right,
          bottomHeight: BOTTOM_HEIGHT,
          bookmarksBarHeight,
          browserViewHidden,
        });
      } catch (e) {
        deduper.reset();
        log.error('ui.layout.setState failed', { error: String(e) });
      }
    },
    [bookmarksBarHeight, browserViewHidden],
  );

  const handleToggleLeft = useCallback(() => {
    const next = !leftExpanded;
    setLeftExpanded(next);
    setLeftHovered(false);
    setLeftRetracting(false);
    void notifyLayout(
      next ? leftExpandedWidth : LEFT_COLLAPSED,
      rightExpanded ? rightExpandedWidth : RIGHT_COLLAPSED,
    );
  }, [leftExpandedWidth, leftExpanded, rightExpanded, rightExpandedWidth, notifyLayout]);

  // 切换右侧栏展开/折叠（2026-12-05 用户指令：展开时不再自动移动鼠标指针）
  const handleToggleRight = useCallback(() => {
    const next = !rightExpanded;
    setRightExpanded(next);
    // 手动切换时清除悬停/回弹状态
    setRightHovered(false);
    setRightRetracting(false);
    void notifyLayout(
      leftExpanded || leftHovered ? leftExpandedWidth : LEFT_COLLAPSED,
      next ? rightExpandedWidth : RIGHT_COLLAPSED,
    );
  }, [
    leftExpandedWidth,
    leftExpanded,
    leftHovered,
    rightExpanded,
    rightExpandedWidth,
    notifyLayout,
  ]);

  // 双击右侧边栏空白处：展开/折叠切换（替代已移除的底部折叠/展开按钮）
  // 与悬停自动展开/自动折叠互斥（右侧栏自动展开开关控制后者）
  // 仅空白区域触发：标签卡片（data-tab-card）、按钮、宽度拖拽手柄（role=separator）
  // 等交互元素各自处理自己的点击，双击其上不应折叠/展开整栏。
  // 用自研 pointer 双击检测而非 DOM onDoubleClick：侧栏同时是拖窗表面，手抖
  // ≥3px 会变成拖窗并移动窗口，叠加系统对双击约 4px 的落点容差，DOM dblclick
  // 经常不派发（用户反馈「双击时好时坏没反应」）；容差与机制见 lib/double-tap.ts。
  const rightDoubleTap = useDoubleTap(handleToggleRight);

  // 右侧栏悬停展开：仅当栏处于折叠状态（rightExpanded=false）且设置允许自动展开时触发
  // 使用设置中配置的延迟（debug.sidebarHoverDelay），0 = 立即展开
  const handleRightMouseEnter = useCallback(() => {
    if (rightExpanded || !rightSidebarAutoExpand) return;
    // TP7：鼠标停在工作区切换器图标上时抑制自动展开（滚轮切换工作区不被打断）
    if (workspaceAvatarHoverRef.current) return;
    // 清除上一个未触发的定时器，避免重复展开
    if (rightHoverTimerRef.current) {
      clearTimeout(rightHoverTimerRef.current);
      rightHoverTimerRef.current = null;
    }
    const doExpand = (): void => {
      setRightHovered(true);
      setRightRetracting(false);
      // 用拖拽后的实际宽度（而非固定 RIGHT_EXPANDED），否则主进程 BrowserView
      // 布局宽度与栏显示宽度不一致 → 网页滚动条与分割线间出现空白
      void notifyLayout(
        leftExpanded || leftHovered ? leftExpandedWidth : LEFT_COLLAPSED,
        rightExpandedWidth,
      );
    };
    if (sidebarHoverDelay <= 0) {
      doExpand();
    } else {
      rightHoverTimerRef.current = setTimeout(() => {
        rightHoverTimerRef.current = null;
        doExpand();
      }, sidebarHoverDelay);
    }
  }, [
    rightExpanded,
    rightSidebarAutoExpand,
    leftExpandedWidth,
    leftExpanded,
    leftHovered,
    rightExpandedWidth,
    notifyLayout,
    sidebarHoverDelay,
  ]);

  // 右侧栏离开回弹：折叠状态下鼠标离开时收起，使用带过冲的弹性缓动
  // 若悬停定时器尚未触发（未展开），则取消定时器不展开
  const handleRightMouseLeave = useCallback(() => {
    // 取消未触发的悬停定时器
    if (rightHoverTimerRef.current) {
      clearTimeout(rightHoverTimerRef.current);
      rightHoverTimerRef.current = null;
    }
    if (rightExpanded || !rightHovered) return;
    setRightRetracting(true);
    setRightHovered(false);
    void notifyLayout(
      leftExpanded || leftHovered ? leftExpandedWidth : LEFT_COLLAPSED,
      RIGHT_COLLAPSED,
    );
    // 回弹动画结束后清除标记（300ms 对应回弹时长）
    window.setTimeout(() => setRightRetracting(false), 320);
  }, [leftExpandedWidth, rightExpanded, rightHovered, leftExpanded, leftHovered, notifyLayout]);

  // 双击左侧边栏空白处：展开/折叠切换。与右侧栏同一自研 pointer 双击检测
  // （DOM dblclick 会被拖窗表面与 OS 落点容差吃掉，机制见 lib/double-tap.ts
  // 顶部说明）；豁免选择器含中转区登记项（data-transit-item）与输入框，
  // 其双击有自身语义，不切换整栏。
  const leftDoubleTap = useDoubleTap(
    handleToggleLeft,
    'button, input, textarea, [role="separator"], [data-transit-item]',
  );

  const handleLeftMouseEnter = useCallback(() => {
    if (leftExpanded || !leftSidebarAutoExpand) return;
    if (leftHoverTimerRef.current) {
      clearTimeout(leftHoverTimerRef.current);
      leftHoverTimerRef.current = null;
    }
    const doExpand = (): void => {
      setLeftHovered(true);
      setLeftRetracting(false);
      void notifyLayout(
        leftExpandedWidth,
        rightExpanded || rightHovered ? rightExpandedWidth : RIGHT_COLLAPSED,
      );
    };
    if (sidebarHoverDelay <= 0) {
      doExpand();
    } else {
      leftHoverTimerRef.current = setTimeout(() => {
        leftHoverTimerRef.current = null;
        doExpand();
      }, sidebarHoverDelay);
    }
  }, [
    leftExpandedWidth,
    leftExpanded,
    leftSidebarAutoExpand,
    rightExpanded,
    rightHovered,
    rightExpandedWidth,
    notifyLayout,
    sidebarHoverDelay,
  ]);

  const handleLeftMouseLeave = useCallback(() => {
    if (leftHoverTimerRef.current) {
      clearTimeout(leftHoverTimerRef.current);
      leftHoverTimerRef.current = null;
    }
    if (leftExpanded || !leftHovered) return;
    setLeftRetracting(true);
    setLeftHovered(false);
    void notifyLayout(
      LEFT_COLLAPSED,
      rightExpanded || rightHovered ? rightExpandedWidth : RIGHT_COLLAPSED,
    );
    window.setTimeout(() => setLeftRetracting(false), 320);
  }, [leftExpanded, leftHovered, rightExpanded, rightHovered, rightExpandedWidth, notifyLayout]);

  const leftDragRef = useRef<{ startX: number; startWidth: number; width: number } | null>(null);
  const handleLeftResizeStart = useCallback(
    (event: React.PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      leftDragRef.current = {
        startX: event.clientX,
        startWidth: leftExpandedWidth,
        width: leftExpandedWidth,
      };
      setResizingLeft(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [leftExpandedWidth],
  );
  const handleLeftResizeMove = useCallback((event: React.PointerEvent) => {
    const drag = leftDragRef.current;
    if (!drag) return;
    drag.width = Math.min(
      LEFT_EXPANDED,
      Math.max(LEFT_MIN, drag.startWidth + event.clientX - drag.startX),
    );
    setLeftExpandedWidth(drag.width);
  }, []);
  const handleLeftResizeEnd = useCallback(() => {
    const drag = leftDragRef.current;
    if (!drag) return;
    leftDragRef.current = null;
    setResizingLeft(false);
    void window.urchin
      .invoke('settings.set', { key: LEFT_SIDEBAR_WIDTH_KEY, value: drag.width })
      .catch((error: unknown) => log.error('Failed to persist left sidebar width:', error));
  }, []);

  // 右侧边栏宽度拖拽调节：鼠标在网页与右侧边栏的边界线上按住拖动，实时调宽。
  // 展开态下于栏左缘内侧渲染拖拽手柄（避免与 BrowserView 重叠导致无法 hover/点击）。
  // 拖拽中禁 width transition（保证跟手）；释放时持久化到 settings（记录位置，重启恢复）。
  const rightDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleRightResizeStart = useCallback(
    (e: React.PointerEvent) => {
      if (!rightExpanded && !rightHovered) return;
      e.preventDefault();
      rightDragRef.current = { startX: e.clientX, startWidth: rightExpandedWidth };
      setResizingRight(true);
      // 捕获指针：移动/释放事件跟随手柄，即使指针滑出栏外
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [rightExpanded, rightHovered, rightExpandedWidth],
  );

  const handleRightResizeMove = useCallback(
    (e: React.PointerEvent) => {
      const drag = rightDragRef.current;
      if (!drag) return;
      // 向左拖（clientX 减小）→ 栏变宽；向右拖 → 栏变窄
      const next = Math.min(
        RIGHT_MAX,
        Math.max(RIGHT_MIN, drag.startWidth + (drag.startX - e.clientX)),
      );
      setRightExpandedWidth(next);
      void notifyLayout(leftExpanded || leftHovered ? leftExpandedWidth : LEFT_COLLAPSED, next);
    },
    [leftExpandedWidth, leftExpanded, leftHovered, notifyLayout],
  );

  const handleRightResizeEnd = useCallback(() => {
    if (!rightDragRef.current) return;
    rightDragRef.current = null;
    setResizingRight(false);
    // 释放时持久化宽度（记录位置，重启恢复）
    void window.urchin
      .invoke('settings.set', { key: RIGHT_SIDEBAR_WIDTH_KEY, value: rightExpandedWidth })
      .catch((e) => {
        log.error('Failed to persist right sidebar width:', e);
      });
    // 通知其他组件（如收藏夹面板）宽度已变化
    window.dispatchEvent(
      new CustomEvent('urchin:settings-changed', { detail: { keys: [RIGHT_SIDEBAR_WIDTH_KEY] } }),
    );
  }, [rightExpandedWidth]);

  // 书签状态与 toggle（收拢于 omnibox/use-bookmark.ts，真源仍归 App 域：
  // statusBarState 消费 bookmarkSaved/bookmarkToast，动作分发消费 handleSaveBookmark）
  const { bookmarkSaved, bookmarkToast, handleSaveBookmark } = useBookmark(activeTab?.url);

  const leftWidth = leftExpanded || leftHovered ? leftExpandedWidth : LEFT_COLLAPSED;
  // 右侧栏有效展开：固定展开 OR 折叠态下的悬停预览
  const effectiveRightExpanded = rightExpanded || rightHovered;
  const rightWidth = effectiveRightExpanded ? rightExpandedWidth : RIGHT_COLLAPSED;

  useEffect(() => {
    void notifyLayout(leftWidth, rightWidth);
  }, [leftWidth, rightWidth, notifyLayout]);

  // 中区内容页判断（供整窗快照叠加判定 / 状态栏导航禁用判定；
  // 内容分支渲染已迁至 ContentArea，两处各自做纯派生、无状态真源）
  // 注意：urchin://settings 会被 Electron URL 规范化为带末尾斜杠，
  // 所以用 startsWith 判断而非严格相等，避免匹配失败导致组件不渲染。
  const isSettingsTab = !!activeTab?.url?.startsWith('urchin://settings');
  const isMailTab = !!activeTab?.url?.startsWith('urchin://mail');
  const isNotebookTab = !!activeTab?.url?.startsWith('urchin://notebook');
  const isGenOfficeHomeTab = !!activeTab?.url?.startsWith('urchin://genoffice-home');
  const isNewTab = !!activeTab?.url?.startsWith('urchin://newtab');
  const isWorkspacesTab = !!activeTab?.url?.startsWith('urchin://workspaces');
  const isFileViewerTab = !!activeTab?.url?.startsWith('urchin://file-viewer');
  // GenOffice 编辑器标签（阶段 2）：视图由主进程 WebContentsView 覆盖渲染，
  // React 中区留空、底部地址栏隐藏（编辑器自带工具条与保存流程）
  const isGenOfficeTab = activeTab?.viewKind === 'genoffice';
  // 渲染优先级：设置页 > GenOffice 主页 > 主页 > 文件查看器 > 普通网页
  // settings / genoffice-home / newtab / file-viewer 都由 React 组件渲染，
  // BrowserView 让出空间（ZERO_BOUNDS）；pi 聊天页是 http 标签，BrowserView 正常渲染

  // 内部页面（settings / mail / genoffice-home / newtab / file-viewer / genoffice）
  // 下，导航按钮无意义，禁用
  const isInternalPage =
    isSettingsTab ||
    isMailTab ||
    isNotebookTab ||
    isGenOfficeHomeTab ||
    isNewTab ||
    isWorkspacesTab ||
    isFileViewerTab ||
    isGenOfficeTab;

  // ── TP7 工作区状态与操作：收拢于 workspaces/use-workspaces.ts hook ──
  // 真源仍归 App 域（currentWorkspaceId 被 tab:event 订阅 / handleNewTab / 总览页 /
  // 侧栏多处消费。快照采集读取当前焦点栏的内容区。
  // App 按栏保存最近活动标签，工作区待恢复快照由主进程持有。
  const {
    workspaces,
    openTabCounts,
    refreshWorkspaces,
    currentWorkspaceId,
    setCurrentWorkspaceId,
    workspaceOverviewItems,
    visibleTabs,
    handleSwitchWorkspace,
    handleCycleWorkspace,
    handleOverviewSwitch,
    handleOverviewCreate,
    handleUpdateWorkspace,
    handleRemoveWorkspace,
    handleClearWorkspaceData,
    handleReorderWorkspaces,
    handleFreezeWorkspaceTabs,
    handleUnfreezeWorkspaceTabs,
    handleOpenInWorkspace,
    handleOpenInNewWorkspace,
    handleOpenWorkspacesPage,
    captureWorkspaceSnapshot,
  } = useWorkspaces({
    tabs,
    activeTabId,
    getSnapshotAreas,
    isInternalPage,
    lastActiveByWorkspaceRef,
    doSelectTab,
    doCloseTab,
    handleCloseTab,
    showToast: setActionToast,
  });

  /** 总览页卡片右键「编辑工作区」：复用管理工作区对话框（状态在 App 根层）。 */
  const handleOverviewEditWorkspace = useCallback(
    (workspace: Workspace) => {
      void refreshWorkspaces();
      setWorkspaceManagerTarget(workspace);
    },
    [refreshWorkspaces],
  );

  /** 总览页卡片右键「冷冻工作区」：冷冻该工作区全部标签（语义同标签冷冻）。 */
  const handleOverviewFreezeWorkspace = useCallback(
    (workspace: Workspace) => {
      void handleFreezeWorkspaceTabs(workspace.id);
    },
    [handleFreezeWorkspaceTabs],
  );

  /** 总览页卡片右键「解冻工作区」：解冻该工作区全部已冷冻标签（与冷冻并列常驻）。 */
  const handleOverviewUnfreezeWorkspace = useCallback(
    (workspace: Workspace) => {
      void handleUnfreezeWorkspaceTabs(workspace.id);
    },
    [handleUnfreezeWorkspaceTabs],
  );

  const split = useSplitPanes({
    tabs,
    activeTabId,
    setActiveTabId,
    currentWorkspaceId,
    lastActiveByWorkspaceRef: rightLastActiveByWorkspaceRef,
    doSelectTab,
  });
  splitRef.current = split;

  // 左侧栏模块入口 handlers（设置/GenOffice 主页/pi/邮箱/笔记/DeepSeek Harness）。
  // 功能页唯一性（2026-12-05）：实例在其它工作区时移到当前工作区并保持运行状态。
  // 依赖工作区/双栏状态，因此声明在 useWorkspaces / useSplitPanes 之后。
  const {
    handleOpenSettings,
    handleOpenGenOfficeHome,
    handleOpenPi,
    handleOpenMail,
    handleOpenNotebook,
    handleOpenPhoneLink,
    handleOpenDeepSeekHarness,
  } = useModuleOpeners({
    tabs,
    activeTabId,
    setActionToast,
    setPiServiceState,
    setDshStarting,
    currentWorkspaceId,
    rightWorkspaceId: split.rightWorkspaceId,
    splitEnabled: split.enabled,
  });

  useEffect(() => {
    if (!split.enabled) return;
    const paneRightWidth = rightPaneSidebar.expanded ? rightPaneSidebar.width : RIGHT_COLLAPSED;
    void notifyLayout(leftWidth, paneRightWidth, 'right');
  }, [
    bookmarksBarHeight,
    browserViewHidden,
    leftWidth,
    notifyLayout,
    rightPaneSidebar.expanded,
    rightPaneSidebar.width,
    split.enabled,
  ]);

  const handlePaneNavigate = useCallback(
    async (url: string, paneId: 'left' | 'right') => {
      if (split.enabled) splitRef.current?.focusPane(paneId);
      // 目标标签必须属于本栏（2026-12-01 双栏跨栏缺陷修复）：
      // split.left/rightActiveTabId 是渲染层本地状态，可能落后或漂移于主进程
      // 真实 paneId（右栏切工作区/开启双栏时曾把另一栏的非活动标签记为本栏活动
      // 标签）。若直接用它 loadUrl，导航会落到另一栏的标签上，网页画在另一栏
      // （用户报告：右栏主页点书签，网页出现在左栏）。此处以 tabs 快照的真实
      // paneId 为准，不一致时回退到本栏真实活动标签。
      const splitState = splitRef.current;
      const recordedId = split.enabled
        ? paneId === 'right'
          ? split.rightActiveTabId
          : split.leftActiveTabId
        : activeTabId;
      const recordedTab =
        recordedId == null ? undefined : tabs.find((tab) => tab.id === recordedId);
      const recordedInPane = recordedTab != null && (recordedTab.paneId ?? 'left') === paneId;
      const fallbackTab = tabs.find((tab) => tab.active && (tab.paneId ?? 'left') === paneId);
      const targetTab = recordedInPane ? recordedTab : fallbackTab;
      const tabId = targetTab?.id ?? null;
      if (tabId !== null) {
        try {
          await window.urchin.invoke('tab.loadUrl', { tabId, url });
        } catch (error) {
          log.error('Failed to navigate pane:', error);
        }
        return;
      }
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url,
          active: true,
          paneId,
          workspaceId:
            paneId === 'right'
              ? (splitState?.rightWorkspaceId ?? currentWorkspaceId)
              : currentWorkspaceId,
        });
      } catch (error) {
        log.error('Failed to create pane tab:', error);
      }
    },
    [
      activeTabId,
      currentWorkspaceId,
      split.enabled,
      split.leftActiveTabId,
      split.rightActiveTabId,
      tabs,
    ],
  );

  const { hydrate, restoreDeferredPane } = split;
  useEffect(() => {
    let cancelled = false;
    async function loadSession() {
      try {
        const windowId = await getCurrentWindowId();
        const [result, layout] = await Promise.all([
          window.urchin.invoke('tab.list', { windowId }) as Promise<{
            tabs: readonly TabSnapshot[];
          }>,
          window.urchin
            .invoke('ui.sessionLayout.get', {})
            .catch(() => null) as Promise<SessionLayout | null>,
        ]);
        if (cancelled) return;
        setTabs(result.tabs);
        if (layout?.left && layout.right) {
          restoredSessionLayoutRef.current = true;
          setRightExpanded(layout.left.sidebar.expanded);
          setRightExpandedWidth(layout.left.sidebar.width);
          setRightPaneSidebar(layout.right.sidebar);
          if (layout.enabled) {
            setCurrentWorkspaceId(layout.left.workspaceId);
          }
          hydrate(layout, result.tabs);
        }
        if (!layout?.enabled) {
          const active = result.tabs.find((tab) => tab.active);
          setActiveTabId(active?.id ?? result.tabs[0]?.id ?? null);
        }
        setSessionLayoutReady(true);
      } catch (error) {
        log.error('Failed to load tabs:', error);
      }
    }
    void loadSession();
    return () => {
      cancelled = true;
    };
  }, [hydrate, setCurrentWorkspaceId]);

  useEffect(() => {
    if (!sessionLayoutReady || resizingRight) return;
    void window.urchin
      .invoke('ui.sessionLayout.set', {
        focusedPane: split.focusedPane,
        left: {
          workspaceId: currentWorkspaceId,
          sidebar: { expanded: rightExpanded, width: Math.round(rightExpandedWidth) },
        },
        right: { workspaceId: split.rightWorkspaceId, sidebar: rightPaneSidebar },
      })
      .catch((error: unknown) => log.error('Failed to record pane session:', error));
  }, [
    currentWorkspaceId,
    resizingRight,
    rightExpanded,
    rightExpandedWidth,
    rightPaneSidebar,
    sessionLayoutReady,
    split.focusedPane,
    split.rightWorkspaceId,
  ]);

  const handlePaneFocus = (pane: 'left' | 'right') => {
    split.focusPane(pane);
    void restoreDeferredPane(pane).catch((error: unknown) => {
      log.error('Failed to restore pane:', error);
      setActionToast('恢复此栏失败，请重试');
    });
  };

  const handleOpenWebLink = useCallback(
    async (url: string) => {
      const paneId = split.enabled ? split.focusedPane : 'left';
      const workspaceId = paneId === 'right' ? split.rightWorkspaceId : currentWorkspaceId;
      if (split.enabled) splitRef.current?.focusPane(paneId);
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url,
          active: true,
          workspaceId,
          paneId,
        });
      } catch (error) {
        log.error('Failed to open web link:', error);
        throw error;
      }
    },
    [currentWorkspaceId, split.enabled, split.focusedPane, split.rightWorkspaceId],
  );

  // 新标签页归属当前工作区（TP7），依赖 hook 返回的 currentWorkspaceId，
  // 故声明于 hook 调用之后（仅被 JSX onNewTab 消费，移位不影响行为）。
  const handleNewTab = useCallback(async () => {
    try {
      const windowId = await getCurrentWindowId();
      const paneId = split.enabled ? split.focusedPane : 'left';
      const workspaceId =
        split.enabled && paneId === 'right' ? split.rightWorkspaceId : currentWorkspaceId;
      await window.urchin.invoke('tab.create', {
        windowId,
        url: 'urchin://newtab',
        active: true,
        workspaceId,
        paneId,
      });
    } catch (e) {
      log.error('Failed to create tab:', e);
    }
  }, [currentWorkspaceId, split.enabled, split.focusedPane, split.rightWorkspaceId]);

  // 主进程在原生网页/Shell 输入层拦截浏览器快捷键，再按当前窗口分发。
  // 关闭/切换仍走 renderer handler，保留脏编辑守卫；工作区操作按焦点栏执行。
  useEffect(() => {
    const off = window.urchin.on('urchin:browser-shortcut', (payload) => {
      const action = payload as BrowserShortcutAction;
      const pane = split.focusedPane;
      const active = activeTabId == null ? undefined : tabs.find((tab) => tab.id === activeTabId);
      const workspaceId = active?.workspaceId ?? currentWorkspaceId;
      const paneTabs = tabs
        .filter(
          (tab) =>
            (tab.paneId ?? 'left') === pane &&
            (tab.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId,
        )
        .sort((a, b) => a.indexInWindow - b.indexInWindow);
      const selectTab = (index: number): void => {
        const target = paneTabs[index];
        if (target) handleSelectTab(target.id, pane);
      };
      const switchWorkspace = (index: number): void => {
        const target = shortcutWorkspaceTargets(workspaces)[index];
        if (!target) return;
        if (split.enabled && pane === 'right') void split.switchRightWorkspace(target.id);
        else void handleSwitchWorkspace(target.id);
      };

      switch (action.type) {
        case 'new-tab':
          void handleNewTab();
          break;
        case 'close-tab':
          if (activeTabId != null) handleCloseTab(activeTabId);
          break;
        case 'next-tab':
        case 'previous-tab': {
          if (paneTabs.length === 0) break;
          const current =
            activeTabId == null ? -1 : paneTabs.findIndex((tab) => tab.id === activeTabId);
          const delta = action.type === 'next-tab' ? 1 : -1;
          const next =
            current < 0
              ? delta > 0
                ? 0
                : paneTabs.length - 1
              : (current + delta + paneTabs.length) % paneTabs.length;
          selectTab(next);
          break;
        }
        case 'select-tab':
          selectTab(action.index);
          break;
        case 'next-workspace':
        case 'previous-workspace': {
          const currentId =
            split.enabled && pane === 'right' ? split.rightWorkspaceId : currentWorkspaceId;
          const target = cycleShortcutWorkspace(
            workspaces,
            currentId,
            action.type === 'next-workspace' ? 1 : -1,
          );
          if (!target) break;
          if (split.enabled && pane === 'right') void split.switchRightWorkspace(target.id);
          else void handleSwitchWorkspace(target.id);
          break;
        }
        case 'select-workspace':
          switchWorkspace(action.index);
          break;
      }
    });
    return off;
  }, [
    activeTabId,
    currentWorkspaceId,
    handleCloseTab,
    handleNewTab,
    handleSelectTab,
    handleSwitchWorkspace,
    split,
    tabs,
    workspaces,
  ]);

  // 双栏：右栏可见标签（镜像当前工作区）与活动标签；右栏布局/比例处理
  const rightVisibleTabs = split.enabled
    ? tabs.filter(
        (t) =>
          (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === split.rightWorkspaceId &&
          !t.url.startsWith('urchin://workspaces'),
      )
    : [];
  const rightActiveTab = split.enabled
    ? (tabs.find((t) => t.id === split.rightActiveTabId) ?? null)
    : null;
  const leftActiveTab = split.enabled
    ? (tabs.find((t) => t.id === split.leftActiveTabId) ?? null)
    : activeTab;
  const handleRightPaneLayout = useCallback(
    (paneRightWidth: number) => {
      void notifyLayout(leftWidth, paneRightWidth, 'right');
    },
    [leftWidth, notifyLayout],
  );
  const splitDividerDrag = useRef<{ id: number; start: number; span: number } | null>(null);
  const handleSplitDividerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || splitDividerDrag.current) return;
    const divider = e.currentTarget.getBoundingClientRect();
    const left = e.currentTarget.previousElementSibling?.getBoundingClientRect();
    const row = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!left || !row) return;
    const span = row.right - left.left - divider.width;
    if (span <= 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    splitDividerDrag.current = {
      id: e.pointerId,
      start: left.left + e.clientX - divider.left,
      span,
    };
  }, []);
  const { updateRatio } = split;
  const handleSplitDividerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = splitDividerDrag.current;
      if (drag?.id !== e.pointerId) return;
      void updateRatio((e.clientX - drag.start) / drag.span).catch((error: unknown) =>
        log.error('Failed to update split ratio:', error),
      );
    },
    [updateRatio],
  );
  const handleSplitDividerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (splitDividerDrag.current?.id === e.pointerId) splitDividerDrag.current = null;
  }, []);
  const handleRightPaneNewTab = useCallback(async () => {
    await window.urchin.invoke('tab.create', {
      windowId: await getCurrentWindowId(),
      url: 'urchin://newtab',
      active: true,
      workspaceId: split.rightWorkspaceId,
      paneId: 'right',
    });
  }, [split.rightWorkspaceId]);

  /** 右栏工作区循环（折叠态滚轮/图标切换）：只切换右栏，不影响左栏工作区 */
  const handleCycleRightWorkspace = useCallback(
    (dir: 1 | -1) => {
      if (workspaces.length === 0) return;
      const idx = workspaces.findIndex((w) => w.id === split.rightWorkspaceId);
      if (idx < 0) return;
      const next = workspaces[idx + dir];
      if (next) void split.switchRightWorkspace(next.id);
    },
    [workspaces, split],
  );

  /** 折叠态：悬停工作区切换器时抑制侧栏自动展开（滚轮切换不被打断）。 */
  const handleWorkspaceAvatarEnter = useCallback(() => {
    workspaceAvatarHoverRef.current = true;
    if (rightHoverTimerRef.current) {
      clearTimeout(rightHoverTimerRef.current);
      rightHoverTimerRef.current = null;
    }
    setRightHovered(false);
  }, []);
  const handleWorkspaceAvatarLeave = useCallback(() => {
    workspaceAvatarHoverRef.current = false;
  }, []);

  /**
   * 工作区图标右键菜单（2026-12-08 用户指令）：原悬浮球右键维护菜单迁入。
   * 由主进程原生 Menu 弹出（菜单向左展开会覆盖网页区，渲染层浮层会被 BrowserView 盖住）。
   */
  const handleWorkspaceMaintenanceMenu = useCallback(() => {
    void window.urchin.invoke('ui.workspace.maintenanceMenu', {}).catch((error: unknown) => {
      log.error('Failed to open workspace maintenance menu:', error);
    });
  }, []);

  // 折叠态工作区总览页开关（handleOpenWorkspacesPage）/ 总览页数据
  // （workspaceOverviewItems）/ 当前工作区标签列表（visibleTabs）均已随工作区
  // 状态收拢进 use-workspaces.ts（见上方 hook 调用点）。

  // 按住侧边栏空白处拖动窗口（左/右两侧栏共用）
  const windowDrag = useWindowDrag();

  // 左右侧栏 DOM 引用：用于在宽度过渡期间读取实际 offsetWidth，同步 BrowserView bounds
  const leftAsideRef = useRef<HTMLElement>(null);
  const rightAsideRef = useRef<HTMLElement>(null);

  // 主页跳转（主页按钮）：新建标签打开主页，绝不把当前网站标签原地变成主页
  // （原地跳转会毁掉被顶下去的网站标签——此前"变新标签页"bug 的根因）。
  // 当前已是最新主页（urchin://newtab）时不重复创建，避免堆叠主页标签。
  const handleGoHome = useCallback(() => {
    if (activeTab?.url === 'urchin://newtab') return;
    void (async () => {
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url: 'urchin://newtab',
          active: true,
        });
      } catch (e) {
        log.error('Failed to open homepage:', e);
      }
    })();
  }, [activeTab?.url]);

  // Windows 使用自绘 chrome（8px 外框 + 圆角 shell + 自绘标题栏）；
  // 其他平台保留原生标题栏，渲染层不叠加外框/标题栏，避免双重窗口装饰。
  const useCustomChrome = window.urchin.platform === 'win32';

  // 侧栏宽度过渡同步：侧栏展开/折叠/悬停时有 CSS width transition（150/300ms），
  // 而 notifyLayout 在切换瞬间发送目标宽度，BrowserView 瞬间跳到目标宽度，
  // 过渡期侧栏仍较宽 → 网页盖住侧栏。此处用 rAF 循环读取实际宽度并同步主进程，
  // 使 BrowserView bounds 跟随动画宽度，消除覆盖。过渡结束后停止。
  useEffect(() => {
    if (!useCustomChrome) return;
    let raf = 0;
    let lastLeft = -1;
    let lastRight = -1;
    let stableCount = 0;
    const sync = (): void => {
      const leftEl = leftAsideRef.current;
      const rightEl = rightAsideRef.current;
      const left = leftEl
        ? Math.round(leftEl.offsetWidth)
        : leftExpanded
          ? leftExpandedWidth
          : LEFT_COLLAPSED;
      const right = rightEl
        ? Math.round(rightEl.offsetWidth)
        : rightExpanded || rightHovered
          ? rightExpandedWidth
          : RIGHT_COLLAPSED;
      if (left !== lastLeft || right !== lastRight) {
        lastLeft = left;
        lastRight = right;
        stableCount = 0;
        void notifyLayout(left, right);
      } else {
        stableCount += 1;
      }
      // 连续 6 帧宽度不变（约 100ms）或总时长超 450ms 后停止
      if (stableCount < 6) {
        raf = requestAnimationFrame(sync);
      }
    };
    raf = requestAnimationFrame(sync);
    const stop = window.setTimeout(() => cancelAnimationFrame(raf), 450);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(stop);
    };
  }, [
    leftExpandedWidth,
    leftExpanded,
    leftHovered,
    leftRetracting,
    rightExpanded,
    rightHovered,
    rightRetracting,
    rightExpandedWidth,
    notifyLayout,
    useCustomChrome,
  ]);

  // ── 底部悬浮状态栏：状态同步 + 动作分发 ──
  // 状态栏为独立透明子窗口悬浮于网页之上（main/status-bar/status-bar-overlay.ts），
  // 不在主窗口 React 层渲染。主渲染进程仍是 tab/建议/书签/toast/主题 的单一真源；
  // 此处组装快照经 ui.statusbar.sync 同步给主进程转发，用户动作经 ui.statusbar.action
  // 回传分发到既有 handler（见下方 effect）。
  const statusBarState = useMemo<StatusBarState>(() => {
    // 所有页面（含 GenOffice 与 pi 聊天页）均用悬浮地址栏
    const statusBarVisible = true;
    // 导航禁用页面（设置/邮件/主页/工作区/文件查看器）：后退/前进/刷新无意义
    const isNavDisabledPage = isInternalPage && !isGenOfficeTab && !isGenOfficeHomeTab;
    // toast 优先级：DeepSeek Harness 启动 > 截图/翻译 > 书签
    const toast = dshStarting
      ? { text: '正在启动 DeepSeek Harness…', spinning: true }
      : actionToast
        ? { text: actionToast }
        : bookmarkToast
          ? { text: bookmarkToast }
          : null;
    return {
      visible: statusBarVisible,
      url: activeTab?.url ?? '',
      loading: activeTab?.loading ?? false,
      securityState: getSecurityState(activeTab?.url ?? ''),
      canGoBack: !isNavDisabledPage && !!activeTab?.canGoBack,
      canGoForward: !isNavDisabledPage && !!activeTab?.canGoForward,
      reloadDisabled: !activeTabId || isNavDisabledPage,
      bookmarkSaved,
      bookmarkable: !isNavDisabledPage && !!activeTab?.url && isBookmarkable(activeTab.url),
      screenshotDisabled: !activeTabId,
      clipDisabled: !activeTab?.url || !/^https?:\/\//i.test(activeTab.url),
      translateActive,
      translateDisabled: !activeTab?.url || !/^https?:\/\//i.test(activeTab.url),
      searchEngine,
      suggestions: suggestions.map((s) => ({ ...s })),
      toast,
      theme,
    };
  }, [
    isGenOfficeTab,
    isGenOfficeHomeTab,
    isInternalPage,
    activeTab?.url,
    activeTab?.loading,
    activeTab?.canGoBack,
    activeTab?.canGoForward,
    activeTabId,
    bookmarkSaved,
    actionToast,
    bookmarkToast,
    dshStarting,
    translateActive,
    searchEngine,
    suggestions,
    theme,
  ]);

  useEffect(() => {
    void window.urchin.invoke('ui.statusbar.sync', statusBarState).catch((e) => {
      log.error('Failed to sync status bar state:', e);
    });
  }, [statusBarState]);

  // 悬浮层用户动作 → 分发到既有 handler（与原内嵌地址栏行为一致）
  useEffect(() => {
    const off = window.urchin.on('ui.statusbar.action', (payload) => {
      const action = payload as StatusBarAction;
      switch (action.type) {
        case 'navigate':
          void handleNavigate(action.url);
          break;
        case 'back':
          void handleGoBack();
          break;
        case 'forward':
          void handleGoForward();
          break;
        case 'reload':
          void handleReload();
          break;
        case 'go-home':
          void handleGoHome();
          break;
        case 'bookmark-toggle':
          void handleSaveBookmark();
          break;
        case 'screenshot':
          void handleScreenshot();
          break;
        case 'download':
          if (activeTabIdRef.current)
            void window.urchin
              .invoke('download.open', { tabId: activeTabIdRef.current })
              .catch((e: unknown) => setActionToast(`下载面板打开失败：${String(e)}`));
          break;
        case 'clip':
          void handleClip();
          break;
        case 'translate':
          void handleTranslate();
          break;
        case 'suggestion-query':
          void handleSuggestionQuery(action.query);
          break;
        case 'focus-page':
          // 主进程已处理焦点；此处无需动作
          break;
      }
    });
    return off;
  }, [
    handleNavigate,
    handleGoBack,
    handleGoForward,
    handleReload,
    handleGoHome,
    handleSaveBookmark,
    handleScreenshot,
    handleClip,
    handleTranslate,
    handleSuggestionQuery,
  ]);

  return (
    <div
      className={cn(
        'h-screen w-screen overflow-hidden',
        useCustomChrome ? 'app-window-frame' : 'bg-titlebar',
      )}
      // 外框（8px #F6F2F0）长按拖动窗口：仅当点到外框本身（e.target===currentTarget）时启动，
      // 避免与标题栏/侧栏/内容交互冲突。
      onPointerDown={(e) => {
        if (useCustomChrome && e.target === e.currentTarget) {
          windowDrag.startDrag(e);
        }
      }}
      onPointerMove={windowDrag.moveDrag}
      onPointerUp={windowDrag.endDrag}
      onPointerCancel={windowDrag.endDrag}
      // 拖放本地文件到窗口：直接按类型在新标签页打开（audio/video/pdf 原生渲染，文本走查看器）
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        // 中转区拖入：link/video → 打开 URL
        const transitItem = parseTransitDrag(e.dataTransfer);
        if (transitItem) {
          if ((transitItem.kind === 'link' || transitItem.kind === 'video') && transitItem.url) {
            handleOpenFilePath(transitItem.url);
          }
          return;
        }
        const file = e.dataTransfer.files[0];
        if (!file) return;
        const path = resolveDroppedFilePath(file);
        if (path) handleOpenFilePath(path);
      }}
    >
      <div
        data-app-window-bg="true"
        // 窗口统一底色：以标题栏同色令牌 --color-titlebar 为顶部基调，向下渐变到
        // surface；左右侧栏/内容区/地址栏均透明，让同一层渐变贯穿整个窗口，消除各区域
        // 独立背景造成的竖向色带。顶部只在中段叠一层极淡品牌色，边缘仍保持标题栏同色。
        className={cn(
          'flex h-full w-full flex-col overflow-hidden bg-titlebar',
          useCustomChrome && 'app-window-shell',
        )}
        style={{
          backgroundColor: theme === 'dark' ? 'var(--color-surface)' : undefined,
          backgroundImage:
            theme === 'dark'
              ? 'none'
              : 'radial-gradient(ellipse 92% 42% at 50% 18%, color-mix(in srgb, var(--color-primary) 8%, transparent) 0%, transparent 72%), linear-gradient(180deg, var(--color-titlebar) 0%, color-mix(in srgb, var(--color-titlebar) 60%, var(--color-surface)) 26%, var(--color-surface) 66%, var(--color-surface-secondary) 100%)',
        }}
      >
        {useCustomChrome && (
          <AppTitleBar
            bookmarksEnabled={titlebarBookmarks.enabled}
            bookmarksExpanded={titlebarBookmarks.expanded}
            bookmarksControls={
              split.enabled ? 'bookmarks-bar-left bookmarks-bar-right' : 'bookmarks-bar'
            }
            onToggleBookmarks={titlebarBookmarks.toggle}
          />
        )}

        {/* 主体三列：左/右侧栏夹住中区，整体位于自绘标题栏下方 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* === 左侧栏 ===
           *  背景透明，透出窗口级统一渐变（顶部与 OS 原生标题栏同色）；
           *  border-r 保留：这是"左侧边栏与网页区"之间的分割线
           *  （网页区左上角圆角的夹角边之一）。
           *  尺寸与悬停状态由 App 持有（leftWidth 同时驱动主进程 BrowserView bounds）。 */}
          <LeftSidebar
            expanded={leftExpanded}
            hovered={leftHovered}
            retracting={leftRetracting}
            width={leftWidth}
            resizing={resizingLeft}
            onResizeStart={handleLeftResizeStart}
            onResizeMove={handleLeftResizeMove}
            onResizeEnd={handleLeftResizeEnd}
            asideRef={leftAsideRef}
            piServiceState={piServiceState}
            dshServiceState={dshStarting ? 'starting' : dshServiceState}
            onToggle={handleToggleLeft}
            onMouseEnter={handleLeftMouseEnter}
            onMouseLeave={handleLeftMouseLeave}
            doubleTap={leftDoubleTap}
            onOpenDeepSeekHarness={() => void handleOpenDeepSeekHarness(split.focusedPane)}
            onOpenPi={() => void handleOpenPi(split.focusedPane)}
            onOpenNotebook={() => void handleOpenNotebook()}
            onOpenGenOfficeHome={() => void handleOpenGenOfficeHome()}
            onOpenMail={() => void handleOpenMail()}
            onOpenPhoneLink={() => void handleOpenPhoneLink()}
            onOpenSettings={() => void handleOpenSettings()}
          />

          {/* === 中间列：ContentArea（内容区 + 编辑守卫弹窗 + 划词翻译卡） ===
           *  展示组件见 content/ContentArea.tsx（refactor-plan-p2 §2.3 步骤 4）；
           *  标签/工作区/守卫触发的真源仍在 App（tab 生命周期被侧栏列表、
           *  右键菜单、tab:event 弹回守卫多处消费）。 */}
          <div
            className="relative flex min-w-0 flex-1 overflow-hidden"
            style={split.enabled ? { flex: `${split.ratio} 1 0%` } : undefined}
            data-pane="left"
            data-workspace-id={currentWorkspaceId}
            onPointerDown={split.enabled ? () => handlePaneFocus('left') : undefined}
          >
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              {useCustomChrome && bookmarksBarHeight > 0 && (
                <BookmarksBar
                  id={split.enabled ? 'bookmarks-bar-left' : 'bookmarks-bar'}
                  pageTabId={leftActiveTab?.url.startsWith('urchin://') ? null : leftActiveTab?.id}
                  pageUrl={leftActiveTab?.url ?? ''}
                  onNavigate={(url) => void handlePaneNavigate(url, 'left')}
                />
              )}
              <ContentArea
                contentAreaRef={contentAreaRef}
                activeTab={leftActiveTab}
                activeTabId={split.leftActiveTabId}
                onRestorePane={
                  split.deferredPane === 'left' ? () => handlePaneFocus('left') : undefined
                }
                tabCount={tabs.length}
                onNavigate={(url) => void handlePaneNavigate(url, 'left')}
                onOpenWebLink={handleOpenWebLink}
                onOpenFileInGenOffice={() => void handleOpenFilePicker('genoffice')}
                onFileViewerToast={showEditorToast}
                workspaceOverviewItems={workspaceOverviewItems}
                currentWorkspaceId={currentWorkspaceId}
                onOverviewSwitch={handleOverviewSwitch}
                onOverviewCreate={handleOverviewCreate}
                onOverviewReorder={handleReorderWorkspaces}
                onOverviewEditWorkspace={handleOverviewEditWorkspace}
                onOverviewFreezeWorkspace={handleOverviewFreezeWorkspace}
                onOverviewUnfreezeWorkspace={handleOverviewUnfreezeWorkspace}
                guardAsk={editorGuardAsk}
                onGuardDismiss={() => setEditorGuardAsk(null)}
              />
            </div>

            {/* === 右侧栏 ===
             *  展示组件见 sidebar/RightSidebar.tsx（refactor-plan-p2 §2.3 步骤 3）；
             *  尺寸/悬停状态仍由 App 持有（rightWidth 驱动主进程 BrowserView bounds）。 */}
            <RightSidebar
              asideRef={rightAsideRef}
              width={rightWidth}
              effectiveExpanded={effectiveRightExpanded}
              resizing={resizingRight}
              retracting={rightRetracting}
              windowDrag={windowDrag}
              onMouseEnter={handleRightMouseEnter}
              onMouseLeave={handleRightMouseLeave}
              doubleTap={rightDoubleTap}
              onResizeStart={handleRightResizeStart}
              onResizeMove={handleRightResizeMove}
              onResizeEnd={handleRightResizeEnd}
              workspaces={workspaces}
              currentWorkspaceId={currentWorkspaceId}
              onCycleWorkspace={handleCycleWorkspace}
              tabs={visibleTabs}
              activeTabId={split.leftActiveTabId}
              onSelectTab={(id) => handleSelectTab(id, split.enabled ? 'left' : undefined)}
              onCloseTab={handleCloseTab}
              onNewTab={() => void handleNewTab()}
              onTabPointerDown={handleTabPointerDown}
              onTabPointerMove={handleTabPointerMove}
              onTabPointerEnd={handleTabPointerEnd}
              onTabContextMenu={handleTabContextMenu}
              switcherMode={workspaceSwitcherMode}
              onSwitcherCycle={handleCycleWorkspace}
              onSwitcherClick={
                workspaceSwitcherMode === 'cards' ? handleOpenWorkspacesPage : handleToggleRight
              }
              onSwitcherPointerEnter={handleWorkspaceAvatarEnter}
              onSwitcherPointerLeave={handleWorkspaceAvatarLeave}
              onSwitcherContextMenu={handleWorkspaceMaintenanceMenu}
              onToggleSplit={() => void split.toggleSplit()}
              splitEnabled={split.enabled}
            />
            {split.enabled && split.focusedPane === 'left' && <PaneFocusRing />}
          </div>
          {split.enabled && (
            <>
              {/* 双栏边界线：分隔柱已删，两栏边界重叠为一条 1px 线；
               *  透明命中带覆盖线左侧 8px，保留按住左右拖动调整栏宽的能力。 */}
              <div
                className="relative shrink-0 touch-none cursor-col-resize border-l border-border hover:border-primary/50"
                style={{ width: SPLIT_DIVIDER_WIDTH }}
                role="separator"
                aria-label="调整双栏比例"
                onPointerDown={handleSplitDividerDown}
                onPointerMove={handleSplitDividerMove}
                onPointerUp={handleSplitDividerEnd}
                onPointerCancel={handleSplitDividerEnd}
                onLostPointerCapture={handleSplitDividerEnd}
              >
                <div aria-hidden="true" className="absolute inset-y-0 -left-2 right-0 z-10" />
              </div>
              <div
                className="flex min-w-0 overflow-hidden"
                style={{ flex: `${1 - split.ratio} 1 0%` }}
              >
                <RightPaneView
                  contentAreaRef={rightContentAreaRef}
                  activeTab={rightActiveTab}
                  activeTabId={split.rightActiveTabId}
                  tabCount={rightVisibleTabs.length}
                  onLayoutChange={handleRightPaneLayout}
                  sessionSidebar={rightPaneSidebar}
                  onSessionSidebarChange={setRightPaneSidebar}
                  onRestorePane={
                    split.deferredPane === 'right' ? () => handlePaneFocus('right') : undefined
                  }
                  onFocusPane={() => handlePaneFocus('right')}
                  focused={split.focusedPane === 'right'}
                  onOpenWebLink={handleOpenWebLink}
                  autoExpand={rightSidebarAutoExpand}
                  hoverDelay={sidebarHoverDelay}
                  bookmarksBar={
                    useCustomChrome && bookmarksBarHeight > 0 ? (
                      <BookmarksBar
                        id="bookmarks-bar-right"
                        pageTabId={
                          rightActiveTab?.url.startsWith('urchin://') ? null : rightActiveTab?.id
                        }
                        pageUrl={rightActiveTab?.url ?? ''}
                        onNavigate={(url) => void handlePaneNavigate(url, 'right')}
                      />
                    ) : undefined
                  }
                  onNavigate={(url) => void handlePaneNavigate(url, 'right')}
                  onOpenFileInGenOffice={() => void handleOpenFilePicker('genoffice')}
                  onFileViewerToast={showEditorToast}
                  workspaceOverviewItems={workspaceOverviewItems}
                  currentWorkspaceId={split.rightWorkspaceId}
                  onOverviewSwitch={(id) => {
                    void split
                      .switchRightWorkspace(id)
                      .then(() => {
                        if (rightActiveTab?.url.startsWith('urchin://workspaces')) {
                          handleCloseTab(rightActiveTab.id);
                        }
                      })
                      .catch((error: unknown) =>
                        log.error('Failed to switch right workspace:', error),
                      );
                  }}
                  onOverviewCreate={handleOverviewCreate}
                  onOverviewReorder={handleReorderWorkspaces}
                  onOverviewEditWorkspace={handleOverviewEditWorkspace}
                  onOverviewFreezeWorkspace={handleOverviewFreezeWorkspace}
                  onOverviewUnfreezeWorkspace={handleOverviewUnfreezeWorkspace}
                  guardAsk={editorGuardAsk}
                  onGuardDismiss={() => setEditorGuardAsk(null)}
                  workspaces={workspaces}
                  onCycleWorkspace={handleCycleRightWorkspace}
                  tabs={rightVisibleTabs}
                  onSelectTab={(tabId) => {
                    split.focusPane('right');
                    handleSelectTab(tabId, 'right');
                  }}
                  onCloseTab={handleCloseTab}
                  onNewTab={() => void handleRightPaneNewTab()}
                  onTabPointerDown={handleTabPointerDown}
                  onTabPointerMove={handleTabPointerMove}
                  onTabPointerEnd={handleTabPointerEnd}
                  onTabContextMenu={handleTabContextMenu}
                  switcherMode={workspaceSwitcherMode}
                  onSwitcherCycle={handleCycleRightWorkspace}
                  onOpenWorkspacesPage={
                    workspaceSwitcherMode === 'cards'
                      ? () => {
                          if (rightActiveTab?.url.startsWith('urchin://workspaces')) {
                            handleCloseTab(rightActiveTab.id);
                            return;
                          }
                          void captureWorkspaceSnapshot(split.rightWorkspaceId);
                          void getCurrentWindowId()
                            .then((windowId) =>
                              window.urchin.invoke('tab.create', {
                                windowId,
                                url: 'urchin://workspaces',
                                workspaceId: split.rightWorkspaceId,
                                paneId: 'right',
                                active: true,
                              }),
                            )
                            .catch((error: unknown) =>
                              log.error('Failed to open right workspace overview:', error),
                            );
                        }
                      : undefined
                  }
                  onSwitcherPointerEnter={handleWorkspaceAvatarEnter}
                  onSwitcherPointerLeave={handleWorkspaceAvatarLeave}
                  onSwitcherContextMenu={handleWorkspaceMaintenanceMenu}
                  onToggleSplit={() => void split.toggleSplit()}
                  splitEnabled={split.enabled}
                  windowDrag={windowDrag}
                />
              </div>
            </>
          )}
        </div>

        {/* 迷你播放条（App 级）：音乐跨标签播放时的全局控制 */}
        <MiniPlayer
          activeUrls={[leftActiveTab?.url, rightActiveTab?.url].filter(
            (url): url is string => typeof url === 'string',
          )}
        />

        {/* 标签卡片右键菜单（TP7）：在另一工作区打开当前页 / 新工作区 / 固定 / 冷冻标签 / 解冻标签 / 关闭标签 */}
        {tabCardMenu && (
          <TabCardContextMenu
            x={tabCardMenu.x}
            y={tabCardMenu.y}
            tab={tabCardMenu.tab}
            workspaces={workspaces}
            onClose={() => setTabCardMenu(null)}
            onOpenInWorkspace={(workspaceId, tab) => void handleOpenInWorkspace(workspaceId, tab)}
            onOpenInNewWorkspace={(tab) => void handleOpenInNewWorkspace(tab)}
            onCloseTab={(tabId) => handleCloseTab(tabId)}
            onSetPinned={handleSetTabPinned}
            onSetFrozen={handleSetTabFrozen}
          />
        )}

        {/* 工作区管理对话框（右键工作区选项卡触发，TP7） */}
        <CalendarReminderToast />
        {workspaceManagerTarget && (
          <WorkspaceManagerDialog
            workspace={workspaceManagerTarget}
            hasOpenTabs={tabs.some((tab) => tab.workspaceId === workspaceManagerTarget.id)}
            otherWindowOpenTabs={Math.max(
              0,
              (openTabCounts[workspaceManagerTarget.id] ?? 0) -
                tabs.filter((tab) => tab.workspaceId === workspaceManagerTarget.id).length,
            )}
            onClose={() => setWorkspaceManagerTarget(null)}
            onSave={(id, patch) => handleUpdateWorkspace(id, patch)}
            onClearData={(id) => handleClearWorkspaceData(id)}
            onRemove={(id) => handleRemoveWorkspace(id)}
          />
        )}
      </div>
    </div>
  );
}
