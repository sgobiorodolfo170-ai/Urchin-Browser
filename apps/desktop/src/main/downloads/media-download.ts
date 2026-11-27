import { spawn, type ChildProcess } from 'node:child_process';
import { stat, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import type { PageResource } from '@urchin/ipc-contract';
import type { DownloadManager } from './download-manager';
import type { MediaComponent } from './media-component';
import { reserveDownloadPath, releaseDownloadPath } from './download-paths';
import { createMediaProxy } from './media-proxy';

export class MediaDownloads {
  private readonly children = new Set<ChildProcess>();
  private tail: Promise<void> = Promise.resolve();
  private stopping = false;
  constructor(
    private readonly manager: DownloadManager,
    private readonly component: MediaComponent,
    private readonly getDataDir: () => string,
  ) {}
  /** Media tasks are serialized to bound CPU, disk and network load. */
  run(contents: WebContents, resource: PageResource, id: string): Promise<void> {
    const job = this.tail.then(() => this.perform(contents, resource, id));
    this.tail = job.catch(() => undefined);
    return job;
  }
  private async perform(contents: WebContents, resource: PageResource, id: string): Promise<void> {
    if (this.stopping || this.manager.get(id)?.state === 'cancelled') return;
    let savePath = '';
    let partPath = '';
    let child: ChildProcess | undefined;
    let cancelled = false;
    try {
      const executable = await this.component.executable();
      savePath = reserveDownloadPath(
        join(this.getDataDir(), 'downloads', resource.category === 'music' ? 'music' : 'video'),
        `${resource.name.replace(/\.(m3u8|mpd)$/i, '') || 'media'}.${resource.category === 'music' ? 'mka' : 'mkv'}`,
      );
      partPath = `${savePath}.part`;
      this.manager.update(id, {
        filename: savePath.split(/[\\/]/).pop() ?? 'media.mkv',
        savePath,
        state: 'progressing',
        engine: 'media',
        resumable: false,
      });
      const session = contents.session;
      const referer = contents.getURL();
      const proxy = await createMediaProxy(resource.url, (url, options) =>
        session.fetch(url instanceof URL ? url.toString() : url, {
          ...options,
          headers: {
            ...Object.fromEntries(new Headers(options?.headers).entries()),
            Referer: referer,
          },
        }),
      );
      try {
        child = spawn(
          executable,
          [
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-n',
            '-protocol_whitelist',
            'http,tcp,crypto',
            '-rw_timeout',
            '60000000',
            '-i',
            proxy.url,
            ...(resource.category === 'music' ? [] : ['-map', '0:v:0?']),
            '-map',
            '0:a:0?',
            '-c',
            'copy',
            '-f',
            'matroska',
            '-progress',
            'pipe:1',
            partPath,
          ],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        this.children.add(child);
        this.manager.bindControl(id, {
          pause: () => {
            throw new Error('媒体合并任务暂不支持暂停，可取消后重新下载');
          },
          resume: () => {
            throw new Error('媒体任务请重新探索后下载');
          },
          cancel: () => {
            cancelled = true;
            child?.kill();
          },
        });
        child.stdout?.on('data', (chunk: Buffer) => {
          const matches = chunk.toString().match(/total_size=(\d+)/g);
          const value = Number(matches?.at(-1)?.split('=')[1]);
          if (Number.isFinite(value) && value >= 0 && this.manager.get(id))
            this.manager.update(id, { receivedBytes: value });
        });
        let diagnostic = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          diagnostic = (diagnostic + chunk.toString()).slice(-4096);
        });
        const code = await new Promise<number | null>((resolve, reject) => {
          child!.once('error', reject);
          child!.once('exit', resolve);
        });
        if (cancelled) return;
        if (
          code !== 0 ||
          /Error during demuxing|HTTP error|Error when loading|Invalid data found/.test(diagnostic)
        )
          throw new Error(proxy.error() ?? '媒体下载或合并失败，请检查链接、登录状态和格式支持');
        const info = await stat(partPath);
        if (!info.size) throw new Error('媒体文件为空');
        await rename(partPath, savePath);
        this.manager.update(id, {
          state: 'completed',
          receivedBytes: info.size,
          totalBytes: info.size,
          error: undefined,
        });
      } finally {
        await proxy.close();
      }
    } catch (error) {
      if (!cancelled && this.manager.get(id))
        this.manager.update(id, {
          state: 'interrupted',
          resumable: false,
          error: error instanceof Error ? error.message.slice(0, 1000) : '媒体下载失败',
        });
    } finally {
      if (child) this.children.delete(child);
      this.manager.unbindControl(id);
      releaseDownloadPath(savePath);
      if (partPath) await unlink(partPath).catch(() => undefined);
    }
  }
  async dispose(): Promise<void> {
    this.stopping = true;
    for (const child of this.children) child.kill();
    await this.tail;
  }
}
