/**
 * TabManager 单元测试。
 *
 * 验证：
 * 1. Tab ID 单调递增分配
 * 2. Tab 集合的增删查
 * 3. 按窗口分组的 tab 管理
 * 4. setActive 激活逻辑（每窗口仅一个 active）
 * 5. 事件分发（created/updated/removed/activated）
 * 6. TabSnapshot 序列化（不含 webContents/view）
 *
 * 用 mock BrowserViewFactory 避免依赖真实 Electron。
 */
import { describe, it, expect, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import { INCOGNITO_WORKSPACE_ID } from '@urchin/ipc-contract';
import type {
  BrowserViewLike,
  BrowserViewFactory,
  NativeImageLike,
  WebContentsLike,
} from '../../src/main/tabs/types';

/** 创建 mock WebContents。 */
function createMockWebContents(): WebContentsLike & {
  _emitEvent: (event: string, ...args: unknown[]) => void;
  _loadURLCalls: string[];
  _windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
} {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const loadURLCalls: string[] = [];
  // 模拟真实 webContents 的当前地址：loadURL 成功后 getURL 返回该地址。
  // 解冻 / 释放恢复据此判断是 reload 已有页面还是首次加载（getURL 为空的 defer 标签）。
  let currentUrl = 'about:blank';
  let windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;
  return {
    loadURL: (url: string) => {
      loadURLCalls.push(url);
      currentUrl = url;
      return Promise.resolve();
    },
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    canGoBack: () => false,
    canGoForward: () => false,
    destroy: vi.fn(),
    forcefullyCrashRenderer: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    once: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    executeJavaScript: vi.fn().mockResolvedValue(null),
    getURL: () => currentUrl,
    setWindowOpenHandler: (
      handler: (details: { url: string; frameName: string; disposition: string }) => {
        action: string;
      },
    ) => {
      windowOpenHandler = handler as never;
    },
    get _windowOpenHandler() {
      return windowOpenHandler;
    },
    _emitEvent: (event: string, ...args: unknown[]) => {
      const arr = listeners.get(event) ?? [];
      arr.forEach((fn) => fn(...args));
    },
    _loadURLCalls: loadURLCalls,
  };
}

/** 创建 mock BrowserView。 */
function createMockBrowserView(): BrowserViewLike & {
  _webContents: ReturnType<typeof createMockWebContents>;
} {
  const webContents = createMockWebContents();
  return {
    webContents,
    setBounds: vi.fn(),
    _webContents: webContents,
  };
}

/** 创建 mock 工厂。 */
function createMockFactory(): BrowserViewFactory & {
  _views: ReturnType<typeof createMockBrowserView>[];
} {
  const views: ReturnType<typeof createMockBrowserView>[] = [];
  const factory: BrowserViewFactory = () => {
    const view = createMockBrowserView();
    views.push(view);
    return view;
  };
  return Object.assign(factory, { _views: views });
}

describe('TabManager', () => {
  it('should create tab and assign monotonic IDs', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1 });
    const t3 = mgr.create({ windowId: 1 });

    expect(t1.id).toBe(1);
    expect(t2.id).toBe(2);
    expect(t3.id).toBe(3);
  });

  it('should track tab count', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    expect(mgr.getCount()).toBe(0);

    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 1 });
    expect(mgr.getCount()).toBe(2);
  });

  it('should get tab by id', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });

    expect(mgr.getTab(t.id)?.id).toBe(1);
    expect(mgr.getTab(999)).toBeUndefined();
  });

  it('should query tabs by windowId', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 2 });

    expect(mgr.query({ windowId: 1 })).toHaveLength(2);
    expect(mgr.query({ windowId: 2 })).toHaveLength(1);
    expect(mgr.query({})).toHaveLength(3);
  });

  it('should order query results newest-first (LIFO, new tab on top)', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 1 });

    const ids = mgr.query({ windowId: 1 }).map((t) => t.id);
    expect(ids).toEqual([3, 2, 1]);
  });

  it('reorders without changing activation and keeps new tabs on top', () => {
    const mgr = new TabManager(createMockFactory());
    const a = mgr.create({ windowId: 1, active: true });
    const b = mgr.create({ windowId: 1 });
    const c = mgr.create({ windowId: 1 });
    const other = mgr.create({ windowId: 2 });
    mgr.reorder(a.id, c.id);
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([a.id, c.id, b.id]);
    expect(mgr.getTab(a.id)?.active).toBe(true);
    mgr.reorder(a.id, other.id);
    mgr.reorder(a.id, 9999);
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([a.id, c.id, b.id]);
    const newest = mgr.create({ windowId: 1 });
    expect(mgr.query({ windowId: 1 })[0]?.id).toBe(newest.id);
  });

  it('reorder after 语义：插到参照标签之后（末尾追加唯一表达方式）', () => {
    const mgr = new TabManager(createMockFactory());
    const a = mgr.create({ windowId: 1, active: true });
    const b = mgr.create({ windowId: 1 });
    const c = mgr.create({ windowId: 1 });
    // 渲染顺序 [c, b, a]（新建置顶 LIFO）
    // c（首张）after a（末张）= 追加到末尾——拖到末卡下方空白的落点语义
    mgr.reorder(c.id, a.id, 'after');
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([b.id, a.id, c.id]);
    // c after b（中间参照）= 紧随其后
    mgr.reorder(c.id, b.id, 'after');
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([b.id, c.id, a.id]);
  });

  it('reorder before 语义可显式指定，缺省 position 等价 before', () => {
    const mgr = new TabManager(createMockFactory());
    const a = mgr.create({ windowId: 1, active: true });
    const b = mgr.create({ windowId: 1 });
    const c = mgr.create({ windowId: 1 });
    // 渲染顺序 [c, b, a]：c before a = 插到 a 之前 → [b, c, a]
    mgr.reorder(c.id, a.id, 'before');
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([b.id, c.id, a.id]);
    // 缺省 position（旧调用方不传）= before。注意与旧实现的非对称位移不同：
    // 旧实现从上往下拖时落在参照之后，几何语义修正后统一为参照之前
    // （渲染层拖拽始终显式传方位，缺省仅兼容直接调用方）
    const mgr2 = new TabManager(createMockFactory());
    const a2 = mgr2.create({ windowId: 1, active: true });
    const b2 = mgr2.create({ windowId: 1 });
    const c2 = mgr2.create({ windowId: 1 });
    mgr2.reorder(c2.id, a2.id);
    expect(mgr2.query({ windowId: 1 }).map((t) => t.id)).toEqual([b2.id, c2.id, a2.id]);
  });

  it('should assign indexInWindow correctly', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1 });
    const t3 = mgr.create({ windowId: 2 });

    expect(t1.indexInWindow).toBe(0);
    expect(t2.indexInWindow).toBe(1);
    expect(t3.indexInWindow).toBe(0);
  });

  it('should remove tab and clean up', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    expect(mgr.getCount()).toBe(1);

    mgr.remove(t.id);
    expect(mgr.getCount()).toBe(0);
    expect(mgr.getTab(t.id)).toBeUndefined();
    expect(mgr.query({ windowId: 1 })).toHaveLength(0);
  });

  it('should destroy webContents on remove', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    mgr.remove(t.id);

    expect(factory._views[0]!._webContents.destroy).toHaveBeenCalled();
  });

  it('should set first tab as active by default', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    expect(t.active).toBe(true);

    const snapshot = mgr.getSnapshot(t.id);
    expect(snapshot?.active).toBe(true);
  });

  it('should set active tab and deactivate others in same window', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1, active: false });

    expect(t1.active).toBe(true);
    expect(t2.active).toBe(false);

    mgr.setActive(t2.id);

    expect(mgr.getTab(t1.id)?.active).toBe(false);
    expect(mgr.getTab(t2.id)?.active).toBe(true);
  });

  it('should not affect other window tabs when setting active', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 2 });

    mgr.setActive(t2.id);

    expect(mgr.getTab(t1.id)?.active).toBe(true);
    expect(mgr.getTab(t2.id)?.active).toBe(true);
  });

  it('should emit created event', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const listener = vi.fn();
    mgr.on('created', listener);

    const t = mgr.create({ windowId: 1 });
    expect(listener).toHaveBeenCalledWith(mgr.getSnapshot(t.id));
  });

  it('should emit removed event', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const listener = vi.fn();
    mgr.on('removed', listener);

    const t = mgr.create({ windowId: 1 });
    mgr.remove(t.id);

    // removed 事件传递 snapshot（移除前的快照）
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ id: t.id }));
  });

  it('should emit activated event', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const listener = vi.fn();
    mgr.on('activated', listener);

    mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1, active: false });

    mgr.setActive(t2.id);

    expect(listener).toHaveBeenCalledWith(mgr.getSnapshot(t2.id));
  });

  // 功能页跨工作区“穿越”（2026-12-05）：只改逻辑归属，保留 webContents 与运行状态
  it('moves a tab to another workspace without recreating its view', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, workspaceId: 'workspace-a', url: 'urchin://settings' });
    const updated = vi.fn();
    mgr.on('updated', updated);

    expect(mgr.moveTabToWorkspace(tab.id, 'workspace-b')).toBe(true);

    expect(mgr.getSnapshot(tab.id)?.workspaceId).toBe('workspace-b');
    // 不重建视图、不重载：页面运行状态（登录态/内存）原样保留
    expect(mgr.getTab(tab.id)?.webContents).toBe(tab.webContents);
    expect(mgr.getTab(tab.id)?.view).toBe(tab.view);
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'workspace-b' }));
  });

  it('moveTabToWorkspace 同工作区幂等，缺失标签返回 false', () => {
    const mgr = new TabManager(createMockFactory());
    const tab = mgr.create({ windowId: 1, workspaceId: 'workspace-a' });

    expect(mgr.moveTabToWorkspace(tab.id, 'workspace-a')).toBe(true);
    expect(mgr.moveTabToWorkspace(9999, 'workspace-b')).toBe(false);
  });

  it('moveTabToWorkspace 拒绝无痕与非无痕之间的跨区移动', () => {
    const mgr = new TabManager(createMockFactory());
    const normal = mgr.create({ windowId: 1, workspaceId: 'default' });
    const incognito = mgr.create({ windowId: 1, workspaceId: INCOGNITO_WORKSPACE_ID });

    expect(mgr.moveTabToWorkspace(normal.id, INCOGNITO_WORKSPACE_ID)).toBe(false);
    expect(mgr.moveTabToWorkspace(incognito.id, 'default')).toBe(false);
    expect(mgr.getSnapshot(normal.id)?.workspaceId).toBe('default');
    expect(mgr.getSnapshot(incognito.id)?.workspaceId).toBe(INCOGNITO_WORKSPACE_ID);
  });

  it('should load URL on create when url provided', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    mgr.create({ windowId: 1, url: 'https://example.com' });

    expect(factory._views[0]!._webContents._loadURLCalls).toContain('https://example.com');
  });

  it('should snapshot exclude webContents and view', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    const snapshot = mgr.getSnapshot(t.id);

    expect(snapshot).toBeDefined();
    expect(snapshot).not.toHaveProperty('webContents');
    expect(snapshot).not.toHaveProperty('view');
    expect(snapshot).toHaveProperty('id');
    expect(snapshot).toHaveProperty('windowId');
    expect(snapshot).toHaveProperty('url');
  });

  it('should throw when removing non-existent tab', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    expect(() => mgr.remove(999)).toThrow(/not found/i);
  });

  it('should throw when setting active for non-existent tab', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    expect(() => mgr.setActive(999)).toThrow(/not found/i);
  });

  it('should auto-activate another tab when active tab removed', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1, active: false });

    mgr.remove(t1.id);

    // t1 被移除后，t2 应自动激活
    expect(mgr.getTab(t2.id)?.active).toBe(true);
  });

  // 2026-11-10 用户指令：关闭激活标签后应激活侧边栏相邻的下一个标签，
  // 而不是跳到列表最底部（最旧）的标签。侧边栏按 id 倒序展示（新建置顶）。
  it('should activate the adjacent tab below in sidebar order instead of the oldest', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    // 侧边栏展示顺序（id 倒序）：t3（顶）→ t2 → t1（底）
    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1, active: false });
    const t3 = mgr.create({ windowId: 1, active: false });

    mgr.setActive(t3.id);
    mgr.remove(t3.id);

    // 关闭 t3 后应激活正下方的 t2（相邻），而不是最底部的 t1（旧行为）
    expect(mgr.getTab(t2.id)?.active).toBe(true);
    expect(mgr.getTab(t1.id)?.active).toBe(false);
  });

  it('should fall back to the adjacent tab above when closed tab is bottom-most', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1 });
    const t2 = mgr.create({ windowId: 1, active: false });
    const t3 = mgr.create({ windowId: 1, active: false });

    // t1 是列表最底部（id 最小），下方无相邻项 → 激活正上方的 t2
    mgr.remove(t1.id);

    expect(mgr.getTab(t2.id)?.active).toBe(true);
    expect(mgr.getTab(t3.id)?.active).toBe(false);
  });

  it('should prefer same-workspace adjacent tab over cross-workspace oldest', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    // other 工作区：t1（Set 头部，旧行为会激活它）；work 工作区：t2、t3
    const t1 = mgr.create({ windowId: 1, workspaceId: 'other' });
    const t2 = mgr.create({ windowId: 1, workspaceId: 'work', active: false });
    const t3 = mgr.create({ windowId: 1, workspaceId: 'work', active: false });

    mgr.setActive(t3.id);
    mgr.remove(t3.id);

    // 侧边栏只展示当前工作区标签：相邻的是同工作区的 t2，而非跨工作区的 t1
    expect(mgr.getTab(t2.id)?.active).toBe(true);
    expect(mgr.getTab(t1.id)?.active).toBe(false);
  });

  it('should wrap upward within the same workspace when closed tab is bottom-most there', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    // work 工作区：t1（底部）、t3（顶部）；other 工作区：t2（Set 头部）
    const t1 = mgr.create({ windowId: 1, workspaceId: 'work' });
    const t2 = mgr.create({ windowId: 1, workspaceId: 'other', active: false });
    const t3 = mgr.create({ windowId: 1, workspaceId: 'work', active: false });

    mgr.setActive(t1.id);
    mgr.remove(t1.id);

    // 同工作区下方无相邻项 → 取正上方的 t3，而不是跨工作区的 t2（旧行为）
    expect(mgr.getTab(t3.id)?.active).toBe(true);
    expect(mgr.getTab(t2.id)?.active).toBe(false);
  });

  it('should fall back to window-level adjacency when the workspace becomes empty', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t1 = mgr.create({ windowId: 1, workspaceId: 'work' });
    const t2 = mgr.create({ windowId: 1, workspaceId: 'other', active: false });

    mgr.remove(t1.id);

    // work 工作区已空：按同规则回退窗口全量（沿用旧行为，跨工作区接管）
    expect(mgr.getTab(t2.id)?.active).toBe(true);
  });

  it('should support off listener removal', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const listener = vi.fn();

    mgr.on('created', listener);
    mgr.off('created', listener);

    mgr.create({ windowId: 1 });
    expect(listener).not.toHaveBeenCalled();
  });

  // ===== M3 Navigation Stack 测试 =====

  it('should load URL via loadUrl method', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    mgr.loadUrl(t.id, 'https://example.com');

    expect(factory._views[0]!._webContents._loadURLCalls).toContain('https://example.com');
    expect(mgr.getTab(t.id)?.url).toBe('https://example.com');
    expect(mgr.getTab(t.id)?.loading).toBe(true);
  });

  it('should emit updated event on loadUrl', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const listener = vi.fn();
    mgr.on('updated', listener);

    const t = mgr.create({ windowId: 1 });
    listener.mockClear();

    mgr.loadUrl(t.id, 'https://example.com');

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ id: t.id, url: 'https://example.com', loading: true }),
    );
  });

  it('should throw when loadUrl on non-existent tab', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    expect(() => mgr.loadUrl(999, 'https://example.com')).toThrow(/not found/i);
  });

  it('should stop loading via stopLoading method', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const t = mgr.create({ windowId: 1 });
    // 模拟加载中
    mgr.loadUrl(t.id, 'https://example.com');
    expect(mgr.getTab(t.id)?.loading).toBe(true);

    // 停止加载
    mgr.stopLoading(t.id);
    expect(mgr.getTab(t.id)?.loading).toBe(false);
    expect(factory._views[0]!._webContents.stop).toHaveBeenCalled();
  });

  it('should throw when stopLoading on non-existent tab', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    expect(() => mgr.stopLoading(999)).toThrow(/not found/i);
  });
});

