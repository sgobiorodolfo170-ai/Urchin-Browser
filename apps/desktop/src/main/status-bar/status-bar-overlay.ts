/**
 * 标题栏地址栏（独立透明子窗口，悬浮于主窗口自绘标题栏之上）
 *
 * 设计（2026-12-08 用户指令：地址栏移入主窗口标题栏，悬浮球机制删除）：
 * - 地址栏不再占用主窗口布局高度，网页内容铺到窗口底部；
 *   地址栏以透明 frameless 子 BrowserWindow 悬浮于自绘标题栏带之上。
 * - Electron BrowserView 永远渲染在主窗口 webContents 之上，React 浮层无法盖住网页，
 *   因此必须用独立 BrowserWindow（同 BookmarkPanel/CaptureOverlay 模式）。
 * - 透明 BrowserWindow 在仓库已有成功用例（capture-overlay）；不用透明 BrowserView
 *   以规避已记录的 Windows DWM/TDR 风险。
 *
 * 状态来源：主渲染进程持有 tab/建议/书签/toast/主题等状态，经本管理器缓存并转发给
 * 悬浮层；悬浮层的用户动作经本管理器转发回主渲染进程。主渲染进程仍是单一真源。
 *
 * 几何：水平沿用「3/5 中区宽、居中」；垂直固定在标题栏带（卡片顶 = 标题栏顶，
 * 卡片高 = 标题栏高 40px），建议/提示/页内查找面板向下展开。
 *
 * 二丫输入区：进入二丫模式时窗口向下延伸到主窗口底部（右缘另加 248px 预览带），
 * 但地址栏卡片的屏幕位置与宽度保持不变；输入区弹窗贴窗口底部（2026-12-09 用户指令）。
 */
import { BrowserWindow, Menu, clipboard, type WebContents } from 'electron';
import {
  computeStatusBarCardWidth,
  STATUS_BAR_SHADOW_PAD as SHADOW_PAD,
} from '../../shared/status-bar-layout';
import { createLogger } from '@urchin/logger';
import { WINDOW_FRAME_WIDTH, WINDOW_TITLEBAR_HEIGHT } from '../tabs/view-integration';
import type { StatusBarState, StatusBarToast, UiStatusBarActionReq } from '@urchin/ipc-contract';

const log = createLogger('status-bar-overlay');

/** 地址栏卡片高度（px），与自绘标题栏等高 */
const CARD_HEIGHT = WINDOW_TITLEBAR_HEIGHT || 40;
/** 建议下拉额外高度（max-h-80=320 + 边距） */
const SUGGESTIONS_PANEL_HEIGHT = 332;
/** toast 额外高度 */
const TOAST_PANEL_HEIGHT = 44;
/** 二丫模式右侧提示词预览预留宽度（px） */
const PREVIEW_LANE_WIDTH = 248;

