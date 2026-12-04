/**
 * 每个浏览器窗口独立的底部悬浮状态栏 / 悬浮球注册表。
 *
 * 主渲染进程、状态栏子窗口和悬浮球子窗口都经 windowId 路由；未知 sender
 * 不回退首窗口，避免多窗口之间串状态、滚动错页面或关闭错宿主。
 */
import type { BrowserWindow } from 'electron';
import type { StatusBarState, UiStatusBarActionReq } from '@urchin/ipc-contract';
import type { WebContentsLike } from '../tabs/types';
import { createLogger } from '@urchin/logger';
import {
  DEFAULT_STATUS_BAR_STATE,
  StatusBarOverlay,
  type StatusBarHostWindow,
} from './status-bar-overlay';
import { StatusBarBall, type StatusBarBallHostWindow } from './status-bar-ball';
import { replayStatusBarState, syncStatusBarState, type StatusBarSyncTarget } from './sync-state';

const log = createLogger('status-bar-window-registry');

type StatusBarWindowEvent = 'window-created' | 'window-closed';

interface ManagedStatusBarWindow {
  id: number;
  browserWindow: StatusBarHostWindow & StatusBarBallHostWindow & { webContents: unknown };
}

export interface StatusBarWindowManager {
  getAllWindows(): ManagedStatusBarWindow[];
  getWindow(windowId: number): ManagedStatusBarWindow | undefined;
  getWindowByWebContents(webContents: unknown): ManagedStatusBarWindow | undefined;
  on(event: StatusBarWindowEvent, listener: (windowId: number) => void): void;
  off(event: StatusBarWindowEvent, listener: (windowId: number) => void): void;
}

export interface StatusBarBallConfig {
  theme: 'light' | 'dark';
  sensitivityVertical: number;
  sensitivityHorizontal: number;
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
  onLoadBall: (win: BrowserWindow, windowId: number) => Promise<void>;
  onOverlayAction: (windowId: number, action: UiStatusBarActionReq) => void;
  /**
   * 悬浮球右键菜单（2026-12-04 用户指令）：上层用原生 Menu 弹出，
   * 菜单项为标签维护动作（一键关闭 / 一键冷冻 / 一键释放）。
   */
  onBallContextMenu: (windowId: number, win: BrowserWindow) => void;
  getBallConfig: () => StatusBarBallConfig;
  scrollPage: (windowId: number, dx: number, dy: number) => void;
  getActiveContents: (windowId: number) => WebContentsLike | undefined;
  createOverlay?: (options: ConstructorParameters<typeof StatusBarOverlay>[0]) => StatusBarOverlay;
  createBall?: (options: ConstructorParameters<typeof StatusBarBall>[0]) => StatusBarBall;
}

interface StatusBarWindowEntry extends StatusBarSyncTarget {
  windowId: number;
  overlay: StatusBarOverlay;
  ball: StatusBarBall;
  findOpen: boolean;
  findQuery: string | null;
  disposers: (() => void)[];
}

interface SenderOwner {
  windowId: number;
  kind: 'overlay' | 'ball';
}

export class StatusBarWindowRegistry {
  private readonly entries = new Map<number, StatusBarWindowEntry>();
  private readonly senders = new Map<unknown, SenderOwner>();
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

  /** 主渲染进程 sender → 所属窗口；子窗口 sender 经登记表精确路由。 */
  resolveWindowId(sender: unknown): number | undefined {
    const child = this.senders.get(sender);
    if (child) return child.windowId;
    return this.options.windowManager.getWindowByWebContents(sender)?.id;
  }

  /**
   * 悬浮球右键菜单（2026-12-04 用户指令）。
   *
   * 只接受已登记的球窗口 sender：主渲染进程或其它窗口的调用一律忽略，
   * 避免菜单在错误窗口弹出或在无球窗口时凭空出现。
   */
  openBallContextMenu(sender: unknown): boolean {
    const owner = this.senders.get(sender);
    if (owner?.kind !== 'ball') return false;
    const entry = this.entries.get(owner.windowId);
    if (!entry) return false;
    return entry.ball.openContextMenu();
  }

  /** 主渲染进程推送状态；仅更新来源窗口。 */
  sync(sender: unknown, state: StatusBarState): void {
    const windowId = this.resolveWindowId(sender);
    if (windowId === undefined) return;
    const entry = this.ensureWindow(windowId);
    if (!entry) return;
    syncStatusBarState(entry, state);
    this.sendConfig(entry);
  }

  /** 供注册表构造前到达的首帧重放。 */
  syncState(windowId: number, state: StatusBarState): void {
    const entry = this.ensureWindow(windowId);
    if (!entry) return;
    syncStatusBarState(entry, state);
    this.sendConfig(entry);
  }

  getState(sender: unknown): StatusBarState {
    const windowId = this.resolveWindowId(sender);
    const entry = windowId === undefined ? undefined : this.entries.get(windowId);
    return entry?.overlay.getState() ?? entry?.pendingStatusBarState ?? DEFAULT_STATUS_BAR_STATE;
  }

  setExpanded(sender: unknown, panelHeight: number, pagePanel = false): void {
    const entry = this.entryForSender(sender);
    entry?.overlay.setExpanded(panelHeight, pagePanel);
  }

  setCollapsed(sender: unknown, collapsed: boolean): void {
    const entry = this.entryForSender(sender);
    entry?.overlay.setCollapsed(collapsed);
  }

