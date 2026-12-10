/**
 * M2 Tab Manager · BrowserView 窗口集成
 *
 * 职责：
 * 1. tab 创建时将 BrowserView 挂载到所属窗口
 * 2. tab 激活时切换窗口的 BrowserView
 * 3. tab 移除时从窗口卸载 BrowserView
 * 4. 窗口 resize 时更新 BrowserView 的 bounds
 * 5. 将 TabManager 内部事件桥接到渲染进程（webContents.send）
 * 6. 维护布局状态（左侧栏/右侧栏/下侧栏宽高），据此调整 BrowserView bounds
 *
 * 设计理由：
 * TabManager 本身不感知窗口（仅持有 windowId），通过此集成层将 tab 事件
 * 翻译为对 BrowserWindow 的操作，保持 TabManager 的可测试性。
 *
 * 阶段2 解耦决策：
 * 移除 contentViewHidden 状态（不再有 AI 模式切换）。
 * ADR-014：pi 聊天页是 pi-web-host 托管的普通 http 标签（BrowserView 正常渲染），
 * 不再使用 urchin://ai（已释放给未来原生 AI 助手）。
 * 通过 URL 判断决定 BrowserView 是否让出空间：
 * - urchin://settings 等 React 渲染的内部页 → ZERO_BOUNDS
 * - 其他 URL → 非零 bounds（BrowserView 显示外部网页）
 */
import type { TabManager } from './tab-manager';
import type { BrowserViewLike, TabSnapshot } from './types';
import { DEFAULT_PANE_ID, paneKey, type PaneId } from './types';
import type { WindowManager } from '../windows/window-manager';
import { createLogger } from '@urchin/logger';
import { PANE_FOCUS_RING_WIDTH, SPLIT_DIVIDER_WIDTH } from '../../shared/pane-layout';

const log = createLogger('view-integration');

/** 默认布局尺寸（px）
 *  左右侧栏启动默认折叠（与渲染进程 App.tsx 的 leftExpanded/rightExpanded 初始值保持同步），
 *  折叠宽度为 44px。 */
const DEFAULT_LEFT_WIDTH = 44;
const DEFAULT_RIGHT_WIDTH = 44;
const DEFAULT_BOTTOM_HEIGHT = 48;

/**
 * Windows 自绘窗口 chrome 尺寸（px）。
 *
 * 与渲染层同步：
 * - tokens.css 的 --window-frame-width / --window-titlebar-height
 * - components/app-titlebar.tsx 的标题栏高度（由 CSS 变量控制）
 *
 * BrowserView 是独立原生视图，不受渲染层 CSS 裁剪；必须按标题栏高度内缩，
 * 否则网页会盖住自绘标题栏。2026-12-09 起窗口外框宽度为 0（不再留边条）。
 * 非 Windows 保留原生标题栏，不做内缩（0）。
 */
const USE_CUSTOM_CHROME = process.platform === 'win32';
/**
 * 窗口外框宽度（px）。2026-12-09 用户指令：取消主窗口四周的悬浮卡片外框/边条，
 * 网页与侧栏直接贴到窗口边缘，故为 0。保留常量是因为几何计算仍按「外框内缩」建模，
 * 后续恢复外框时只需改此一处（渲染层需同步 tokens.css 的 --window-frame-width）。
 */
export const WINDOW_FRAME_WIDTH = 0;
/** 自绘标题栏高度：与地址栏卡片等高（status-bar-overlay.ts CARD_HEIGHT = 40；
 * 2026-11-13 用户指令「标题栏高度 = 地址栏高度」），地址栏恰好覆盖标题栏带。 */
export const WINDOW_TITLEBAR_HEIGHT = USE_CUSTOM_CHROME ? 40 : 0;
/**
 * 窗口外壳底部预留高度（px）。原为 6px，用于露出 .app-window-shell::after 的底部内阴影；
 * 2026-12-09 取消悬浮卡片效果后网页直接铺到窗口底，改为 0。
 */
export const SHELL_BOTTOM_INSET = 0;

/** 由渲染进程 React 组件渲染的内部 URL 前缀（不显示 BrowserView）。
 *  settings 作为 React 渲染的内部页面；newtab 主页同为 React 渲染；
 *  file-viewer 本地文件查看器同为 React 渲染（文件路径经 ?path= 参数传入）；
 *  genoffice-home 为 GenOffice 文档模块主页（阶段 4.5，React 渲染）。
 *  notebook 为笔记 / 便利贴页（M27，React 渲染）。
 *  ADR-014：pi 入口不再使用 urchin://ai（已释放给未来原生 AI 助手）；pi 聊天页
 *  是 pi-web-host 托管的普通 http 标签，BrowserView 正常渲染。 */
