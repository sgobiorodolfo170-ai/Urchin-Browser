import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { StatusBarState } from '@urchin/ipc-contract';
import {
  StatusBarWindowRegistry,
  type StatusBarWindowManager,
  type StatusBarWindowRegistryOptions,
} from '../../src/main/status-bar/window-registry';
import type { StatusBarOverlay } from '../../src/main/status-bar/status-bar-overlay';
import type { StatusBarBall } from '../../src/main/status-bar/status-bar-ball';

class FakeHost extends EventEmitter {
  readonly webContents = {};
  visible = true;
  isVisible(): boolean {
    return this.visible;
  }
  isMinimized(): boolean {
    return false;
  }
  isDestroyed(): boolean {
    return false;
  }
  focus(): void {
    return undefined;
  }
  close(): void {
    return undefined;
  }
  getContentBounds(): { x: number; y: number; width: number; height: number } {
    return { x: 0, y: 0, width: 1000, height: 700 };
  }
}

class FakeManager extends EventEmitter implements StatusBarWindowManager {
  readonly windows = new Map<number, { id: number; browserWindow: FakeHost }>();
  getAllWindows() {
    return [...this.windows.values()];
  }
  getWindow(id: number) {
    return this.windows.get(id);
  }
  getWindowByWebContents(webContents: unknown) {
    return [...this.windows.values()].find(
      (entry) => entry.browserWindow.webContents === webContents,
    );
  }
  add(id: number, visible = true): FakeHost {
    const host = new FakeHost();
    host.visible = visible;
    this.windows.set(id, { id, browserWindow: host });
    return host;
  }
  close(id: number): void {
    this.windows.delete(id);
    this.emit('window-closed', id);
  }
}

function setup(
  initialVisible = [true, true],
  activeContents?: import('../../src/main/tabs/types').WebContentsLike,
) {
  const manager = new FakeManager();
  const hosts = [manager.add(1, initialVisible[0]), manager.add(2, initialVisible[1])];
  const overlays: {
    handleSync: ReturnType<typeof vi.fn>;
    getState: ReturnType<typeof vi.fn>;
    setExpanded: ReturnType<typeof vi.fn>;
    setCollapsed: ReturnType<typeof vi.fn>;
    toggleCollapsed: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
    refreshPosition: ReturnType<typeof vi.fn>;
    setHtmlFullscreen: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    getBounds: ReturnType<typeof vi.fn>;
    getCardBounds: ReturnType<typeof vi.fn>;
  }[] = [];
  const balls: {
    setVisible: ReturnType<typeof vi.fn>;
    sendConfig: ReturnType<typeof vi.fn>;
    startDrag: ReturnType<typeof vi.fn>;
    stopDrag: ReturnType<typeof vi.fn>;
    refreshPosition: ReturnType<typeof vi.fn>;
    setSuppressed: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    getBounds: ReturnType<typeof vi.fn>;
    ensureClearOfRect: ReturnType<typeof vi.fn>;
    openContextMenu: ReturnType<typeof vi.fn>;
    isDragging: boolean;
  }[] = [];
  const overlayOptions: ConstructorParameters<typeof StatusBarOverlay>[0][] = [];
  const ballOptions: ConstructorParameters<typeof StatusBarBall>[0][] = [];
  const onOverlayAction = vi.fn();
  const onBallContextMenu = vi.fn();
  const scrollPage = vi.fn();
  const options: StatusBarWindowRegistryOptions = {
    windowManager: manager,
    preloadPath: '',
    getLayout: () => ({ leftWidth: 44, rightWidth: 44, bottomHeight: 48 }),
    onLoadOverlay: vi.fn(() => Promise.resolve()),
    onLoadBall: vi.fn(() => Promise.resolve()),
    onOverlayAction,
    onBallContextMenu,
    getBallConfig: () => ({ theme: 'dark', sensitivityVertical: 1, sensitivityHorizontal: 1 }),
    scrollPage,
    getActiveContents: () => activeContents,
    createOverlay: (opts) => {
      overlayOptions.push(opts);
      const state: { value: StatusBarState } = {
        value: { visible: false } as StatusBarState,
      };
      const overlay = {
        handleSync: vi.fn((next: StatusBarState) => {
          state.value = next;
        }),
        getState: vi.fn(() => state.value),
        setExpanded: vi.fn(),
        setCollapsed: vi.fn(),
        toggleCollapsed: vi.fn(),
        postMessage: vi.fn(),
        refreshPosition: vi.fn(),
        setHtmlFullscreen: vi.fn(),
        destroy: vi.fn(),
        getBounds: vi.fn(() => null),
        getCardBounds: vi.fn(() => null),
      };
      overlays.push(overlay);
      return overlay as unknown as StatusBarOverlay;
    },
    createBall: (opts) => {
      ballOptions.push(opts);
      const ball = {
        setVisible: vi.fn(),
        sendConfig: vi.fn(),
        startDrag: vi.fn(),
        stopDrag: vi.fn(),
        refreshPosition: vi.fn(),
        setSuppressed: vi.fn(),
        destroy: vi.fn(),
        getBounds: vi.fn(() => null),
        ensureClearOfRect: vi.fn(),
        openContextMenu: vi.fn(() => true),
        isDragging: false,
      };
      balls.push(ball);
      return ball as unknown as StatusBarBall;
    },
  };
  const registry = new StatusBarWindowRegistry(options);
  return {
    manager,
    hosts,
    overlays,
    balls,
    overlayOptions,
    ballOptions,
    onOverlayAction,
    onBallContextMenu,
    scrollPage,
    registry,
  };
}