/** 默认状态（悬浮层未收到主渲染同步前使用，visible:false） */
export const DEFAULT_STATUS_BAR_STATE: StatusBarState = {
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

/** 宿主主窗口最小依赖接口（真实 BrowserWindow 与 mock 均满足） */
export interface StatusBarHostWindow {
  getContentBounds(): { x: number; y: number; width: number; height: number };
  on(event: string, handler: (...args: unknown[]) => void): void;
  once(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
  isVisible(): boolean;
  isMinimized?(): boolean;
  focus(): void;
  close(): void;
  isDestroyed?(): boolean;
}

export interface StatusBarOverlayOptions {
  /** 获取宿主主窗口（null = 尚未创建） */
  getParentWindow: () => StatusBarHostWindow | null;
  /** 主窗口 preload 脚本路径（子窗口复用，file/urchin 下暴露 window.urchin） */
  preloadPath: string;
  /** 读取布局尺寸（左/右侧栏宽度 + 底部状态栏区域高度） */
  getLayout: () => {
    leftWidth: number;
    rightWidth: number;
    bottomHeight: number;
    bookmarksBarHeight?: number;
  };
  /** 加载悬浮层页面（dev: dev server + ?view=statusbar；prod: loadFile + query） */
  onLoad: (win: BrowserWindow) => Promise<void>;
  /** 悬浮层用户动作转发（主进程转发给主渲染进程并处理焦点等） */
  onAction: (action: StatusBarAction) => void;
  /** BrowserWindow 工厂（测试注入 mock，生产默认 new BrowserWindow） */
  createWindow?: (opts: Electron.BrowserWindowConstructorOptions) => BrowserWindow;
}

/** 悬浮层可上报的用户动作类型（与 IPC schema 对齐） */
export type StatusBarAction = UiStatusBarActionReq;

/** 悬浮层状态同步事件 payload（与 schema 对齐） */
export type { StatusBarState, StatusBarToast };

/**
 * 计算地址栏窗口的 bounds（屏幕坐标）。
 *
 * 导出供单测直接验证几何，不依赖 BrowserWindow。
 * 卡片顶边对齐标题栏顶（窗口顶 = 标题栏顶 − 阴影边距），面板向下展开。
 */
export function computeStatusBarBounds(params: {
  contentBounds: { x: number; y: number; width: number; height: number };
  leftWidth: number;
  rightWidth: number;
  panelHeight: number;
}): { x: number; y: number; width: number; height: number } {
  const { contentBounds, leftWidth, rightWidth, panelHeight } = params;
  const frame = WINDOW_FRAME_WIDTH;
  const middleWidth = Math.max(0, contentBounds.width - frame * 2 - leftWidth - rightWidth);
  // 宽度 = max(3/5 中区宽, 卡片最小可用宽)，再夹到中区上限。
  const barWidth = computeStatusBarCardWidth(middleWidth);
  const width = barWidth + SHADOW_PAD * 2;
  // 居中于中区（标题栏两侧的品牌区与窗口控制按钮留在主窗口，仍可拖动/点击）。
  const middleStart = contentBounds.x + frame + leftWidth;
  const x = Math.max(
    middleStart - SHADOW_PAD,
    Math.round(middleStart + (middleWidth - barWidth) / 2 - SHADOW_PAD),
  );
  // 高度 = 阴影边距 + 卡片 + 向下展开的面板；不超过内容区可视高度。
  const baseHeight = CARD_HEIGHT + SHADOW_PAD * 2;
  const height = Math.min(
    baseHeight + panelHeight,
    Math.max(baseHeight, contentBounds.height - frame * 2),
  );
  // 卡片顶边 = 标题栏顶（窗口顶再上移一个阴影边距）
  const y = Math.round(contentBounds.y + frame - SHADOW_PAD);
  return { x, y, width, height };
}

/**
 * 二丫模式窗口几何：地址栏卡片保持原屏幕位置不动，窗口只向下延伸到主窗口底部。
 *
 * 2026-12-09 用户指令：
 * - 点击二丫按钮时地址栏位置必须不变——因此 x / y / 卡片宽度直接沿用普通模式的基础
 *   bounds（窗口顶仍在标题栏顶上方一个阴影边距处），不再另算一套铺满几何。
 * - 二丫输入区底部贴主窗口底部——窗口底缘 = 内容区底（外框已取消为 0）。
 * - 右侧追加 `previewLaneWidth`（248px）透明带，供提示词预览落在输入区右侧；
 *   不夹取屏幕边界，宁可窗口右侧超出屏幕也不让地址栏横向位移。
 */
export function computeConversationPanelBounds(params: {
  contentBounds: { y: number; height: number };
  base: { x: number; y: number; width: number; height: number };
  previewLaneWidth: number;
}): { x: number; y: number; width: number; height: number } {
  const bottom = params.contentBounds.y + params.contentBounds.height - WINDOW_FRAME_WIDTH;
  return {
    x: params.base.x,
    y: params.base.y,
    width: params.base.width + Math.max(0, params.previewLaneWidth),
    height: Math.max(params.base.height, bottom - params.base.y),
  };
}

export class StatusBarOverlay {
  private win: BrowserWindow | null = null;
  private state: StatusBarState = { ...DEFAULT_STATUS_BAR_STATE };
  private panelHeight = 0;
  private pagePanel = false;
  private htmlFullscreen = false;
  private parentClosing = false;
  private parentListenersAttached = false;
  private shouldShow = false;
  private readonly options: StatusBarOverlayOptions;

  constructor(options: StatusBarOverlayOptions) {
    this.options = options;
  }

  /** 主渲染进程推送状态快照（IPC ui.statusbar.sync） */
  handleSync(state: StatusBarState): void {
    this.state = state;
    this.applyVisibility();
    this.sendState();
  }

  /** 悬浮层取缓存状态（IPC ui.statusbar.getState） */
  getState(): StatusBarState {
    return this.state;
  }

  /** 悬浮层上报额外面板高度（IPC ui.statusbar.setExpanded） */
  setExpanded(panelHeight: number, pagePanel = false): void {
    this.panelHeight = panelHeight;
    this.pagePanel = pagePanel;
    this.reposition();
  }

  /** HTML5 全屏抑制（主进程 tab 事件调用） */
  setHtmlFullscreen(suppressed: boolean): void {
    if (this.htmlFullscreen === suppressed) return;
    this.htmlFullscreen = suppressed;
    this.applyVisibility();
  }

  /** 获取完整窗口 bounds；不可见时返回 null。 */
  getBounds(): { x: number; y: number; width: number; height: number } | null {
    const win = this.win;
    if (!win || win.isDestroyed() || !win.isVisible()) return null;
    return win.getBounds();
  }

  /** 主进程主动推送自定义事件（如打开页内查找框）。 */
  postMessage(channel: string, payload: unknown): void {
    const win = this.win;
    if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return;
    win.webContents.send(channel, payload);
  }

  /** 布局变化后刷新位置（侧栏宽度拖拽 / 窗口尺寸变化） */
  refreshPosition(): void {
    this.reposition();
  }

  /** 是否已创建 */
  get isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  /** 悬浮层渲染进程（未创建或已销毁时为 null）；供主进程内部发起的二丫请求作为发送方。 */
  get webContents(): WebContents | null {
    const win = this.win;
    return win && !win.isDestroyed() ? win.webContents : null;
  }

  /** 创建并加载悬浮层窗口（幂等） */
  open(): void {
    if (this.isOpen) return;
    // 重置关闭标志（销毁后重建时）
    this.parentClosing = false;
    const parent = this.options.getParentWindow();
    if (!parent) {
      log.warn('status bar: parent window not available');
      return;
    }

    const create = this.options.createWindow ?? ((opts) => new BrowserWindow(opts));
    const win = create({
      width: 400,
      height: CARD_HEIGHT + SHADOW_PAD * 2,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      parent: parent as unknown as BrowserWindow,
      title: 'Urchin Status Bar',
      webPreferences: {
        preload: this.options.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    this.win = win;

    // 定位后再加载，避免首帧位置跳动
    this.reposition();

    // 安全：悬浮层不允许导航到外部页面或弹出新窗口
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    // 地址栏 copy/paste/selectAll 右键菜单（与主窗口地址栏行为对齐）
    win.webContents.on('context-menu', (_e, params) => {
      if (!params.isEditable) return;
      const pasted = clipboard.readText().trim();
      let target = '';
      try {
        const url = new URL(pasted.includes('://') ? pasted : `https://${pasted}`);
        if (['http:', 'https:', 'file:'].includes(url.protocol) && !/\s/.test(pasted))
          target = url.href;
      } catch {
        /* 剪贴板不是地址时保留普通粘贴。 */
      }
      const menu = Menu.buildFromTemplate([
        { role: 'cut', enabled: params.editFlags.canCut, label: '剪切' },
        { role: 'copy', enabled: params.editFlags.canCopy, label: '复制' },
        { role: 'paste', enabled: params.editFlags.canPaste, label: '粘贴' },
        ...(target
          ? [
              {
                label: `粘贴并转到 '${pasted.slice(0, 120)}'`,
                click: () => {
                  // 与地址栏按 Enter 一样显式结束编辑；窗口失焦不会清除 DOM 输入焦点。
                  void win.webContents
                    .executeJavaScript('document.activeElement?.blur()')
                    .then(() => this.options.onAction({ type: 'navigate', url: target }))
                    .catch((error: unknown) =>
                      log.warn('paste-and-go failed', { error: String(error) }),
                    );
                },
              },
            ]
          : []),
        { type: 'separator' },
        { role: 'selectAll', label: '全选' },
      ]);
      menu.popup({ window: win });
    });

    // Alt+F4 / 系统关闭应关闭整个应用窗口，而非仅悬浮层。
    // 但主窗口关闭/应用退出时（parentClosing=true）放行，避免阻止退出。
    win.on('close', (e) => {
      if (this.parentClosing) return;
      e.preventDefault();
      const p = this.options.getParentWindow();
      if (p && !p.isDestroyed?.()) {
        this.parentClosing = true;
        p.close();
      }
    });

    win.on('closed', () => {
      this.win = null;
    });

    // 跟随主窗口移动/缩放/最小化/恢复重定位与可见性
    this.attachParentListeners(parent);

    // 页面加载完成后下发缓存状态并应用可见性
    win.webContents.once('did-finish-load', () => {
      this.applyVisibility();
      this.sendState();
    });

    // 透明窗口建议 ready-to-show 后显示，避免首帧白闪/合成未就绪
    win.once('ready-to-show', () => {
      if (this.shouldShow && !win.isDestroyed()) {
        win.showInactive();
        this.reposition();
      }
    });

    void this.options.onLoad(win).catch((e) => {
      log.error('status bar: failed to load page', { error: String(e) });
    });

    log.info('status bar overlay created');
  }

  /** 销毁悬浮层窗口（退出清理 / 主窗口关闭时调用） */
  destroy(): void {
    this.parentClosing = true;
    this.detachParentListeners();
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }

  // ── 内部 ───────────────────────────────────────────────

  private applyVisibility(): void {
    const parent = this.options.getParentWindow();
    // 首帧同步可能在父窗口 show 前到达；尚未创建子窗口时也要监听 show。
    if (parent) this.attachParentListeners(parent);
    const parentVisible = parent ? parent.isVisible() : false;
    const parentMinimized = parent?.isMinimized?.() ?? false;
    const shouldShow =
      this.state.visible && !this.htmlFullscreen && parentVisible && !parentMinimized;
    this.shouldShow = shouldShow;
    if (shouldShow) {
      // 懒创建：仅首次进入外部网页时创建悬浮层，之后常驻（隐藏而非销毁），
      // 避免外部/内部页切换时反复重建导致页面失效与闪烁。
      if (!this.isOpen) {
        this.open();
      } else if (this.win && !this.win.isDestroyed() && !this.win.isVisible()) {
        this.win.showInactive();
      }
      this.reposition();
    } else if (this.win && !this.win.isDestroyed()) {
      // 内部页/AI/全屏时隐藏，不销毁（perf 场景仅打开内部页，悬浮层从未创建，无额外内存）
      if (this.win.isVisible()) {
        this.win.hide();
      }
    }
  }

  private reposition(): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const parent = this.options.getParentWindow();
    if (!parent) return;
    const layout = this.options.getLayout();
    const contentBounds = parent.getContentBounds();
    const base = computeStatusBarBounds({
      contentBounds,
      leftWidth: layout.leftWidth,
      rightWidth: layout.rightWidth,
      panelHeight: this.pagePanel ? 0 : this.panelHeight,
    });
    const bounds = this.pagePanel
      ? computeConversationPanelBounds({
          contentBounds,
          base,
          previewLaneWidth: PREVIEW_LANE_WIDTH,
        })
      : base;
    const current = win.getBounds();
    if (
      current.x !== bounds.x ||
      current.y !== bounds.y ||
      current.width !== bounds.width ||
      current.height !== bounds.height
    )
      win.setBounds(bounds);
  }

  private sendState(): void {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    // 页面仍在加载时跳过，待 did-finish-load 统一下发，避免 renderer 尚未注册监听
    if (win.webContents.isLoadingMainFrame()) return;
    win.webContents.send('ui.statusbar.state', this.state);
  }

  private attachParentListeners(parent: StatusBarHostWindow): void {
    if (this.parentListenersAttached) return;
    const onMove = (): void => this.reposition();
    const onResize = (): void => this.reposition();
    const onShow = (): void => this.applyVisibility();
    const onHide = (): void => this.applyVisibility();
    const onMinimize = (): void => this.applyVisibility();
    const onRestore = (): void => this.applyVisibility();
    const onMaximize = (): void => this.reposition();
    const onUnmaximize = (): void => this.reposition();
    const onClosed = (): void => {
      this.parentClosing = true;
      this.destroy();
    };
    const onClose = (): void => {
      // 主窗口开始关闭时标记，放行悬浮层 close，避免阻止应用退出
      this.parentClosing = true;
    };
    parent.on('move', onMove);
    parent.on('resize', onResize);
    parent.on('show', onShow);
    parent.on('hide', onHide);
    parent.on('minimize', onMinimize);
    parent.on('restore', onRestore);
    parent.on('maximize', onMaximize);
    parent.on('unmaximize', onUnmaximize);
    parent.on('close', onClose);
    parent.on('closed', onClosed);
    this.parentListenersAttached = true;
    // 缓存以支持解绑
    this.parentDisposers = [
      () => parent.removeListener?.('move', onMove),
      () => parent.removeListener?.('resize', onResize),
      () => parent.removeListener?.('show', onShow),
      () => parent.removeListener?.('hide', onHide),
      () => parent.removeListener?.('minimize', onMinimize),
      () => parent.removeListener?.('restore', onRestore),
      () => parent.removeListener?.('maximize', onMaximize),
      () => parent.removeListener?.('unmaximize', onUnmaximize),
      () => parent.removeListener?.('close', onClose),
      () => parent.removeListener?.('closed', onClosed),
    ];
  }

  private parentDisposers: (() => void)[] = [];

  private detachParentListeners(): void {
    for (const dispose of this.parentDisposers) {
      try {
        dispose();
      } catch {
        // 忽略：父窗口可能已销毁
      }
    }
    this.parentDisposers = [];
    this.parentListenersAttached = false;
  }
}

/** 供悬浮层渲染层根据状态/焦点计算额外面板高度（与主进程常量保持一致） */
export function computeStatusBarPanelHeight(params: {
  suggestionsOpen: boolean;
  toast: StatusBarToast | null;
}): number {
  if (params.suggestionsOpen) return SUGGESTIONS_PANEL_HEIGHT;
  if (params.toast) return TOAST_PANEL_HEIGHT;
  return 0;
}
