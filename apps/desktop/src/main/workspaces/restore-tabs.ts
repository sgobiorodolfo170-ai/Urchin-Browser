import type { TabManager } from '../tabs/tab-manager';
import type { PaneId } from '../tabs/types';

export interface SavedWorkspaceTab {
  url: string;
  title: string;
  active: boolean;
  paneId?: PaneId;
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
  const liveTabs = saved.filter((tab) => !tab.frozen);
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
      const created = tabs.create({
        windowId,
        workspaceId,
        paneId,
        url: tab.url,
        active: false,
        deferInitialLoad: tab.frozen === true,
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