const URCHIN_RENDERER_HOSTS = [
  'urchin://settings',
  'urchin://mail',
  'urchin://notebook',
  'urchin://newtab',
  'urchin://file-viewer',
  'urchin://genoffice-home',
  'urchin://workspaces',
  'urchin://phone-link',
];

/** 判断 URL 是否应由渲染进程 React 组件渲染（而非 BrowserView）。
 *  注意：Electron 会把 urchin://settings 规范化为 urchin://settings/（末尾加斜杠），
 *  所以用 startsWith 判断，兼容两种形式。 */
function isRendererManagedUrl(url: string): boolean {
  if (!url) return false;
  return URCHIN_RENDERER_HOSTS.some((prefix) => url === prefix || url.startsWith(prefix + '/'));
}

/** 全零 bounds（用于隐藏 BrowserView） */
const ZERO_BOUNDS = { x: 0, y: 0, width: 0, height: 0 };

/** 事件推送通道名 */
const TAB_EVENT_CHANNEL = 'tab:event';

/** 推送到渲染进程的事件 payload */
export interface TabEventPayload {
  readonly type: 'created' | 'updated' | 'removed' | 'activated' | 'crashed' | 'focused';
  readonly snapshot: TabSnapshot;
}

/** 布局状态：左/右侧栏宽度 + 下侧栏区域高度 */
export interface LayoutState {
  bookmarksBarHeight?: number;
  leftWidth: number;
  rightWidth: number;
  /**
   * 底部悬浮状态栏区域高度（供 BookmarkPanel 定位与悬浮层几何计算）。
   * BrowserView 不再据此内缩——网页铺到窗口底部，状态栏以独立子窗口悬浮其上。
   */
  bottomHeight: number;
  /** 临时隐藏 BrowserView（如收藏夹面板弹出时） */
  browserViewHidden: boolean;
}

const DEFAULT_LAYOUT_STATE: LayoutState = {
  bookmarksBarHeight: 0,
  leftWidth: DEFAULT_LEFT_WIDTH,
  rightWidth: DEFAULT_RIGHT_WIDTH,
  bottomHeight: DEFAULT_BOTTOM_HEIGHT,
  browserViewHidden: false,
};

/**
 * 按栏布局状态（双栏布局）。
 * 单栏 = 只有 left 栏：未显式指定 paneId 的读写一律落到 left，行为与
 * 引入栏模型前完全等价；right 栏仅在分栏开启后参与计算。
 * leftWidth（窗口左侧栏）为窗口级共享，仅取 left 栏值（见 computeViewBounds）。
 */
/** 分栏状态：默认关闭（单栏），开启后按 ratio 在 left/right 间分配内容区宽度 */
export interface SplitLayoutState {
  enabled: boolean;
  /** 左栏占内容区（扣左侧栏后）的比例，0.1–0.9 */
  ratio: number;
}
const windowLayouts = new Map<
  number,
  { panes: Record<PaneId, LayoutState>; split: SplitLayoutState; focusedPane: PaneId }
>();

function layoutForWindow(windowId: number) {
  let layout = windowLayouts.get(windowId);
  if (!layout) {
    layout = {
      panes: { left: { ...DEFAULT_LAYOUT_STATE }, right: { ...DEFAULT_LAYOUT_STATE } },
      split: { enabled: false, ratio: 0.5 },
      focusedPane: DEFAULT_PANE_ID,
    };
    windowLayouts.set(windowId, layout);
  }
  return layout;
}

export function getSplitLayout(windowId = 1): SplitLayoutState {
  return { ...layoutForWindow(windowId).split };
}

export function getFocusedPane(windowId: number): PaneId {
  const layout = layoutForWindow(windowId);
  return layout.split.enabled ? layout.focusedPane : DEFAULT_PANE_ID;
}

export function setFocusedPane(windowId: number, pane: PaneId): void {
  layoutForWindow(windowId).focusedPane = pane;
}

export function setSplitLayout(next: Partial<SplitLayoutState>, windowId = 1): SplitLayoutState {
  const splitLayout = layoutForWindow(windowId).split;
  if (next.enabled !== undefined) {
    splitLayout.enabled = next.enabled;
    if (!next.enabled) setFocusedPane(windowId, DEFAULT_PANE_ID);
  }
  if (next.ratio !== undefined) {
    splitLayout.ratio = Math.min(0.9, Math.max(0.1, next.ratio));
  }
  return { ...splitLayout };
}

