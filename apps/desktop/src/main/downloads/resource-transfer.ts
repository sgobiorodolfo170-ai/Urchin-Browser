import type { WebContents } from 'electron';
import type { DownloadManager } from './download-manager';
import type { PageResource } from '@urchin/ipc-contract';

/** 批量套图重命名后的资源：saveAs 存在时作为落盘名，覆盖服务器文件名。 */
export type NamedResource = PageResource & { saveAs?: string };

export interface ResourceTransfer {
  id: string;
  filename?: string;
  category: PageResource['category'];
  finish: () => void;
}
const pending = new Map<string, ResourceTransfer>();
export function takeResourceTransfer(
  contentsId: number | undefined,
  url: string,
): ResourceTransfer | undefined {
  const key = `${contentsId}:${url}`;
  const transfer = pending.get(key);
  pending.delete(key);
  return transfer;
}

/** Three transfers at a time; Chromium retains session cookies, redirects and range resume. */
export class ResourceDownloadQueue {
  private running = 0;
  private jobs: (() => void)[] = [];
  private active = new Set<string>();
  private stopping = false;
  constructor(
    private readonly manager: DownloadManager,
    private readonly streamDownload?: (
      contents: WebContents,
      resource: PageResource,
      id: string,
    ) => Promise<void>,
  ) {}
  shutdown(): void {
    this.stopping = true;
    this.jobs = [];
  }

  enqueue(contents: WebContents, resources: NamedResource[], ephemeral = false): number {
    let accepted = 0;
    for (const resource of resources) {
      const key = `${contents.id}:${resource.url}`;
      if (
        this.active.size >= 300 ||
        this.active.has(key) ||
        (resource.stream && !this.streamDownload)
      )
        continue;
      this.active.add(key);
      accepted++;
      const item = this.manager.create(
        {
          filename: resource.saveAs ?? resource.name,
          url: resource.url,
          savePath: '',
          totalBytes: 0,
        },
        ephemeral,
      );
      this.manager.update(item.id, { state: 'queued' });
      let cancelled = false;
      this.manager.bindControl(item.id, {
        cancel: () => {
          cancelled = true;
        },
        pause: () => {
          throw new Error('排队任务暂不支持暂停');
        },
        resume: () => {
          throw new Error('任务尚未开始');
        },
      });
      this.jobs.push(() => {
        if (cancelled) {
          this.active.delete(key);
          this.manager.unbindControl(item.id);
          this.running--;
          this.pump();
          return;
        }
        let settled = false;
        const timeout: { handle?: ReturnType<typeof setTimeout> } = {};
        const finish = (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout.handle);
          if (this.manager.get(item.id)?.state === 'interrupted')
            this.manager.unbindControl(item.id);
          pending.delete(key);
          this.active.delete(key);
          this.running--;
          this.pump();
        };
        if (contents.isDestroyed()) {
          this.manager.update(item.id, { state: 'interrupted' });
          finish();
          return;
        }
        if (resource.stream && this.streamDownload) {
          void this.streamDownload(contents, resource, item.id)
            .catch(() => {
              if (this.manager.get(item.id))
                this.manager.update(item.id, { state: 'interrupted', error: '媒体下载失败' });
            })
            .finally(finish);
          return;
        }
        pending.set(key, {
          id: item.id,
          category: resource.category,
          filename:
            resource.saveAs ?? (resource.url.startsWith('blob:') ? resource.name : undefined),
          finish,
        });
        timeout.handle = setTimeout(() => {
          if (!pending.has(key)) return;
          if (this.manager.get(item.id)?.state !== 'cancelled')
            this.manager.update(item.id, { state: 'interrupted' });
          this.manager.unbindControl(item.id);
          finish();
        }, 30000);
        try {
          contents.downloadURL(resource.url, { headers: { Referer: contents.getURL() } });
        } catch {
          this.manager.update(item.id, { state: 'interrupted' });
          finish();
        }
      });
    }
    this.pump();
    return accepted;
  }
  private pump(): void {
    while (!this.stopping && this.running < 3 && this.jobs.length) {
      this.running++;
      this.jobs.shift()?.();
    }
  }
}
