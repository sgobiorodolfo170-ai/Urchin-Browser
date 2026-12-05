/** 固定、有界的真实页面读取；不复用会记录URL/原始内容的旧抽取入口。 */
import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { EryaResourceRef } from '../../shared/erya-contract';
import type { WebTargetSnapshot } from './web-automation';
interface PageTab {
  webContents: WebContents;
  workspaceId: string;
  windowId: string;
  kind: 'web';
}
const SCRIPT =
  '(()=>{const node=document.querySelector("article, main")||document.body;return node && typeof node.innerText==="string"?node.innerText.slice(0,16000):"";})()';
export class EryaPageDomain {
  private readonly epochs = new WeakMap<WebContents, { revision: string }>();
  constructor(
    private readonly host: { profileId: () => string; tabFor: (id: string) => PageTab | undefined },
    private readonly timeoutMs = 5000,
  ) {}
  resource(tabId: string) {
    const tab = this.host.tabFor(tabId);
    if (tab?.kind !== 'web' || tab.webContents.isDestroyed()) return null;
    try {
      if (!['http:', 'https:'].includes(new URL(tab.webContents.getURL()).protocol)) return null;
    } catch {
      return null;
    }
    let epoch = this.epochs.get(tab.webContents);
    if (!epoch) {
      epoch = { revision: randomUUID() };
      this.epochs.set(tab.webContents, epoch);
      const rotate = () => {
        epoch!.revision = randomUUID();
      };
      tab.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame) rotate();
      });
      tab.webContents.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
        if (isMainFrame) rotate();
      });
      tab.webContents.on('render-process-gone', rotate);
      tab.webContents.once('destroyed', rotate);
    }
    return {
      ref: {
        resourceType: 'tab' as const,
        resourceId: tabId,
        scope: 'workspace' as const,
        resourceRevision: epoch.revision,
      },
      profileId: this.host.profileId(),
      workspaceId: tab.workspaceId,
      windowId: tab.windowId,
    };
  }
  /** 只读文档身份：与 readPage 共用同一导航 epoch，供网页观察服务解析目标。 */
  document(tabId: string): WebTargetSnapshot | null {
    const current = this.resource(tabId);
    const tab = this.host.tabFor(tabId);
    if (!current || !tab) return null;
    let origin: string;
    try {
      origin = new URL(tab.webContents.getURL()).origin;
    } catch {
      return null;
    }
    return {
      resource: current.ref,
      profileId: current.profileId,
      workspaceId: current.workspaceId,
      windowId: current.windowId,
      tabId,
      origin,
      frameRef: 'main',
      documentRevision: current.ref.resourceRevision,
      webContents: tab.webContents,
    };
  }
  async readPage(ref: EryaResourceRef, signal: AbortSignal) {
    const before = this.resource(ref.resourceId),
      tab = this.host.tabFor(ref.resourceId);
    if (
      !before ||
      !tab ||
      ref.resourceType !== 'tab' ||
      ref.scope !== 'workspace' ||
      before.ref.resourceRevision !== ref.resourceRevision
    )
      throw Error('REVISION_CONFLICT');
    if (signal.aborted) throw Error('CANCELLED');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Error('TOOL_FAILED')), this.timeoutMs);
        abort = () => reject(Error('CANCELLED'));
        signal.addEventListener('abort', abort, { once: true });
      });
      const text: unknown = await Promise.race([
        tab.webContents.executeJavaScript(SCRIPT, false),
        interrupted,
      ]);
      const after = this.resource(ref.resourceId),
        current = this.host.tabFor(ref.resourceId);
      if (signal.aborted) throw Error('CANCELLED');
      if (
        !after ||
        current?.webContents !== tab.webContents ||
        JSON.stringify(after) !== JSON.stringify(before)
      )
        throw Error('REVISION_CONFLICT');
      if (typeof text !== 'string' || text.length > 16000) throw Error('TOOL_FAILED');
      return { resource: before.ref, text };
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
}
