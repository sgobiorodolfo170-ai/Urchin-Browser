/**
 * 双栏布局（Split Panes）状态管理（批 2）
 *
 * 设计约束（与批 1 主进程 per-pane 模型对应）：
 * - 单栏 = 只有 left 栏：focusedPane 恒为 left，activeTabId 即左栏活动标签，
 *   行为与引入分栏前完全一致；
 * - App 的 activeTabId 始终表示「焦点栏活动标签」（地址栏/内容区等单例消费），
 *   左右栏各自的活动标签由本 hook 记录；
 * - 切回单栏：主进程 focusPaneForSinglePane 把焦点栏活动标签接管为 left，
 *   非焦点栏标签仅取消激活、一律不关闭。
 */
import { useCallback, useRef, useState } from 'react';
import type { TabSnapshot } from '../tabs/types';
import { getCurrentWindowId } from '../lib/current-window';

export type PaneId = 'left' | 'right';

export interface UseSplitPanesOptions {
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  readonly setActiveTabId: (id: number | null) => void;
  readonly currentWorkspaceId: string;
  readonly lastActiveByWorkspaceRef: React.RefObject<Record<string, number>>;
  readonly doSelectTab: (tabId: number, paneId?: PaneId) => Promise<void>;
}

export function useSplitPanes({
  tabs,
  activeTabId,
  setActiveTabId,
  currentWorkspaceId,
  lastActiveByWorkspaceRef,
  doSelectTab,
}: UseSplitPanesOptions) {
  const [enabled, setEnabled] = useState(false);
  const [ratio, setRatio] = useState(0.5);
  const [focusedPane, setFocusedPane] = useState<PaneId>('left');
  const [leftActiveTabId, setLeftActiveTabId] = useState<number | null>(null);
  const [rightActiveTabId, setRightActiveTabId] = useState<number | null>(null);
  // 右栏独立工作区（J4：允许两栏不同工作区；初始镜像左栏，之后独立切换）
  const [rightWorkspaceId, setRightWorkspaceId] = useState(currentWorkspaceId);
  const focusedPaneRef = useRef<PaneId>('left');

  const recordActiveTab = useCallback(
    (pane: PaneId, tabId: number | null) => {
      if (pane === 'right') {
        setRightActiveTabId(tabId);
      } else {
        setLeftActiveTabId(tabId);
      }
      if (pane === focusedPaneRef.current) {
        setActiveTabId(tabId);
      }
    },
    [setActiveTabId],
  );

  const focusPane = useCallback(
    (pane: PaneId, tabId = pane === 'right' ? rightActiveTabId : leftActiveTabId) => {
      focusedPaneRef.current = pane;
      setFocusedPane(pane);
      recordActiveTab(pane, tabId);
    },
    [leftActiveTabId, rightActiveTabId, recordActiveTab],
  );

  const toggleSplit = useCallback(async () => {
    if (!enabled) {
      setLeftActiveTabId(activeTabId);
      setEnabled(true);
      setRightWorkspaceId(currentWorkspaceId);
      const windowId = await getCurrentWindowId();
      await window.urchin.invoke('ui.splitLayout.set', { windowId, enabled: true, ratio });
      // 右栏初始化（批 2 镜像当前工作区）：优先复用右栏已有标签，否则新建主页
      const rightTabs = tabs.filter((t) => (t.workspaceId ?? 'default') === currentWorkspaceId);
      const candidate = rightTabs.find(
        (t) => t.id !== activeTabId && !t.active && !t.url.startsWith('urchin://workspaces'),
      );
      if (candidate) {
        setRightActiveTabId(candidate.id);
        await doSelectTab(candidate.id, 'right');
      } else {
        const res = (await window.urchin.invoke('tab.create', {
          windowId,
          url: 'urchin://newtab',
          active: true,
          workspaceId: currentWorkspaceId,
          paneId: 'right',
        })) as { tab: { id: number } };
        setRightActiveTabId(res.tab.id);
      }
      return;
    }
    // 切回单栏：主进程焦点栏接管（右栏活动标签若焦点在右则改写为 left）
    await window.urchin.invoke('ui.splitLayout.set', {
      windowId: await getCurrentWindowId(),
      enabled: false,
      focusedPane,
    });
    setEnabled(false);
    setActiveTabId(focusedPane === 'right' ? rightActiveTabId : leftActiveTabId);
    focusedPaneRef.current = 'left';
    setFocusedPane('left');
  }, [
    enabled,
    ratio,
    focusedPane,
    leftActiveTabId,
    rightActiveTabId,
    tabs,
    activeTabId,
    currentWorkspaceId,
    doSelectTab,
    setActiveTabId,
  ]);

  const updateRatio = useCallback(async (next: number) => {
    const clamped = Math.min(0.9, Math.max(0.1, next));
    setRatio(clamped);
    await window.urchin.invoke('ui.splitLayout.set', {
      windowId: await getCurrentWindowId(),
      ratio: clamped,
    });
  }, []);

  /** 右栏独立切换工作区（J4）：只作用于右栏，不影响左栏 currentWorkspaceId */
  const switchRightWorkspace = useCallback(
    async (workspaceId: string) => {
      setRightWorkspaceId(workspaceId);
      const list = tabs.filter(
        (t) =>
          (t.workspaceId ?? 'default') === workspaceId &&
          (t.paneId === 'right' || !t.active) &&
          !t.url.startsWith('urchin://workspaces'),
      );
      const last = lastActiveByWorkspaceRef.current?.[workspaceId];
      const target = list.find((tab) => tab.id === last) ?? list[0];
      if (target) {
        setRightActiveTabId(target.id);
        await doSelectTab(target.id, 'right');
        return;
      }
      const windowId = await getCurrentWindowId();
      const restored = (await window.urchin.invoke('workspace.restoreTabs', {
        windowId,
        workspaceId,
        paneId: 'right',
      })) as { restored: boolean; activeTabId: number | null };
      if (restored?.restored) {
        setRightActiveTabId(restored.activeTabId);
        return;
      }
      const res = (await window.urchin.invoke('tab.create', {
        windowId,
        url: 'urchin://newtab',
        active: true,
        workspaceId,
        paneId: 'right',
      })) as { tab: { id: number } };
      setRightActiveTabId(res.tab.id);
    },
    [tabs, doSelectTab, lastActiveByWorkspaceRef],
  );

  return {
    enabled,
    ratio,
    focusedPane,
    leftActiveTabId: enabled ? leftActiveTabId : activeTabId,
    rightActiveTabId,
    rightWorkspaceId,
    toggleSplit,
    updateRatio,
    focusPane,
    recordActiveTab,
    switchRightWorkspace,
  };
}
