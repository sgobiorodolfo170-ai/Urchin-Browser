import type { WebContents } from 'electron';
import type { DownloadManager } from './download-manager';
import type { PageResource } from '@urchin/ipc-contract';

export interface ResourceTransfer {
  id: string;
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
  constructor(private readonly manager: DownloadManager) {}
  enqueue(contents: WebContents, resources: PageResource[]): number {
    let accepted = 0;
    for (const resource of resources) {
      const key = `${contents.id}:${resource.url}`;
      if (this.active.size >= 300 || this.active.has(key) || resource.stream) continue;
      this.active.add(key);
      accepted++;
      const item = this.manager.create({
        filename: resource.name,
        url: resource.url,
        savePath: '',
        totalBytes: 0,
      });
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
        pending.set(key, { id: item.id, category: resource.category, finish });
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
    while (this.running < 3 && this.jobs.length) {
      this.running++;
      this.jobs.shift()?.();
    }
  }
}
