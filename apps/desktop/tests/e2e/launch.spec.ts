import { test, electron } from './helpers/electron-test';
/**
 * E2E 测试：v0.1 关键路径
 * 依据：07-立项准备 §2.6 D5 / 05-路线图 v0.1 验收 / ADR-008 W6
 *
 * 覆盖路径：
 * 1. 启动 Electron 并显示主窗口
 * 2. 新建标签
 * 3. 导航到 URL
 * 4. 关闭标签
 *
 * 注意：AI 摘要路径依赖真实 Provider + API key，v0.1 E2E 暂不覆盖，
 * 由单元测试（provider-e2e.test.ts）验证 Orchestrator ↔ Provider SDK 集成。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getOmniboxPage, getStatusBarPage, setMainWindowSize } from './helpers/status-bar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** 启动 Electron 应用并返回 Playwright 页面 */
async function launchApp(): Promise<{
  electronApp: ElectronApplication;
  window: Page;
  userDataDir: string;
}> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-'));

  const electronApp = await electron.launch({
    cwd: appPath,
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: userDataDir,
      URCHIN_TEST_DATA_DIR: join(userDataDir, 'data'),
      NODE_OPTIONS: '',
    },
    timeout: 30_000,
  });

  // 等待第一个窗口出现
  const window = await electronApp.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  // 与 CI runner 同尺寸（1024×720）：布局类回归只在窄窗口复现
  await setMainWindowSize(electronApp);

  // W7+ UI：标签列表在右侧栏内，默认折叠为图标条。
  // E2E 关键路径依赖「新建标签」按钮，先展开右侧栏暴露标签操作区。
  // 折叠/展开按钮已移除，双击右侧边栏空白处展开。
  await window.locator('[aria-label="右侧边栏"]').first().dblclick();
  await window
    .getByRole('button', { name: '新建标签' })
    .waitFor({ state: 'visible', timeout: 15_000 });

  return { electronApp, window, userDataDir };
}

