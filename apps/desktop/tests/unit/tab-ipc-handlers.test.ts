/**
 * tab IPC handler 注册单元测试。
 *
 * 验证：
 * 1. tab.create handler 正确调用 TabManager.create 并返回快照
 * 2. tab.close handler 正确调用 TabManager.remove
 * 3. tab.list handler 正确调用 TabManager.query
 * 4. tab.setActive handler 正确调用 TabManager.setActive
 * 5. tab.loadUrl handler 正确调用 TabManager.loadUrl
 * 6. tab.reload handler 正确调用 webContents.reload
 * 7. tab.goBack/goForward handler 正确调用 webContents
 * 8. tab.stop handler 正确调用 TabManager.stopLoading
 * 9. 不存在的 tab 抛异常
 */
import { describe, it, expect, vi } from 'vitest';
import type { IpcMainInvokeEvent } from '@urchin/ipc-contract';
import { registerTabHandlers } from '../../src/main/tabs/register-handlers';
import type { TabManager } from '../../src/main/tabs/tab-manager';
import type { Tab, TabSnapshot } from '../../src/main/tabs/types';

/** 创建 mock TabManager。 */
function createMockTabManager(): TabManager & {
  _createResult: Tab;
  _snapshot: TabSnapshot;
} {
  const snapshot: TabSnapshot = {
    id: 1,
    windowId: 1,
    url: 'about:blank',
    title: '',
    active: true,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    indexInWindow: 0,
    viewKind: 'browser',
    dirty: false,
    workspaceId: 'default',
    paneId: 'left',
    pinned: false,
    frozen: false,
  };

  const tab: Tab = {
    ...snapshot,
    htmlFullscreen: false,
    // 已释放内存标记与最近激活时刻（2026-12-04 标签内存回收）
    released: false,
    lastActiveAt: Date.now(),
    // 创建时刻（2026-12-01 诊断增强）：destroyed 日志的 aliveMs 依赖该字段
    createdAt: Date.now(),
    webContents: {
      loadURL: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn(),
      reloadIgnoringCache: vi.fn(),
      stop: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      canGoBack: () => false,
      canGoForward: () => false,
      destroy: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      executeJavaScript: vi.fn().mockResolvedValue(null),
      getURL: vi.fn().mockReturnValue('about:blank'),
    },
    view: {
      webContents: {} as never,
      setBounds: vi.fn(),
    },
  };

  return {
    create: vi.fn().mockReturnValue(tab),
    remove: vi.fn(),
    setActive: vi.fn(),
    setPinned: vi.fn(),
    setFrozen: vi.fn(),
    moveTabToWorkspace: vi.fn().mockReturnValue(true),
    // 冻结前快照捕获（2026-12-05）：mock 空实现，不改变 handler 透传断言
    captureFrozenSnapshot: vi.fn(() => Promise.resolve()),
    captureSnapshotsForFreeze: vi.fn(() => Promise.resolve()),
    getTab: vi.fn().mockReturnValue(tab),
    getCount: vi.fn().mockReturnValue(1),
    query: vi.fn().mockReturnValue([snapshot]),
    getSnapshot: vi.fn().mockReturnValue(snapshot),
    loadUrl: vi.fn(),
    stopLoading: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    _createResult: tab,
    _snapshot: snapshot,
  } as never;
}

/** 创建 mock ipcMain。 */
function createMockIpcMain() {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, req: unknown) => Promise<unknown>>();
  return {
    handle(channel: string, fn: (event: IpcMainInvokeEvent, req: unknown) => Promise<unknown>) {
      handlers.set(channel, fn);
    },
    removeHandler(channel: string) {
      handlers.delete(channel);
    },
    async invoke(channel: string, req: unknown): Promise<unknown> {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`no handler for ${channel}`);
      return fn({ sender: null }, req);
    },
  };
}

