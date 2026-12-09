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

function setup(activeContents?: import('../../src/main/tabs/types').WebContentsLike) {
  const manager = new FakeManager();
  const hosts = [manager.add(1), manager.add(2)];
  const overlays: {
    handleSync: ReturnType<typeof vi.fn>;
    getState: ReturnType<typeof vi.fn>;
    setExpanded: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
    refreshPosition: ReturnType<typeof vi.fn>;
    setHtmlFullscreen: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    getBounds: ReturnType<typeof vi.fn>;
    webContents: unknown;
  }[] = [];
  const overlayOptions: ConstructorParameters<typeof StatusBarOverlay>[0][] = [];
  const onOverlayAction = vi.fn();
  const options: StatusBarWindowRegistryOptions = {
    windowManager: manager,
    preloadPath: '',
    getLayout: () => ({ leftWidth: 44, rightWidth: 44, bottomHeight: 48 }),
    onLoadOverlay: vi.fn(() => Promise.resolve()),
    onOverlayAction,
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
        postMessage: vi.fn(),
        refreshPosition: vi.fn(),
        setHtmlFullscreen: vi.fn(),
        destroy: vi.fn(),
        getBounds: vi.fn(() => null),
        webContents: { overlay: overlayOptions.length },
      };
      overlays.push(overlay);
      return overlay as unknown as StatusBarOverlay;
    },
  };
  const registry = new StatusBarWindowRegistry(options);
  return { manager, hosts, overlays, overlayOptions, onOverlayAction, registry };
}

function state(url: string): StatusBarState {
  return { visible: true, url } as StatusBarState;
}

describe('StatusBarWindowRegistry', () => {
  it('isolates state per browser window', () => {
    const { registry, hosts, overlays } = setup();
    registry.sync(hosts[0]!.webContents, state('https://one.example'));
    registry.sync(hosts[1]!.webContents, state('https://two.example'));

    expect(overlays[0]!.handleSync).toHaveBeenCalledWith(state('https://one.example'));
    expect(overlays[1]!.handleSync).toHaveBeenCalledWith(state('https://two.example'));
    expect(overlays[0]!.handleSync).not.toHaveBeenCalledWith(state('https://two.example'));
  });

  it('routes child-window actions to their owner', async () => {
    const { registry, overlayOptions, onOverlayAction } = setup();
    const overlayChild = { webContents: {} } as unknown as BrowserWindow;
    await overlayOptions[1]!.onLoad(overlayChild);

    registry.action(overlayChild.webContents, { type: 'back' });

    expect(onOverlayAction).toHaveBeenCalledWith(2, { type: 'back' });
  });

  it('never falls back to the first window for an unknown sender', () => {
    const { registry, overlays, onOverlayAction } = setup();
    const unknown = {};
    registry.sync(unknown, state('https://wrong.example'));
    registry.action(unknown, { type: 'reload' });

    expect(overlays[0]!.handleSync).not.toHaveBeenCalled();
    expect(overlays[1]!.handleSync).not.toHaveBeenCalled();
    expect(onOverlayAction).not.toHaveBeenCalled();
  });

  it('converts reported anchors to screen coordinates per window', async () => {
    const { registry, overlayOptions, overlays } = setup();
    const overlayChild = { webContents: {} } as unknown as BrowserWindow;
    await overlayOptions[1]!.onLoad(overlayChild);
    overlays[1]!.getBounds.mockReturnValue({ x: 300, y: 40, width: 700, height: 56 });

    registry.setAnchors(overlayChild.webContents, {
      bookmarks: { x: 600, y: 8, width: 28, height: 28 },
      clip: null,
    });

    expect(registry.getPanelAnchor(2, 'bookmarks')).toEqual({
      x: 900,
      y: 48,
      width: 28,
      height: 28,
    });
    expect(registry.getPanelAnchor(2, 'clip')).toBeNull();
    // 未上报的种类与未知窗口一律返回 null
    expect(registry.getPanelAnchor(2, 'download')).toBeNull();
    expect(registry.getPanelAnchor(1, 'bookmarks')).toBeNull();
  });

  it('destroys only the closed window entry and creates future windows independently', () => {
    const { registry, manager, overlays } = setup();
    manager.close(2);
    expect(overlays[1]!.destroy).toHaveBeenCalledOnce();
    expect(overlays[0]!.destroy).not.toHaveBeenCalled();

    manager.add(3);
    manager.emit('window-created', 3);
    expect(overlays).toHaveLength(3);
    registry.disposeAll();
    expect(overlays.every((overlay) => overlay.destroy.mock.calls.length === 1)).toBe(true);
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
    const { registry, overlays } = setup(contents);

    registry.openFind(2);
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

  it('opens the Erya composer per window and exposes the overlay sender for the ask entry', () => {
    const { registry, overlays } = setup();
    registry.openEryaComposer(2);
    registry.openEryaComposer(2, 'MODEL_NOT_CONFIGURED');
    registry.openEryaComposer(99);
    expect(overlays[1]!.postMessage).toHaveBeenCalledWith('ui.statusbar.erya.open', {
      error: undefined,
    });
    expect(overlays[1]!.postMessage).toHaveBeenCalledWith('ui.statusbar.erya.open', {
      error: 'MODEL_NOT_CONFIGURED',
    });
    expect(overlays[0]!.postMessage).not.toHaveBeenCalled();
    expect(registry.overlayWebContents(2)).toBe(overlays[1]!.webContents);
    expect(registry.overlayWebContents(99)).toBeUndefined();
  });
});
