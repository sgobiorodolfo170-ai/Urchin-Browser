import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as yauzl from 'yauzl';
import type { MediaComponentState } from '@urchin/ipc-contract';

export const MEDIA_RELEASE = {
  version: '9.1',
  url: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  source: 'https://github.com/GyanD/codexffmpeg/releases/tag/9.1',
};
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
/** Extract only two executables and licensing metadata; never honor archive paths. */
export async function extractMediaZip(archive: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  await new Promise<void>((resolve, reject) =>
    yauzl.open(archive, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error('无法读取媒体组件'));
        return;
      }
      let failed = false;
      const fail = (reason: unknown): void => {
        if (failed) return;
        failed = true;
        zip.close();
        reject(reason instanceof Error ? reason : new Error('组件解包失败'));
      };
      zip.on('error', fail);
      zip.on('end', () => resolve());
      zip.on('entry', (entry: yauzl.Entry) => {
        const match = /(?:^|\/)bin\/(ffmpeg\.exe|ffprobe\.exe)$/.exec(entry.fileName);
        const license = /(?:^|\/)(LICENSE|COPYING|README)(?:\.[^/]*)?$/i.exec(entry.fileName);
        if (!match && !license) {
          zip.readEntry();
          return;
        }
        if (entry.uncompressedSize > 250 * 1024 * 1024) {
          fail(new Error('媒体组件文件过大'));
          return;
        }
        const name = match?.[1] ?? `${license?.[1]?.toUpperCase()}.txt`;
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(streamError);
            return;
          }
          void pipeline(stream, createWriteStream(join(destination, name), { flags: 'wx' })).then(
            () => zip.readEntry(),
            fail,
          );
        });
      });
      zip.readEntry();
    }),
  );
}
export class MediaComponent {
  private status: MediaComponentState = {
    state: process.platform === 'win32' && process.arch === 'x64' ? 'missing' : 'unsupported',
    version: MEDIA_RELEASE.version,
    receivedBytes: 0,
    totalBytes: 0,
  };
  private initializing?: Promise<void>;
  private installing?: Promise<void>;
  private controller?: AbortController;
  readonly directory: string;
  constructor(
    dataDir: string,
    private readonly fetcher: typeof fetch,
    private readonly release = MEDIA_RELEASE,
  ) {
    this.status.version = release.version;
    this.directory = join(dataDir, 'tools', 'media', release.version);
  }
  async state(): Promise<MediaComponentState> {
    this.initializing ??= this.inspect();
    await this.initializing;
    return { ...this.status };
  }
  private async inspect(): Promise<void> {
    if (this.status.state === 'unsupported') return;
    try {
      const record = JSON.parse(await readFile(join(this.directory, 'installed.json'), 'utf8')) as {
        archive?: string;
        ffmpeg?: string;
        ffprobe?: string;
      };
      if (record.archive !== this.release.sha256 || !record.ffmpeg || !record.ffprobe) return;
      if (
        (await hashFile(join(this.directory, 'ffmpeg.exe'))) !== record.ffmpeg ||
        (await hashFile(join(this.directory, 'ffprobe.exe'))) !== record.ffprobe
      ) {
        this.status.state = 'error';
        this.status.error = '媒体组件校验失败，请重新安装';
        return;
      }
      this.status.state = 'ready';
    } catch {
      /* Component has not been installed. */
    }
  }
  async executable(): Promise<string> {
    if ((await this.state()).state !== 'ready') throw new Error('请先安装媒体下载组件');
    return join(this.directory, 'ffmpeg.exe');
  }
  async install(): Promise<MediaComponentState> {
    await this.state();
    if (this.status.state === 'ready' || this.status.state === 'unsupported' || this.installing)
      return { ...this.status };
    this.status = {
      ...this.status,
      state: 'installing',
      error: undefined,
      receivedBytes: 0,
      totalBytes: 0,
    };
    this.installing = this.performInstall()
      .catch((error: unknown) => {
        this.status.state = 'error';
        this.status.error =
          error instanceof Error &&
          /SHA-256|组件过大|文件过大|解包|读取媒体组件/.test(error.message)
            ? `媒体组件安装失败：${error.message}`
            : '媒体组件安装失败，请检查网络或磁盘后重试';
      })
      .finally(() => {
        this.installing = undefined;
      });
    return { ...this.status };
  }
  private async performInstall(): Promise<void> {
    const root = join(this.directory, '..');
    await mkdir(root, { recursive: true });
    const staging = await mkdtemp(join(root, '.install-'));
    const archive = join(staging, 'media.zip');
    this.controller = new AbortController();
    const timer = setTimeout(() => this.controller?.abort(), 300000);
    try {
      const response = await this.fetcher(this.release.url, { signal: this.controller.signal });
      if (!response.ok || !response.body) throw new Error('下载组件失败');
      this.status.totalBytes = Number(response.headers.get('content-length')) || 0;
      const hash = createHash('sha256');
      const meter = new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          this.status.receivedBytes += chunk.length;
          hash.update(chunk);
          callback(
            this.status.receivedBytes > 200 * 1024 * 1024 ? new Error('组件过大') : null,
            chunk,
          );
        },
      });
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
        meter,
        createWriteStream(archive, { flags: 'wx' }),
      );
      if (hash.digest('hex') !== this.release.sha256) throw new Error('组件 SHA-256 不匹配');
      const extracted = join(staging, 'files');
      await extractMediaZip(archive, extracted);
      const ffmpeg = await hashFile(join(extracted, 'ffmpeg.exe'));
      const ffprobe = await hashFile(join(extracted, 'ffprobe.exe'));
      await writeFile(
        join(extracted, 'installed.json'),
        JSON.stringify({
          archive: this.release.sha256,
          ffmpeg,
          ffprobe,
          source: this.release.source,
        }),
      );
      // Existing broken installations are retained for diagnosis, never overwritten in place.
      try {
        await stat(this.directory);
        await rename(this.directory, `${this.directory}.old-${Date.now()}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await rename(extracted, this.directory);
      this.status.state = 'ready';
    } finally {
      clearTimeout(timer);
      await unlink(archive).catch(() => undefined);
    }
  }
  async dispose(): Promise<void> {
    this.controller?.abort();
    await this.installing;
  }
}
