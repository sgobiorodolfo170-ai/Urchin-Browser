/**
 * restoreSavedTabs 固定/冷冻恢复单测（2026-11-29 持久化：重启不清零）。
 *
 * 关键顺序不变量：先 setActive 落位、后应用固定/冷冻——冷冻拦截激活
 * （TabManager.setActive 对 frozen 静默拒绝），若颠倒顺序，保存时处于
 * 活动态的冷冻标签将永远无法恢复展示。真实 TabManager 参与验证
 * （守卫语义在恢复后仍然生效），不用 mock manager 掩盖拦截逻辑。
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
  it('applies flags after activation: saved-active frozen tab stays active and frozen', () => {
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

    // 保存时的活动标签（冷冻）成功落位并保持冷冻态——恢复后与保存前展示一致
    expect(activeId).toBe(2);
    expect(mgr.getTab(1)).toMatchObject({ active: false, pinned: true, frozen: false });
    expect(mgr.getTab(2)).toMatchObject({ active: true, pinned: false, frozen: true });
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
    expect(mgr.getTab(1)).toMatchObject({ active: true, pinned: false, frozen: false });
  });
});
