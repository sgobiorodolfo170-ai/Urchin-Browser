/**
 * 双栏布局批 1：TabManager per-pane 激活模型单测
 *
 * - 同窗口 left/right 各有一个活动标签，互不影响；
 * - setActive / create 的互斥范围限本栏；
 * - 关闭本栏活动标签在本栏接任，不跨栏；
 * - 未传 paneId 默认 left，与单栏旧行为一致。
 */
import { describe, expect, it, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import type { BrowserViewLike, WebContentsLike } from '../../src/main/tabs/types';

function createMockWebContents(): WebContentsLike {
  return {
    loadURL: () => Promise.resolve(),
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
  };
}

function createMockView(): BrowserViewLike {
  return { webContents: createMockWebContents(), setBounds: vi.fn() };
}

describe('TabManager per-pane activation', () => {
  it('moves an active tab by exchanging the existing views in the same workspace', () => {
    const mgr = new TabManager(() => createMockView());
    const left = mgr.create({ windowId: 1, active: true });
    const right = mgr.create({ windowId: 1, paneId: 'right', active: true });
    const original = left.view;
    expect(mgr.moveTabToPane(left.id, 'right')).toBe(true);
    expect(left).toMatchObject({ active: true, paneId: 'right', view: original });
    expect(right).toMatchObject({ active: true, paneId: 'left' });
    const otherWorkspace = mgr.create({ windowId: 1, workspaceId: 'other', active: false });
    expect(mgr.moveTabToPane(otherWorkspace.id, 'right')).toBe(false);
    expect(otherWorkspace.paneId).toBe('left');
  });

  it('activates a shared inactive tab in the requesting pane without moving a visible tab', () => {
    const mgr = new TabManager(() => createMockView());
    const left = mgr.create({ windowId: 1, active: true });
    const candidate = mgr.create({ windowId: 1, active: false });
    const right = mgr.create({ windowId: 1, paneId: 'right', active: true });

    mgr.setActive(candidate.id, 'right');
    expect(candidate).toMatchObject({ active: true, paneId: 'right' });
    expect(right.active).toBe(false);
    expect(left.active).toBe(true);

    mgr.setActive(left.id, 'right');
    expect(left.paneId).toBe('left');
    expect(candidate.active).toBe(true);
  });

  it('keeps the right tab active and inherits its workspace after collapsing from the right', () => {
    const mgr = new TabManager(() => createMockView());
    const left = mgr.create({ windowId: 1, paneId: 'left', active: true });
    const right = mgr.create({ windowId: 1, paneId: 'right', workspaceId: 'work', active: true });
    const updated = vi.fn();
    mgr.on('updated', updated);

    mgr.focusPaneForSinglePane(1, 'right');

    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ id: left.id, active: false }));
    expect(updated).toHaveBeenCalledWith(
      expect.objectContaining({ id: right.id, paneId: 'left', active: true }),
    );
    const next = mgr.create({ windowId: 1 });
    expect(next.workspaceId).toBe('work');
    expect(next.active).toBe(false);
  });

  it('should keep one active tab per pane without affecting the other pane', () => {
    const mgr = new TabManager(() => createMockView());
    const a = mgr.create({ windowId: 1, paneId: 'left', active: true });
    const b = mgr.create({ windowId: 1, paneId: 'right', active: true });
    expect(a.active).toBe(true);
    expect(b.active).toBe(true);

    const c = mgr.create({ windowId: 1, paneId: 'left', active: true });
    expect(a.active).toBe(false);
    expect(c.active).toBe(true);
    expect(b.active).toBe(true);

    mgr.setActive(a.id);
    expect(a.active).toBe(true);
    expect(c.active).toBe(false);
    expect(b.active).toBe(true);
  });

  it('should pick the adjacent tab within the same pane on close, never cross-pane', () => {
    const mgr = new TabManager(() => createMockView());
    const a1 = mgr.create({ windowId: 1, paneId: 'left', active: false });
    const a2 = mgr.create({ windowId: 1, paneId: 'left', active: true });
    const b = mgr.create({ windowId: 1, paneId: 'right', active: true });

    mgr.remove(a2.id);
    expect(mgr.getTab(a1.id)?.active).toBe(true);
    expect(mgr.getTab(b.id)?.active).toBe(true);

    // 本栏已空：不得跨栏把 right 的活动标签接管过来
    mgr.remove(a1.id);
    expect(mgr.getTab(b.id)?.active).toBe(true);
    expect(mgr.query({ windowId: 1, paneId: 'left' }).some((t) => t.active)).toBe(false);
  });

  it('should default to the left pane when paneId is omitted (single-pane equivalence)', () => {
    const mgr = new TabManager(() => createMockView());
    const a = mgr.create({ windowId: 1 });
    const b = mgr.create({ windowId: 1 });
    expect(a.paneId).toBe('left');
    expect(b.paneId).toBe('left');
    // 与旧行为一致：首个标签激活，后续标签未显式 active 时不激活
    expect(a.active).toBe(true);
    expect(b.active).toBe(false);
    expect(mgr.query({ windowId: 1 }).filter((t) => t.active).length).toBe(1);

    mgr.setActive(b.id);
    expect(a.active).toBe(false);
    expect(b.active).toBe(true);
    expect(mgr.query({ windowId: 1 }).filter((t) => t.active).length).toBe(1);
  });
});
