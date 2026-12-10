/**
 * restoreSavedTabs 固定/冷冻恢复单测。
 *
 * 冷冻标签休眠后不保留活动态：恢复时跳过冷冻页选择活动标签，且不加载其 URL。
 */
import { describe, expect, it, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import type { BrowserViewLike, WebContentsLike } from '../../src/main/tabs/types';
import { restoreSavedTabs } from '../../src/main/workspaces/restore-tabs';

function createMockWebContents(): WebContentsLike {
  return {
    loadURL: () => Promise.resolve(),
    reload: () => undefined,
    reloadIgnoringCache: () => undefined,
    stop: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    canGoBack: () => false,
    canGoForward: () => false,
    destroy: () => undefined,
    forcefullyCrashRenderer: vi.fn(),
    on: () => undefined,
    once: () => undefined,
    executeJavaScript: vi.fn().mockResolvedValue(null),
    getURL: () => 'about:blank',
  };
}

function createMockView(): BrowserViewLike {
  return { webContents: createMockWebContents(), setBounds: () => undefined };
}

describe('restoreSavedTabs 固定/冷冻恢复（2026-11-29）', () => {
  it('skips saved-active frozen tabs and activates a live tab instead', () => {
    const mgr = new TabManager(() => createMockView());
    const activeId = restoreSavedTabs(
      mgr,
      [
        { url: 'https://pinned.example/', title: 'p', active: false, pinned: true },
        { url: 'https://frozen.example/', title: 'f', active: true, frozen: true },
      ],
      1,
      'default',
      'left',
    );

    expect(activeId).toBe(1);
    expect(mgr.getTab(1)).toMatchObject({ active: true, pinned: true, frozen: false });
    expect(mgr.getTab(2)).toMatchObject({ active: false, pinned: false, frozen: true });
  });

  it('returns null when every saved tab is frozen so the caller can open a newtab', () => {
    const mgr = new TabManager(() => createMockView());
    const activeId = restoreSavedTabs(
      mgr,
      [{ url: 'https://frozen.example/', title: 'f', active: true, frozen: true }],
      1,
      'default',
      'left',
    );

    expect(activeId).toBeNull();
    expect(mgr.getTab(1)).toMatchObject({ active: false, frozen: true });
  });

  it('guards still apply after restore: frozen cannot activate, pinned can', () => {
    const mgr = new TabManager(() => createMockView());
    restoreSavedTabs(
      mgr,
      [
        { url: 'https://frozen.example/', title: 'f', active: true, frozen: true },
        { url: 'https://pinned.example/', title: 'p', active: false, pinned: true },
      ],
      1,
      'default',
      'left',
    );

    // 固定标签可激活（固定只锁拖拽/关闭，不锁激活）
    mgr.setActive(2);
    expect(mgr.getTab(2)?.active).toBe(true);
    expect(mgr.getTab(1)?.active).toBe(false);

    // 恢复出的冷冻标签仍不可激活：切走后再点它被静默拦截
    mgr.setActive(1);
    expect(mgr.getTab(1)?.active).toBe(false);
    expect(mgr.getTab(2)?.active).toBe(true);
  });

  it('restores plain tabs without flags (round-trip keeps old behavior)', () => {
    const mgr = new TabManager(() => createMockView());
    const activeId = restoreSavedTabs(
      mgr,
      [{ url: 'https://plain.example/', title: 'x', active: true }],
      1,
      'default',
      'left',
    );

    expect(activeId).toBe(1);
    expect(mgr.getTab(1)).toMatchObject({
      active: true,
      pinned: false,
      frozen: false,
      autoplayGuardPending: true,
    });
  });

  it('treats legacy frozen records on exempt pages as thawed and loads them (2026-12-05)', () => {
    // 豁免页（内部页）的 frozen 历史记录视为已解冻：正常加载（不 defer），
    // 且冻结被 setFrozen 拒绝——否则 defer 后无人 loadURL 会留下永不加载的空壳。
    const loadURL = vi.fn(() => Promise.resolve());
    const view: BrowserViewLike = {
      webContents: { ...createMockWebContents(), loadURL },
      setBounds: () => undefined,
    };
    const mgr = new TabManager(() => view);
    const activeId = restoreSavedTabs(
      mgr,
      [{ url: 'urchin://settings', title: '设置', active: true, frozen: true }],
      1,
      'default',
      'left',
    );

    expect(activeId).toBe(1);
    expect(loadURL).toHaveBeenCalledWith('urchin://settings');
    expect(mgr.getTab(1)).toMatchObject({ active: true, frozen: false });
  });

  it('thaws a deferred frozen tab by loading its URL instead of reloading blank', () => {
    const loadURL = vi.fn(() => Promise.resolve());
    const reload = vi.fn();
    const view: BrowserViewLike = {
      // 从未导航过的 webContents：getURL 为空，reload 没有可重放的历史。
      webContents: { ...createMockWebContents(), loadURL, reload, getURL: () => '' },
      setBounds: () => undefined,
    };
    const mgr = new TabManager(() => view);
    restoreSavedTabs(
      mgr,
      [{ url: 'https://frozen.example/page', title: 'f', active: true, frozen: true }],
      1,
      'default',
      'left',
    );
    // 恢复冷冻标签时不加载页面（defer），只结束渲染进程。
    expect(loadURL).not.toHaveBeenCalled();

    mgr.setFrozen(1, false);

    expect(loadURL).toHaveBeenCalledWith('https://frozen.example/page');
    expect(reload).not.toHaveBeenCalled();
  });
});