test.describe('v0.1 关键路径', () => {
  // 每个用例用 try/finally 收口 Electron 实例：断言失败时若不 close，进程会留在 worker 里
  // 占满 CPU/内存，把同一 worker 的后续用例拖成超时（2026-11-09 CI：前一个用例 30s 失败后，
  // 下一个用例连 [aria-label="右侧边栏"] 都点不到）。
  test('启动 Electron 并显示主窗口', async () => {
    const { electronApp, window } = await launchApp();
    try {
      // 验证窗口标题（按 locale 显示中文「顽童浏览器」或英文「Urchin Browser」）
      await expect(window).toHaveTitle(/Urchin Browser|顽童浏览器/i);

      // 验证根容器渲染
      await expect(window.locator('#root')).toBeVisible();

      // 验证 Tab Bar 渲染（新建标签按钮存在）
      await expect(window.getByRole('button', { name: '新建标签' })).toBeVisible({
        timeout: 15_000,
      });

      // 主页按钮紧邻地址栏刷新按钮，侧栏原位置保留功能扩展占位。
      const statusBar = await getStatusBarPage(electronApp);
      const reload = statusBar.getByRole('button', { name: '刷新', exact: true });
      const home = statusBar.getByRole('button', { name: '主页', exact: true });
      await expect(home).toBeVisible();
      expect(
        await reload.evaluate((button) => button.nextElementSibling?.getAttribute('aria-label')),
      ).toBe('主页');
      const sidebar = window.locator('[aria-label="左侧边栏"]');
      await expect(sidebar.getByRole('button', { name: '主页', exact: true })).toHaveCount(0);
      await expect(sidebar.getByRole('button', { name: '功能扩展（开发中）' })).toBeDisabled();

      await home.click();
      await expect
        .poll(() =>
          electronApp.evaluate(({ BrowserWindow }) => {
            const owner = BrowserWindow.getAllWindows().find((candidate) => {
              try {
                const url = new URL(candidate.webContents.getURL());
                return url.pathname.endsWith('/index.html') && !url.searchParams.has('view');
              } catch {
                return false;
              }
            });
            return owner?.isFocused() ?? false;
          }),
        )
        .toBe(true);
    } finally {
      await electronApp.close();
    }
  });

  test('新建标签', async () => {
    const { electronApp, window } = await launchApp();
    try {
      // 初始标签数量
      const initialTabs = await window.locator('[aria-label="关闭标签"]').count();

      // 点击新建标签按钮
      await window.getByRole('button', { name: '新建标签' }).click();

      // 等待新标签出现（关闭按钮数量增加）
      await expect(window.locator('[aria-label="关闭标签"]')).toHaveCount(initialTabs + 1, {
        timeout: 10_000,
      });
    } finally {
      await electronApp.close();
    }
  });

  test('外部链接逐个新建标签并保留原标签', async () => {
    const { electronApp, window } = await launchApp();
    try {
      const tabs = window.locator('[aria-label="关闭标签"]');
      const initialTabs = await tabs.count();
      // 直接触发主进程的第二实例入口，避免操作系统默认浏览器关联影响日常实例。
      for (const count of [1, 2]) {
        await electronApp.evaluate(({ app }, count) => {
          app.emit('second-instance', {}, [
            process.execPath,
            `https://example.com/?external=${count}`,
          ]);
        }, count);
        await expect(tabs).toHaveCount(initialTabs + count);
      }
    } finally {
      await electronApp.close();
    }
  });

  test('导航到 URL', async () => {
    const fixture = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>导航测试页面</title><p>Navigation fixture</p>');
    });
    const { electronApp, window } = await launchApp();
    try {
      await new Promise<void>((resolve, reject) => {
        fixture.once('error', reject);
        fixture.listen(0, '127.0.0.1', resolve);
      });
      const addressInfo = fixture.address();
      if (!addressInfo || typeof addressInfo === 'string') throw new Error('导航测试服务未就绪');
      const fixtureUrl = `http://127.0.0.1:${addressInfo.port}/fixture`;
      // 等待应用就绪
      await expect(window.getByRole('button', { name: '新建标签' })).toBeVisible({
        timeout: 15_000,
      });

      // 在地址栏输入 URL 并提交（内部页地址栏在主窗口；导航到外部页后状态栏悬浮层出现）
      const omniboxPage = await getOmniboxPage(electronApp, window);
      const omniboxInput = omniboxPage.getByRole('textbox', { name: '地址栏' });
      await omniboxInput.fill(fixtureUrl);
      await omniboxInput.press('Enter');

      // 验证地址栏更新为新 URL（导航完成后悬浮层地址栏显示新 URL）
      const statusBar = await getStatusBarPage(electronApp);
      await expect(statusBar.getByRole('textbox', { name: '地址栏' })).toHaveValue(fixtureUrl, {
        timeout: 15_000,
      });
      // 建议仅来自历史/书签：地址变更并不等于加载完成或历史已入库。
      await expect
        .poll(() =>
          statusBar.evaluate(async (url) => {
            const result = (await globalThis.window.urchin.invoke('history.search', {
              query: url,
              limit: 10,
            })) as { entries: { url: string }[] };
            return result.entries.some((entry) => entry.url === url);
          }, fixtureUrl),
        )
        .toBe(true);
      const address = statusBar.getByRole('textbox', { name: '地址栏' });
      await address.click({ position: { x: 20, y: 10 } });
      await expect
        .poll(() =>
          address.evaluate((el: HTMLInputElement) => ({
            start: el.selectionStart,
            coversEnd: el.selectionEnd === el.value.length,
          })),
        )
        .toEqual({ start: 0, coversEnd: true });
      // 再次点击释放全选，允许用户定位光标和选择局部文字。
      await address.click({ position: { x: 40, y: 10 } });
      await expect
        .poll(() =>
          address.evaluate(
            (el: HTMLInputElement) =>
              el.selectionStart === 0 && el.selectionEnd === el.value.length,
          ),
        )
        .toBe(false);
      await address.press('End');
      await address.press('Shift+ArrowLeft');
      await expect
        .poll(() =>
          address.evaluate(
            (el: HTMLInputElement) => (el.selectionEnd ?? 0) - (el.selectionStart ?? 0),
          ),
        )
        .toBe(1);
      // 模拟从网页返回地址栏：系统窗口焦点与 DOM 焦点都应重新进入编辑。
      await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((win) => win.getBrowserView())
          ?.focus();
      });
      await address.blur();
      await address.click({ position: { x: 20, y: 10 } });
      await expect
        .poll(() =>
          address.evaluate(
            (el: HTMLInputElement) =>
              el.selectionStart === 0 && el.selectionEnd === el.value.length,
          ),
        )
        .toBe(true);
      // Retype as a real user edit; fill(sameValue) may not emit React onChange.
      await address.fill('');
      await address.pressSequentially(new URL(fixtureUrl).host);
      const suggestion = statusBar.getByRole('button').filter({ hasText: fixtureUrl }).first();
      await expect(suggestion).toBeVisible();
      await suggestion.click();
      await expect(address).not.toBeFocused();
      await expect(address).toHaveValue(fixtureUrl);
    } finally {
      try {
        await electronApp.close();
      } finally {
        fixture.closeAllConnections();
        if (fixture.listening) await new Promise<void>((resolve) => fixture.close(() => resolve()));
      }
    }
  });

  test('工作区标签视频不自动播放', async () => {
    test.setTimeout(60_000);
    const fixture = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html>
        <title>autoplay-fixture</title>
        <video id="video" muted autoplay loop controls width="320" height="180"></video>
        <script>
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const ctx = canvas.getContext('2d');
          const stream = canvas.captureStream(12);
          const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
          const chunks = [];
          recorder.ondataavailable = (event) => chunks.push(event.data);
          recorder.onstop = () => {
            clearInterval(timer);
            stream.getTracks().forEach((track) => track.stop());
            const video = document.getElementById('video');
            video.src = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
            video.play().then(() => {
              window.__autoplayResult = { played: true, paused: video.paused };
            }).catch((error) => {
              window.__autoplayResult = { played: false, paused: video.paused, error: error.name };
            });
          };
          const draw = () => {
            ctx.fillStyle = '#2563eb';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          };
          draw();
          const timer = setInterval(draw, 50);
          recorder.start();
          setTimeout(() => recorder.stop(), 600);
        </script>`);
    });
    const { electronApp, window } = await launchApp();
    try {
      await new Promise<void>((resolve, reject) => {
        fixture.once('error', reject);
        fixture.listen(0, '127.0.0.1', resolve);
      });
      const addressInfo = fixture.address();
      if (!addressInfo || typeof addressInfo === 'string') throw new Error('视频测试服务未就绪');
      const url = `http://127.0.0.1:${addressInfo.port}/autoplay`;
      const { windowId } = (await window.evaluate(async () => {
        return globalThis.window.urchin.invoke('window.getCurrent', {});
      })) as { windowId: number };
      await window.evaluate(
        async ({ windowId: id, url: target }) => {
          await globalThis.window.urchin.invoke('tab.create', {
            windowId: id,
            url: target,
            active: true,
          });
        },
        { windowId, url },
      );

      const readResult = () =>
        electronApp.evaluate(({ webContents }, target) => {
          const wc = webContents.getAllWebContents().find((item) => item.getURL() === target);
          return wc?.executeJavaScript('window.__autoplayResult ?? null', true) as Promise<{
            played: boolean;
            paused: boolean;
            error?: string;
          } | null>;
        }, url);
      await expect
        .poll(readResult, { timeout: 15_000 })
        .toEqual(expect.objectContaining({ played: false, paused: true }));
    } finally {
      try {
        await electronApp.close();
      } finally {
        fixture.closeAllConnections();
        if (fixture.listening) await new Promise<void>((resolve) => fixture.close(() => resolve()));
      }
    }
  });

  test('下载位置为空时自动保存到数据目录 downloads', async () => {
    const fixture = createServer((req, res) => {
      if (req.url === '/download') {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', 'attachment; filename="fallback.txt"');
        res.end('fallback download');
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><a id="download" href="/download">download</a>');
    });
    const { electronApp, window } = await launchApp();
    try {
      await new Promise<void>((resolve, reject) => {
        fixture.once('error', reject);
        fixture.listen(0, '127.0.0.1', resolve);
      });
      const addressInfo = fixture.address();
      if (!addressInfo || typeof addressInfo === 'string') throw new Error('下载测试服务未就绪');
      const url = `http://127.0.0.1:${addressInfo.port}/page`;
      const { windowId } = (await window.evaluate(async () => {
        return globalThis.window.urchin.invoke('window.getCurrent', {});
      })) as { windowId: number };
      await window.evaluate(
        async ({ windowId: id, url: target }) => {
          await globalThis.window.urchin.invoke('tab.create', {
            windowId: id,
            url: target,
            active: true,
          });
        },
        { windowId, url },
      );
      await expect
        .poll(() =>
          electronApp.evaluate(({ webContents }, target) => {
            const wc = webContents.getAllWebContents().find((item) => item.getURL() === target);
            return wc
              ? !wc.isLoading() &&
                  wc.executeJavaScript("!!document.getElementById('download')", true)
              : false;
          }, url),
        )
        .toBe(true);
      await electronApp.evaluate(({ webContents }, target) => {
        const wc = webContents.getAllWebContents().find((item) => item.getURL() === target)!;
        void wc.executeJavaScript("document.getElementById('download').click()", true);
      }, url);

      await expect
        .poll(async () => {
          const result = (await window.evaluate(async () => {
            return globalThis.window.urchin.invoke('download.list', {});
          })) as { downloads: { filename: string; state: string; savePath: string }[] };
          return result.downloads.find(
            (item) => item.filename === 'fallback.txt' && item.state === 'completed',
          )?.savePath;
        })
        .toBeTruthy();
      const result = (await window.evaluate(async () => {
        return globalThis.window.urchin.invoke('download.list', {});
      })) as { downloads: { filename: string; state: string; savePath: string }[] };
      const savePath = result.downloads.find((item) => item.filename === 'fallback.txt')!.savePath;
      expect(basename(dirname(savePath))).toBe('downloads');
      expect(readFileSync(savePath, 'utf8')).toBe('fallback download');
    } finally {
      try {
        await electronApp.close();
      } finally {
        fixture.closeAllConnections();
        if (fixture.listening) await new Promise<void>((resolve) => fixture.close(() => resolve()));
      }
    }
  });

  test('关闭标签', async () => {
    const { electronApp, window } = await launchApp();
    try {
      // 等待应用就绪
      await expect(window.getByRole('button', { name: '新建标签' })).toBeVisible({
        timeout: 15_000,
      });

      // 先新建一个标签确保至少有 2 个标签（关闭后仍剩 1 个）
      await window.getByRole('button', { name: '新建标签' }).click();
      await expect(window.locator('[aria-label="关闭标签"]')).toHaveCount(2, {
        timeout: 10_000,
      });

      // 关闭第二个标签
      const closeButtons = window.locator('[aria-label="关闭标签"]');
      await closeButtons.nth(1).click();

      // 验证标签数量减少
      await expect(window.locator('[aria-label="关闭标签"]')).toHaveCount(1, {
        timeout: 10_000,
      });
    } finally {
      await electronApp.close();
    }
  });
});