/**
 * 固定/冷冻标签（2026-11-29 用户指令）。
 *
 * 状态语义：固定 = 不可拖拽 + 不可关闭；冷冻 = 额外不可激活。
 * 关闭拦截在 tab.close IPC handler（tab-ipc-handlers.test.ts 覆盖），
 * 本块验证状态本体、互斥性与 TabManager 内的激活/排序/接任守卫。
 */
describe('TabManager 固定/冷冻标签（2026-11-29）', () => {
  it('setPinned 设置固定态并进入快照，解除后恢复', () => {
    const mgr = new TabManager(createMockFactory());
    const t = mgr.create({ windowId: 1, active: false });

    mgr.setPinned(t.id, true);
    expect(t.pinned).toBe(true);
    expect(mgr.getSnapshot(t.id)?.pinned).toBe(true);
    expect(mgr.getSnapshot(t.id)?.frozen).toBe(false);

    mgr.setPinned(t.id, false);
    expect(t.pinned).toBe(false);
    expect(mgr.getSnapshot(t.id)?.pinned).toBe(false);
  });

  it('setFrozen 与 setPinned 互斥：后设者生效（冷冻清除固定）', () => {
    const mgr = new TabManager(createMockFactory());
    // 网页标签：内部页（urchin://*）为维护豁免标签，不可冻结（2026-12-05）
    const t = mgr.create({ windowId: 1, url: 'https://pin.example/', active: false });

    mgr.setPinned(t.id, true);
    mgr.setFrozen(t.id, true);
    expect(t.frozen).toBe(true);
    expect(t.pinned).toBe(false);

    // 反向：固定清除冷冻并恢复运行
    mgr.setPinned(t.id, true);
    expect(t.pinned).toBe(true);
    expect(t.frozen).toBe(false);
  });

  it('冷冻结束渲染进程但保留侧栏快照，且不纳入资源采样', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://sleep.example/', active: false });
    const wc = factory._views[0]!._webContents;

    mgr.setFrozen(tab.id, true);

    expect(wc.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
    expect(wc.destroy).not.toHaveBeenCalled();
    expect(mgr.getSnapshot(tab.id)).toMatchObject({
      url: 'https://sleep.example/',
      active: false,
      frozen: true,
      loading: false,
      crashed: false,
    });
    expect(mgr.getResourceTargets()).toEqual([]);
  });

  it('解冻重新加载并直接激活原标签', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://wake.example/', active: false });
    const wc = factory._views[0]!._webContents;
    mgr.setFrozen(tab.id, true);

    mgr.setFrozen(tab.id, false);

    expect(wc.reload).toHaveBeenCalledTimes(1);
    expect(mgr.getSnapshot(tab.id)).toMatchObject({
      active: true,
      frozen: false,
      loading: true,
      crashed: false,
    });
  });

  it('冷冻当前活动标签时激活相邻普通标签', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const active = mgr.create({ windowId: 1, url: 'https://active.example/', active: true });
    const next = mgr.create({ windowId: 1, url: 'https://next.example/', active: false });

    mgr.setFrozen(active.id, true);

    expect(mgr.getSnapshot(active.id)).toMatchObject({ active: false, frozen: true });
    expect(mgr.getSnapshot(next.id)?.active).toBe(true);
    expect(mgr.getActiveTabInPane(1, 'left')?.id).toBe(next.id);
  });

  it('冷冻唯一活动标签时创建主页接任，避免窗口没有活动页', () => {
    const mgr = new TabManager(createMockFactory());
    const tab = mgr.create({ windowId: 1, url: 'https://only.example/', active: true });

    mgr.setFrozen(tab.id, true);

    const tabs = mgr.query({ windowId: 1 });
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toMatchObject({ url: 'urchin://newtab', active: true, frozen: false });
    expect(mgr.getSnapshot(tab.id)).toMatchObject({ active: false, frozen: true });
  });

  it('冷冻主动结束的渲染进程不再触发崩溃态', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://crash.example/', active: false });
    const wc = factory._views[0]!._webContents;
    const crashed = vi.fn();
    mgr.on('crashed', crashed);
    mgr.setFrozen(tab.id, true);

    wc._emitEvent('render-process-gone');

    expect(crashed).not.toHaveBeenCalled();
    expect(mgr.getSnapshot(tab.id)?.crashed).toBe(false);
  });

  it('setActive 对冷冻标签静默无效（状态不变、不发 activated 事件）', () => {
    const mgr = new TabManager(createMockFactory());
    const t1 = mgr.create({ windowId: 1, url: 'https://one.example/', active: true });
    const t2 = mgr.create({ windowId: 1, url: 'https://two.example/', active: false });
    mgr.setFrozen(t2.id, true);

    const listener = vi.fn();
    mgr.on('activated', listener);
    mgr.setActive(t2.id);

    expect(t2.active).toBe(false);
    expect(t1.active).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it('reorder 拒绝拖动固定/冷冻标签（其它标签排序不受影响）', () => {
    const mgr = new TabManager(createMockFactory());
    const a = mgr.create({ windowId: 1, url: 'https://a.example/', active: true });
    const b = mgr.create({ windowId: 1, url: 'https://b.example/' });
    const c = mgr.create({ windowId: 1, url: 'https://c.example/' });

    // 固定标签 b 作为被拖标签：位置不变
    mgr.setPinned(b.id, true);
    mgr.reorder(b.id, a.id);
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([c.id, b.id, a.id]);

    // 冷冻标签同样不可拖动
    mgr.setFrozen(c.id, true);
    mgr.reorder(c.id, a.id);
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([c.id, b.id, a.id]);

    // 固定标签仅作参照（目标）时其它标签仍可插入其前后
    mgr.reorder(a.id, b.id);
    expect(mgr.query({ windowId: 1 }).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
  });

  it('moveTabToPane 拒绝固定/冷冻标签', () => {
    const mgr = new TabManager(createMockFactory());
    const left = mgr.create({ windowId: 1, url: 'https://left.example/', active: true });
    // 右栏活动标签：保证守卫外（未固定/未冷冻）时 moveTabToPane 本可成功
    mgr.create({ windowId: 1, paneId: 'right', active: true });

    mgr.setFrozen(left.id, true);
    expect(mgr.moveTabToPane(left.id, 'right')).toBe(false);
    expect(left.paneId).toBe('left');

    mgr.setFrozen(left.id, false);
    mgr.setPinned(left.id, true);
    expect(mgr.moveTabToPane(left.id, 'right')).toBe(false);
    expect(left.paneId).toBe('left');
  });

  it('关闭激活标签时接任挑选跳过冷冻标签', () => {
    const mgr = new TabManager(createMockFactory());
    const t1 = mgr.create({ windowId: 1, url: 'https://live.example/', active: true });
    const t2 = mgr.create({ windowId: 1, url: 'https://cold.example/', active: false });
    mgr.setFrozen(t2.id, true);

    mgr.remove(t1.id);

    // 视觉正下方（t2）已冷冻：不得被顶成活动页
    expect(t2.active).toBe(false);
    expect(mgr.getActiveTabInPane(1, 'left')).toBeUndefined();
  });

  it('setPinned/setFrozen 对不存在的标签静默返回', () => {
    const mgr = new TabManager(createMockFactory());
    expect(() => mgr.setPinned(999, true)).not.toThrow();
    expect(() => mgr.setFrozen(999, true)).not.toThrow();
  });

  it('快照 + 批量解冻懒加载（2026-12-05）：冻结抓图、解冻不加载、点击才 reload、完成清快照', async () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://snap.example/', active: false });
    const wc = factory._views[0]!._webContents;
    const image: NativeImageLike = {
      isEmpty: () => false,
      getSize: () => ({ width: 1920, height: 1080 }),
      resize: () => image,
      toDataURL: () => 'data:image/png;base64,MOCK',
    };
    wc.capturePage = vi.fn(() => Promise.resolve(image));

    await mgr.captureFrozenSnapshot(tab.id);
    expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBe('data:image/png;base64,MOCK');

    mgr.setFrozen(tab.id, true);
    expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBe('data:image/png;base64,MOCK');

    // 一键解冻：不激活、不加载、无运行；released 标记复用「点击即加载」
    const result = mgr.unfreezeAllTabs(1);
    expect(result.affected).toBe(1);
    expect(wc.reload).not.toHaveBeenCalled();
    expect(tab.frozen).toBe(false);
    expect(tab.released).toBe(true);
    expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBe('data:image/png;base64,MOCK');

    // 用户点击标签：此时才开始加载，快照仍保留供渲染层占位
    mgr.setActive(tab.id);
    expect(wc.reload).toHaveBeenCalledTimes(1);
    expect(tab.released).toBe(false);
    expect(tab.loading).toBe(true);
    expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBe('data:image/png;base64,MOCK');

    // 加载完成：快照清空，渲染层撤下占位、恢复网页视图
    wc._emitEvent('did-finish-load');
    expect(tab.loading).toBe(false);
    expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBeUndefined();
  });

  it('冷冻快照：capturePage 不返回时超时降级，不阻塞冻结（2026-12-07）', async () => {
    vi.useFakeTimers();
    try {
      const factory = createMockFactory();
      const mgr = new TabManager(factory);
      const tab = mgr.create({ windowId: 1, url: 'https://hang.example/', active: false });
      const wc = factory._views[0]!._webContents;
      // 后台/隐藏视图在 Electron 43 下可能永不返回（实测导致 tab.maintenance 超时）
      wc.capturePage = vi.fn(() => new Promise<never>(() => undefined));

      const pending = mgr.captureSnapshotsForFreeze(1);
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(pending).resolves.toBeUndefined();
      expect(mgr.getSnapshot(tab.id)?.frozenSnapshot).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('工作区解冻同样不加载（2026-12-05）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({
      windowId: 1,
      url: 'https://ws.example/',
      workspaceId: 'w1',
      active: false,
    });
    const wc = factory._views[0]!._webContents;
    mgr.setFrozen(tab.id, true);

    const result = mgr.unfreezeWorkspaceTabs(1, 'w1');

    expect(result.affected).toBe(1);
    expect(wc.reload).not.toHaveBeenCalled();
    expect(tab.frozen).toBe(false);
    expect(tab.released).toBe(true);
  });

  it('维护豁免标签（2026-12-05）：内部页 / genoffice / 功能服务标签不可冻结，快照带豁免标记', () => {
    const mgr = new TabManager(createMockFactory());
    // genoffice 视图（viewKind 覆盖）：工厂 mock 不支持 viewKind，用 matcher 场景 + 内部页覆盖
    const internal = mgr.create({ windowId: 1, url: 'urchin://settings', active: false });
    const web = mgr.create({ windowId: 1, url: 'https://web.example/', active: false });
    // 功能服务标签：matcher 按 origin 命中（pi / dsh 同型）
    mgr.setFunctionServiceMatcher((url) => {
      try {
        return new URL(url).origin === 'http://127.0.0.1:8787';
      } catch {
        return false;
      }
    });
    const service = mgr.create({
      windowId: 1,
      url: 'http://127.0.0.1:8787/chat',
      active: false,
    });

    // 单标签路径：冻结被静默拒绝（渲染进程不受影响）
    mgr.setFrozen(internal.id, true);
    mgr.setFrozen(service.id, true);
    expect(internal.frozen).toBe(false);
    expect(service.frozen).toBe(false);

    // 批量路径（一键冷冻 / 释放）：豁免标签跳过
    const frozenAll = mgr.freezeAllTabs(1);
    const releasedAll = mgr.releaseIdleTabs(1, 0);
    expect(frozenAll.affected).toBe(1); // 仅 web
    expect(web.frozen).toBe(true);
    expect(internal.frozen).toBe(false);
    expect(service.frozen).toBe(false);
    expect(releasedAll.affected).toBe(0); // web 已冷冻，无可释放

    // 快照带豁免标记（渲染层据此隐藏「冷冻标签」入口）
    expect(mgr.getSnapshot(internal.id)?.maintenanceExempt).toBe(true);
    expect(mgr.getSnapshot(service.id)?.maintenanceExempt).toBe(true);
    expect(mgr.getSnapshot(web.id)?.maintenanceExempt).toBe(false);
  });

  it('工作区级冷冻跳过维护豁免标签（2026-12-05）：内部页 / 功能服务标签不出现雪花', () => {
    const mgr = new TabManager(createMockFactory());
    mgr.setFunctionServiceMatcher((url) => {
      try {
        return new URL(url).origin === 'http://127.0.0.1:8787';
      } catch {
        return false;
      }
    });
    const web = mgr.create({
      windowId: 1,
      url: 'https://page.example/',
      workspaceId: 'w1',
      active: true,
    });
    const settings = mgr.create({
      windowId: 1,
      url: 'urchin://settings',
      workspaceId: 'w1',
      active: false,
    });
    const service = mgr.create({
      windowId: 1,
      url: 'http://127.0.0.1:8787/chat',
      workspaceId: 'w1',
      active: false,
    });

    const result = mgr.freezeWorkspaceTabs(1, 'w1');

    expect(result.affected).toBe(1);
    expect(web.frozen).toBe(true);
    expect(settings.frozen).toBe(false);
    expect(service.frozen).toBe(false);
  });
});

