import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { electron } from './helpers/electron-test';
import { getOmniboxPage, waitForShellReady } from './helpers/status-bar';

const __dirname = dirname(fileURLToPath(import.meta.url));

function isMainUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.searchParams.get('view') === null &&
      (parsed.protocol === 'urchin:' || parsed.pathname.endsWith('/index.html'))
    );
  } catch {
    return false;
  }
}

async function invokeInPage(
  page: import('@playwright/test').Page,
  channel: string,
  req: unknown = {},
): Promise<unknown> {
  return page.evaluate(
    ({ channel: name, req: payload }) => {
      const urchin = (
        window as unknown as {
          urchin: { invoke: (ch: string, value: unknown) => Promise<unknown> };
        }
      ).urchin;
      return urchin.invoke(name, payload);
    },
    { channel, req },
  );
}

test('每个浏览器窗口使用独立的悬浮状态栏与悬浮球', async () => {
  const appPath = resolve(__dirname, '..', '..');
  const root = mkdtempSync(join(tmpdir(), 'urchin-e2e-status-multi-'));
  const firstFile = join(root, 'first.html');
  const secondFile = join(root, 'second.html');
  writeFileSync(firstFile, '<title>first-window</title><h1>first</h1>');
  writeFileSync(secondFile, '<title>second-window</title><h1>second</h1>');
  const firstUrl = pathToFileURL(firstFile).href;
  const secondUrl = pathToFileURL(secondFile).href;
  const app = await electron.launch({
    cwd: appPath,
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: join(root, 'userData'),
      URCHIN_TEST_DATA_DIR: join(root, 'data'),
      URCHIN_LOG_LEVEL: 'info',
      NODE_OPTIONS: '',
    },
    timeout: 30_000,
  });

  try {
    const first = await app.firstWindow();
    await first.waitForLoadState('domcontentloaded');
    await waitForShellReady(first);
    const firstTabs = (await invokeInPage(first, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; active: boolean }[];
    };
    const firstActive = firstTabs.tabs.find((tab) => tab.active)!;
    await invokeInPage(first, 'tab.loadUrl', { tabId: firstActive.id, url: firstUrl });
    await invokeInPage(first, 'window.createWithUrl', { url: secondUrl });

    await expect.poll(() => app.windows().filter((page) => isMainUrl(page.url())).length).toBe(2);
    const second = app.windows().find((page) => page !== first && isMainUrl(page.url()))!;
    await second.waitForLoadState('domcontentloaded');
    await waitForShellReady(second);

    const firstOverlay = await getOmniboxPage(app, first);
    const secondOverlay = await getOmniboxPage(app, second);
    await expect(firstOverlay.getByRole('textbox', { name: '地址栏' })).toHaveValue(
      new RegExp('first\\.html'),
    );
    await expect(secondOverlay.getByRole('textbox', { name: '地址栏' })).toHaveValue(
      new RegExp('second\\.html'),
    );
    const firstOwner = new URL(firstOverlay.url()).searchParams.get('windowId');
    const secondOwner = new URL(secondOverlay.url()).searchParams.get('windowId');
    expect(firstOwner).not.toBeNull();
    expect(secondOwner).not.toBeNull();
    expect(firstOwner).not.toBe(secondOwner);

    await app.evaluate(({ BrowserWindow }, url) => {
      const owner = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === url);
      owner?.close();
    }, second.url());
    await expect
      .poll(
        () =>
          app
            .windows()
            .filter((page) => new URL(page.url()).searchParams.get('windowId') === secondOwner)
            .length,
      )
      .toBe(0);
    await expect(firstOverlay.getByRole('textbox', { name: '地址栏' })).toBeVisible();
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
