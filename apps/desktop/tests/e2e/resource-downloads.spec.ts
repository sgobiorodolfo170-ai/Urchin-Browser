import { test, electron } from './helpers/electron-test';
import { expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getStatusBarPage, waitForShellReady } from './helpers/status-bar';

test('资源弹窗批量分类下载、身份继承及收藏夹迁移', async () => {
  let inlineImage =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const files = {
    'clip.mp4': 'video',
    'image.svg': 'picture',
    'song.mp3': 'music',
    'setup.exe': 'app',
    'report.pdf': 'documents',
    'archive.zip': 'other',
  };
  const server = createServer((req, res) => {
    const name = req.url?.slice(1) ?? '';
    if (name === 'private.png') {
      if (
        !req.headers.cookie?.includes('resource_test=1') ||
        !req.headers.referer?.includes('/page')
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from(inlineImage, 'base64'));
      return;
    }
    if (name in files) {
      if (
        !req.headers.cookie?.includes('resource_test=1') ||
        !req.headers.referer?.includes('/page')
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${name}"`,
      });
      res.end(`resource:${name}`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'resource_test=1; Path=/',
    });
    res.end(
      `<title>资源下载验收</title>${Object.keys(files)
        .map((name) => `<a download href="/${name}">${name}</a>`)
        .join(
          '',
        )}<a download href="/private.png">private.png</a><video src="/live.m3u8"></video><img alt="inline" src="data:image/png;base64,${inlineImage}">`,
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const dataDir = mkdtempSync(join(tmpdir(), 'urchin-resource-e2e-'));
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
  try {
    inlineImage = await app.evaluate(({ nativeImage }) =>
      nativeImage
        .createFromBitmap(Buffer.from([20, 50, 100, 255]), { width: 1, height: 1 })
        .toPNG()
        .toString('base64'),
    );
    const shell = await app.firstWindow();
    await waitForShellReady(shell);
    const bar = await getStatusBarPage(app, 20000);
    await bar
      .getByRole('textbox', { name: '地址栏' })
      .fill(`http://127.0.0.1:${address.port}/page`);
    await bar.getByRole('textbox', { name: '地址栏' }).press('Enter');
    await expect(
      shell.getByRole('button', { name: /切换到标签.*资源下载验收/ }).first(),
    ).toBeVisible();
    const panelPromise = app.waitForEvent('window', {
      predicate: (page) => page.url().includes('mode=downloads'),
    });
    await bar.getByRole('button', { name: '下载', exact: true }).click();
    const panel = await panelPromise;
    await expect(panel.getByRole('tab', { name: '资源列表' })).toBeVisible();
    await expect(panel.getByLabel('选择 inline.png', { exact: true })).toHaveCount(0);
    await panel.getByLabel(/显示被过滤资源/).check();
    await expect(panel.getByLabel('选择 inline.png', { exact: true })).toBeEnabled();
    const remotePreview = panel.getByRole('button', { name: '预览 private.png', exact: true });
    await remotePreview.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        remotePreview
          .locator('img')
          .evaluateAll((images) =>
            images.some((image) => (image as HTMLImageElement).naturalWidth > 0),
          ),
      )
      .toBe(true);
    await remotePreview.click();
    await panel.screenshot({ path: join(dataDir, 'picture-preview.png') });
    await expect(panel.getByRole('dialog', { name: '图片预览' })).toBeVisible();
    await expect(panel.getByLabel('选择 private.png', { exact: true })).not.toBeChecked();
    await panel.getByLabel('关闭图片预览').click();
    const inlinePreview = panel.getByRole('button', { name: '预览 inline.png', exact: true });
    await inlinePreview.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        inlinePreview
          .locator('img')
          .evaluateAll((images) =>
            images.some((image) => (image as HTMLImageElement).naturalWidth > 0),
          ),
      )
      .toBe(true);

    await expect(panel.getByLabel('选择 clip.mp4', { exact: true })).toBeEnabled();
    await expect(panel.getByLabel('选择 live.m3u8', { exact: true })).toBeDisabled();
    await panel.screenshot({ path: join(dataDir, 'resources.png') });
    await panel.getByText('选择当前分类', { exact: false }).click();
    await panel.getByRole('button', { name: '下载所选资源' }).click();
    await expect(panel.getByRole('tab', { name: '下载列表' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    for (const [name, category] of Object.entries(files)) {
      if (category === 'picture') continue; // 图片走批量套图重命名，见下方断言
      const path = join(dataDir, 'data', 'downloads', category, name);
      await expect
        .poll(() => existsSync(path) && readFileSync(path, 'utf8'))
        .toBe(`resource:${name}`);
    }
    // 批量套图命名：页面标题 + 两位序号（快照顺序 image.svg → private → inline）
    const galleryPath = (seq: number, ext: string): string =>
      join(
        dataDir,
        'data',
        'downloads',
        'picture',
        `资源下载验收${String(seq).padStart(2, '0')}.${ext}`,
      );
    await expect
      .poll(() => existsSync(galleryPath(1, 'svg')) && readFileSync(galleryPath(1, 'svg'), 'utf8'))
      .toBe('resource:image.svg');
    await expect
      .poll(
        () =>
          existsSync(galleryPath(2, 'png')) &&
          readFileSync(galleryPath(2, 'png')).toString('base64'),
      )
      .toBe(inlineImage);
    await expect
      .poll(
        () =>
          existsSync(galleryPath(3, 'png')) &&
          readFileSync(galleryPath(3, 'png')).toString('base64'),
      )
      .toBe(inlineImage);
    await expect(panel.locator('#dl-list .dl-item')).toHaveCount(8);
    await expect(panel.locator('[data-act=show]')).toHaveCount(8);
    await panel.screenshot({ path: join(dataDir, 'downloads.png') });
    await panel.getByRole('button', { name: '下载选项' }).click();
    await expect(panel.getByRole('menuitem', { name: '下载目录关联设置' })).toBeVisible();
    await panel.getByRole('button', { name: '关闭下载窗口' }).click();
    await bar.getByRole('button', { name: /收藏夹/, exact: true }).click();
    await expect
      .poll(() =>
        app
          .windows()
          .some((w) => w.url().includes('panel.html') && !w.url().includes('mode=downloads')),
      )
      .toBe(true);
    const bookmark = app
      .windows()
      .find((w) => w.url().includes('panel.html') && !w.url().includes('mode=downloads'))!;
    await expect(bookmark.getByRole('button', { name: '下载列表', exact: true })).toHaveCount(0);
    console.log('[resource-preview-proof]', dataDir);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