/**
 * webContents 生命周期事件绑定（bindWebContentsEvents）与退出清理测试。
 *
 * 通过 mock webContents 的 _emitEvent 触发真实事件，验证 Tab 状态同步与事件分发。
 */
describe('TabManager webContents events', () => {
  function setup() {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const updated = vi.fn();
    const crashed = vi.fn();
    mgr.on('updated', updated);
    mgr.on('crashed', crashed);
    const tab = mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents;
    return { factory, mgr, updated, crashed, tab, wc };
  }

  it('should update loading state on did-start-loading', () => {
    const { wc, updated } = setup();
    updated.mockClear();
    wc._emitEvent('did-start-loading');
    expect(updated).toHaveBeenCalled();
  });

  it('should clear loading and update nav state on did-finish-load', () => {
    const { wc, updated } = setup();
    wc._emitEvent('did-start-loading');
    wc._emitEvent('did-finish-load');
    expect(updated).toHaveBeenCalled();
  });

  it('should ignore ERR_ABORTED in did-fail-load', () => {
    const { wc, updated } = setup();
    updated.mockClear();
    // Electron 签名：(event, errorCode, errorDescription, validatedURL, ...)
    wc._emitEvent('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://a.com');
    // 中断不算失败：不额外 emit updated
    expect(updated).not.toHaveBeenCalled();
  });

  it('should clear loading and emit updated on real did-fail-load', () => {
    const { wc, updated } = setup();
    updated.mockClear();
    wc._emitEvent('did-start-loading');
    wc._emitEvent('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://bad.example');
    expect(updated).toHaveBeenCalled();
  });

  it('should clear loading on did-stop-loading fallback', () => {
    const { wc, updated } = setup();
    wc._emitEvent('did-start-loading');
    wc._emitEvent('did-stop-loading');
    expect(updated).toHaveBeenCalled();
  });

  it('should update url and nav state on did-navigate', () => {
    const { wc, updated, mgr, tab } = setup();
    wc._emitEvent('did-navigate', undefined, 'https://new.example/path');
    expect(mgr.getTab(tab.id)?.url).toBe('https://new.example/path');
    expect(updated).toHaveBeenCalled();
  });

  it('should update title on page-title-updated', () => {
    const { wc, mgr, tab } = setup();
    wc._emitEvent('page-title-updated', undefined, '新标题');
    expect(mgr.getTab(tab.id)?.title).toBe('新标题');
  });

  it('retains the requested bookmark URL across redirects and replaces it for a new navigation', () => {
    const { wc, mgr, tab } = setup();
    mgr.loadUrl(tab.id, 'https://saved.test/entry');
    wc._emitEvent('did-start-navigation', {}, 'https://saved.test/entry', false, true);
    wc._emitEvent('did-redirect-navigation', {}, 'https://final.test/page', false, true);
    wc._emitEvent('did-navigate', {}, 'https://final.test/page');
    expect(mgr.getTab(tab.id)?.navigationSourceUrl).toBe('https://saved.test/entry');
    wc._emitEvent('did-start-navigation', {}, 'https://frame.test/', false, false);
    expect(mgr.getTab(tab.id)?.navigationSourceUrl).toBe('https://saved.test/entry');
    wc._emitEvent('did-start-navigation', {}, 'https://script-redirect.test/', false, true);
    expect(mgr.getTab(tab.id)?.navigationSourceUrl).toBe('https://saved.test/entry');
    wc._emitEvent('before-mouse-event', {}, { type: 'mouseMove' });
    expect(mgr.getTab(tab.id)?.navigationSourceUrl).toBe('https://saved.test/entry');
    wc._emitEvent('before-mouse-event', {}, { type: 'mouseDown' });
    wc._emitEvent('did-start-navigation', {}, 'https://other.test/', false, true);
    expect(mgr.getTab(tab.id)?.navigationSourceUrl).toBe('https://other.test/');
    expect(mgr.query({ windowId: 1 })[0]).not.toHaveProperty('navigationSourceUrl');
  });

  it('should update favicon on page-favicon-updated', () => {
    const { wc, mgr, tab } = setup();
    wc._emitEvent('page-favicon-updated', undefined, ['https://a.com/fav.ico']);
    expect(mgr.getTab(tab.id)?.favicon).toBe('https://a.com/fav.ico');
  });

  it('should resolve favicon through injected resolver with all candidates', async () => {
    const { wc, mgr, tab } = setup();
    const resolver = vi.fn().mockResolvedValue('urchin://favicon/abc123');
    mgr.setFaviconResolver(resolver);

    wc._emitEvent('page-favicon-updated', undefined, [
      'https://a.com/fav.ico',
      'https://a.com/fav.png',
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(resolver).toHaveBeenCalledWith({
      pageUrl: tab.url,
      candidates: ['https://a.com/fav.ico', 'https://a.com/fav.png'],
      workspaceId: tab.workspaceId,
    });
    expect(mgr.getTab(tab.id)?.favicon).toBe('urchin://favicon/abc123');
  });

  it('collects declared icons when the page finishes loading', async () => {
    const { wc, mgr, tab } = setup();
    mgr.loadUrl(tab.id, 'https://example.com/page');
    vi.mocked(wc.executeJavaScript).mockResolvedValue(['https://example.com/touch.png']);
    const resolver = vi.fn().mockResolvedValue('urchin://favicon/cached');
    mgr.setFaviconResolver(resolver);
    wc._emitEvent('did-finish-load');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolver).toHaveBeenCalledWith({
      pageUrl: 'https://example.com/page',
      candidates: ['https://example.com/touch.png'],
      workspaceId: tab.workspaceId,
    });
    expect(mgr.getTab(tab.id)?.favicon).toBe('urchin://favicon/cached');
  });

  it('preserves a collected icon when a later resolution fails', async () => {
    const { wc, mgr, tab } = setup();
    const resolver = vi
      .fn()
      .mockResolvedValueOnce('urchin://favicon/cached')
      .mockResolvedValueOnce(undefined);
    mgr.setFaviconResolver(resolver);
    wc._emitEvent('page-favicon-updated', undefined, ['/good.png']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    wc._emitEvent('page-favicon-updated', undefined, ['/bad.png']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mgr.getTab(tab.id)?.favicon).toBe('urchin://favicon/cached');
  });

  it('should clear favicon on main-frame navigation start', () => {
    const { wc, mgr, tab } = setup();
    wc._emitEvent('page-favicon-updated', undefined, ['https://a.com/fav.ico']);

    wc._emitEvent('did-start-navigation', {}, 'https://b.com', false, true);

    expect(mgr.getTab(tab.id)?.favicon).toBeUndefined();
  });

  it('should keep favicon on in-place navigation', () => {
    const { wc, mgr, tab } = setup();
    wc._emitEvent('page-favicon-updated', undefined, ['https://a.com/fav.ico']);

    wc._emitEvent('did-start-navigation', {}, 'https://a.com#section', true, true);

    expect(mgr.getTab(tab.id)?.favicon).toBe('https://a.com/fav.ico');
  });

  it('should mark crashed and emit crashed event on render-process-gone', () => {
    const { wc, crashed, mgr, tab } = setup();
    wc._emitEvent('render-process-gone');
    expect(mgr.getTab(tab.id)?.crashed).toBe(true);
    expect(crashed).toHaveBeenCalled();
  });

  it('should clear crashed state when a replacement renderer starts loading', () => {
    const { wc, updated, mgr, tab } = setup();
    wc._emitEvent('render-process-gone');
    updated.mockClear();

    wc._emitEvent('did-start-loading');

    expect(mgr.getTab(tab.id)).toMatchObject({ crashed: false, loading: true });
    expect(updated).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: tab.id, crashed: false, loading: true }),
    );
  });

  it('should deny window.open and load in current tab when linkBehavior is current', () => {
    const { wc, mgr, tab } = setup();
    mgr.setLinkBehaviorResolver(() => 'current');
    const handler = wc._windowOpenHandler!;
    expect(handler).toBeDefined();

    // 空白 URL 直接 deny 且不触发 loadURL
    const denied = handler({ url: 'about:blank' });
    expect(denied.action).toBe('deny');
    expect(wc._loadURLCalls).not.toContain('about:blank');

    // 有效 URL：当前标签页打开（url 更新 + loading + loadURL 调用）
    const denied2 = handler({ url: 'https://target.example' });
    expect(denied2.action).toBe('deny');
    expect(mgr.getTab(tab.id)?.url).toBe('https://target.example');
    expect(mgr.getTab(tab.id)?.loading).toBe(true);
    expect(wc._loadURLCalls).toContain('https://target.example');
  });

  it('should open in new tab when linkBehavior is new-tab', () => {
    const { wc, mgr, tab } = setup();
    mgr.setLinkBehaviorResolver(() => 'new-tab');
    const countBefore = mgr.getCount();

    const denied = wc._windowOpenHandler!({ url: 'https://target.example' });
    expect(denied.action).toBe('deny');
    expect(mgr.getCount()).toBe(countBefore + 1);
    // 原 tab 不变，新 tab 加载目标 URL
    expect(mgr.getTab(tab.id)?.url).not.toBe('https://target.example');
  });

  it('should destroy all tabs for a closed window without touching other windows', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const first = mgr.create({ windowId: 1, active: true });
    const second = mgr.create({ windowId: 1 });
    const other = mgr.create({ windowId: 2, active: true });
    const firstContents = factory._views[0]!._webContents;
    const secondContents = factory._views[1]!._webContents;
    const otherContents = factory._views[2]!._webContents;
    const removed = vi.fn();
    const activated = vi.fn();
    mgr.on('removed', removed);
    mgr.on('activated', activated);

    mgr.removeWindowTabs(1);

    expect(firstContents.destroy).toHaveBeenCalledOnce();
    expect(secondContents.destroy).toHaveBeenCalledOnce();
    expect(otherContents.destroy).not.toHaveBeenCalled();
    expect(mgr.getTab(first.id)).toBeUndefined();
    expect(mgr.getTab(second.id)).toBeUndefined();
    expect(mgr.getTab(other.id)).toBeDefined();
    expect(mgr.query({ windowId: 1 })).toEqual([]);
    expect(removed).toHaveBeenCalledTimes(2);
    expect(activated).not.toHaveBeenCalled();
  });

  it('should dispose all tabs and clear collections', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    mgr.create({ windowId: 1 });
    mgr.create({ windowId: 1 });
    const wc0 = factory._views[0]!._webContents;
    const wc1 = factory._views[1]!._webContents;

    mgr.disposeAll();

    expect(wc0.destroy).toHaveBeenCalled();
    expect(wc1.destroy).toHaveBeenCalled();
    expect(mgr.getCount()).toBe(0);
  });
});

