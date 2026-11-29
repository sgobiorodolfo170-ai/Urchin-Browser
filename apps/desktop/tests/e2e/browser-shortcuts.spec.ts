import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { electron } from './helpers/electron-test';
import { getOmniboxPage, waitForShellReady } from './helpers/status-bar';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function invokeInPage(page: Page, channel: string, req: unknown = {}): Promise<unknown> {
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

async function tabList(shell: Page) {
  const windowId = await shell.evaluate(async () => {
    const urchin = (
      window as unknown as {
        urchin: { invoke: (channel: string, req: unknown) => Promise<unknown> };
      }
    ).urchin;
    return ((await urchin.invoke('window.getCurrent', {})) as { windowId: number }).windowId;
  });
  return (await invokeInPage(shell, 'tab.list', { windowId })) as {
    tabs: { id: number; active: boolean; url: string; workspaceId: string }[];
  };
}

async function sendNativeKey(
  app: ElectronApplication,
  url: string,
  keyCode: string,
  modifiers: ('control' | 'alt' | 'shift')[] = [],
): Promise<void> {
  await app.evaluate(
    ({ webContents }, input) => {
      const target = webContents.getAllWebContents().find((item) => item.getURL() === input.url);
      if (!target) throw new Error('target webContents not found');
      target.sendInputEvent({
        type: 'keyDown',
        keyCode: input.keyCode,
        modifiers: input.modifiers,
      });
      target.sendInputEvent({ type: 'keyUp', keyCode: input.keyCode, modifiers: input.modifiers });
    },
    { url, keyCode, modifiers },
  );
}

test('原生网页快捷键打开页内查找并操作焦点栏标签和工作区', async () => {
  const appPath = resolve(__dirname, '..', '..');
  const root = mkdtempSync(join(tmpdir(), 'urchin-e2e-shortcuts-'));
  const file = join(root, 'find.html');
  writeFileSync(file, '<h1>alpha needle omega</h1>');
  const url = pathToFileURL(file).href;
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
    const shell = await app.firstWindow();
    await shell.waitForLoadState('domcontentloaded');
    await waitForShellReady(shell);
    const initial = await tabList(shell);
    const active = initial.tabs.find((tab) => tab.active)!;
    await invokeInPage(shell, 'tab.loadUrl', { tabId: active.id, url });
    await expect
      .poll(() => app.windows().find((page) => page.url() === url) !== undefined)
      .toBe(true);
    const nativePage = app.windows().find((page) => page.url() === url)!;
    const overlay = await getOmniboxPage(app, shell);

    await nativePage.bringToFront();
    await nativePage.locator('h1').click();
    await sendNativeKey(app, url, 'F', ['control']);
    const findInput = overlay.getByRole('textbox', { name: '页内查找' });
    await expect(findInput).toBeVisible();
    await findInput.fill('needle');
    const findResult = await overlay.evaluate(async () => {
      const urchin = (
        window as unknown as {
          urchin: { invoke: (channel: string, req: unknown) => Promise<unknown> };
        }
      ).urchin;
      return urchin.invoke('ui.find.query', { query: 'needle', forward: true });
    });
    expect(findResult).toMatchObject({ ok: true });
    await findInput.press('Escape');
    await expect(findInput).toBeHidden();

    await nativePage.bringToFront();
    await sendNativeKey(app, url, 'T', ['control']);
    await expect.poll(async () => (await tabList(shell)).tabs.length).toBe(2);
    const newTab = (await tabList(shell)).tabs.find((tab) => tab.active)!;
    expect(newTab.workspaceId).toBe('default');
    const newTabActive = newTab.id;
    await shell.bringToFront();
    await app.evaluate(({ webContents }, targetUrl) => {
      const target = webContents.getAllWebContents().find((item) => item.getURL() === targetUrl);
      target?.send('urchin:browser-shortcut', { type: 'next-tab' });
    }, shell.url());
    await expect
      .poll(async () => (await tabList(shell)).tabs.find((tab) => tab.active)?.id)
      .not.toBe(newTabActive);
    await sendNativeKey(app, shell.url(), 'W', ['control']);
    await expect.poll(async () => (await tabList(shell)).tabs.length).toBe(1);

    await shell.evaluate(() => {
      const w = window as unknown as {
        urchin: { on: (channel: string, callback: () => void) => () => void };
        __shortcutWorkspaceChanged?: Promise<void>;
      };
      w.__shortcutWorkspaceChanged = new Promise<void>((resolve) => {
        const off = w.urchin.on('workspace:changed', () => {
          off();
          resolve();
        });
      });
    });
    const created = (await invokeInPage(shell, 'workspace.create', {
      name: '快捷键工作区',
      color: 'green',
    })) as { workspace: { id: string } };
    await shell.evaluate(async () => {
      const w = window as unknown as { __shortcutWorkspaceChanged?: Promise<void> };
      await w.__shortcutWorkspaceChanged;
    });
    await shell.bringToFront();
    await sendNativeKey(app, shell.url(), '2', ['control', 'alt']);
    await expect
      .poll(async () => (await tabList(shell)).tabs.find((tab) => tab.active)?.workspaceId)
      .toBe(created.workspace.id);
    await sendNativeKey(app, shell.url(), '1', ['control', 'alt']);
    await expect
      .poll(async () => (await tabList(shell)).tabs.find((tab) => tab.active)?.workspaceId)
      .toBe('default');
    await sendNativeKey(app, shell.url(), 'Right', ['control', 'alt']);
    await expect
      .poll(async () => (await tabList(shell)).tabs.find((tab) => tab.active)?.workspaceId)
      .toBe(created.workspace.id);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
