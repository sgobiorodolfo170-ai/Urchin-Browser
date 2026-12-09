/**
 * 每个浏览器窗口独立的标题栏地址栏注册表。
 *
 * 主渲染进程与地址栏子窗口都经 windowId 路由；未知 sender 不回退首窗口，
 * 避免多窗口之间串状态或关闭错宿主。
 */
import type { BrowserWindow, WebContents } from 'electron';
import type {
  StatusBarAnchorRect,
  StatusBarState,
  UiStatusBarActionReq,
  UiStatusBarAnchorsReq,
} from '@urchin/ipc-contract';
import type { WebContentsLike } from '../tabs/types';
import { createLogger } from '@urchin/logger';
import {
  DEFAULT_STATUS_BAR_STATE,
  StatusBarOverlay,
  type StatusBarHostWindow,
} from './status-bar-overlay';
import { replayStatusBarState, syncStatusBarState, type StatusBarSyncTarget } from './sync-state';

const log = createLogger('status-bar-window-registry');

type StatusBarWindowEvent = 'window-created' | 'window-closed';

/** 地址栏功能按钮锚点种类（收藏夹 / 星标 picker / 剪藏 / 下载）。 */
export type PanelAnchorKind = 'bookmarks' | 'bookmarkPicker' | 'clip' | 'download';

interface ManagedStatusBarWindow {
  id: number;
  browserWindow: StatusBarHostWindow & { webContents: unknown };
}

export interface StatusBarWindowManager {
  getAllWindows(): ManagedStatusBarWindow[];
  getWindow(windowId: number): ManagedStatusBarWindow | undefined;
  getWindowByWebContents(webContents: unknown): ManagedStatusBarWindow | undefined;
  on(event: StatusBarWindowEvent, listener: (windowId: number) => void): void;
  off(event: StatusBarWindowEvent, listener: (windowId: number) => void): void;
}

export interface StatusBarWindowRegistryOptions {
  windowManager: StatusBarWindowManager;
  preloadPath: string;
  getLayout: (windowId: number) => {
    leftWidth: number;
    rightWidth: number;
    bottomHeight: number;
    bookmarksBarHeight?: number;
  };
  onLoadOverlay: (win: BrowserWindow, windowId: number) => Promise<void>;
  onOverlayAction: (windowId: number, action: UiStatusBarActionReq) => void;
  getActiveContents: (windowId: number) => WebContentsLike | undefined;
  createOverlay?: (options: ConstructorParameters<typeof StatusBarOverlay>[0]) => StatusBarOverlay;
}

interface StatusBarWindowEntry extends StatusBarSyncTarget {
  windowId: number;
  overlay: StatusBarOverlay;
  findOpen: boolean;
  findQuery: string | null;
  /** 地址栏功能按钮锚点（悬浮层窗口内坐标；null = 该按钮当前不可见） */
  anchors: Partial<Record<PanelAnchorKind, StatusBarAnchorRect | null>>;
  disposers: (() => void)[];
}

export class StatusBarWindowRegistry {
  private readonly entries = new Map<number, StatusBarWindowEntry>();
  private readonly senders = new Map<unknown, number>();
  private readonly onWindowCreated = (windowId: number): void => {
    this.ensureWindow(windowId);
  };
  private readonly onWindowClosed = (windowId: number): void => this.removeWindow(windowId);

  constructor(private readonly options: StatusBarWindowRegistryOptions) {
    // 延迟初始化时首窗口已存在：先回填，再订阅后续窗口，避免漏掉创建事件。
    for (const managed of this.options.windowManager.getAllWindows()) {
      this.ensureWindow(managed.id);
    }
    this.options.windowManager.on('window-created', this.onWindowCreated);
    this.options.windowManager.on('window-closed', this.onWindowClosed);
  }

  /** 主渲染进程 sender → 所属窗口；地址栏子窗口 sender 经登记表精确路由。 */
  resolveWindowId(sender: unknown): number | undefined {
    const child = this.senders.get(sender);
    if (child !== undefined) return child;
    return this.options.windowManager.getWindowByWebContents(sender)?.id;
  }