describe('TabManager 恢复标签自动播放守卫', () => {
  it('只对显式恢复标签安装守卫，普通标签保持原播放策略', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const normal = mgr.create({ windowId: 1, url: 'https://normal.example/', active: true });
    const wc = factory._views[0]!._webContents;

    mgr.setActive(normal.id);
    wc._emitEvent('dom-ready');
    wc._emitEvent('did-finish-load');

    expect(normal.autoplayGuardPending).toBe(false);
    expect(wc.executeJavaScript).not.toHaveBeenCalled();
  });

  it('恢复标签在激活、DOM 就绪和加载完成时幂等安装守卫，且不授予用户手势', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const restored = mgr.create({
      windowId: 1,
      url: 'https://restored.example/',
      active: false,
      blockAutoplayUntilUserGesture: true,
    });
    const wc = factory._views[0]!._webContents;

    mgr.setActive(restored.id);
    wc._emitEvent('dom-ready');
    wc._emitEvent('did-finish-load');

    expect(restored.autoplayGuardPending).toBe(true);
    expect(vi.mocked(wc.executeJavaScript).mock.calls).toEqual([
      [expect.stringContaining('__urchinRestoreAutoplayGuard')],
      [expect.stringContaining('__urchinRestoreAutoplayGuard')],
      [expect.stringContaining('__urchinRestoreAutoplayGuard')],
    ]);
  });

  it('真实鼠标输入解除守卫，之后切回标签不再重新安装', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const restored = mgr.create({
      windowId: 1,
      active: false,
      blockAutoplayUntilUserGesture: true,
    });
    const other = mgr.create({ windowId: 1, active: true });
    const wc = factory._views[0]!._webContents;
    mgr.setActive(restored.id);
    vi.mocked(wc.executeJavaScript).mockClear();

    wc._emitEvent('before-mouse-event', {}, { type: 'mouseMove' });
    expect(wc.executeJavaScript).not.toHaveBeenCalled();
    wc._emitEvent('before-mouse-event', {}, { type: 'mouseDown' });

    expect(restored.autoplayGuardPending).toBe(false);
    expect(wc.executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('guard.release()'));
    vi.mocked(wc.executeJavaScript).mockClear();
    mgr.setActive(other.id);
    mgr.setActive(restored.id);
    wc._emitEvent('dom-ready');
    wc._emitEvent('did-finish-load');
    expect(wc.executeJavaScript).not.toHaveBeenCalled();
  });

  it('Electron 主框架可用时同时覆盖未脱离的子框架', () => {
    const view = createMockBrowserView();
    const mainFrameExecute = vi.fn().mockResolvedValue(undefined);
    const childFrameExecute = vi.fn().mockResolvedValue(undefined);
    const detachedFrameExecute = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(view.webContents, 'mainFrame', {
      value: {
        framesInSubtree: [
          { executeJavaScript: mainFrameExecute },
          { executeJavaScript: childFrameExecute },
          { detached: true, executeJavaScript: detachedFrameExecute },
        ],
      },
    });
    const mgr = new TabManager(() => view);
    const restored = mgr.create({
      windowId: 1,
      active: false,
      blockAutoplayUntilUserGesture: true,
    });

    mgr.setActive(restored.id);

    expect(mainFrameExecute).toHaveBeenCalledWith(
      expect.stringContaining('__urchinRestoreAutoplayGuard'),
    );
    expect(childFrameExecute).toHaveBeenCalledWith(
      expect.stringContaining('__urchinRestoreAutoplayGuard'),
    );
    expect(detachedFrameExecute).not.toHaveBeenCalled();
    expect(view.webContents.executeJavaScript).not.toHaveBeenCalled();
  });
});

