import type { TabManager } from '../tabs/tab-manager';
import type { PaneId } from '../tabs/types';

export interface SavedWorkspaceTab {
  url: string;
  title: string;
  active: boolean;
  paneId?: PaneId;
  /**
   * 归属窗口（2026-12-03 多窗口还原；仅主进程懒恢复消费，不进 TabManager.create）。
   * 恢复期由 window-session 写为本轮运行时 windowId；保存合并进主窗口的
   * pending 条目不带该字段（任何窗口可消费）。落盘值只为恢复期重映射用。
   */
  windowId?: number;
  /**
   * 固定态（2026-11-29 持久化：重启不清零）；缺省 false。
   * 启动恢复与 workspace.restoreTabs 共用本类型，两条路径行为一致。
   */
  pinned?: boolean;
  /** 冷冻态（2026-11-29 持久化）；缺省 false。 */
  frozen?: boolean;
}

export function restoreSavedTabs(
  tabs: TabManager,
  saved: readonly SavedWorkspaceTab[],
  windowId: number,
  workspaceId: string,
  paneId: PaneId = 'left',
): number | null {
  // 豁免页（2026-12-05 用户指令）：功能页（内部页 / genoffice / 功能服务标签）
  // 不会被冻结，历史会话里遗留的 frozen 记录视为已解冻——照常参与活动页挑选
  // 与初始加载（defer 会因冻结被 setFrozen 拒而留下永不加载的空壳）。
  const isExempt = (url: string): boolean => tabs.isMaintenanceExempt({ viewKind: 'browser', url });
  const liveTabs = saved.filter((tab) => !tab.frozen || isExempt(tab.url));
  const preferred =
    liveTabs.find((tab) => tab.active && tab.paneId === paneId) ??
    liveTabs.find((tab) => tab.active) ??
    liveTabs[0];
  const createdIds: number[] = [];
  /** 已建标签与其应恢复的固定/冷冻态（顺序与 saved 对齐）。 */
  const restored: { id: number; pinned: boolean; frozen: boolean }[] = [];
  let activeTabId: number | null = null;
  try {
    for (const tab of saved) {
      const exempt = isExempt(tab.url);
      const created = tabs.create({
        windowId,
        workspaceId,
        paneId,
        url: tab.url,
        active: false,
        deferInitialLoad: tab.frozen === true && !exempt,
        // Chromium 对 muted autoplay 有豁免，恢复标签需在首个真实页面输入前显式禁播。
        blockAutoplayUntilUserGesture: true,
      });
      createdIds.push(created.id);
      restored.push({ id: created.id, pinned: tab.pinned === true, frozen: tab.frozen === true });
      if (tab === preferred) activeTabId = created.id;
    }
    if (activeTabId !== null) tabs.setActive(activeTabId);
    // 固定/冷冻在激活落位之后应用；冷冻标签不参与活动页选择，
    // 恢复时也不加载网页，随后直接结束渲染进程。
    // 豁免标签的 setFrozen(true) 由 TabManager 静默拒绝（见 setFrozen 注释）。
    for (const item of restored) {
      if (item.pinned) tabs.setPinned(item.id, true);
      if (item.frozen) tabs.setFrozen(item.id, true);
    }
    return activeTabId;
  } catch (error) {
    for (const tabId of createdIds.reverse()) tabs.remove(tabId);
    throw error;
  }
}