  /** 主渲染进程推送状态；仅更新来源窗口。 */
  sync(sender: unknown, state: StatusBarState): void {
    const windowId = this.resolveWindowId(sender);
    if (windowId === undefined) return;
    const entry = this.ensureWindow(windowId);
    if (!entry) return;
    syncStatusBarState(entry, state);
  }

  /** 供注册表构造前到达的首帧重放。 */
  syncState(windowId: number, state: StatusBarState): void {
    const entry = this.ensureWindow(windowId);
    if (!entry) return;
    syncStatusBarState(entry, state);
  }

  getState(sender: unknown): StatusBarState {
    const windowId = this.resolveWindowId(sender);
    const entry = windowId === undefined ? undefined : this.entries.get(windowId);
    return entry?.overlay.getState() ?? entry?.pendingStatusBarState ?? DEFAULT_STATUS_BAR_STATE;
  }

  setExpanded(sender: unknown, panelHeight: number, pagePanel = false): void {
    this.entryForSender(sender)?.overlay.setExpanded(panelHeight, pagePanel);
  }

  /** 地址栏上报功能按钮锚点（悬浮层窗口内坐标），供弹窗跟随按钮下方定位。 */
  setAnchors(sender: unknown, anchors: UiStatusBarAnchorsReq): void {
    const entry = this.entryForSender(sender);
    if (!entry) return;
    for (const kind of ['bookmarks', 'bookmarkPicker', 'clip', 'download'] as const) {
      if (kind in anchors) entry.anchors[kind] = anchors[kind] ?? null;
    }
  }

  /**
   * 取按钮锚点的屏幕坐标矩形（悬浮层不可见或按钮未上报时返回 null）。
   *
   * 弹窗（收藏夹 / 剪藏 / 下载）用它把窗口放在对应按钮的正下方。
   */
  getPanelAnchor(windowId: number, kind: PanelAnchorKind): StatusBarAnchorRect | null {
    const entry = this.entries.get(windowId);
    const rect = entry?.anchors[kind];
    const bounds = entry?.overlay.getBounds();
    if (!rect || !bounds) return null;
    return {
      x: bounds.x + rect.x,
      y: bounds.y + rect.y,
      width: rect.width,
      height: rect.height,
    };
  }

  action(sender: unknown, action: UiStatusBarActionReq): void {
    const entry = this.entryForSender(sender);
    if (entry) this.options.onOverlayAction(entry.windowId, action);
  }

  refreshPosition(windowId?: number): void {
    if (windowId !== undefined) {
      this.entries.get(windowId)?.overlay.refreshPosition();
      return;
    }
    for (const entry of this.entries.values()) this.refreshPosition(entry.windowId);
  }

  /**
   * 悬浮层窗口 bounds（屏幕坐标；不存在/不可见返回 null）。
   *
   * 供回复气泡定位推导输入区右缘：二丫模式下悬浮层窗口为提示词预览加宽 248px，
   * 输入区与地址栏卡片同宽并左对齐，故输入区右缘 = overlay 右缘 − 248 − 8。
   */
  getOverlayBounds(windowId: number): {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null {
    return this.entries.get(windowId)?.overlay.getBounds() ?? null;
  }

  setHtmlFullscreen(windowId: number, suppressed: boolean): void {
    this.entries.get(windowId)?.overlay.setHtmlFullscreen(suppressed);
  }

  /** 打开所属窗口的页内查找框。 */
  openFind(windowId: number): void {
    const entry = this.entries.get(windowId);
    if (!entry) return;
    entry.findOpen = true;
    entry.findQuery = null;
    entry.overlay.postMessage('ui.find.state', { open: true });
  }

  /** 在当前焦点栏网页执行查找；返回匹配数。 */
  findInPage(windowId: number, query: string, forward: boolean): Promise<number> {
    const contents = this.options.getActiveContents(windowId);
    const entry = this.entries.get(windowId);
    if (!contents?.findInPage || !entry) return Promise.resolve(0);
    const findNext = query.length > 0 && entry.findQuery === query;
    entry.findQuery = query;
    return new Promise((resolve) => {
      let settled = false;
      let latestMatches = 0;
      let requestId: number | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        contents.removeListener?.('found-in-page', onFound);
        resolve(latestMatches);
      };
      const onFound = (_event: unknown, rawResult: unknown): void => {
        const result = rawResult as { requestId?: number; matches?: number; finalUpdate?: boolean };
        if (requestId !== undefined && result.requestId !== result.requestId) return;
        latestMatches = result.matches ?? 0;
        if (result.finalUpdate !== false) finish();
      };
      contents.on('found-in-page', onFound);
      const timer = setTimeout(finish, 1500);
      try {
        requestId = contents.findInPage!(query, { forward, findNext, matchCase: false });
      } catch {
        finish();
      }
    });
  }