describe('TabManager HTML5 fullscreen (内嵌视频全屏)', () => {
  it('should mark tab htmlFullscreen on enter and clear on leave', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents;

    wc._emitEvent('enter-html-full-screen');
    expect(mgr.getTab(tab.id)?.htmlFullscreen).toBe(true);

    wc._emitEvent('leave-html-full-screen');
    expect(mgr.getTab(tab.id)?.htmlFullscreen).toBe(false);
  });

  it('should emit updated event on fullscreen toggle', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const updated = vi.fn();
    mgr.on('updated', updated);
    mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents;

    wc._emitEvent('enter-html-full-screen');
    expect(updated).toHaveBeenCalled();

    updated.mockClear();
    wc._emitEvent('leave-html-full-screen');
    expect(updated).toHaveBeenCalled();
  });
});

describe('TabManager getTabByWebContents（右键菜单归属反查）', () => {
  it('should find tab by its own webContents', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://example.com' });
    const wc = factory._views[0]!._webContents;

    expect(mgr.getTabByWebContents(wc)?.id).toBe(tab.id);
  });

  it('should return undefined for unknown webContents', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    mgr.create({ windowId: 1, url: 'https://example.com' });

    const foreign = createMockWebContents();
    expect(mgr.getTabByWebContents(foreign)).toBeUndefined();
    expect(mgr.getTabByWebContents(null)).toBeUndefined();
  });

  it('should return undefined after tab is removed', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://example.com' });
    const wc = factory._views[0]!._webContents;

    mgr.remove(tab.id);
    expect(mgr.getTabByWebContents(wc)).toBeUndefined();
  });
});

