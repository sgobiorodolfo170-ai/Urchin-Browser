import { previewResource } from './resource-preview';
import { webContents, net } from 'electron';
import type { IpcMain, WebContents } from 'electron';
import { INCOGNITO_WORKSPACE_ID, registerHandler, type PageResource } from '@urchin/ipc-contract';
import type { TabManager } from '../tabs';
import type { DownloadManager } from './download-manager';
import {
  galleryBatchRename,
  normalizeResources,
  pickPageTitle,
  RESOURCE_SCAN_SCRIPT,
  ResourceHistory,
} from './resource-discovery';
import { MediaComponent } from './media-component';
import { MediaDownloads } from './media-download';
import { ResourceDownloadQueue } from './resource-transfer';

export function registerResourceHandlers(deps: {
  ipcMain: IpcMain;
  tabManager: TabManager;
  manager: DownloadManager;
  getDataDir: () => string;
  open: (tabId: number) => void;
}): () => Promise<void> {
  const history = new ResourceHistory();
  const previewCache = new Map<string, string>();
  let previewRunning = 0;
  const previewWaiters: (() => void)[] = [];
  const snapshots = new Map<number, { url: string; title: string; resources: PageResource[] }>();
  const component = new MediaComponent(deps.getDataDir(), (url, options) =>
    net.fetch(url instanceof URL ? url.toString() : url, options),
  );
  const media = new MediaDownloads(deps.manager, component, deps.getDataDir);
  const queue = new ResourceDownloadQueue(deps.manager, (contents, resource, id) =>
    media.run(contents, resource, id),
  );
  registerHandler(deps.ipcMain, 'download.mediaState', () => component.state());
  registerHandler(deps.ipcMain, 'download.installMedia', () => component.install());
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
    for (const key of previewCache.keys())
      if (key.startsWith(contents.id + ':')) previewCache.delete(key);
    const cleaned = history.clean(pageUrl, resources);
    // 页面标题在扫描时定格进快照，供批量套图下载命名使用；
    // 探查范围含页面内临时网页（iframe/内嵌 viewer 等子框架）：主框架优先，子框架兜底
    const titleResults = await Promise.allSettled(
      frames.map((frame) =>
        Promise.race([
          frame.executeJavaScript('document.title'),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error('标题探查超时')), 2000);
            timer.unref();
          }),
        ]),
      ),
    );
    const title = pickPageTitle(
      titleResults.map((r) => (r.status === 'fulfilled' ? r.value : '')),
    ).slice(0, 300);
    snapshots.set(req.tabId, { url: pageUrl, title, resources: cleaned });
    return { resources: cleaned };
  });
  registerHandler(deps.ipcMain, 'download.preview', async (req) => {
    const contents = requireContents(req.tabId);
    const snapshot = snapshots.get(req.tabId);
    const resource = snapshot?.resources.find((r) => r.id === req.id);
    if (resource?.category !== 'picture' || snapshot?.url !== contents.getURL())
      throw Error('资源列表已变化，请重新探索');
    const cacheKey = contents.id + ':' + snapshot.url + ':' + resource.id;
    if (previewCache.has(cacheKey)) return { dataUrl: previewCache.get(cacheKey) };
    if (previewWaiters.length >= 50) return {};
    if (previewRunning >= 3) await new Promise<void>((resolve) => previewWaiters.push(resolve));
    else previewRunning++;
    try {
      if (contents.isDestroyed() || contents.getURL() !== snapshot.url) return {};
      const dataUrl = await previewResource(contents, resource).catch(() => undefined);
      if (
        contents.isDestroyed() ||
        contents.getURL() !== snapshot.url ||
        snapshots.get(req.tabId) !== snapshot
      )
        return {};
      if (dataUrl) {
        if (previewCache.size >= 100) previewCache.delete(previewCache.keys().next().value!);
        previewCache.set(cacheKey, dataUrl);
      }
      return { dataUrl };
    } finally {
      const next = previewWaiters.shift();
      if (next) next();
      else previewRunning--;
    }
  });
  registerHandler(deps.ipcMain, 'download.start', async (req) => {
    const contents = requireContents(req.tabId);
    const snapshot = snapshots.get(req.tabId);
    if (snapshot?.url !== contents.getURL()) throw new Error('页面已变化，请重新探测');
    const ids = new Set(req.ids);
    const selected = snapshot.resources.filter((resource) => ids.has(resource.id));
    if (selected.length !== ids.size) throw new Error('资源列表已变化，请重新选择');
    if (selected.some((resource) => resource.stream) && (await component.state()).state !== 'ready')
      throw new Error('请先安装媒体下载组件，再下载 HLS/DASH');
    const accepted = queue.enqueue(
      contents,
      galleryBatchRename(snapshot.title, selected),
      deps.tabManager.getTab(req.tabId)?.workspaceId === INCOGNITO_WORKSPACE_ID,
    );
    return { accepted, skipped: ids.size - accepted };
  });
  return async () => {
    queue.shutdown();
    await media.dispose();
    await component.dispose();
  };
}
