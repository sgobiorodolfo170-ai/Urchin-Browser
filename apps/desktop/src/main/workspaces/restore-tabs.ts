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
  const preferred =
    saved.find((tab) => tab.active && tab.paneId === paneId) ??
    saved.find((tab) => tab.active) ??
    saved[0];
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
      });
      createdIds.push(created.id);
      restored.push({ id: created.id, pinned: tab.pinned === true, frozen: tab.frozen === true });
      if (tab === preferred) activeTabId = created.id;
    }
    if (activeTabId !== null) tabs.setActive(activeTabId);
    // 固定/冷冻在激活落位之后应用（2026-11-29 持久化：重启不清零）。
    // 顺序不可颠倒：冷冻会拦截 setActive（不可激活约束），先设冷冻的
    // 活动标签将永远无法落位。先激活、后冷冻 = 冷冻的活动标签恢复后
    // 保持活动态，与保存前的展示状态完全一致（切走后仍不可再激活）。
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