function state(url: string): StatusBarState {
  return { visible: true, url } as StatusBarState;
}

describe('StatusBarWindowRegistry', () => {
  it('isolates state and config per browser window', () => {
    const { registry, hosts, overlays, balls } = setup();
    registry.sync(hosts[0]!.webContents, state('https://one.example'));
    registry.sync(hosts[1]!.webContents, state('https://two.example'));

    expect(overlays[0]!.handleSync).toHaveBeenCalledWith(state('https://one.example'));
    expect(overlays[1]!.handleSync).toHaveBeenCalledWith(state('https://two.example'));
    expect(overlays[0]!.handleSync).not.toHaveBeenCalledWith(state('https://two.example'));
    expect(balls[0]!.sendConfig).toHaveBeenCalledWith(expect.objectContaining({ theme: 'dark' }));
    expect(balls[1]!.sendConfig).toHaveBeenCalled();
  });

  it('routes child-window actions and scrolling to their owner', async () => {
    const { registry, overlayOptions, ballOptions, onOverlayAction, scrollPage } = setup();
    const overlayChild = { webContents: {} } as unknown as BrowserWindow;
    const ballChild = { webContents: {} } as unknown as BrowserWindow;
    await overlayOptions[1]!.onLoad(overlayChild);
    await ballOptions[1]!.onLoad(ballChild);

    registry.action(overlayChild.webContents, { type: 'back' });
    registry.scroll(ballChild.webContents, 10, 20);

    expect(onOverlayAction).toHaveBeenCalledWith(2, { type: 'back' });
    expect(scrollPage).toHaveBeenCalledWith(2, 10, 20);
  });

  it('opens the ball context menu only for registered ball senders', async () => {
    const { registry, balls, ballOptions, overlayOptions } = setup();
    const ballChild = { webContents: { id: 'ball' } } as unknown as BrowserWindow;
    const overlayChild = { webContents: { id: 'overlay' } } as unknown as BrowserWindow;
    await ballOptions[1]!.onLoad(ballChild);
    await overlayOptions[1]!.onLoad(overlayChild);

    // 主渲染进程 / 未知 sender / 地址栏子窗口都不应触发球菜单
    expect(registry.openBallContextMenu({})).toBe(false);
    expect(registry.openBallContextMenu(overlayChild.webContents)).toBe(false);
    expect(balls[1]!.openContextMenu).not.toHaveBeenCalled();

    expect(registry.openBallContextMenu(ballChild.webContents)).toBe(true);
    expect(balls[1]!.openContextMenu).toHaveBeenCalledTimes(1);
    expect(balls[0]!.openContextMenu).not.toHaveBeenCalled();
  });

  it('authorizes snapping only for drag movement and gives the ball only card bounds', () => {
    const { ballOptions, overlays, registry } = setup();
    const overlay = overlays[0]!;
    const card = { x: 100, y: 700, width: 700, height: 56 };
    overlay.getCardBounds.mockReturnValue(card);
    expect(ballOptions[0]!.getBarBounds?.()).toEqual(card);
    ballOptions[0]!.onPositionChanged?.();
    expect(overlay.refreshPosition).toHaveBeenLastCalledWith(false);
    ballOptions[0]!.onPositionChanged?.(true);
    expect(overlay.refreshPosition).toHaveBeenLastCalledWith(true);
    registry.disposeAll();
  });
  it('never falls back to the first window for an unknown sender', () => {
    const { registry, overlays, balls, onOverlayAction, scrollPage } = setup();
    const unknown = {};
    registry.sync(unknown, state('https://wrong.example'));
    registry.action(unknown, { type: 'reload' });
    registry.scroll(unknown, 1, 1);

    expect(overlays[0]!.handleSync).not.toHaveBeenCalled();
    expect(overlays[1]!.handleSync).not.toHaveBeenCalled();
    expect(balls[0]!.startDrag).not.toHaveBeenCalled();
    expect(onOverlayAction).not.toHaveBeenCalled();
    expect(scrollPage).not.toHaveBeenCalled();
  });

  it('destroys only the closed window entry and creates future windows independently', () => {
    const { registry, manager, overlays, balls } = setup();
    manager.close(2);
    expect(overlays[1]!.destroy).toHaveBeenCalledOnce();
    expect(balls[1]!.destroy).toHaveBeenCalledOnce();
    expect(overlays[0]!.destroy).not.toHaveBeenCalled();

    manager.add(3);
    manager.emit('window-created', 3);
    expect(overlays).toHaveLength(3);
    expect(balls).toHaveLength(3);
    registry.disposeAll();
    expect(overlays.every((overlay) => overlay.destroy.mock.calls.length === 1)).toBe(true);
  });

  it('waits for a hidden host to show before opening its ball', () => {
    const { registry, hosts, balls } = setup([true, false]);
    expect(balls[1]!.setVisible).not.toHaveBeenCalled();
    hosts[1]!.visible = true;
    hosts[1]!.emit('show');
    expect(balls[1]!.setVisible).toHaveBeenCalledWith(true);
    expect(balls[0]!.setVisible).toHaveBeenCalledWith(true);
    registry.disposeAll();
  });

  it('opens, queries and closes find-in-page only for the owner window', async () => {
    const findInPage = vi.fn(() => 7);
    const stopFindInPage = vi.fn();
    const focus = vi.fn();
    const contentsEmitter = new EventEmitter();
    const contents = Object.assign(contentsEmitter, {
      findInPage,
      stopFindInPage,
      focus,
    }) as unknown as import('../../src/main/tabs/types').WebContentsLike;
    const { registry, overlays } = setup([true, true], contents);

    registry.openFind(2);
    expect(overlays[1]!.setCollapsed).toHaveBeenCalledWith(false);
    expect(overlays[1]!.postMessage).toHaveBeenCalledWith('ui.find.state', { open: true });
    const pending = registry.findInPage(2, 'needle', true);
    contentsEmitter.emit('found-in-page', {}, { requestId: 7, matches: 3, finalUpdate: true });
    await expect(pending).resolves.toBe(3);
    expect(findInPage).toHaveBeenCalledWith('needle', {
      forward: true,
      findNext: false,
      matchCase: false,
    });

    registry.closeFind(2);
    expect(stopFindInPage).toHaveBeenCalledWith('clearSelection');
    expect(overlays[1]!.postMessage).toHaveBeenCalledWith('ui.find.state', { open: false });
    expect(focus).toHaveBeenCalledOnce();
    registry.closeFind(2);
    expect(stopFindInPage).toHaveBeenCalledOnce();
  });
});
