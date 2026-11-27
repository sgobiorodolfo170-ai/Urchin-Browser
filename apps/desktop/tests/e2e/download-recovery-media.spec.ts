import { test, electron } from './helpers/electron-test';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import {
  mkdtempSync,
  readFileSync,
  existsSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, extname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { MEDIA_RELEASE } from '../../src/main/downloads/media-component';
import { getStatusBarPage, waitForShellReady } from './helpers/status-bar';

interface Item {
  id: string;
  filename: string;
  state: string;
  receivedBytes: number;
  savePath: string;
  resumable?: boolean;
  error?: string;
}
async function launch(dataDir: string): Promise<{ app: ElectronApplication; shell: Page }> {
  const app = await electron.launch({
    cwd: resolve('.'),
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: dataDir,
      URCHIN_TEST_DATA_DIR: dataDir,
      NODE_OPTIONS: '',
    },
  });
  await expect
    .poll(() =>
      app
        .windows()
        .some(
          (page) =>
            page.url().startsWith('file:') &&
            page.url().includes('/index.html') &&
            !page.url().includes('view='),
        ),
    )
    .toBe(true);
  const shell = app
    .windows()
    .find(
      (page) =>
        page.url().startsWith('file:') &&
        page.url().includes('/index.html') &&
        !page.url().includes('view='),
    )!;
  await waitForShellReady(shell);
  return { app, shell };
}
async function openPage(app: ElectronApplication, shell: Page, url: string): Promise<number> {
  const bar = await getStatusBarPage(app, 20000);
  await bar.getByRole('textbox', { name: '地址栏' }).fill(url);
  await bar.getByRole('textbox', { name: '地址栏' }).press('Enter');
  await expect(
    shell.getByRole('button', { name: /切换到标签.*Download Fixture/ }).first(),
  ).toBeVisible();
  return shell.evaluate(async () => {
    const result = (await window.urchin.invoke('tab.list', { windowId: 1 })) as {
      tabs: { id: number; active: boolean }[];
    };
    return result.tabs.find((tab) => tab.active)!.id;
  });
}
async function startResource(shell: Page, tabId: number, name: string): Promise<void> {
  await shell.evaluate(
    async ({ tabId, name }) => {
      const result = (await window.urchin.invoke('download.scan', { tabId })) as {
        resources: { id: string; name: string }[];
      };
      const resource = result.resources.find((resource) => resource.name === name);
      if (!resource) throw new Error(`Missing ${name}`);
      await window.urchin.invoke('download.start', { tabId, ids: [resource.id] });
    },
    { tabId, name },
  );
}
async function list(shell: Page): Promise<Item[]> {
  return shell.evaluate(
    async () =>
      ((await window.urchin.invoke('download.list', {})) as { downloads: Item[] }).downloads,
  );
}
async function listen(server: Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

test('普通文件跨重启续传并保留已完成下载历史', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'urchin-resume-'));
  const payload = Buffer.alloc(4 * 1024 * 1024, 0x42);
  let ranges = 0;
  const server = createServer((req, res) => {
    if (req.url === '/large.bin') {
      const offset = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
      if (offset) ranges++;
      res.writeHead(offset ? 206 : 200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="large.bin"',
        'Content-Length': payload.length - offset,
        'Accept-Ranges': 'bytes',
        ETag: '"fixture-v1"',
        ...(offset
          ? { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` }
          : {}),
      });
      let position = offset;
      const timer = setInterval(() => {
        const end = Math.min(position + 65536, payload.length);
        res.write(payload.subarray(position, end));
        position = end;
        if (position === payload.length) {
          clearInterval(timer);
          res.end();
        }
      }, 40);
      res.on('close', () => clearInterval(timer));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<title>Download Fixture</title><a download href="/large.bin">large.bin</a>');
    }
  });
  const origin = await listen(server);
  let app: ElectronApplication | undefined;
  try {
    let running = await launch(dataDir);
    app = running.app;
    const tabId = await openPage(app, running.shell, origin + '/page');
    await startResource(running.shell, tabId, 'large.bin');
    await expect
      .poll(async () => (await list(running.shell))[0]?.receivedBytes ?? 0)
      .toBeGreaterThan(65536);
    const initial = (await list(running.shell))[0]!;
    await running.shell.evaluate(
      async (id) => window.urchin.invoke('download.pause', { id }),
      initial.id,
    );
    await app.close();
    app = undefined;
    running = await launch(dataDir);
    app = running.app;
    const restored = (await list(running.shell)).find((item) => item.id === initial.id)!;
    expect(restored.state).toBe('interrupted');
    expect(restored.resumable).toBe(true);
    await running.shell.evaluate(
      async (id) => window.urchin.invoke('download.resume', { id }),
      initial.id,
    );
    await expect
      .poll(async () => (await list(running.shell)).find((item) => item.id === initial.id)?.state)
      .toBe('completed');
    expect(readFileSync(restored.savePath).equals(payload)).toBe(true);
    expect(ranges).toBeGreaterThan(0);
    await app.close();
    app = undefined;
    running = await launch(dataDir);
    app = running.app;
    expect((await list(running.shell)).find((item) => item.id === initial.id)?.state).toBe(
      'completed',
    );
  } finally {
    await app?.close();
    await close(server);
  }
});

test('普通 Blob 下载保持名称并写入分类目录', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'urchin-blob-'));
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<title>Download Fixture</title><body><script>const a=document.createElement("a");a.download="blob-note.txt";a.textContent="Blob";a.href=URL.createObjectURL(new Blob(["blob fixture content"],{type:"text/plain"}));document.body.append(a)</script>',
    );
  });
  const origin = await listen(server);
  const { app, shell } = await launch(dataDir);
  try {
    const tabId = await openPage(app, shell, origin + '/page');
    await startResource(shell, tabId, 'blob-note.txt');
    await expect.poll(async () => (await list(shell))[0]?.state).toBe('completed');
    const item = (await list(shell))[0]!;
    expect(item.savePath).toContain(join('downloads', 'documents'));
    expect(readFileSync(item.savePath, 'utf8')).toBe('blob fixture content');
    expect(item.filename).toBe('blob-note.txt');
    expect(item.resumable).toBe(false);
  } finally {
    await app.close();
    await close(server);
  }
});

test('可选组件支持带会话鉴权的 HLS/DASH 原编码合并', async () => {
  test.setTimeout(300000);
  const ffmpeg = process.env.URCHIN_QA_FFMPEG;
  test.skip(!ffmpeg, '媒体夹具需 URCHIN_QA_FFMPEG 指向本机 FFmpeg');
  const dataDir = mkdtempSync(join(tmpdir(), 'urchin-media-'));
  const fixtures = join(dataDir, 'fixtures');
  mkdirSync(fixtures);
  execFileSync(
    ffmpeg!,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x90:r=10',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      '-shortest',
      join(fixtures, 'source.mp4'),
    ],
    { windowsHide: true, cwd: fixtures },
  );
  execFileSync(
    ffmpeg!,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      join(fixtures, 'source.mp4'),
      '-c',
      'copy',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      join(fixtures, 'clip.m3u8'),
    ],
    { windowsHide: true, cwd: fixtures },
  );
  execFileSync(
    ffmpeg!,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      join(fixtures, 'source.mp4'),
      '-map',
      '0',
      '-c',
      'copy',
      '-f',
      'dash',
      join(fixtures, 'clip.mpd'),
    ],
    { windowsHide: true, cwd: fixtures },
  );
  if (!process.env.URCHIN_QA_INSTALL_MEDIA) {
    const target = join(dataDir, 'data', 'tools', 'media', MEDIA_RELEASE.version);
    mkdirSync(target, { recursive: true });
    const hashes: Record<string, string> = { archive: MEDIA_RELEASE.sha256 };
    for (const name of ['ffmpeg', 'ffprobe']) {
      const source = join(dirname(ffmpeg!), name + '.exe');
      copyFileSync(source, join(target, name + '.exe'));
      hashes[name] = createHash('sha256').update(readFileSync(source)).digest('hex');
    }
    writeFileSync(join(target, 'installed.json'), JSON.stringify(hashes));
  }
  let protectedRequests = 0;
  const server = createServer((req, res) => {
    const name = req.url?.slice(1) ?? '';
    if (name !== 'page') {
      if (
        !req.headers.cookie?.includes('media_fixture=1') ||
        !req.headers.referer?.endsWith('/page')
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      const path = join(fixtures, name);

      if (!existsSync(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      protectedRequests++;
      const mime =
        extname(name) === '.m3u8'
          ? 'application/vnd.apple.mpegurl'
          : extname(name) === '.mpd'
            ? 'application/dash+xml'
            : 'application/octet-stream';
      const bytes = readFileSync(path);
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length });
      res.end(bytes);
    } else {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'media_fixture=1; Path=/',
      });
      res.end(
        '<title>Download Fixture</title><a download href="/clip.m3u8">clip.m3u8</a><a download href="/clip.mpd">clip.mpd</a>',
      );
    }
  });
  const origin = await listen(server);
  const { app, shell } = await launch(dataDir);
  try {
    const tabId = await openPage(app, shell, origin + '/page');
    if (process.env.URCHIN_QA_INSTALL_MEDIA) {
      await shell.evaluate(
        async (tabId) => window.urchin.invoke('download.open', { tabId }),
        tabId,
      );
      await expect
        .poll(() => app.windows().some((page) => page.url().includes('mode=downloads')))
        .toBe(true);
      const panel = app.windows().find((page) => page.url().includes('mode=downloads'))!;
      await panel.getByRole('button', { name: '安装媒体下载组件', exact: true }).click();
      await expect(panel.getByText(/媒体下载组件已就绪/)).toBeVisible({ timeout: 240000 });
      await panel.screenshot({ path: join(dataDir, 'media-component-ready.png') });
    }
    for (const name of ['clip.m3u8', 'clip.mpd']) {
      await startResource(shell, tabId, name);
      await expect
        .poll(async () => (await list(shell))[0], { timeout: 30000 })
        .toMatchObject({ state: 'completed' });
      const item = (await list(shell))[0]!;
      const probe = JSON.parse(
        execFileSync(
          join(dirname(ffmpeg!), 'ffprobe.exe'),
          ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', item.savePath],
          { encoding: 'utf8', windowsHide: true },
        ),
      ) as { streams: { codec_type: string }[] };
      expect(probe.streams.map((stream) => stream.codec_type)).toEqual(
        expect.arrayContaining(['video', 'audio']),
      );
    }
    expect(protectedRequests).toBeGreaterThan(4);
  } finally {
    await app.close();
    await close(server);
  }
});
