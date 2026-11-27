import { webContents } from 'electron';
import type { IpcMain, WebContents } from 'electron';
import { registerHandler, type PageResource } from '@urchin/ipc-contract';
import type { TabManager } from '../tabs';
import type { DownloadManager } from './download-manager';
import { normalizeResources, RESOURCE_SCAN_SCRIPT } from './resource-discovery';
import { ResourceDownloadQueue } from './resource-transfer';

export function registerResourceHandlers(deps: {
  ipcMain: IpcMain;
  tabManager: TabManager;
  manager: DownloadManager;
  open: (tabId: number) => void;
}): void {
  const snapshots = new Map<number, { url: string; resources: PageResource[] }>();
  const queue = new ResourceDownloadQueue(deps.manager);
  const requireContents = (tabId: number): WebContents => {
    const tab = deps.tabManager.getTab(tabId);
    const wc = tab?.webContents;
    const contents =
      wc && 'id' in wc && typeof wc.id === 'number' ? webContents.fromId(wc.id) : undefined;
    if (!contents || contents.isDestroyed()) throw new Error('网页已关闭');
    return contents;
  };
  registerHandler(deps.ipcMain, 'download.open', (req) => {
    requireContents(req.tabId);
    deps.open(req.tabId);
    return { ok: true as const };
  });
  registerHandler(deps.ipcMain, 'download.scan', async (req) => {
    const contents = requireContents(req.tabId);
    const pageUrl = contents.getURL();
    if (!/^https?:\/\//i.test(pageUrl)) return { resources: [] };
    const frames = contents.mainFrame.framesInSubtree.slice(0, 50);
    const results = await Promise.allSettled(
      frames.map((frame) =>
        Promise.race([
          frame.executeJavaScript(RESOURCE_SCAN_SCRIPT),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error('资源探测超时')), 8000);
            timer.unref();
          }),
        ]),
      ),
    );
    if (results.length && results.every((result) => result.status === 'rejected'))
      throw new Error('资源探测失败，请等待网页加载后重试');
    if (contents.isDestroyed() || contents.getURL() !== pageUrl)
      throw new Error('页面已跳转，请重新探测');
    const resources = normalizeResources(
      results.flatMap((result) =>
        result.status === 'fulfilled' && Array.isArray(result.value)
          ? (result.value as unknown[])
          : [],
      ),
    );
    if (snapshots.size >= 20) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(req.tabId, { url: pageUrl, resources });
    return { resources };
  });
  registerHandler(deps.ipcMain, 'download.start', (req) => {
    const contents = requireContents(req.tabId);
    const snapshot = snapshots.get(req.tabId);
    if (snapshot?.url !== contents.getURL()) throw new Error('页面已变化，请重新探测');
    const ids = new Set(req.ids);
    const selected = snapshot.resources.filter((resource) => ids.has(resource.id));
    if (selected.length !== ids.size) throw new Error('资源列表已变化，请重新选择');
    const accepted = queue.enqueue(contents, selected);
    return { accepted, skipped: ids.size - accepted };
  });
}
