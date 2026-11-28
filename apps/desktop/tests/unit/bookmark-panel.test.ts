/**
 * BookmarkPanel（收藏夹悬浮面板子窗口）单元测试
 *
 * 覆盖：
 * 1. toggle 状态机：首次开、再次关
 * 2. 未创建主窗口时 open 不崩溃
 * 3. 子窗口创建参数（frameless / skipTaskbar / sandbox preload）
 * 4. 定位：与下载弹窗同尺寸同位置（2026-11-29：373×700、右缘贴齐避让滚动条，
 *    几何单一真源 computeClipperPanelBounds）
 * 5. blur 自动关闭
 * 6. 随主窗口 move/resize 重定位 + closed 清理监听
 * 7. onLoad 注入：open('picker') / openPicker 重载按模式回调（P2 Session 4：
 *    面板页面迁移为 React 组件后，加载方式由 index.ts 注入的 onLoad 决定）
 *
 * （面板 React 组件的交互测试见 tests/unit/panel/bookmark-panel-app.test.tsx）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BookmarkPanel, type PanelHostWindow } from '../../src/main/panel/bookmark-panel';
import { DOWNLOAD_PANEL_WIDTH } from '../../src/main/clipper/panel';
import type { BrowserWindow } from 'electron';

/** mock BrowserWindow 的最小结构 */
function createMockPanelWindow(overrides: Partial<Record<string, unknown>> = {}) {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const w = {
    setPosition: vi.fn(),
    setBounds: vi.fn(),
    loadURL: vi.fn().mockResolvedValue(undefined),
    show: vi.fn(),
    showInactive: vi.fn(),
    isDestroyed: () => false,
    // 真实 Electron destroy() 会触发 'closed' 事件（用于清理监听）
    destroy: vi.fn(() => {
      (listeners.get('closed') ?? []).forEach((fn) => fn());
    }),
    once: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    on: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    _emit: (event: string, ...args: unknown[]) => {
      (listeners.get(event) ?? []).forEach((fn) => fn(...args));
    },
    ...overrides,
  };
  return w as unknown as BrowserWindow & {
    _emit: (event: string, ...args: unknown[]) => void;
    setPosition: ReturnType<typeof vi.fn>;
    setBounds: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    showInactive: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
}

/** mock 宿主主窗口 */
function createMockParent(): PanelHostWindow & {
  _emit: (event: string, ...args: unknown[]) => void;
} {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  return {
    getContentBounds: () => ({ x: 100, y: 50, width: 1280, height: 800 }),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    removeListener: vi.fn(),
    _emit: (event: string, ...args: unknown[]) => {
      (listeners.get(event) ?? []).forEach((fn) => fn(...args));
    },
  };
}

function setup(
  overrides: {
    parent?: PanelHostWindow | null;
    createWindow?: (o: unknown) => unknown;
    getLayout?: () => { leftWidth: number; rightWidth: number; bottomHeight: number };
    onLoad?: (win: BrowserWindow, mode: 'normal' | 'picker') => Promise<void>;
  } = {},
) {
  const parent = overrides.parent === undefined ? createMockParent() : overrides.parent;
  const created: ReturnType<typeof createMockPanelWindow>[] = [];
  const onLoad = overrides.onLoad ?? vi.fn().mockImplementation(() => Promise.resolve(undefined));
  const createWindow = overrides.createWindow
    ? (overrides.createWindow as (o: unknown) => BrowserWindow)
    : (): BrowserWindow => {
        const w = createMockPanelWindow();
        created.push(w);
        return w;
      };
  const panel = new BookmarkPanel({
    getParentWindow: () => parent,
    preloadPath: 'C:\\preload\\index.js',
    getLayout: overrides.getLayout ?? (() => ({ leftWidth: 44, rightWidth: 44, bottomHeight: 48 })),
    onLoad: onLoad as (win: BrowserWindow, mode: 'normal' | 'picker') => Promise<void>,
    createWindow: createWindow,
  });
  return { panel, parent, created, onLoad };
}

describe('BookmarkPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should toggle open then close', () => {
    const { panel, created } = setup();
    expect(panel.isOpen).toBe(false);

    expect(panel.toggle()).toBe(true); // 首次打开
    expect(panel.isOpen).toBe(true);
    expect(created).toHaveLength(1);

    expect(panel.toggle()).toBe(false); // 再次切换关闭
    expect(panel.isOpen).toBe(false);
    expect(created[0]!.destroy).toHaveBeenCalled();
  });

  it('should not crash when parent window missing', () => {
    const { panel, created } = setup({ parent: null });
    expect(() => panel.toggle()).not.toThrow();
    expect(created).toHaveLength(0);
    expect(panel.isOpen).toBe(false);
  });

  it('should create frameless skipTaskbar sandbox window with preload', () => {
    let captured: Record<string, unknown> | null = null;
    setup({
      createWindow: (opts) => {
        captured = opts as Record<string, unknown>;
        return createMockPanelWindow();
      },
    }).panel.toggle();

    expect(captured).not.toBeNull();
    const c = captured!;
    expect(c.frame).toBe(false);
    expect(c.resizable).toBe(false);
    expect(c.skipTaskbar).toBe(true);
    expect(c.show).toBe(false);
    // 与下载弹窗同尺寸：宽 = DOWNLOAD_PANEL_WIDTH（373 = 剪藏 560 × 2/3），高 700
    expect(c.width).toBe(DOWNLOAD_PANEL_WIDTH);
    expect(c.height).toBe(700);
    const wp = c.webPreferences as Record<string, unknown>;
    expect(wp.preload).toBe('C:\\preload\\index.js');
    expect(wp.sandbox).toBe(true);
    expect(wp.contextIsolation).toBe(true);
    expect(wp.nodeIntegration).toBe(false);
  });

  it('should share the download panel geometry (right edge past scrollbar, above status bar)', () => {
    const { panel, created } = setup();
    panel.open();
    const w = created[0]!;
    // parent: x=100,y=50,w=1280,h=800；布局：左栏 44 / 右栏 44 / 底部 48；
    // 宽 = min(373, 1280-88-16) = 373；高 = min(700, 800-48-24) = 700；
    // x = 100+1280-44-17-373-8 = 938；y = 50+800-48-700-8 = 94（与下载弹窗恒等）
    expect(w.setBounds).toHaveBeenCalledWith({ x: 938, y: 94, width: 373, height: 700 });
  });

  it('should respect layout insets from getLayout (expanded sidebars)', () => {
    const { panel, created } = setup({
      getLayout: () => ({ leftWidth: 44, rightWidth: 360, bottomHeight: 48 }),
    });
    panel.open();
    const w = created[0]!;
    // x = 100+1280-360-17-373-8 = 622；y = 94（同上，宽度仍 373/700）
    expect(w.setBounds).toHaveBeenCalledWith({ x: 622, y: 94, width: 373, height: 700 });
  });

  it('should close on blur (click outside)', () => {
    const { panel, created } = setup();
    panel.open();
    const w = created[0]!;
    expect(panel.isOpen).toBe(true);
    w._emit('blur');
    expect(panel.isOpen).toBe(false);
    expect(w.destroy).toHaveBeenCalled();
  });

  it('should steal focus via show() so outside clicks trigger blur', () => {
    const { panel, created } = setup();
    panel.open();
    const w = created[0]!;
    expect(w.show).not.toHaveBeenCalled();
    w._emit('ready-to-show');
    expect(w.show).toHaveBeenCalled();
    expect(w.showInactive).not.toHaveBeenCalled();
  });

  it('should suppress toggle reopen within blur cooldown (button click race)', () => {
    const { panel, created } = setup();
    // 打开
    expect(panel.toggle()).toBe(true);
    const w = created[0]!;
    // 模拟按钮点击时序：mousedown 触发面板 blur 关闭 → toggle IPC 随后到达
    w._emit('blur'); // blur 关闭面板
    expect(panel.isOpen).toBe(false);
    // 300ms 内 toggle：应视为"已通过 blur 关闭"，不重开
    expect(panel.toggle()).toBe(false);
    expect(panel.isOpen).toBe(false);
    expect(created).toHaveLength(1); // 未创建新窗口
  });

  it('should reposition on parent move/resize and clean listeners on close', () => {
    const parent = createMockParent();
    const { panel, created } = setup({ parent });
    panel.open();
    const w = created[0]!;
    w.setBounds.mockClear();

    // 主窗口移动 → 面板重定位
    parent._emit('move');
    expect(w.setBounds).toHaveBeenCalledTimes(1);

    // 关闭 → 移除 move/resize 监听
    panel.close();
    expect(parent.removeListener).toHaveBeenCalledWith('move', expect.any(Function));
    expect(parent.removeListener).toHaveBeenCalledWith('resize', expect.any(Function));
  });

  // ===== onLoad 注入（P2 Session 4：页面加载与窗口管理解耦） =====

  it('should load page via injected onLoad with normal mode', () => {
    const { panel, created, onLoad } = setup();
    panel.open();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(created[0]!, 'normal');
  });

  it('should load page via injected onLoad with picker mode on openPicker (closed)', () => {
    const { panel, created, onLoad } = setup();
    panel.openPicker();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledWith(created[0]!, 'picker');
  });

  it('should reload existing panel in picker mode without recreating window', () => {
    const { panel, created, onLoad } = setup();
    panel.open();
    expect(created).toHaveLength(1);
    panel.openPicker();
    // 复用同一窗口：不新建，onLoad 以 picker 模式再次调用
    expect(created).toHaveLength(1);
    expect(onLoad).toHaveBeenCalledTimes(2);
    expect(onLoad).toHaveBeenLastCalledWith(created[0]!, 'picker');
  });

  it('should destroy panel when onLoad rejects (no zombie hidden window)', async () => {
    const { panel, created } = setup({
      onLoad: vi.fn().mockImplementation(() => Promise.reject(new Error('dev server down'))),
    });
    panel.open();
    const w = created[0]!;
    // onLoad 失败 → 销毁面板（避免 ready-to-show 永不触发的隐藏僵尸窗口）
    await vi.waitFor(() => {
      expect(w.destroy).toHaveBeenCalled();
      expect(panel.isOpen).toBe(false);
    });
  });
});