/**
 * 计算 BrowserView 的 bounds。
 *
 * 内容区 = 窗口减去四周外框（frame）与顶部自绘标题栏；再按左右侧栏宽度扣除中间网页区域。
 * 不再减去底部状态栏高度：状态栏改为独立透明子窗口悬浮于网页之上，
 * 网页内容可铺到窗口底部，状态栏不再占用布局高度。
 * 2026-12-09 取消外壳 3D 边条后 SHELL_BOTTOM_INSET 为 0，网页直接铺到窗口底。
 * x = frame + leftWidth, y = frame + titlebar,
 * width = windowWidth - 2*frame - leftWidth - rightWidth,
 * height = windowHeight - 2*frame - titlebar - SHELL_BOTTOM_INSET。
 * 原生视图再内缩焦点框宽度，避免 WebContentsView 盖住渲染层焦点外框。
 */
export function computeViewBounds(
  windowBounds: { width: number; height: number },
  paneId: PaneId = DEFAULT_PANE_ID,
  windowId = 1,
): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const { panes, split: splitLayout } = layoutForWindow(windowId);
  const ls = panes[paneId];
  const horizontalInset = WINDOW_FRAME_WIDTH * 2;
  const verticalInset =
    WINDOW_FRAME_WIDTH * 2 +
    WINDOW_TITLEBAR_HEIGHT +
    (ls.bookmarksBarHeight ?? 0) +
    SHELL_BOTTOM_INSET;
  const y = WINDOW_FRAME_WIDTH + WINDOW_TITLEBAR_HEIGHT + (ls.bookmarksBarHeight ?? 0);
  const height = Math.max(0, windowBounds.height - verticalInset);
  // 左侧栏为窗口级共享（仅取 left 栏值），双栏时内容区在其后按 ratio 分配
  const globalLeftWidth = panes.left.leftWidth;
  const x0 = WINDOW_FRAME_WIDTH + globalLeftWidth;
  const availWidth = Math.max(0, windowBounds.width - horizontalInset - globalLeftWidth);
  if (!splitLayout.enabled) {
    const width = Math.max(0, availWidth - ls.rightWidth);
    return {
      x: x0 + PANE_FOCUS_RING_WIDTH,
      y: y + PANE_FOCUS_RING_WIDTH,
      width: Math.max(0, width - PANE_FOCUS_RING_WIDTH),
      height: Math.max(0, height - PANE_FOCUS_RING_WIDTH),
    };
  }
  const divider = Math.min(SPLIT_DIVIDER_WIDTH, availWidth);
  const splitWidth = availWidth - divider;
  const leftPaneWidth = Math.round(splitWidth * splitLayout.ratio);
  const x = paneId === 'left' ? x0 : x0 + leftPaneWidth + divider;
  const paneWidth = paneId === 'left' ? leftPaneWidth : splitWidth - leftPaneWidth;
  const width = Math.max(0, paneWidth - ls.rightWidth);
  return {
    x: x + PANE_FOCUS_RING_WIDTH,
    y: y + PANE_FOCUS_RING_WIDTH,
    width: Math.max(0, width - PANE_FOCUS_RING_WIDTH),
    height: Math.max(0, height - PANE_FOCUS_RING_WIDTH),
  };
}

/** 获取布局当前状态（供 IPC handler 调用；默认 left 栏，单栏等价） */
export function getLayoutState(paneId: PaneId = DEFAULT_PANE_ID, windowId = 1): LayoutState {
  return { ...layoutForWindow(windowId).panes[paneId] };
}

/**
 * 设置布局状态（供 IPC handler 调用），返回新状态。
 *
 * 阶段2 解耦：移除 contentHidden 字段（不再有 AI 模式切换）。
 * 为向后兼容，仍接受 contentHidden 入参但忽略（避免破坏既有 IPC 调用）。
 * browserViewHidden：临时隐藏 BrowserView（如收藏夹面板弹出时），避免遮挡弹出层。
 */
export function setLayoutState(
  next: {
    bookmarksBarHeight?: number;
    leftWidth?: number;
    rightWidth?: number;
    bottomHeight?: number;
    contentHidden?: boolean;
    browserViewHidden?: boolean;
  },
  paneId: PaneId = DEFAULT_PANE_ID,
  windowId = 1,
): LayoutState & { contentHidden: boolean } {
  const layoutState = layoutForWindow(windowId).panes[paneId];
  if (next.bookmarksBarHeight !== undefined)
    layoutState.bookmarksBarHeight = next.bookmarksBarHeight;
  if (next.leftWidth !== undefined) layoutState.leftWidth = next.leftWidth;
  if (next.rightWidth !== undefined) layoutState.rightWidth = next.rightWidth;
  if (next.bottomHeight !== undefined) layoutState.bottomHeight = next.bottomHeight;
  if (next.browserViewHidden !== undefined) layoutState.browserViewHidden = next.browserViewHidden;
  // contentHidden 已废弃：AI 模块改为独立标签页，不再需要全局隐藏 BrowserView。
  // 保留字段仅为了 ipc-schema 向后兼容，实际值固定为 false。
  return { ...layoutState, contentHidden: false };
}

