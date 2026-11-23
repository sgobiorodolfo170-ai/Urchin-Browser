/**
 * 双栏布局 e2e 验证（批 2 修复后）
 *
 * 覆盖：切换双栏后两栏分别显示、右栏真实标签创建（WebContentsView 挂载）、
 * 右栏独立工作区切换（左栏工作区不受影响）、切回单栏焦点接管与标签保留。
 */
import { test, expect } from '@playwright/test';
import { electron } from './helpers/electron-test';
import { getOmniboxPage, waitForShellReady } from './helpers/status-bar';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function launchApp(): Promise<{
  app: ElectronApplication;
  window: Page;
  cleanup: () => Promise<void>;
}> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-split-'));
  const app = await electron.launch({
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
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return {
    app,
    window,
    cleanup: async () => {
      await app.close();
    },
  };
}

/** 在页面上下文调用 urchin IPC（类型断言与 workspaces.spec.ts 一致）。 */
async function invokeInPage(window: Page, channel: string, req: unknown = {}): Promise<unknown> {
  return window.evaluate(
    ({ channel: c, req: r }) => {
      const u = (
        window as unknown as {
          urchin: { invoke: (ch: string, rq: unknown) => Promise<unknown> };
        }
      ).urchin;
      return u.invoke(c, r);
    },
    { channel, req },
  );
}

test('双栏切换后两栏分别显示且右栏可独立切换工作区', async () => {
  const { window, cleanup } = await launchApp();
  try {
    await window.waitForTimeout(1800);

    // 预置第二个工作区，供右栏独立切换
    await invokeInPage(window, 'workspace.create', { name: '工作区B', color: 'green' });

    // 切双栏
    await window.getByLabel('切换为双栏布局').first().click();
    await window.waitForTimeout(1800);
    await window.screenshot({ path: 'tmp/split-after-enable.png' });

    const rightPane = await window.$('[data-pane="right"]');
    expect(rightPane).not.toBeNull();

    // 右栏应创建真实标签（WebContentsView 可挂载，不再 conversion failure）
    const tabs = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    console.log('[diag] tabs after split:', JSON.stringify(tabs.tabs));
    const rightTabs = tabs.tabs.filter((t) => t.paneId === 'right');
    expect(rightTabs.length).toBeGreaterThan(0);

    // 左栏不应空白（activeTab 有效）
    const leftHasContent = await window.evaluate(() => {
      const el = document.querySelector('[data-pane="left"]');
      return el ? el.querySelector('img, [class*="NewTab"], main *') !== null : false;
    });
    console.log('[diag] left has content:', leftHasContent);

    await window.screenshot({ path: 'tmp/split-verify.png' });

    const wsList = (await invokeInPage(window, 'workspace.list', {})) as {
      workspaces: { id: string; name: string }[];
    };
    const wsB = wsList.workspaces.find((w) => w.name === '工作区B');
    console.log('[diag] workspace B:', JSON.stringify(wsB));
    expect(wsB).toBeTruthy();

    // 展开右栏右侧栏，在 WorkspaceBar 选择工作区B（onSelectWorkspace = switchRightWorkspace）
    await window.locator('[data-pane="right"] [aria-label="右侧边栏"]').dblclick();
    await window.waitForTimeout(500);
    await window.getByRole('button', { name: '工作区B' }).first().click();
    await window.waitForTimeout(1000);
    await window.screenshot({ path: 'tmp/split-ws-switch.png' });

    // 验证右栏工作区 = B，左栏工作区 = default（不得同时切换）
    const after = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    const rightAfter = after.tabs.filter((t) => t.paneId === 'right');
    console.log('[diag] right tabs after ws switch:', JSON.stringify(rightAfter));
    if (wsB) {
      expect(rightAfter.some((t) => t.workspaceId === wsB.id)).toBe(true);
    }
    const leftAfter = after.tabs.filter((t) => t.paneId === 'left');
    console.log('[diag] left tabs after ws switch:', JSON.stringify(leftAfter));
    expect(leftAfter.every((t) => t.workspaceId === 'default')).toBe(true);

    // 切回单栏：splitLayout.enabled 变 false，右栏标签保留不关闭，焦点栏接管正常
    await window.getByLabel('切换为单栏布局').first().click();
    await window.waitForTimeout(1200);
    const single = (await invokeInPage(window, 'ui.splitLayout.get', {})) as { enabled: boolean };
    expect(single.enabled).toBe(false);
    const afterSingle = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    console.log('[diag] tabs after back to single:', JSON.stringify(afterSingle.tabs));
    // 右栏标签（含工作区B 的 id=3）应保留，不被关闭
    expect(afterSingle.tabs.some((t) => t.workspaceId === (wsB?.id ?? ''))).toBe(true);
    await window.screenshot({ path: 'tmp/split-back-single.png' });
  } finally {
    await cleanup();
  }
});

test('网页视图聚焦时地址栏跟随，且切回单栏后右栏网页仍挂载', async () => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>${req.url === '/right' ? 'Right' : 'Left'}</title><p>Pane</p>`);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const urls = {
      left: `http://127.0.0.1:${address.port}/left`,
      right: `http://127.0.0.1:${address.port}/right`,
    };
    const { app, window, cleanup } = await launchApp();
    try {
      await waitForShellReady(window);
      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      const { tab: leftTab } = (await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'left',
        url: urls.left,
        active: true,
      })) as { tab: { id: number } };
      await window.getByLabel('切换为双栏布局').click();
      const right = window.locator('[data-pane="right"]');
      await expect(right).toBeVisible();
      await expect
        .poll(async () => {
          const { tabs } = (await invokeInPage(window, 'tab.list', { windowId })) as {
            tabs: { id: number; paneId?: string; active: boolean }[];
          };
          return tabs.find((tab) => tab.paneId === 'right' && tab.active)?.id;
        })
        .toBeDefined();
      const { tab: rightTab } = (await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'right',
        url: urls.right,
        active: true,
      })) as { tab: { id: number } };

      const omniboxPage = await getOmniboxPage(app, window);
      const addressBar = omniboxPage.getByRole('textbox', { name: '地址栏' });
      const left = window.locator('[data-pane="left"]');
      await expect(left.locator(`[data-tab-id="${rightTab.id}"]`)).toBeVisible();
      const sharedLeftTab = right.locator(`[data-tab-id="${leftTab.id}"]`);
      await expect(sharedLeftTab).toBeVisible();
      await sharedLeftTab.click();
      await expect(addressBar).toHaveValue(new RegExp(`:${address.port}/left$`));

      const leftCard = left.locator(`[data-tab-id="${leftTab.id}"]`);
      await leftCard.dragTo(sharedLeftTab);
      await expect(sharedLeftTab).toHaveAttribute('aria-current', 'page');
      await expect(left.locator(`[data-tab-id="${rightTab.id}"]`)).toHaveAttribute(
        'aria-current',
        'page',
      );
      await sharedLeftTab.dragTo(leftCard);
      await expect(leftCard).toHaveAttribute('aria-current', 'page');

      for (const pane of ['left', 'right', 'left', 'right'] as const) {
        const url = urls[pane];
        await expect
          .poll(() =>
            app.evaluate(
              ({ webContents }, target) =>
                webContents
                  .getAllWebContents()
                  .find((wc) => wc.getURL() === target)
                  ?.isLoading(),
              url,
            ),
          )
          .toBe(false);
        // 直接聚焦原生网页视图。对 Shell DOM 发 click 无法命中叠在其上的 WebContentsView。
        await app.evaluate(({ app, BrowserWindow, webContents }, target) => {
          const contents = webContents.getAllWebContents().find((wc) => wc.getURL() === target)!;
          app.focus({ steal: true });
          BrowserWindow.getAllWindows()
            .find((win) =>
              win.contentView.children.some(
                (view) => 'webContents' in view && view.webContents === contents,
              ),
            )
            ?.focus();
          contents.focus();
          contents.sendInputEvent({
            type: 'mouseDown',
            button: 'left',
            clickCount: 1,
            x: 40,
            y: 40,
          });
          contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 40, y: 40 });
        }, url);
        await expect(window.locator(`[data-pane="${pane}"]`)).toHaveClass(/ring-inset/);
        await expect(addressBar).toHaveValue(new RegExp(`:${address.port}/${pane}$`));
      }

      await window.locator('[data-pane="left"]').getByLabel('切换为单栏布局').click();
      await expect(right).toHaveCount(0);
      await expect(addressBar).toHaveValue(new RegExp(`:${address.port}/right$`));
      const mounted = await app.evaluate(({ BrowserWindow, WebContentsView }, { left, right }) => {
        const views = BrowserWindow.getAllWindows().flatMap((win) => win.contentView.children);
        return views
          .filter((view) => view instanceof WebContentsView && view.getBounds().width > 0)
          .map((view) => (view as InstanceType<typeof WebContentsView>).webContents.getURL())
          .filter((url) => url === left || url === right);
      }, urls);
      expect(mounted).toEqual([urls.right]);
    } finally {
      await cleanup();
    }
  } finally {
    server.close();
  }
});