describe('registerTabHandlers', () => {
  it('should register tab.create handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.create', { windowId: 1 })) as {
      tab: TabSnapshot;
    };
    expect(mgr.create).toHaveBeenCalledWith({
      windowId: 1,
      url: 'about:blank',
      active: true,
      index: undefined,
    });
    expect(result.tab).toEqual(mgr._snapshot);
  });

  it('should rewrite genoffice urls to viewer fallback when integration is absent', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    await ipcMain.invoke('tab.create', {
      windowId: 1,
      url: 'urchin://genoffice/?kind=markdown&path=C%3A%5Cdocs%5Ca.md',
    });
    expect(mgr.create).toHaveBeenCalledWith({
      windowId: 1,
      url: 'urchin://file-viewer/?path=C%3A%5Cdocs%5Ca.md',
      active: true,
      index: undefined,
    });
  });

  it('should register tab.close handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.close', { tabId: 1 })) as {
      ok: true;
      tabId: number;
    };
    expect(mgr.remove).toHaveBeenCalledWith(1);
    expect(result.ok).toBe(true);
    expect(result.tabId).toBe(1);
  });

  // 固定/冷冻标签不可关闭（2026-11-29 用户指令）：tab.close 返回 closed=false
  // 且不调用 remove（渲染层已隐藏关闭入口，此处兜底双击/快捷键等旁路）。
  it('tab.close 对固定标签返回 closed=false 且不移除', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);
    mgr._createResult.pinned = true;

    const result = (await ipcMain.invoke('tab.close', { tabId: 1 })) as { closed: boolean };
    expect(result.closed).toBe(false);
    expect(mgr.remove).not.toHaveBeenCalled();
  });

  it('tab.close 对冷冻标签返回 closed=false 且不移除', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);
    mgr._createResult.frozen = true;

    const result = (await ipcMain.invoke('tab.close', { tabId: 1 })) as { closed: boolean };
    expect(result.closed).toBe(false);
    expect(mgr.remove).not.toHaveBeenCalled();
  });

  // 已销毁 webContents 的关闭快路径（2026-12-01「标签关不掉」根因修复）：
  // 编辑器守卫会对着已销毁句柄 askForClose 而失败，必须绕开直达摘除。
  it('tab.close 对已销毁 webContents 的标签跳过守卫并直接移除', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    const guardTabClose = vi.fn().mockResolvedValue(true);
    registerTabHandlers(ipcMain as never, mgr, { genoffice: { guardTabClose } as never });
    (mgr._createResult.webContents as unknown as { isDestroyed: () => boolean }).isDestroyed = () =>
      true;

    const result = (await ipcMain.invoke('tab.close', { tabId: 1 })) as { closed: boolean };
    expect(result.closed).toBe(true);
    expect(mgr.remove).toHaveBeenCalledWith(1);
    // 关键：不得先走守卫（否则对已销毁句柄调用会抛错、整个关闭失败）
    expect(guardTabClose).not.toHaveBeenCalled();
  });

  it('tab.close 对正常标签仍先过编辑器守卫', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    const guardTabClose = vi.fn().mockResolvedValue(true);
    registerTabHandlers(ipcMain as never, mgr, { genoffice: { guardTabClose } as never });
    (mgr._createResult.webContents as unknown as { isDestroyed: () => boolean }).isDestroyed = () =>
      false;

    const result = (await ipcMain.invoke('tab.close', { tabId: 1 })) as { closed: boolean };
    expect(result.closed).toBe(true);
    expect(guardTabClose).toHaveBeenCalledWith(1);
    expect(mgr.remove).toHaveBeenCalledWith(1);
  });

  // 固定/冷冻入口通道（2026-11-29 用户指令）：透传 TabManager.setPinned / setFrozen
  it('should register tab.setPinned handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.setPinned', { tabId: 1, pinned: true })) as {
      ok: true;
    };
    expect(mgr.setPinned).toHaveBeenCalledWith(1, true);
    expect(result.ok).toBe(true);
  });

  it('should register tab.setFrozen handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.setFrozen', { tabId: 1, frozen: true })) as {
      ok: true;
    };
    expect(mgr.setFrozen).toHaveBeenCalledWith(1, true);
    expect(result.ok).toBe(true);
  });

  it('does not freeze a GenOffice tab when the unsaved-changes guard cancels', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    Object.assign(mgr._createResult, { viewKind: 'genoffice' });
    const guardTabClose = vi.fn().mockResolvedValue(false);
    registerTabHandlers(ipcMain as never, mgr, {
      genoffice: { resolveTabCreate: vi.fn(), guardTabClose },
    });

    await ipcMain.invoke('tab.setFrozen', { tabId: 1, frozen: true });

    expect(guardTabClose).toHaveBeenCalledWith(1);
    expect(mgr.setFrozen).not.toHaveBeenCalled();
  });

  it('does not reload a frozen tab', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);
    mgr._createResult.frozen = true;

    await ipcMain.invoke('tab.reload', { tabId: 1, ignoreCache: false });

    expect(mgr._createResult.webContents.reload).not.toHaveBeenCalled();
  });

  it('should register tab.list handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.list', { windowId: 1 })) as {
      tabs: TabSnapshot[];
    };
    expect(mgr.query).toHaveBeenCalledWith({ windowId: 1 });
    expect(result.tabs).toHaveLength(1);
  });

  it('should register tab.setActive handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.setActive', { tabId: 1 })) as {
      tab: TabSnapshot;
    };
    expect(mgr.setActive).toHaveBeenCalledWith(1);
    expect(result.tab).toEqual(mgr._snapshot);
  });

  // 功能页跨工作区“穿越”（2026-12-05）：移动只改逻辑归属，页面状态保留
  it('should register tab.moveToWorkspace handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.moveToWorkspace', {
      tabId: 1,
      workspaceId: 'workspace-b',
    })) as { moved: boolean };
    expect(mgr.moveTabToWorkspace).toHaveBeenCalledWith(1, 'workspace-b');
    expect(result.moved).toBe(true);
  });

  it('tab.moveToWorkspace 对不存在的工作区返回 NOT_FOUND', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr, { hasWorkspace: () => false });

    const result = (await ipcMain.invoke('tab.moveToWorkspace', {
      tabId: 1,
      workspaceId: 'missing',
    })) as { code?: string };
    expect(result.code).toBe('NOT_FOUND');
    expect(mgr.moveTabToWorkspace).not.toHaveBeenCalled();
  });

  it('should register tab.loadUrl handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.loadUrl', {
      tabId: 1,
      url: 'https://example.com',
    })) as { ok: true; tabId: number; url: string };
    expect(mgr.loadUrl).toHaveBeenCalledWith(1, 'https://example.com');
    expect(result.ok).toBe(true);
    expect(result.url).toBe('https://example.com');
  });

  it('should register tab.stop handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.stop', { tabId: 1 })) as {
      ok: true;
      tabId: number;
    };
    expect(mgr.stopLoading).toHaveBeenCalledWith(1);
    expect(result.ok).toBe(true);
  });

  it('should register tab.reload handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.reload', { tabId: 1, ignoreCache: false })) as {
      ok: true;
      tabId: number;
    };
    expect(mgr._createResult.webContents.reload).toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });

  it('should call reloadIgnoringCache when ignoreCache is true', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    await ipcMain.invoke('tab.reload', { tabId: 1, ignoreCache: true });
    expect(mgr._createResult.webContents.reloadIgnoringCache).toHaveBeenCalled();
  });

  it('should register tab.goBack handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    await ipcMain.invoke('tab.goBack', { tabId: 1 });
    // canGoBack is false in mock, so goBack should NOT be called
    expect(mgr._createResult.webContents.goBack).not.toHaveBeenCalled();
  });

  it('should register tab.goForward handler', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    await ipcMain.invoke('tab.goForward', { tabId: 1 });
    // canGoForward is false in mock, so goForward should NOT be called
    expect(mgr._createResult.webContents.goForward).not.toHaveBeenCalled();
  });

  it('should register tab.captureThumbnail handler returning dataUrl', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    // 注入 capturePage 相关 mock（运行时经 as unknown as Electron.WebContents 访问）
    const capturePage = vi.fn().mockResolvedValue({
      isEmpty: vi.fn().mockReturnValue(false),
      getSize: vi.fn().mockReturnValue({ width: 800, height: 500 }),
      resize: vi.fn().mockReturnValue({
        toDataURL: vi.fn().mockReturnValue('data:image/png;base64,humb'),
      }),
      toDataURL: vi.fn().mockReturnValue('data:image/png;base64,humb'),
    });
    (mgr._createResult.webContents as unknown as { capturePage: unknown }).capturePage =
      capturePage;

    const result = (await ipcMain.invoke('tab.captureThumbnail', { tabId: 1 })) as {
      tabId: number;
      dataUrl: string | null;
    };
    expect(capturePage).toHaveBeenCalledOnce();
    expect(result.tabId).toBe(1);
    // 800px 宽 → 缩到 480px（scale=0.6，非 1）
    expect(result.dataUrl).toMatch(/^data:image\/png/);
  });

  it('should register tab.captureThumbnail handler returning null on missing tab', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    mgr.getTab = vi.fn().mockReturnValue(undefined) as never;
    registerTabHandlers(ipcMain as never, mgr);

    const result = (await ipcMain.invoke('tab.captureThumbnail', { tabId: 999 })) as {
      tabId: number;
      dataUrl: string | null;
    };
    expect(result.dataUrl).toBeNull();
  });

  it('should register tab.captureThumbnail handler returning null on capture failure', async () => {
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    (mgr._createResult.webContents as unknown as { capturePage: unknown }).capturePage = vi
      .fn()
      .mockRejectedValue(new Error('capture failed'));

    const result = (await ipcMain.invoke('tab.captureThumbnail', { tabId: 1 })) as {
      tabId: number;
      dataUrl: string | null;
    };
    expect(result.dataUrl).toBeNull();
  });

  it('should redact token from tab.create INFO log while business flow keeps the raw URL', async () => {
    // §7.3（2026-11-06）：渲染层把 dsh 认证 URL 原样传入 tab.create——logger 的
    // sanitizeMeta 按 meta 键名脱敏，url 值里的 token 会穿透；断言日志已打码、
    // 且业务流（tabManager.create）收到原始 URL 不受影响。
    const ipcMain = createMockIpcMain();
    const mgr = createMockTabManager();
    registerTabHandlers(ipcMain as never, mgr);

    const TOKEN_URL = 'http://127.0.0.1:47001/?token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // mockRestore() 会清空 mock.calls（vitest 语义），须在 restore 前先取日志文本
    let logged = '';
    try {
      await ipcMain.invoke('tab.create', { windowId: 1, url: TOKEN_URL });
      logged = logSpy.mock.calls
        .flat()
        .map((arg) => String(arg))
        .join('\n');
    } finally {
      logSpy.mockRestore();
    }

    // 业务流：原始 token URL 交给 TabManager.create（首访签发 cookie 必需）
    expect(mgr.create).toHaveBeenCalledWith(
      expect.objectContaining({ windowId: 1, url: TOKEN_URL }),
    );

    // 日志面：所有 console 输出（logger JSON 行）不出现 43 位 token 明文
    expect(logged).not.toContain('AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd');
    // 且 tab.create 日志行确实记录了打码后的 URL（证明日志点已执行而非漏记）
    expect(logged).toContain('tab.create');
    expect(logged).toContain('token=***');
  });
});