/** ui.layout.setState 请求载荷（可选字段；与 setLayoutState 入参一致） */
export type LayoutStateUpdate = Parameters<typeof setLayoutState>[0];

/**
 * 布局请求相对现状是否完全无变化（T1.3 主进程短路）。
 * contentHidden 为废弃兼容字段，不参与比较。
 */
export function isLayoutUpdateNoop(req: LayoutStateUpdate, prev: LayoutState): boolean {
  return (
    (req.leftWidth === undefined || req.leftWidth === prev.leftWidth) &&
    (req.rightWidth === undefined || req.rightWidth === prev.rightWidth) &&
    (req.bottomHeight === undefined || req.bottomHeight === prev.bottomHeight) &&
    (req.bookmarksBarHeight === undefined || req.bookmarksBarHeight === prev.bookmarksBarHeight) &&
    (req.browserViewHidden === undefined || req.browserViewHidden === prev.browserViewHidden)
  );
}

/** 安装集成后的句柄，包含卸载函数与刷新 bounds 函数 */
export interface TabViewIntegrationHandle {
  /** 卸载所有监听 */
  dispose: () => void;
  /** 刷新所有窗口的 BrowserView bounds（SidePanel 状态变更后调用） */
  refreshAllViewBounds: () => void;
  refreshWindowBounds: (windowId: number) => void;
  /** 分栏切换后重新挂载所有活动标签视图（双栏布局） */
  remountActiveViews: (windowId: number) => void;
}

/**
 * 安装 TabManager ↔ WindowManager 集成。
 *
 * 订阅 TabManager 事件，自动管理 BrowserView 的挂载/切换/卸载，
 * 并将事件推送到对应窗口的渲染进程。
 *
 * @param onBeforeWindowTabsRelease 窗口销毁、标签集合即将清空前的回调
 *   （window-closed 事件，早于 removeWindowTabs）。点 ✕ 关闭窗口的退出路径中，
 *   窗口销毁先于 before-quit 清空 TabManager——会话保存必须在清空前执行，
 *   否则退出保存读到空集合，重启后标签全部丢失（2026-12-01）。由 index.ts
 *   注入 saveWindowSession；本模块不感知 AppContext，保持解耦。
 */
