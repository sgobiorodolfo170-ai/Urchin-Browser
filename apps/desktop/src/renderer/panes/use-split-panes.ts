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
import type { SessionLayout } from '@urchin/ipc-contract';
import type { TabSnapshot } from '../tabs/types';
import { getCurrentWindowId } from '../lib/current-window';

export type PaneId = 'left' | 'right';

export interface UseSplitPanesOptions {
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  readonly setActiveTabId: (id: number | null) => void;
  readonly currentWorkspaceId: string;
  readonly lastActiveByWorkspaceRef: React.RefObject<Record<string, number>>;
  readonly doSelectTab: (tabId: number, paneId?: PaneId) => Promise<TabSnapshot | null>;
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
  const ratioRef = useRef(0.5);
  const [focusedPane, setFocusedPane] = useState<PaneId>('left');
  const [leftActiveTabId, setLeftActiveTabId] = useState<number | null>(null);
  const [rightActiveTabId, setRightActiveTabId] = useState<number | null>(null);
  // 右栏独立工作区（J4：允许两栏不同工作区；初始镜像左栏，之后独立切换）
  const [rightWorkspaceId, setRightWorkspaceId] = useState(currentWorkspaceId);
  const focusedPaneRef = useRef<PaneId>('left');
  const [deferredPane, setDeferredPane] = useState<PaneId | null>(null);
  const restoringRef = useRef(false);

  const hydrate = useCallback(
    (layout: SessionLayout, restoredTabs: readonly TabSnapshot[]) => {
      ratioRef.current = layout.ratio;
      setRatio(layout.ratio);
      if (!layout.enabled) return;
      const left = restoredTabs.find((tab) => tab.active && tab.paneId !== 'right')?.id ?? null;
      const right = restoredTabs.find((tab) => tab.active && tab.paneId === 'right')?.id ?? null;
      const focus = layout.focusedPane;
      focusedPaneRef.current = focus;
      setFocusedPane(focus);
      setEnabled(true);
      setRightWorkspaceId(layout.right.workspaceId);
      setLeftActiveTabId(left);
      setRightActiveTabId(right);
      setActiveTabId(focus === 'left' ? left : right);
      const other = focus === 'left' ? 'right' : 'left';
      setDeferredPane((other === 'left' ? left : right) === null ? other : null);
    },
    [setActiveTabId],
  );

  const recordActiveTab = useCallback(
    (pane: PaneId, tabId: number | null) => {
      if (pane === 'right') {
        setRightActiveTabId(tabId);
      } else {
        setLeftActiveTabId(tabId);
      }
      if (tabId !== null) setDeferredPane((pending) => (pending === pane ? null : pending));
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
      // 右栏初始化（批 2 镜像当前工作区）：优先复用右栏已有标签，否则新建主页。
      // 2026-12-01 双栏跨栏缺陷修复：候选须既非另一栏活动标签，也未固定/冷冻
      // （固定/冷冻标签不可跨栏接管）；迁移确认后再记录右栏活动标签。
      const rightTabs = tabs.filter((t) => (t.workspaceId ?? 'default') === currentWorkspaceId);
      const candidate = rightTabs.find(
        (t) =>
          t.id !== activeTabId &&
          !t.active &&
          !t.pinned &&
          !t.frozen &&
          !t.url.startsWith('urchin://workspaces'),
      );
      if (candidate) {
        if (candidate.paneId === 'right') {
          await doSelectTab(candidate.id, 'right');
          setRightActiveTabId(candidate.id);
        } else {
          // 另一栏的非活动标签：主进程完成迁移后才会返回 paneId==='right'；
          // 未迁移成功时保持右栏空态（由后续恢复/新建补齐），
          // 避免把另一栏标签记成右栏活动标签。
          const confirmed = await doSelectTab(candidate.id, 'right');
          setRightActiveTabId(confirmed?.paneId === 'right' ? confirmed.id : null);
        }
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
    setDeferredPane(null);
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
    if (ratioRef.current === clamped) return;
    ratioRef.current = clamped;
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
          !t.url.startsWith('urchin://workspaces') &&
          // 2026-12-01 双栏跨栏缺陷修复：原条件 `t.paneId === 'right' || !t.active`
          // 会把另一栏的非活动标签纳入候选，随后 doSelectTab 试图把它搬到右栏；
          // 一旦主进程未迁移，渲染层却已把它记为右栏活动标签，右栏主页书签
          // 就导航到另一栏的标签上（网页画在另一栏）。此处只接受右栏标签，
          // 或另一栏中既非活动、也未固定/冷冻的标签（可被安全接管）。
          (t.paneId === 'right' || (!t.active && !t.pinned && !t.frozen)),
      );
      const last = lastActiveByWorkspaceRef.current?.[workspaceId];
      const target = list.find((tab) => tab.id === last) ?? list[0];
      if (target) {
        if (target.paneId === 'right') {
          await doSelectTab(target.id, 'right');
          setRightActiveTabId(target.id);
          return;
        }
        // 另一栏标签：主进程对「已 active」的标签只转移焦点、不迁移归属栏
        // （约定见 tab-manager-pane.test.ts），故只在该标签确实归属右栏后
        // 才把它记为右栏活动标签，避免右栏主页书签导航到另一栏的标签上。
        const confirmed = await doSelectTab(target.id, 'right');
        if (confirmed?.paneId === 'right') {
          setRightActiveTabId(confirmed.id);
          return;
        }
      }
      const windowId = await getCurrentWindowId();
      const restored = (await window.urchin.invoke('workspace.restoreTabs', {
        windowId,
        workspaceId,
        paneId: 'right',
      })) as { restored: boolean; activeTabId: number | null };
      if (restored?.restored && restored.activeTabId !== null) {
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

  const restoreDeferredPane = useCallback(
    async (pane: PaneId) => {
      if (deferredPane !== pane || restoringRef.current) return;
      restoringRef.current = true;
      try {
        const windowId = await getCurrentWindowId();
        const workspaceId = pane === 'left' ? currentWorkspaceId : rightWorkspaceId;
        const result = (await window.urchin.invoke('workspace.restoreTabs', {
          windowId,
          workspaceId,
          paneId: pane,
        })) as {
          restored: boolean;
          activeTabId: number | null;
        };
        if (result?.restored && result.activeTabId !== null) {
          recordActiveTab(pane, result.activeTabId);
          return;
        }
        // 2026-12-01 双栏跨栏缺陷修复：候选须未固定/冷冻，且迁移确认后才记录
        // 该栏活动标签；迁移未生效时不再把它记为本栏活动标签，避免后续
        // 书签导航落到另一栏的标签上。
        const tab = tabs.find(
          (candidate) =>
            !candidate.active &&
            !candidate.pinned &&
            !candidate.frozen &&
            (candidate.workspaceId ?? 'default') === workspaceId &&
            !candidate.url.startsWith('urchin://workspaces'),
        );
        if (tab) {
          // 迁移确认后才记录本栏活动标签（约定同 switchRightWorkspace）。
          const confirmed = await doSelectTab(tab.id, pane);
          if (confirmed != null && (confirmed.paneId ?? 'left') === pane) {
            recordActiveTab(pane, confirmed.id);
          }
          return;
        }
        await window.urchin.invoke('tab.create', {
          windowId,
          workspaceId,
          paneId: pane,
          url: 'urchin://newtab',
          active: true,
        });
      } finally {
        restoringRef.current = false;
      }
    },
    [currentWorkspaceId, deferredPane, doSelectTab, recordActiveTab, rightWorkspaceId, tabs],
  );

  return {
    enabled,
    hydrate,
    deferredPane,
    restoreDeferredPane,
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