describe('TabManager GenOffice 编辑器标签（阶段 2）', () => {
  it('should use the prebuilt view and skip loadURL for genoffice tabs', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const prebuilt = createMockBrowserView();

    const tab = mgr.create({
      windowId: 1,
      url: 'urchin://genoffice/?kind=markdown&path=C%3A%5Ca.md',
      view: prebuilt,
      viewKind: 'genoffice',
      genofficeKind: 'markdown',
    });

    // 不经过工厂创建 BrowserView
    expect(factory._views).toHaveLength(0);
    expect(tab.view).toBe(prebuilt);
    expect(tab.viewKind).toBe('genoffice');
    expect(tab.genofficeKind).toBe('markdown');
    // 伪地址不可导航
    expect(prebuilt._webContents._loadURLCalls).toHaveLength(0);
  });

  it('should expose viewKind and dirty in snapshots', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const prebuilt = createMockBrowserView();

    const tab = mgr.create({
      windowId: 1,
      url: 'urchin://genoffice/?kind=markdown&path=x',
      view: prebuilt,
      viewKind: 'genoffice',
      genofficeKind: 'markdown',
    });

    expect(mgr.getSnapshot(tab.id)).toMatchObject({ viewKind: 'genoffice', dirty: false });
  });

  it('should update dirty state and emit updated only for genoffice tabs', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const updated = vi.fn();
    mgr.on('updated', updated);

    const prebuilt = createMockBrowserView();
    const genTab = mgr.create({
      windowId: 1,
      url: 'urchin://genoffice/?kind=markdown&path=x',
      view: prebuilt,
      viewKind: 'genoffice',
      genofficeKind: 'markdown',
    });

    mgr.setDirty(genTab.id, true);
    expect(mgr.getSnapshot(genTab.id)?.dirty).toBe(true);
    expect(updated).toHaveBeenCalledTimes(1);

    // 重复设置同一值不重复广播
    mgr.setDirty(genTab.id, true);
    expect(updated).toHaveBeenCalledTimes(1);

    // 普通网页标签忽略脏状态
    const webTab = mgr.create({ windowId: 1, url: 'https://example.com' });
    updated.mockClear();
    mgr.setDirty(webTab.id, true);
    expect(mgr.getSnapshot(webTab.id)?.dirty).toBe(false);
    expect(updated).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // TP7 工作区：workspaceId 贯通（快照 / 工厂透传 / 未显式指定时继承活跃标签）
  // ---------------------------------------------------------------------------

  it('should set workspaceId on tab and include it in snapshot', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const tab = mgr.create({ windowId: 1, url: 'https://a.com', workspaceId: 'work' });
    expect(tab.workspaceId).toBe('work');
    expect(mgr.getSnapshot(tab.id)?.workspaceId).toBe('work');
  });

  it('should pass workspaceId to the BrowserView factory', () => {
    const factorySpy = vi.fn<(workspaceId: string) => BrowserViewLike>(() =>
      createMockBrowserView(),
    );
    const mgr = new TabManager((workspaceId) => factorySpy(workspaceId));

    mgr.create({ windowId: 1, url: 'https://a.com', workspaceId: 'work' });
    expect(factorySpy).toHaveBeenLastCalledWith('work');
  });

  it('should default to default workspace when no active tab in window', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    const tab = mgr.create({ windowId: 99 });
    expect(tab.workspaceId).toBe('default');
  });

  it('should inherit active tab workspace when workspaceId omitted', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);

    // 第一个标签显式归属 work 工作区并被激活
    mgr.create({ windowId: 1, url: 'https://a.com', workspaceId: 'work', active: true });
    // 未指定工作区 → 继承活跃标签的 work
    const inherited = mgr.create({ windowId: 1, url: 'https://b.com' });
    expect(inherited.workspaceId).toBe('work');

    // 显式指定可覆盖继承
    const override = mgr.create({ windowId: 1, url: 'https://c.com', workspaceId: 'other' });
    expect(override.workspaceId).toBe('other');
  });

  it('should inherit source tab workspace for window.open created tabs', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    mgr.setLinkBehaviorResolver(() => 'new-tab');

    const source = mgr.create({
      windowId: 1,
      url: 'https://a.com',
      workspaceId: 'work',
      active: true,
    });
    const wc = source.view.webContents as unknown as {
      _windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
    };
    const handler = wc._windowOpenHandler;
    expect(handler).toBeTruthy();
    if (handler) handler({ url: 'https://new.example.com/1' });

    const opened = mgr.query({}).find((t) => t.url === 'https://new.example.com/1');
    expect(opened?.workspaceId).toBe('work');
  });
});

