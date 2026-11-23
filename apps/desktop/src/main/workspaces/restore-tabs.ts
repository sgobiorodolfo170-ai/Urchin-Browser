import type { TabManager } from '../tabs/tab-manager';
import type { PaneId } from '../tabs/types';

export interface SavedWorkspaceTab {
  url: string;
  title: string;
  active: boolean;
  paneId?: PaneId;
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
      if (tab === preferred) activeTabId = created.id;
    }
    if (activeTabId !== null) tabs.setActive(activeTabId);
    return activeTabId;
  } catch (error) {
    for (const tabId of createdIds.reverse()) tabs.remove(tabId);
    throw error;
  }
}