test('右栏工作区卡片预览只包含焦点栏的网页内容', async () => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Right preview</title><style>html{background:#00da32}</style>');
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const { window, cleanup } = await launchApp();
    try {
      await waitForShellReady(window);
      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      const { workspace } = (await invokeInPage(window, 'workspace.create', {
        name: '右栏预览测试',
        color: 'green',
      })) as { workspace: { id: string } };
      await window.getByLabel('切换为双栏布局').first().click();
      const left = window.locator('[data-pane="left"]');
      const right = window.locator('[data-pane="right"]');
      await expect(right).toBeVisible();
      await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'left',
        url: 'urchin://workspaces',
        active: true,
      });
      const overview = left.getByLabel('工作区总览');
      await expect(overview).toBeVisible();
      await overview.evaluate((el) => {
        el.style.backgroundColor = '#ee008b';
      });

      await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'right',
        workspaceId: workspace.id,
        url: `http://127.0.0.1:${address.port}/`,
        active: true,
      });

      const preview = overview.locator(`[data-workspace-card-id="${workspace.id}"] img`);
      await expect(preview).toBeVisible({ timeout: 10_000 });
      await expect
        .poll(() =>
          preview.evaluate(async (image) => {
            const img = image as HTMLImageElement;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(img, 0, 0);
            const isGreen = (red: number, green: number, blue: number) =>
              green > 175 && red < 50 && blue < 90;
            const left = ctx.getImageData(canvas.width * 0.25, canvas.height * 0.64, 1, 1).data;
            const right = ctx.getImageData(canvas.width * 0.72, canvas.height * 0.64, 1, 1).data;
            return {
              rightPageVisible: isGreen(right[0]!, right[1]!, right[2]!),
              leftCovered:
                Math.max(left[0]!, left[1]!, left[2]!) - Math.min(left[0]!, left[1]!, left[2]!) <
                35,
            };
          }),
        )
        .toEqual({ rightPageVisible: true, leftCovered: true });
    } finally {
      await cleanup();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('跨工作区拖动先确认，再移动原生会话中不同路径和分区键的 Cookie', async () => {
  const targetRequests: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/seed') {
      res.setHeader('Set-Cookie', [
        'transfer_fixture=plain; Path=/; SameSite=None; Secure; HttpOnly',
        'transfer_fixture=nested; Path=/other; SameSite=None; Secure; HttpOnly',
        'transfer_fixture=partitioned; Path=/; SameSite=None; Secure; HttpOnly; Partitioned',
      ]);
    }
    if (req.url === '/move') targetRequests.push(req.headers.cookie ?? '');
    res.end('<!doctype html><title>Transfer fixture</title>');
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const origin = `http://127.0.0.1:${address.port}`;
    const movedUrl = `${origin}/move`;
    const { app, window, cleanup } = await launchApp();
    try {
      await waitForShellReady(window);
      await app.evaluate(({ dialog, session }, port) => {
        const main = globalThis as unknown as {
          transferDialogs: { confirmation: number; details: string[] };
        };
        main.transferDialogs = { confirmation: 0, details: [] };
        const original = dialog.showMessageBox;
        dialog.showMessageBox = ((owner, options) => {
          if (options.title !== '跨工作区移动标签') return original(owner, options);
          main.transferDialogs.details.push(options.detail ?? '');
          return Promise.resolve({
            response: main.transferDialogs.confirmation,
            checkboxChecked: false,
          });
        }) as typeof dialog.showMessageBox;
        return session.defaultSession.cookies.set({
          url: `http://localhost:${port}`,
          name: 'untouched_fixture',
          value: 'synthetic',
        });
      }, address.port);

      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      const { workspace } = (await invokeInPage(window, 'workspace.create', {
        name: '移交目标',
        color: 'green',
      })) as { workspace: { id: string } };
      await window.getByLabel('切换为双栏布局').first().click();
      const left = window.locator('[data-pane="left"]');
      const right = window.locator('[data-pane="right"]');
      const leftSidebar = left.getByLabel('右侧边栏');
      const rightSidebar = right.getByLabel('右侧边栏');
      await expect(rightSidebar).toBeVisible();
      await rightSidebar.dispatchEvent('dblclick');
      await rightSidebar.getByRole('button', { name: '移交目标', exact: true }).click();
      await expect(right).toHaveAttribute('data-workspace-id', workspace.id);
      const { tab: source } = (await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'left',
        workspaceId: 'default',
        url: `${origin}/seed`,
        active: true,
      })) as { tab: { id: number } };
      const readTabs = async () =>
        (
          (await invokeInPage(window, 'tab.list', { windowId })) as {
            tabs: {
              id: number;
              workspaceId: string;
              url: string;
              active: boolean;
              loading: boolean;
            }[];
          }
        ).tabs;
      await expect
        .poll(async () =>
          (await readTabs()).some(
            (t) => t.id === source.id && t.url.endsWith('/seed') && !t.loading,
          ),
        )
        .toBe(true);
      await invokeInPage(window, 'tab.loadUrl', { tabId: source.id, url: movedUrl });
      await expect
        .poll(async () =>
          (await readTabs()).some((t) => t.id === source.id && t.url === movedUrl && !t.loading),
        )
        .toBe(true);

      const sourceCard = leftSidebar.locator(`[data-tab-id="${source.id}"]`);
      const rightActive = (await readTabs()).find(
        (t) => t.workspaceId === workspace.id && t.active,
      )!;
      const targetCard = rightSidebar.locator(`[data-tab-id="${rightActive.id}"]`);
      const readDialogs = () =>
        app.evaluate(
          () =>
            (globalThis as unknown as { transferDialogs: { details: string[] } }).transferDialogs
              .details,
        );
      await sourceCard.dragTo(targetCard);
      await expect.poll(readDialogs).toHaveLength(1);
      expect((await readDialogs())[0]).toContain('移交 3 条 Cookie');
      expect((await readDialogs())[0]).toContain('目标工作区：移交目标');
      expect((await readDialogs())[0]).toContain('Cookie 域：127.0.0.1');
      expect((await readDialogs())[0]).toContain('来源受影响的其他标签：无');
      expect((await readTabs()).some((t) => t.id === source.id)).toBe(true);
      expect(targetRequests).toHaveLength(1);

      await app.evaluate(() => {
        (
          globalThis as unknown as { transferDialogs: { confirmation: number } }
        ).transferDialogs.confirmation = 1;
      });
      await sourceCard.dragTo(targetCard);
      await expect.poll(readDialogs).toHaveLength(2);
      await expect
        .poll(async () => {
          const tabs = await readTabs();
          return {
            sourceRetained: tabs.some((t) => t.id === source.id),
            targetActive: tabs.some(
              (t) => t.workspaceId === workspace.id && t.url === movedUrl && t.active,
            ),
          };
        })
        .toEqual({ sourceRetained: false, targetActive: true });
      expect(targetRequests).toHaveLength(2);
      expect(targetRequests[1]).toContain('transfer_fixture=plain');
      expect(targetRequests[1]).toContain('transfer_fixture=partitioned');

      const scopes = await app.evaluate(async ({ session, WebContentsView }, workspaceId) => {
        const source = await session.defaultSession.cookies.get({});
        const target = session.fromPartition(`persist:urchin-workspace-${workspaceId}`);
        const view = new WebContentsView({ webPreferences: { session: target } });
        try {
          view.webContents.debugger.attach();
          const result = (await view.webContents.debugger.sendCommand('Network.getAllCookies')) as {
            cookies: { name: string; path: string; partitionKey?: unknown; httpOnly: boolean }[];
          };
          return {
            sourceCount: source.filter((cookie) => cookie.name === 'transfer_fixture').length,
            sourceUntouched: source.some((cookie) => cookie.name === 'untouched_fixture'),
            targetRows: result.cookies
              .filter((cookie) => cookie.name === 'transfer_fixture')
              .map((cookie) => [cookie.path, !!cookie.partitionKey, cookie.httpOnly]),
          };
        } finally {
          view.webContents.close();
        }
      }, workspace.id);
      expect(scopes).toEqual({
        sourceCount: 0,
        sourceUntouched: true,
        targetRows: expect.arrayContaining([
          ['/', false, true],
          ['/other', false, true],
          ['/', true, true],
        ]),
      });
    } finally {
      await cleanup();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
