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
});