test('地址栏原生粘贴并转到菜单确实发出导航', async () => {
  const { electronApp } = await launchApp();
  try {
    const bar = await getStatusBarPage(electronApp);
    await bar.getByRole('textbox', { name: '地址栏' }).click();
    // 触发实际 context-menu 监听器，并执行实际菜单项的回调；避免测试操作系统菜单坐标。
    await electronApp.evaluate(({ BrowserWindow, Menu, clipboard }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Urchin Status Bar');
      if (!win) throw new Error('status bar missing');
      win.focus();
      const original = Menu.buildFromTemplate;
      const previousClipboard = clipboard.readText();
      clipboard.writeText('https://example.com/paste-go-regression');
      Menu.buildFromTemplate = (template) => {
        const item = template.find((entry) => entry.label?.startsWith('粘贴并转到'));
        if (!item || typeof item.click !== 'function') throw new Error('paste-and-go missing');
        const menu = original(template);
        item.click(menu.items[0]!, win, { triggeredByAccelerator: false });
        menu.popup = () => {
          /* 不打开 OS 菜单，直接执行原生菜单回调。 */
        };
        return menu;
      };
      try {
        win.webContents.emit(
          'context-menu',
          {},
          { isEditable: true, editFlags: { canCut: true, canCopy: true, canPaste: true } },
        );
      } finally {
        Menu.buildFromTemplate = original;
        clipboard.writeText(previousClipboard);
      }
    });
    await expect
      .poll(async () => bar.getByRole('textbox', { name: '地址栏' }).inputValue())
      .toContain('example.com/paste-go-regression');
  } finally {
    await electronApp.close();
  }
});