export function installTabViewIntegration(
  tabManager: TabManager,
  windowManager: WindowManager,
  onBeforeWindowTabsRelease?: () => void,
): TabViewIntegrationHandle {
  /** 跟踪每个 tab 上次处理 bounds 时的 URL，避免相同 URL 重复 setBounds。
   *  网页加载过程中会频繁触发 updated 事件（did-start-loading / page-title-updated /
   *  page-favicon-updated / did-navigate 等），若每次都 setBounds 会导致 BrowserView
   *  反复重新布局，严重阻塞网页加载。仅在 URL 真正变化时才需要重新评估可见性。 */
  const lastBoundsUrlPerTab = new Map<number, string>();

  /**
   * 每窗口当前挂载的 GenOffice 编辑器视图（阶段 2）：同一窗口同一时刻至多挂载
   * 一个（活跃 genoffice 标签的 WebContentsView）。网页 BrowserView 与编辑器视图
   * 互斥挂载——切换时先卸载另一类，避免两套视图叠放争夺焦点/层级。
   */
  const mountedEditorViewPerWindow = new Map<number, BrowserViewLike>();

  /** 双栏挂载的网页视图（key = paneKey(windowId, paneId)）：分栏开启时经
   * contentView.addChildView 同时挂载两栏活动网页；切回单栏时统一卸载。 */
  const mountedPaneViews = new Map<string, BrowserViewLike>();

  /** 按栏挂载网页视图。GenOffice 编辑器与同窗口的网页视图互斥。 */
  function mountTabView(
    windowId: number,
    tab: { viewKind: string; view: BrowserViewLike; paneId: PaneId },
    reattach = false,
  ): void {
    const managed = windowManager.getWindow(windowId);
    if (!managed) return;
    const win = managed.browserWindow;
    const mountedEditor = mountedEditorViewPerWindow.get(windowId);

    if (tab.viewKind === 'genoffice') {
      // 让出网页层：卸载已挂载的网页视图（统一 contentView 模型）
      if (win.contentView) {
        for (const [key, view] of mountedPaneViews) {
          if (key.startsWith(`${windowId}:`)) {
            win.contentView.removeChildView(view);
            mountedPaneViews.delete(key);
          }
        }
      }
      if (!win.contentView) {
        log.warn('window has no contentView, cannot mount editor view', { windowId });
        return;
      }
      if (mountedEditor && mountedEditor !== tab.view) {
        win.contentView.removeChildView(mountedEditor);
      }
      win.contentView.addChildView(tab.view);
      mountedEditorViewPerWindow.set(windowId, tab.view);
      return;
    }

    // 网页标签：卸载编辑器视图（若有）后统一走 contentView 挂载（单栏/双栏同模型）
    if (mountedEditor && win.contentView) {
      win.contentView.removeChildView(mountedEditor);
    }
    mountedEditorViewPerWindow.delete(windowId);
    if (!win.contentView) {
      log.warn('window has no contentView, cannot mount web view', { windowId });
      return;
    }
    // 单栏只挂 left；双栏按标签所属栏挂载。WebContentsView 可 addChildView 多个，
    // 不再使用 setBrowserView（BrowserView 单视图模型且与 addChildView 类型不兼容）。
    const key = paneKey(
      windowId,
      layoutForWindow(windowId).split.enabled ? (tab.paneId ?? DEFAULT_PANE_ID) : DEFAULT_PANE_ID,
    );
    const prev = mountedPaneViews.get(key);
    if (prev === tab.view && !reattach) return;
    const otherKey = paneKey(windowId, tab.paneId === 'left' ? 'right' : 'left');
    if (otherKey !== key && mountedPaneViews.get(otherKey) === tab.view) {
      win.contentView.removeChildView(tab.view);
      mountedPaneViews.delete(otherKey);
    }
    if (prev) {
      win.contentView.removeChildView(prev);
    }
    win.contentView.addChildView(tab.view);
    mountedPaneViews.set(key, tab.view);
  }

  /** 为指定窗口的活跃 tab 设置 BrowserView bounds。
   *  优先级（从高到低）：
   *  1. isRendererManagedUrl（urchin://settings 等 React 内部页）→ ZERO_BOUNDS（让 React 渲染内部页面）
   *  2. 其他 URL（外部网页 + 未识别的内部 URL）→ 非零 bounds
   *
   *  性能优化：通过 lastBoundsUrlPerTab 跟踪上次处理 URL，避免相同 URL 重复 setBounds。
   *  网页加载过程中会频繁触发 updated 事件，若每次都 setBounds 会导致 BrowserView
   *  反复重新布局，严重阻塞网页加载。 */
  function updateActiveViewBounds(windowId: number, force = false): void {
    const managed = windowManager.getWindow(windowId);
    if (!managed) return;
    const win = managed.browserWindow;

    // 双栏时每栏各有一个活动标签；单栏恒为一个，行为与原实现等价
    const activeTabs = tabManager.query({ windowId }).filter((t) => t.active);
    for (const activeTab of activeTabs) {
      const tab = tabManager.getTab(activeTab.id);
      if (!tab) continue;

      // URL 去重：URL 未变化且非强制刷新则跳过 setBounds，避免加载期反复重排
      if (!force && lastBoundsUrlPerTab.get(activeTab.id) === activeTab.url) {
        continue;
      }
      lastBoundsUrlPerTab.set(activeTab.id, activeTab.url);

      // 临时隐藏 BrowserView（如收藏夹面板弹出时）：按各栏布局状态
      const layout = layoutForWindow(windowId);
      const pane = layout.split.enabled ? tab.paneId : DEFAULT_PANE_ID;
      const paneLayout = layout.panes[pane];
      if (layout.panes.left.browserViewHidden || paneLayout.browserViewHidden) {
        tab.view.setBounds(ZERO_BOUNDS);
        continue;
      }

      // HTML5 全屏：BrowserView 撑满整个窗口，覆盖浏览器 UI 栏
      if (tab.htmlFullscreen) {
        const full = win.getContentBounds();
        tab.view.setBounds({ x: 0, y: 0, width: full.width, height: full.height });
        continue;
      }

      // React 渲染的内部页面：隐藏 BrowserView，让 React 组件可见
      // （genoffice 视图例外，见原实现注释：宿主视图置零会导致入口空白）
      if (tab.viewKind !== 'genoffice' && isRendererManagedUrl(activeTab.url)) {
        tab.view.setBounds(ZERO_BOUNDS);
        continue;
      }

      // 外部网页 + 其他内部 URL：按栏计算非零 bounds
      const contentBounds = win.getContentBounds();
      const bounds = computeViewBounds(contentBounds, pane, windowId);
      if (tab.viewKind === 'genoffice') {
        bounds.height = Math.max(
          0,
          contentBounds.height -
            WINDOW_FRAME_WIDTH * 2 -
            WINDOW_TITLEBAR_HEIGHT -
            (paneLayout.bookmarksBarHeight ?? 0) -
            SHELL_BOTTOM_INSET -
            PANE_FOCUS_RING_WIDTH,
        );
      }
      if (bounds.width <= 0 || bounds.height <= 0) {
        log.warn('computed bounds are zero or negative', {
          tabId: activeTab.id,
          url: activeTab.url,
          bounds,
        });
      }
      const current = tab.view.getBounds?.();
      if (
        current?.x !== bounds.x ||
        current.y !== bounds.y ||
        current.width !== bounds.width ||
        current.height !== bounds.height
      )
        tab.view.setBounds(bounds);
    }
  }

  /** 刷新所有窗口的 BrowserView bounds（SidePanel 状态变更后调用） */
  function refreshAllViewBounds(): void {
    for (const managed of windowManager.getAllWindows()) {
      // 布局状态变更（如侧边栏折叠/展开），必须强制刷新所有 bounds
      updateActiveViewBounds(managed.id, true);
    }
  }

  /** 分栏开关改变后按新的栏归属挂载活动视图，并刷新边界。 */
  function remountActiveViews(windowId: number): void {
    if (!layoutForWindow(windowId).split.enabled) {
      // 先卸载右栏旧视图，避免随后接管到左栏的同一视图再次被卸下。
      const key = paneKey(windowId, 'right');
      const view = mountedPaneViews.get(key);
      if (view) {
        windowManager.getWindow(windowId)?.browserWindow.contentView?.removeChildView(view);
        mountedPaneViews.delete(key);
      }
    }
    const activeTabs = tabManager.query({ windowId }).filter((t) => t.active);
    for (const snapshot of activeTabs) {
      const tab = tabManager.getTab(snapshot.id);
      if (tab) mountTabView(windowId, tab);
    }
    updateActiveViewBounds(windowId, true);
  }

  /** 推送事件到指定窗口的渲染进程 */
  function pushEvent(windowId: number, payload: TabEventPayload): void {
    const managed = windowManager.getWindow(windowId);
    if (!managed) return;
    managed.browserWindow.webContents.send(TAB_EVENT_CHANNEL, payload);
  }

  // tab 创建：挂载视图到窗口（如果 tab 是活跃的）
  const onCreated = (snapshot: TabSnapshot): void => {
    if (snapshot.active) {
      const managed = windowManager.getWindow(snapshot.windowId);
      if (!managed) {
        log.warn('tab created but window not found', { windowId: snapshot.windowId });
        return;
      }
      const tab = tabManager.getTab(snapshot.id);
      if (!tab) return;
      mountTabView(snapshot.windowId, tab);
      // 挂载后必须 force=true 设置 bounds：新挂载的视图默认 bounds 为
      // {0,0,0,0}，即使 URL 去重命中也必须强制设置正确 bounds
      updateActiveViewBounds(snapshot.windowId, true);
    }
    pushEvent(snapshot.windowId, { type: 'created', snapshot });
  };

  // tab 更新：推送事件给渲染进程
  // 性能优化：URL 未变化时跳过 updateActiveViewBounds（避免频繁 setBounds 阻塞加载），
  // 但 pushEvent 仍需执行以同步渲染进程状态（loading / title / favicon 等）。
  // 为避免事件风暴，对 loading/title/favicon 等非关键更新做节流。
  let updatedThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingUpdatedSnapshot: TabSnapshot | null = null;
  /** 各 tab 上次的 HTML5 全屏态（全屏切换需强制刷新 bounds，URL 去重会跳过） */
  const lastFullscreenPerTab = new Map<number, boolean>();
  const onUpdated = (snapshot: TabSnapshot): void => {
    // URL 变更可能影响 BrowserView 可见性（如切换到/离开 urchin://settings 等 React 内部页）
    if (snapshot.active) {
      // 先做 URL 去重，命中时直接跳过 updateActiveViewBounds 内部的
      // query/sort/getContentBounds 热路径（页面加载期 updated 事件很密集）。
      const urlChanged = lastBoundsUrlPerTab.get(snapshot.id) !== snapshot.url;
      const tab = tabManager.getTab(snapshot.id);
      const fullscreenChanged =
        tab !== undefined &&
        tab.htmlFullscreen !== (lastFullscreenPerTab.get(snapshot.id) ?? false);
      if (fullscreenChanged && tab) {
        lastFullscreenPerTab.set(snapshot.id, tab.htmlFullscreen);
      }
      if (urlChanged || fullscreenChanged) {
        updateActiveViewBounds(snapshot.windowId, fullscreenChanged);
      }
    }
    // 节流 pushEvent：网页加载过程中 did-start-loading / page-title-updated /
    // page-favicon-updated / did-navigate 等事件密集触发，若每次都 IPC send 会导致
    // 渲染进程被 IPC 消息淹没，React 状态更新阻塞 UI。合并 16ms 内的 updated 事件。
    // 合并仅限同一 tab（页面加载风暴是单 tab 连发）；跨 tab 连发不得合并——
    // pending 被覆盖会整条丢弃中间 tab 的状态变更，且 emitUpdated 去重键已前移、
    // 主进程不会重发，渲染层将永久持有陈旧 indexInWindow（2026-11-15 拖拽排序
    // 「有时不生效」根因：reorder 同步连发 3 个 updated，中间 tab 事件被覆盖，
    // 列表按陈旧顺序渲染且不自愈）。
    if (
      updatedThrottleTimer !== null &&
      pendingUpdatedSnapshot !== null &&
      pendingUpdatedSnapshot.id !== snapshot.id
    ) {
      pushEvent(pendingUpdatedSnapshot.windowId, {
        type: 'updated',
        snapshot: pendingUpdatedSnapshot,
      });
      pendingUpdatedSnapshot = null;
    }
    if (updatedThrottleTimer === null) {
      updatedThrottleTimer = setTimeout(() => {
        updatedThrottleTimer = null;
        if (pendingUpdatedSnapshot) {
          pushEvent(pendingUpdatedSnapshot.windowId, {
            type: 'updated',
            snapshot: pendingUpdatedSnapshot,
          });
          pendingUpdatedSnapshot = null;
        }
      }, 16);
      // 第一条事件立即发送，确保 loading 状态及时反馈
      pushEvent(snapshot.windowId, { type: 'updated', snapshot });
    } else {
      pendingUpdatedSnapshot = snapshot;
    }
  };

  // tab 激活：切换窗口的视图（网页 BrowserView ↔ GenOffice 编辑器视图）
  const onActivated = (snapshot: TabSnapshot): void => {
    const managed = windowManager.getWindow(snapshot.windowId);
    if (!managed) return;
    const tab = tabManager.getTab(snapshot.id);
    if (!tab) return;
    mountTabView(snapshot.windowId, tab);
    // 挂载后必须 force=true 设置 bounds：新挂载的视图默认 bounds 为
    // {0,0,0,0}，即使 URL 去重命中也必须强制设置正确 bounds。
    // 这是网站打开受阻的核心原因：之前 force=false 导致切 tab 后 bounds 不更新。
    updateActiveViewBounds(snapshot.windowId, true);
    pushEvent(snapshot.windowId, { type: 'activated', snapshot });
  };

  // tab 移除：从窗口卸载视图，必要时激活下一个 tab
  const onRemoved = (snapshot: TabSnapshot): void => {
    // 清理 URL 跟踪 Map，避免内存泄漏
    lastBoundsUrlPerTab.delete(snapshot.id);
    const managed = windowManager.getWindow(snapshot.windowId);
    if (managed && snapshot.active) {
      if (snapshot.viewKind === 'genoffice') {
        // 编辑器视图：从 contentView 卸载（webContents 由 TabManager 销毁）
        const mountedEditor = mountedEditorViewPerWindow.get(snapshot.windowId);
        if (mountedEditor && managed.browserWindow.contentView) {
          managed.browserWindow.contentView.removeChildView(mountedEditor);
        }
        mountedEditorViewPerWindow.delete(snapshot.windowId);
      } else {
        // 被移除的是活跃网页 tab：卸载其 contentView 挂载（若挂载着）
        if (managed.browserWindow.contentView) {
          for (const [key, view] of mountedPaneViews) {
            if (key === paneKey(snapshot.windowId, snapshot.paneId ?? DEFAULT_PANE_ID)) {
              managed.browserWindow.contentView.removeChildView(view);
              mountedPaneViews.delete(key);
            }
          }
        }
      }
      // TabManager.remove 内部已自动激活下一个 tab，onActivated 会重新挂载
    }
    pushEvent(snapshot.windowId, { type: 'removed', snapshot });
  };

  // tab 崩溃：推送事件
  const onCrashed = (snapshot: TabSnapshot): void => {
    pushEvent(snapshot.windowId, { type: 'crashed', snapshot });
  };

  const onFocused = (snapshot: TabSnapshot): void => {
    const layout = layoutForWindow(snapshot.windowId);
    if (!layout.split.enabled) return;
    const pane = snapshot.paneId ?? DEFAULT_PANE_ID;
    if (layout.panes.left.browserViewHidden || layout.panes[pane].browserViewHidden) return;
    const tab = tabManager.getTab(snapshot.id);
    if (!tab || tab.viewKind === 'genoffice' || isRendererManagedUrl(snapshot.url)) return;
    if (mountedPaneViews.get(paneKey(snapshot.windowId, pane)) !== tab.view) return;
    setFocusedPane(snapshot.windowId, pane);
    pushEvent(snapshot.windowId, { type: 'focused', snapshot });
  };

  tabManager.on('created', onCreated);
  tabManager.on('updated', onUpdated);
  tabManager.on('activated', onActivated);
  tabManager.on('removed', onRemoved);
  tabManager.on('crashed', onCrashed);
  tabManager.on('focused', onFocused);

  // 监听所有现有窗口的 resize 事件
  const resizeListeners = new Map<number, () => void>();
  for (const managed of windowManager.getAllWindows()) {
    // resize 时必须强制刷新 bounds（窗口尺寸变化，bounds 必须重新计算）
    const handler = (): void => updateActiveViewBounds(managed.id, true);
    managed.browserWindow.on('resize', handler);
    resizeListeners.set(managed.id, handler);
  }

  // 监听新窗口创建
  const onWindowCreated = (windowId: number): void => {
    const managed = windowManager.getWindow(windowId);
    if (!managed) return;
    const handler = (): void => updateActiveViewBounds(windowId, true);
    managed.browserWindow.on('resize', handler);
    resizeListeners.set(windowId, handler);

    // 修复：窗口 ready-to-show 后重新挂载活跃 tab 的 BrowserView。
    //
    // 根因：主窗口以 show:false 创建，初始 tab 在窗口 show 之前就通过 onCreated
    // 调用了 setBrowserView + setBounds。BrowserView 挂载在隐藏窗口上时，
    // Electron 合成器可能不会正确初始化该 view 的渲染层，导致后续 setBounds
    // （导航触发 onUpdated）也无法让网页可见——只有再次调用 setBrowserView
    // （如切 tab 触发 onActivated）才能让 view 重新挂载并正确渲染。
    // 表现：打开网站后中区不显示网页，切到 pi 标签页再切回来才显示。
    //
    // 修复：监听窗口 ready-to-show（factory 的 ready-to-show handler 已先执行
    // win.show() 使窗口可见），在窗口可见后重新挂载活跃 tab 的 BrowserView
    // 并强制刷新 bounds，确保 view 渲染层正确初始化。浏览器基础功能优先级最高，
    // 此修复确保网页在首次导航时即可正确显示。
    managed.browserWindow.once('ready-to-show', () => {
      const tabs = tabManager.query({ windowId });
      const activeTab = tabs.find((t) => t.active);
      if (!activeTab) return;
      const tab = tabManager.getTab(activeTab.id);
      if (!tab) return;
      mountTabView(windowId, tab, true);
      updateActiveViewBounds(windowId, true);
      log.info('window ready-to-show, re-attached active view', {
        windowId,
        tabId: activeTab.id,
      });
    });
  };
  const onWindowClosed = (windowId: number): void => {
    // 标签清空前先保存会话（若已注入回调）：此刻 Tab 记录仍在内存，
    // url/title/pinned/frozen/paneId/workspaceId 均可读；removeWindowTabs
    // 之后 performCleanup 的保存将读到空集合（见 installTabViewIntegration 注释）。
    onBeforeWindowTabsRelease?.();
    tabManager.removeWindowTabs(windowId);
    windowLayouts.delete(windowId);
    resizeListeners.delete(windowId);
    mountedPaneViews.delete(paneKey(windowId, 'left'));
    mountedPaneViews.delete(paneKey(windowId, 'right'));
    mountedEditorViewPerWindow.delete(windowId);
  };
  windowManager.on('window-created', onWindowCreated);
  windowManager.on('window-closed', onWindowClosed);

  log.info('tab view integration installed');

  const dispose = (): void => {
    if (updatedThrottleTimer !== null) {
      clearTimeout(updatedThrottleTimer);
      updatedThrottleTimer = null;
    }
    tabManager.off('created', onCreated);
    tabManager.off('updated', onUpdated);
    tabManager.off('activated', onActivated);
    tabManager.off('removed', onRemoved);
    tabManager.off('crashed', onCrashed);
    tabManager.off('focused', onFocused);
    windowManager.off('window-created', onWindowCreated);
    windowManager.off('window-closed', onWindowClosed);
    // 清理 resize listeners（窗口可能仍存在）
    for (const [windowId, handler] of resizeListeners) {
      const managed = windowManager.getWindow(windowId);
      if (managed) {
        try {
          managed.browserWindow.removeListener?.('resize', handler);
        } catch {
          // window may be destroyed
        }
      }
    }
    resizeListeners.clear();
    lastBoundsUrlPerTab.clear();
    lastFullscreenPerTab.clear();
    mountedEditorViewPerWindow.clear();
    mountedPaneViews.clear();
    log.info('tab view integration uninstalled');
  };

  return {
    dispose,
    refreshAllViewBounds,
    refreshWindowBounds: (id) => updateActiveViewBounds(id, true),
    remountActiveViews,
  };
}
