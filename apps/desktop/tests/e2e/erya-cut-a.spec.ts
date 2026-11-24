/** CUT-A 观察已装配旧入口与现役 Pi 用户路径；不发送模型请求。 */
import { test, electron } from './helpers/electron-test';
import { expect } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOmniboxPage, waitForShellReady } from './helpers/status-bar';

function cleanupRoot(root: string): void {
  const actual = realpathSync(root);
  const withinTemp = relative(realpathSync(tmpdir()), actual);
  if (actual !== root || !withinTemp || withinTemp.startsWith('..') || isAbsolute(withinTemp)) {
    throw new Error('Runtime fixture cleanup escaped temporary directory');
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

test('CUT-A: Pi 用户入口完成连接而不调用已注册的旧 AI 表面', async () => {
  test.setTimeout(150_000);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-cut-a-runtime-')));
  const app = await electron
    .launch({
      cwd: resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
      args: ['.'],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PLAYWRIGHT: '1',
        URCHIN_TEST_USER_DATA: join(root, 'userData'),
        URCHIN_TEST_DATA_DIR: join(root, 'data'),
        NODE_OPTIONS: '',
      },
      timeout: 30_000,
    })
    .catch((error: unknown) => {
      cleanupRoot(root);
      throw error;
    });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await waitForShellReady(page);
    const registered = await app.evaluate(({ ipcMain }) => {
      // 只用于测试观察：不改变 handler 结果，不记录参数/凭据/正文。
      // Electron 私有注册表若变化则显式失败，不把缺失观察能力当零调用。
      const ipc = ipcMain as typeof ipcMain & {
        _invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
        cutACounts?: Record<string, number>;
      };
      if (!(ipc._invokeHandlers instanceof Map)) throw new Error('IPC audit unavailable');
      const counts: Record<string, number> = {};
      ipc.cutACounts = counts;
      const names = [...ipc._invokeHandlers.keys()].filter(
        (name) =>
          name.startsWith('ai.') ||
          name.startsWith('provider.') ||
          name === 'pi.providers' ||
          name.startsWith('pihost.'),
      );
      for (const name of names) {
        const handler = ipc._invokeHandlers.get(name)!;
        counts[name] = 0;
        ipc._invokeHandlers.set(name, (...args) => {
          counts[name] = (counts[name] ?? 0) + 1;
          return handler(...args);
        });
      }
      return names.sort();
    });
    expect(registered).toEqual(
      expect.arrayContaining([
        'ai.agent.start',
        'ai.agent.abort',
        'ai.chat.start',
        'ai.chat.abort',
        'ai.screenshot',
        'ai.uploadFile',
        'ai.setWorkdir',
        'pihost.launch',
        'pihost.status',
      ]),
    );
    const omnibox = await getOmniboxPage(app, page);
    await omnibox.getByRole('button', { name: 'AI 助手（开发中）' }).click();
    await page.locator('button[aria-label="pi"]').first().click();
    await expect
      .poll(
        async () =>
          app.evaluate(async ({ webContents }) => {
            for (const wc of webContents.getAllWebContents()) {
              if (!/^http:\/\/127\.0\.0\.1:\d+/.test(wc.getURL())) continue;
              try {
                if (await wc.executeJavaScript('!!document.querySelector(".bar-item-conn.ok")'))
                  return true;
              } catch {
                /* 页面尚在加载。 */
              }
            }
            return false;
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    const counts = await app.evaluate(
      ({ ipcMain }) =>
        (ipcMain as typeof ipcMain & { cutACounts: Record<string, number> }).cutACounts,
    );
    expect(counts['pihost.launch']).toBeGreaterThan(0);
    const old = Object.entries(counts).filter(([name]) => !name.startsWith('pihost.'));
    expect(old.length).toBeGreaterThan(7);
    expect(old.every(([, count]) => count === 0)).toBe(true);
    console.log('CUT-A channel-only observation:', JSON.stringify(counts));
  } finally {
    await app.close();
    cleanupRoot(root);
  }
});