/**
 * 已销毁 webContents 的容错（2026-12-01「右侧栏标签关不掉」根因修复）。
 *
 * 缺陷背景：remove() 里 destroy() 无防御，webContents 已销毁时抛
 * TypeError 并打断集合清理与 removed 推送，标签永久残留、tab.close 每次失败。
 * 见 docs/右侧栏标签无法关闭-根因调查报告-2026-12-01.md。
 */
describe('TabManager 已销毁 webContents 容错（2026-12-01）', () => {
  /** 让 mock webContents 进入「已销毁」态，并使 destroy() 像真实 Electron 一样抛错。 */
  function destroyUnderlying(wc: ReturnType<typeof createMockWebContents>) {
    const target = wc as unknown as {
      isDestroyed?: () => boolean;
      destroy: () => void;
    };
    let destroyed = false;
    target.isDestroyed = () => destroyed;
    target.destroy = () => {
      if (destroyed) throw new TypeError('Object has been destroyed');
      destroyed = true;
    };
    // 直接置为已销毁（模拟平台/外部路径销毁后、我们自己再调 destroy）
    destroyed = true;
  }

  it('remove() 在 webContents 已销毁时不抛错，且照常清理并推送 removed', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const removed = vi.fn();
    mgr.on('removed', removed);
    const tab = mgr.create({ windowId: 1, url: 'https://example.com' });
    destroyUnderlying(factory._views[0]!._webContents);

    expect(() => mgr.remove(tab.id)).not.toThrow();

    expect(mgr.getTab(tab.id)).toBeUndefined();
    expect(mgr.getCount()).toBe(0);
    expect(mgr.query({ windowId: 1 })).toHaveLength(0);
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: tab.id }));
  });

  it('remove() 在销毁动作抛错时仍然完成清理（异常不外泄）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents as unknown as {
      isDestroyed?: () => boolean;
      destroy: () => void;
    };
    // isDestroyed 报 false（句柄看起来还在），但 destroy 本身失败：
    // 覆盖「销毁中途失败」而非「已销毁」的另一条分支
    wc.isDestroyed = () => false;
    wc.destroy = () => {
      throw new TypeError('Object has been destroyed');
    };

    expect(() => mgr.remove(tab.id)).not.toThrow();
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });

  it('webContents 触发 destroyed 时自动摘除标签（自愈）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const removed = vi.fn();
    mgr.on('removed', removed);
    const tab = mgr.create({ windowId: 1, active: true });
    const wc = factory._views[0]!._webContents;

    wc._emitEvent('destroyed');

    expect(mgr.getTab(tab.id)).toBeUndefined();
    expect(mgr.getCount()).toBe(0);
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: tab.id }));
  });

  it('自愈摘除后不重复处理迟到的 destroyed 事件（幂等）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const removed = vi.fn();
    mgr.on('removed', removed);
    const tab = mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents;

    wc._emitEvent('destroyed');
    // remove() 内部也会 destroy()，真实 Electron 会再次触发 destroyed：
    // 第二次进来时标签已不在集合中，必须直接返回、不重复发事件
    wc._emitEvent('destroyed');

    expect(removed).toHaveBeenCalledTimes(1);
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });

  it('冷冻标签不误触发摘除（forcefullyCrashRenderer 不销毁 webContents）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://frozen.example/', active: true });
    mgr.create({ windowId: 1, url: 'https://side.example/', active: false });

    mgr.setFrozen(tab.id, true);

    // 冷冻只结束渲染进程，标签作为侧栏条目保留
    expect(mgr.getTab(tab.id)).toBeDefined();
    expect(mgr.getTab(tab.id)?.frozen).toBe(true);
  });

  it('冷冻后再解冻，仍可正常关闭（日志时序回归）', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://thaw.example/', active: true });
    mgr.create({ windowId: 1, url: 'https://buddy.example/', active: false });
    mgr.setFrozen(tab.id, true);
    mgr.setFrozen(tab.id, false);

    expect(() => mgr.remove(tab.id)).not.toThrow();
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });
});

describe('TabManager destroy 与 destroyed 监听的重入时序（2026-12-01）', () => {
  it('remove() 主动销毁时即使 destroyed 同步派发，也只发一次 removed', () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const removed = vi.fn();
    mgr.on('removed', removed);
    const tab = mgr.create({ windowId: 1 });
    // 收紧 mock：destroy() 同步派发 'destroyed'（真实 Electron 通常异步，
    // 但不同版本/平台不应被假设成异步，同步重入必须同样安全）
    const wc = factory._views[0]!._webContents as unknown as {
      isDestroyed?: () => boolean;
      destroy: () => void;
      _emitEvent: (event: string, ...args: unknown[]) => void;
    };
    let destroyed = false;
    wc.isDestroyed = () => destroyed;
    wc.destroy = () => {
      destroyed = true;
      wc._emitEvent('destroyed');
    };

    mgr.remove(tab.id);

    // 关键：自愈监听看到标签已不在集合中，直接返回；不得二次 remove
    expect(removed).toHaveBeenCalledTimes(1);
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });
});

/**
 * destroyed 诊断归因（2026-12-01 收窄 webContents 非预期销毁的触发源）。
 *
 * 目标：非预期销毁必须留下可追查的上下文（销毁意图/栈/存活时长），
 * 预期销毁（remove / removeWindowTabs / disposeAll）则不产生噪音告警。
 *
 * 断言方式：经 @urchin/logger 的进程级 sink 捕获条目（logger 内部会在模块
 * 初始化时固定 console 引用，spy console 抓不到，这是踩过的坑）。
 */
