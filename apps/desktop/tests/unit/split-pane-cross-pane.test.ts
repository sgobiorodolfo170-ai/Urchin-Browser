/**
 * 双栏跨栏缺陷回归测试（2026-12-01）
 *
 * 用户报告场景：左栏打开 A 工作区、右栏打开 C 工作区；在右栏 C 的主页点
 * 书签，网页却出现在左栏。
 *
 * 根因（三处叠加）：
 * 1. handlePaneNavigate 直接用渲染层记录的 rightActiveTabId 发起 tab.loadUrl，
 *    不校验该标签真实 paneId；
 * 2. 右栏候选过滤 `paneId === 'right' || !active` 会把另一栏的非活动标签纳入，
 *    并在 doSelectTab 之前就把它记成右栏活动标签；
 * 3. 主进程 setActive 对「已 active 且属另一栏」的标签按既有约定只转移焦点、
 *    不迁移 paneId（见 tab-manager-pane.test.ts），于是渲染层记录与主进程归属
 *    长期不一致，BrowserView 按 tab.paneId 画在另一栏。
 *
 * 本文件锁定：
 * A. setActive 的跨栏约定（不迁移已 active 标签的 paneId）——防止后续误改；
 * B. loadUrl 只按 tabId 生效、不改变栏归属——说明渲染层必须自己校验；
 * C. 修复后的判据：只有 paneId===右栏 的标签才可作为右栏导航目标。
 */
import { describe, expect, it, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import type { BrowserViewLike, TabSnapshot, WebContentsLike } from '../../src/main/tabs/types';

function createMockWebContents(): WebContentsLike {
  return {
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
  };
}

function createMockView(): BrowserViewLike {
  return { webContents: createMockWebContents(), setBounds: vi.fn() };
}

/**
 * 复刻 App.tsx handlePaneNavigate 的目标标签解析规则（修复后）。
 *
 * @param recordedId 渲染层记录的该栏活动标签 id
 */
function resolvePaneNavigateTarget(
  tabs: readonly Pick<TabSnapshot, 'id' | 'active' | 'paneId'>[],
  recordedId: number | null,
  paneId: 'left' | 'right',
): number | null {
  const recordedTab = recordedId == null ? undefined : tabs.find((t) => t.id === recordedId);
  const recordedInPane = recordedTab != null && (recordedTab.paneId ?? 'left') === paneId;
  const fallback = tabs.find((t) => t.active && (t.paneId ?? 'left') === paneId);
  return (recordedInPane ? recordedTab : fallback)?.id ?? null;
}

describe('双栏跨栏：主进程约定', () => {
  it('不迁移「已 active」标签的 paneId（既有约定，渲染层必须据此校验）', () => {
    const mgr = new TabManager(createMockView);
    const leftActive = mgr.create({
      windowId: 1,
      paneId: 'left',
      active: true,
      workspaceId: 'A',
    });
    const rightActive = mgr.create({
      windowId: 1,
      paneId: 'right',
      active: true,
      workspaceId: 'C',
    });

    // 右栏请求把左栏活动标签放到右栏：只转移焦点，不迁移归属
    mgr.setActive(leftActive.id, 'right');
    expect(mgr.getTab(leftActive.id)?.paneId).toBe('left');
    expect(mgr.getTab(leftActive.id)?.active).toBe(true);
    expect(mgr.getTab(rightActive.id)?.paneId).toBe('right');
  });

  it('loadUrl 只按 tabId 生效，不改变栏归属', () => {
    const mgr = new TabManager(createMockView);
    const leftTab = mgr.create({
      windowId: 1,
      paneId: 'left',
      active: true,
      workspaceId: 'A',
    });
    const view = mgr.getTab(leftTab.id)!;

    mgr.loadUrl(leftTab.id, 'https://bookmark.example/');
    expect(view.webContents.loadURL).toHaveBeenCalledWith('https://bookmark.example/');
    // 导航不改变归属：若误用左栏标签，网页仍画在左栏（缺陷表现）
    expect(mgr.getTab(leftTab.id)?.paneId).toBe('left');
  });
});

describe('双栏跨栏：渲染层目标解析（修复后判据）', () => {
  const tabs = [
    { id: 1, active: true, paneId: 'left' as const }, // 左栏活动（A 工作区）
    { id: 2, active: false, paneId: 'left' as const }, // 左栏非活动
    { id: 3, active: true, paneId: 'right' as const }, // 右栏活动（C 工作区）
  ];

  it('记录值属于本栏时直接使用', () => {
    expect(resolvePaneNavigateTarget(tabs, 3, 'right')).toBe(3);
  });

  it('记录值指向另一栏标签时回退到本栏真实活动标签（缺陷修复点）', () => {
    // 旧实现直接返回 1（左栏标签）→ 右栏书签导航到左栏
    expect(resolvePaneNavigateTarget(tabs, 1, 'right')).toBe(3);
    // 旧实现直接返回 3（右栏标签）→ 左栏书签导航到右栏
    expect(resolvePaneNavigateTarget(tabs, 3, 'left')).toBe(1);
  });

  it('记录值为空或过期时回退到本栏活动标签', () => {
    expect(resolvePaneNavigateTarget(tabs, null, 'right')).toBe(3);
    expect(resolvePaneNavigateTarget(tabs, 99, 'left')).toBe(1);
  });

  it('本栏无活动标签时返回 null（交由调用方新建标签）', () => {
    const onlyLeft = [{ id: 1, active: true, paneId: 'left' as const }];
    expect(resolvePaneNavigateTarget(onlyLeft, null, 'right')).toBeNull();
  });
});