test('截图覆盖整个显示器，窗口预选与背景保持相同坐标', async () => {
  const { electronApp } = await launchApp();
  try {
    const bar = await getStatusBarPage(electronApp);
    await bar.evaluate(() => window.urchin.invoke('screenshot.capture', {}));
    const capture = electronApp.windows().find((p) => p.url().includes('capture-overlay'));
    if (!capture) throw new Error('capture overlay missing');
    const display = await electronApp.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
    const viewport = await capture.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    expect(viewport).toEqual({ width: display.width, height: display.height });
    const image = await capture
      .locator('#screen')
      .evaluate((el: HTMLImageElement) => ({ width: el.naturalWidth, height: el.naturalHeight }));
    expect(image.width / image.height).toBeCloseTo(viewport.width / viewport.height, 3);
  } finally {
    await electronApp.close();
  }
});

test('主线程无响应时关闭有期限且不遗留本测试进程', async () => {
  test.skip(process.platform !== 'win32', 'Windows 原生输入法阻塞的回收回归');
  const { electronApp } = await launchApp();
  const child = electronApp.process();
  await electronApp.evaluate(() => {
    const nativeProcess = process as NodeJS.Process & { hang(): void };
    setTimeout(() => nativeProcess.hang(), 100);
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const startedAt = Date.now();
  await electronApp.close();
  expect(Date.now() - startedAt).toBeLessThan(10_000);
  await expect
    .poll(() => {
      return child.exitCode !== null || child.signalCode !== null;
    })
    .toBe(true);
});