  toggleCollapsed(sender: unknown): void {
    const entry = this.entryForSender(sender);
    entry?.overlay.toggleCollapsed();
  }

  startDrag(sender: unknown): void {
    this.entryForSender(sender)?.ball.startDrag();
  }

  stopDrag(sender: unknown): void {
    this.entryForSender(sender)?.ball.stopDrag();
  }

  scroll(sender: unknown, dx: number, dy: number): void {
    const entry = this.entryForSender(sender);
    if (entry) this.options.scrollPage(entry.windowId, dx, dy);
  }

  action(sender: unknown, action: UiStatusBarActionReq): void {
    const entry = this.entryForSender(sender);
    if (entry) this.options.onOverlayAction(entry.windowId, action);
  }

  refreshPosition(windowId?: number): void {
    if (windowId !== undefined) {
      this.entries.get(windowId)?.overlay.refreshPosition();
      this.entries.get(windowId)?.ball.refreshPosition();
      return;
    }
    for (const entry of this.entries.values()) this.refreshPosition(entry.windowId);
  }

  /**
   * 悬浮层窗口 bounds（屏幕坐标；不存在/不可见返回 null）。
   *
   * 供回复气泡定位推导地址栏卡片右缘：卡片在悬浮层视口内左对齐、宽 = 视口宽
   * − 248（二丫模式下 erya-composer.css 的 host 收缩规则）− 两侧 p-2 内边距，
   * 故卡片右缘 = overlay.x + overlay.width − 248 − 8。卡片居中与否由主进程
   * computeStatusBarBounds 决定，调用方无需（也不应）静态重推。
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
    const entry = this.entries.get(windowId);
    entry?.overlay.setHtmlFullscreen(suppressed);
    entry?.ball.setSuppressed(suppressed);
  }

  /** 打开所属窗口的页内查找框，并确保地址栏未折叠。 */
  openFind(windowId: number): void {
    const entry = this.entries.get(windowId);
    if (!entry) return;
    entry.overlay.setCollapsed(false);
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
        if (requestId !== undefined && result.requestId !== requestId) return;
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
    entry?.overlay.postMessage('ui.find.state', { open: false });
    contents?.focus?.();
  }

  sendConfigAll(): void {
    for (const entry of this.entries.values()) this.sendConfig(entry);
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

    const entry = { windowId } as StatusBarWindowEntry;
    const createOverlay = this.options.createOverlay ?? ((opts) => new StatusBarOverlay(opts));
    const overlay = createOverlay({
      getParentWindow: () => this.options.windowManager.getWindow(windowId)?.browserWindow ?? null,
      preloadPath: this.options.preloadPath,
      getLayout: () => this.options.getLayout(windowId),
      onLoad: async (win) => {
        this.senders.set(win.webContents, { windowId, kind: 'overlay' });
        await this.options.onLoadOverlay(win, windowId);
      },
      onAction: (action) => this.options.onOverlayAction(windowId, action),
      getBallBounds: () => entry.ball.getBounds(),
      onBallOverlap: (bounds) => entry.ball.ensureClearOfRect(bounds),
      isBallDragging: () => entry.ball.isDragging,
    });
    const createBall = this.options.createBall ?? ((opts) => new StatusBarBall(opts));
    const ball = createBall({
      getParentWindow: () => this.options.windowManager.getWindow(windowId)?.browserWindow ?? null,
      preloadPath: this.options.preloadPath,
      onLoad: async (win) => {
        this.senders.set(win.webContents, { windowId, kind: 'ball' });
        await this.options.onLoadBall(win, windowId);
      },
      onToggleCollapse: () => entry.overlay.toggleCollapsed(),
      onScroll: (dx, dy) => this.options.scrollPage(windowId, dx, dy),
      onContextMenu: (win) => this.options.onBallContextMenu(windowId, win),
      onPositionChanged: (dragged = false) => entry.overlay.refreshPosition(dragged),
      getBarBounds: () => entry.overlay.getCardBounds(),
      getLayout: () => this.options.getLayout(windowId),
    });
    entry.overlay = overlay;
    entry.statusBarOverlay = overlay;
    entry.ball = ball;
    entry.findOpen = false;
    entry.findQuery = null;
    entry.disposers = [];
    this.entries.set(windowId, entry);
    replayStatusBarState(entry);
    this.sendConfig(entry);

    const showBall = (): void => {
      if (this.entries.get(windowId) !== entry) return;
      entry.ball.setVisible(true);
      this.sendConfig(entry);
    };
    if (host.isVisible()) {
      showBall();
    } else {
      host.on('show', showBall);
      entry.disposers.push(() => host.removeListener?.('show', showBall));
    }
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
    try {
      entry.ball.destroy();
    } catch (error) {
      log.warn('failed to destroy window status ball', { windowId, error: String(error) });
    }
    for (const [sender, owner] of this.senders) {
      if (owner.windowId === windowId) this.senders.delete(sender);
    }
  }

  private entryForSender(sender: unknown): StatusBarWindowEntry | undefined {
    const windowId = this.resolveWindowId(sender);
    return windowId === undefined ? undefined : this.entries.get(windowId);
  }

  private sendConfig(entry: StatusBarWindowEntry): void {
    entry.ball.sendConfig(this.options.getBallConfig());
  }
}