describe('TabManager destroyed 诊断归因（2026-12-01）', () => {
  async function captureLogs(run: () => void) {
    const { addLogSink } = await import('@urchin/logger');
    const entries: { message: string; meta?: unknown }[] = [];
    const off = addLogSink((entry) => {
      entries.push(entry);
    });
    try {
      run();
    } finally {
      off();
    }
    const text = entries.map((e) => `${e.message} ${JSON.stringify(e.meta ?? {})}`).join('\n');
    return { entries, text };
  }

  function setup() {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1, url: 'https://diag.example/' });
    const wc = factory._views[0]!._webContents;
    return { factory, mgr, tab, wc };
  }

  it('非预期销毁输出归因字段（destroyIntent=null / aliveMs / 栈）', async () => {
    const { tab, wc } = setup();

    const { text } = await captureLogs(() => wc._emitEvent('destroyed'));

    expect(text).toContain('destroyed unexpectedly');
    expect(text).toContain(`"tabId":${tab.id}`);
    expect(text).toContain('diag.example');
    // 无任何代码声明要销毁它 → destroyIntent 为 null（这是判断"元凶身份"的关键）
    expect(text).toContain('"destroyIntent":null');
    // 存活时长与调用栈用于区分启动竞态 / 长期存活后回收，并给出发起方
    expect(text).toContain('"aliveMs"');
    expect(text).toContain('"stack"');
  });

  it('remove() 主动销毁不产生「非预期」告警', async () => {
    const { mgr, tab } = setup();

    const { text } = await captureLogs(() => mgr.remove(tab.id));

    expect(text).not.toContain('destroyed unexpectedly');
  });

  it('removeWindowTabs() 同步派发 destroyed 时靠 intent 判定为预期', async () => {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create({ windowId: 1 });
    const wc = factory._views[0]!._webContents as unknown as {
      isDestroyed?: () => boolean;
      destroy: () => void;
      _emitEvent: (event: string, ...args: unknown[]) => void;
    };
    let destroyed = false;
    wc.isDestroyed = () => destroyed;
    // 同步派发：此时标签仍在集合中，只能靠 destroyIntent 判定为预期销毁
    wc.destroy = () => {
      destroyed = true;
      wc._emitEvent('destroyed');
    };

    const { text } = await captureLogs(() => mgr.removeWindowTabs(1));

    expect(text).not.toContain('destroyed unexpectedly');
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });

  it('disposeAll() 登记预期意图，不误报且清空集合', async () => {
    const { mgr, tab } = setup();

    const { text } = await captureLogs(() => mgr.disposeAll());

    expect(text).not.toContain('destroyed unexpectedly');
    expect(mgr.getTab(tab.id)).toBeUndefined();
  });
});

/**
 * 事件轨迹（2026-12-03 收窄 webContents 非预期销毁触发源的观测增强）。
 *
 * 目标：非预期销毁的 WARN 除既有归因字段外，还应携带销毁前的关键事件时间线
 * （崩溃原因 / 导航里程碑 / 冷冻 / 无响应 / DevTools / 销毁意图 / 终局），
 * 让下一个真实样本一条日志即可定位上游；轨迹有界、无痕标签不含 URL。
 */
describe('TabManager 事件轨迹（2026-12-03）', () => {
  async function captureLogs(run: () => void) {
    const { addLogSink } = await import('@urchin/logger');
    const entries: { message: string; meta?: unknown }[] = [];
    const off = addLogSink((entry) => {
      entries.push(entry);
    });
    try {
      run();
    } finally {
      off();
    }
    return {
      entries,
      text: entries.map((e) => `${e.message} ${JSON.stringify(e.meta ?? {})}`).join('\n'),
    };
  }

  function setup(workspaceId?: string) {
    const factory = createMockFactory();
    const mgr = new TabManager(factory);
    const tab = mgr.create(
      workspaceId === undefined
        ? { windowId: 1, url: 'https://trail.example/' }
        : { windowId: 1, workspaceId, url: 'https://trail.example/' },
    );
    const wc = factory._views[0]!._webContents;
    return { factory, mgr, tab, wc };
  }

  it('非预期销毁的 WARN 携带完整轨迹并保持时间顺序', async () => {
    const { wc } = setup();

    wc._emitEvent('render-process-gone', {}, { reason: 'oom', exitCode: 5 });
    wc._emitEvent('unresponsive');
    wc._emitEvent('responsive');
    wc._emitEvent('devtools-opened');
    wc._emitEvent('did-navigate', {}, 'https://a.example/');
    wc._emitEvent('did-finish-load');

    const { text } = await captureLogs(() => wc._emitEvent('destroyed'));

    expect(text).toContain('"trail"');
    expect(text).toContain('"ev":"render-process-gone"');
    expect(text).toContain('"d":"oom"');
    expect(text).toContain('"ev":"unresponsive"');
    expect(text).toContain('"ev":"devtools-opened"');
    expect(text).toContain('"ev":"navigate"');
    expect(text).toContain('"ev":"finish-load"');
    // 终局条目必须出现在 WARN 里（与本监听同一同步段写入）
    expect(text).toContain('"ev":"destroyed"');
    // 时间顺序：崩溃 → 导航 → 销毁
    const goneAt = text.indexOf('"ev":"render-process-gone"');
    const navigateAt = text.indexOf('"ev":"navigate"');
    const destroyedAt = text.indexOf('"ev":"destroyed"');
    expect(goneAt).toBeGreaterThan(0);
    expect(goneAt).toBeLessThan(navigateAt);
    expect(navigateAt).toBeLessThan(destroyedAt);
  });

  it('冷冻标签的渲染进程退出仍入轨迹（frozen 早退不丢证据）', () => {
    const { mgr, tab, wc } = setup();

    mgr.setFrozen(tab.id, true);
    wc._emitEvent('render-process-gone', {}, { reason: 'killed' });

    const trail = JSON.stringify(mgr.getTab(tab.id)?.eventTrail);
    expect(trail).toContain('"ev":"freeze"');
    expect(trail).toContain('"ev":"render-process-gone"');
    expect(trail).toContain('"d":"killed"');
  });

  it('轨迹环形有界：超出上限时最旧的导航里程碑被挤出', () => {
    const { mgr, tab, wc } = setup();

    for (let i = 0; i < 20; i += 1) {
      wc._emitEvent('did-navigate', {}, `https://n${i}.example/`);
    }
    wc._emitEvent('render-process-gone', {}, { reason: 'oom' });

    const trail = mgr.getTab(tab.id)!.eventTrail!;
    expect(trail).toHaveLength(16);
    expect(trail.at(-1)?.ev).toBe('render-process-gone');
    // 20 条导航挤掉最早的 5 条，剩 15 条
    expect(trail.filter((e) => e.ev === 'navigate')).toHaveLength(15);
  });

  it('无痕标签的轨迹不含 URL（与普通标签不可区分）', () => {
    const { tab, wc } = setup(INCOGNITO_WORKSPACE_ID);

    wc._emitEvent('did-navigate', {}, 'https://secret.example/other');
    wc._emitEvent('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'https://secret.example/x');

    const trail = JSON.stringify(tab.eventTrail);
    expect(trail).not.toContain('secret.example');
    expect(trail).not.toContain('http');
    expect(trail).toContain('"ev":"navigate"');
    expect(trail).toContain('"d":-6');
  });

  it('预期销毁路径仍记录 intent 轨迹，且不产生非预期告警', async () => {
    const { mgr, tab } = setup();

    const { text } = await captureLogs(() => mgr.remove(tab.id));

    expect(text).not.toContain('destroyed unexpectedly');
    expect(JSON.stringify(tab.eventTrail)).toContain('"ev":"intent"');
    expect(JSON.stringify(tab.eventTrail)).toContain('"d":"remove"');
  });
});