  /** 关闭查找框并清理 Chromium 选区，焦点还给当前网页。 */
  closeFind(windowId: number): void {
    const entry = this.entries.get(windowId);
    if (!entry?.findOpen) return;
    entry.findOpen = false;
    entry.findQuery = null;
    const contents = this.options.getActiveContents(windowId);
    try {
      contents?.stopFindInPage?.('clearSelection');
    } catch {
      // 页面可能正在导航或销毁。
    }
    entry.overlay.postMessage('ui.find.state', { open: false });
    contents?.focus?.();
  }

  /**
   * 打开该窗口地址栏的二丫模式（主进程内部入口，如右键「问二丫」，2026-12-09）。
   * 模式仍由悬浮层渲染进程持有（与点击二丫按钮一致），这里只发送打开指令；
   * error 为可选错误码，输入区据此展示失败原因。
   */
  openEryaComposer(windowId: number, error?: string): void {
    this.entries.get(windowId)?.overlay.postMessage('ui.statusbar.erya.open', { error });
  }

  /**
   * 地址栏悬浮层渲染进程；未创建或已销毁时为 undefined。
   * 主进程内部发起的二丫请求以它为发送方（与用户在输入区发送同一信任来源）。
   */
  overlayWebContents(windowId: number): WebContents | undefined {
    return this.entries.get(windowId)?.overlay.webContents ?? undefined;
  }

  disposeAll(): void {
    this.options.windowManager.off('window-created', this.onWindowCreated);
    this.options.windowManager.off('window-closed', this.onWindowClosed);
    for (const windowId of [...this.entries.keys()]) this.removeWindow(windowId);
    this.senders.clear();
  }

  private ensureWindow(windowId: number): StatusBarWindowEntry | undefined {
    const existing = this.entries.get(windowId);
    if (existing) return existing;
    const host = this.options.windowManager.getWindow(windowId)?.browserWindow;
    if (!host) return undefined;

    const entry = { windowId, anchors: {} } as StatusBarWindowEntry;
    const createOverlay = this.options.createOverlay ?? ((opts) => new StatusBarOverlay(opts));
    const overlay = createOverlay({
      getParentWindow: () => this.options.windowManager.getWindow(windowId)?.browserWindow ?? null,
      preloadPath: this.options.preloadPath,
      getLayout: () => this.options.getLayout(windowId),
      onLoad: async (win) => {
        this.senders.set(win.webContents, windowId);
        await this.options.onLoadOverlay(win, windowId);
      },
      onAction: (action) => this.options.onOverlayAction(windowId, action),
    });
    entry.overlay = overlay;
    entry.statusBarOverlay = overlay;
    entry.findOpen = false;
    entry.findQuery = null;
    entry.disposers = [];
    this.entries.set(windowId, entry);
    replayStatusBarState(entry);
    return entry;
  }

  private removeWindow(windowId: number): void {
    const entry = this.entries.get(windowId);
    if (!entry) return;
    this.entries.delete(windowId);
    for (const dispose of entry.disposers) {
      try {
        dispose();
      } catch {
        // 宿主可能已销毁。
      }
    }
    try {
      entry.overlay.destroy();
    } catch (error) {
      log.warn('failed to destroy window status bar', { windowId, error: String(error) });
    }
    for (const [sender, owner] of this.senders) {
      if (owner === windowId) this.senders.delete(sender);
    }
  }

  private entryForSender(sender: unknown): StatusBarWindowEntry | undefined {
    const windowId = this.resolveWindowId(sender);
    return windowId === undefined ? undefined : this.entries.get(windowId);
  }
}
