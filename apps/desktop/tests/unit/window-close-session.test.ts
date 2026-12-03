/**
 * 窗口关闭路径的会话保存回归测试（2026-12-01）
 *
 * 背景（用户报告：重启软件后右侧边栏标签丢失）：
 * 点 ✕ 关闭窗口的退出路径中，窗口销毁（closed → window-closed）先于
 * before-quit 清空 TabManager 全部标签；原实现只在 performCleanup 中保存，
 * 彼时 query({}) 已为空，session.window 被覆盖为空集合——真实标签全部丢失，
 * 仅 pendingWorkspaceTabs 的遗留条目幸存。
 *
 * 修复：
 * 1. view-integration 的 onWindowClosed 在 removeWindowTabs 之前调用注入回调
 *    （saveWindowSessionOnWindowClose），此刻 Tab 记录仍在内存；
 * 2. 保存成功后置 ctx.sessionSavedOnWindowClose，performCleanup 跳过二次保存，
 *    避免把完整标签覆盖为空。
 *
 * 覆盖：
 * A. saveWindowSessionOnWindowClose：isCleaningUp 守卫 / 保存+置标志 / 失败不阻断
 * B. installTabViewIntegration：回调先于 removeWindowTabs / 未注入时兼容
 * C. performCleanup：标志置位跳过保存 / 未置位兜底保存
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../../src/main/bootstrap/app-context';

const windowSessionMocks = vi.hoisted(() => ({
  saveWindowSession: vi.fn(),
}));

// 仅替换 saveWindowSession（供 C 组断言 performCleanup 的调用与否）；
// saveWindowSessionOnWindowClose 走真实实现，其内部调用真实 saveWindowSession。
vi.mock('../../src/main/lifecycle/window-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/lifecycle/window-session')>();
  return { ...actual, saveWindowSession: windowSessionMocks.saveWindowSession };
});

import { saveWindowSessionOnWindowClose } from '../../src/main/lifecycle/window-session';
import { installTabViewIntegration } from '../../src/main/tabs/view-integration';
import { performCleanup } from '../../src/main/lifecycle/cleanup';

/** 构造仅含被测路径所需字段的最小上下文。 */
function makeCtx(overrides: Record<string, unknown> = {}): AppContext {
  return {
    isCleaningUp: false,
    sessionSavedOnWindowClose: false,
    sessionWindowId: null,
    sessionLayout: null,
    sessionRecoveryBackup: null,
    pendingWorkspaceTabs: new Map(),
    settingsManager: { set: vi.fn() },
    tabManager: { query: vi.fn(() => []), disposeAll: vi.fn(), removeWindowTabs: vi.fn() },
    windowManager: { getAllWindows: () => [] },
    ...overrides,
  } as unknown as AppContext;
}

describe('saveWindowSessionOnWindowClose', () => {
  /** A 组走真实 saveWindowSession：通过 settingsManager.set 断言写入与注入失败。 */
  function makeRealCtx(overrides: Record<string, unknown> = {}): {
    ctx: AppContext;
    set: ReturnType<typeof vi.fn>;
  } {
    const set = vi.fn();
    return { ctx: makeCtx({ settingsManager: { set }, ...overrides }), set };
  }

  it('skips saving while a cleanup pass is already running', () => {
    const { ctx, set } = makeRealCtx({ isCleaningUp: true });
    saveWindowSessionOnWindowClose(ctx);
    expect(set).not.toHaveBeenCalled();
    expect(ctx.sessionSavedOnWindowClose).toBe(false);
  });

  it('saves the session and marks it as saved on window close', () => {
    const { ctx, set } = makeRealCtx();
    saveWindowSessionOnWindowClose(ctx);
    expect(set).toHaveBeenCalledWith(
      'session.window',
      expect.objectContaining({ version: 2, windows: [] }),
    );
    expect(ctx.sessionSavedOnWindowClose).toBe(true);
  });

  it('keeps the fallback save available while other windows remain open (multi-window)', () => {
    // 多窗口语义（2026-12-03）：先关掉一个窗口不置「已保存」标志——其余窗口
    // 的标签仍在变化，托盘退出路径的兜底保存必须仍会执行；否则状态丢失。
    const { ctx, set } = makeRealCtx({ windowManager: { getAllWindows: () => [{ id: 2 }] } });
    saveWindowSessionOnWindowClose(ctx);
    expect(set).toHaveBeenCalledWith('session.window', expect.objectContaining({ version: 2 }));
    expect(ctx.sessionSavedOnWindowClose).toBe(false);
  });

  it('swallows save errors so the window tabs release is not blocked', () => {
    const { ctx, set } = makeRealCtx();
    set.mockImplementation(() => {
      throw new Error('sqlite write failed');
    });
    expect(() => saveWindowSessionOnWindowClose(ctx)).not.toThrow();
    expect(ctx.sessionSavedOnWindowClose).toBe(false);
  });
});

describe('installTabViewIntegration onBeforeWindowTabsRelease', () => {
  /** 最小可用的 TabManager / WindowManager mock（仅窗口关闭路径）。 */
  function makeEnv() {
    const order: string[] = [];
    const tabManager = {
      removeWindowTabs: vi.fn((windowId: number) => {
        order.push(`remove:${windowId}`);
      }),
      on: vi.fn(),
      off: vi.fn(),
    };
    const windowManager = {
      on: vi.fn((event: string, listener: (windowId: number) => void) => {
        if (event === 'window-closed') env.windowClosedListener = listener;
      }),
      off: vi.fn(),
      getWindow: vi.fn(() => null),
      getAllWindows: vi.fn(() => []),
    };
    const env = {
      tabManager,
      windowManager,
      order,
      windowClosedListener: undefined as ((windowId: number) => void) | undefined,
    };
    return env;
  }

  it('invokes the release hook before removeWindowTabs clears the tab set', () => {
    const env = makeEnv();
    const release = vi.fn(() => env.order.push('save'));
    installTabViewIntegration(env.tabManager as never, env.windowManager as never, release);

    expect(env.windowClosedListener).toBeDefined();
    env.windowClosedListener!(7);

    // 关键时序：保存（读完整标签）必须发生在 removeWindowTabs（清空）之前
    expect(env.order).toEqual(['save', 'remove:7']);
  });

  it('keeps working without the hook (backward compatible)', () => {
    const env = makeEnv();
    installTabViewIntegration(env.tabManager as never, env.windowManager as never);

    expect(env.windowClosedListener).toBeDefined();
    env.windowClosedListener!(3);

    expect(env.order).toEqual(['remove:3']);
  });
});

describe('performCleanup session-save guard', () => {
  function makeCleanupCtx(sessionSavedOnWindowClose: boolean): AppContext {
    return makeCtx({
      sessionSavedOnWindowClose,
      dshLauncher: null,
      disposeDevtoolsShortcuts: null,
      statusBars: null,
      storageLayer: { close: vi.fn() },
    });
  }

  beforeEach(() => {
    windowSessionMocks.saveWindowSession.mockClear();
  });

  it('skips re-saving when the window-close path already saved the session', async () => {
    await performCleanup(makeCleanupCtx(true));
    expect(windowSessionMocks.saveWindowSession).not.toHaveBeenCalled();
  });

  it('still saves as a fallback when the window-close path did not run', async () => {
    await performCleanup(makeCleanupCtx(false));
    expect(windowSessionMocks.saveWindowSession).toHaveBeenCalledTimes(1);
  });
});
