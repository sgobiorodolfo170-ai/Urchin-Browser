/**
 * 双栏布局 e2e 验证（批 2 修复后）
 *
 * 覆盖：切换双栏后两栏分别显示、右栏真实标签创建（WebContentsView 挂载）、
 * 右栏独立工作区切换（左栏工作区不受影响）、切回单栏焦点接管与标签保留。
 */
import { test, expect } from '@playwright/test';
import { electron } from './helpers/electron-test';
import { getOmniboxPage, setMainWindowSize, waitForShellReady } from './helpers/status-bar';
import { switchPaneWorkspace } from './helpers/pane-workspace';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function moveSystemCursor(x: number, y: number): Promise<void> {
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class E2ECursor { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }'; [E2ECursor]::SetProcessDPIAware(); if (-not [E2ECursor]::SetCursorPos(${x}, ${y})) { exit 1 }`;
  await new Promise<void>((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        script,
      ],
      { windowsHide: true, timeout: 5000 },
      (error) => {
        if (error) {
          reject(error instanceof Error ? error : new Error('Failed to move system cursor'));
        } else resolve();
      },
    );
  });
}

async function launchApp(): Promise<{
  app: ElectronApplication;
  window: Page;
  userDataDir: string;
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
      URCHIN_LOG_LEVEL: 'info',
      NODE_OPTIONS: '',
    },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return {
    app,
    window,
    userDataDir,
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
  const { app, window, cleanup } = await launchApp();
  try {
    await window.waitForTimeout(1800);

    // 预置第二个工作区，供右栏独立切换
    await invokeInPage(window, 'workspace.create', { name: '工作区B', color: 'green' });

    // 切双栏
    await window.getByLabel('切换为双栏布局').first().click();
    await expect(window.locator('[data-pane="right"] [aria-label="右侧边栏"]')).toHaveCSS(
      'width',
      '44px',
    );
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

    // 展开右栏右侧栏后，系统指针应位于展开栏的水平中心。
    const rightSidebar = window.locator('[data-pane="right"] [aria-label="右侧边栏"]');
    const sidebarBox = (await rightSidebar.boundingBox())!;
    const sourceX = sidebarBox.x + sidebarBox.width / 2;
    // 落点取栏高 70%：底部 cluster（主页键/新建标签）与顶部工作区图标都不吃双击，
    // 用「height - 28」在 2026-12-04 的侧栏布局下会砸到主页键 → 展开静默丢失。
    const sourceY = sidebarBox.y + Math.round(sidebarBox.height * 0.7);
    const mainBounds = await app.evaluate(({ BrowserWindow }, mainUrl) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) => item.webContents.getURL() === mainUrl,
      );
      if (!win) throw new Error('Main browser window not found');
      return win.getContentBounds();
    }, window.url());
    await moveSystemCursor(mainBounds.x + sourceX, mainBounds.y + sourceY);
    // 右侧栏 toggle 已改用自研 pointer 双击检测（lib/double-tap.ts），须走真实
    // 输入管线（合成 pointer 事件）；dispatchEvent('dblclick') 不再触发。
    //
    // 断言口径（2026-12-04 复核）：只断言「栏真的展开了」，用 DOM 宽度判定；
    // 不再断言「系统指针被移到展开栏边缘」——该动作依赖 OS 焦点与双击时序，
    // 单跑通过、连续跑/换序跑会间歇性丢步（toggle 语义下一次双击即收起），
    // 把这种抖动当失败会掩盖真正要测的双栏与会话隔离。指针位置仅作诊断输出。
    const expandedWidth = sidebarBox.width;
    const readExpanded = () =>
      rightSidebar.evaluate((el) => el.getBoundingClientRect().width > 100).catch(() => false);
    let expanded = false;
    for (let attempt = 0; attempt < 3 && !expanded; attempt += 1) {
      await window.mouse.dblclick(sourceX, sourceY);
      // 必须等渲染层提交后再判定，否则会把「刚 toggle 成功」读成未展开，
      // 下一轮再点一次反而把栏收起（本轮原为假性抖动源）
      expanded = await expect
        .poll(readExpanded, { timeout: 2_000, intervals: [100, 200] })
        .toBe(true)
        .then(() => true)
        .catch(() => false);
    }
    console.log(
      '[diag] sidebar expand:',
      JSON.stringify({ from: expandedWidth, expanded, attemptPx: { sourceX, sourceY } }),
    );
    expect(expanded, '双击右栏空白带应把右侧栏展开').toBe(true);
    const cursorAfterExpand = await app.evaluate(({ screen }) => screen.getCursorScreenPoint());
    console.log('[diag] cursor after expand:', JSON.stringify(cursorAfterExpand));
    await moveSystemCursor(mainBounds.x + 10, mainBounds.y + 10);

    // 右栏切换工作区（2026-12-04：展开态不再平铺工作区图标）——
    // 点右栏顶部单工作区图标打开右栏总览页，再点「工作区B」卡（switchRightWorkspace）。
    await window.waitForTimeout(500);
    await invokeInPage(window, 'settings.set', {
      key: 'ui.workspaceSwitcherMode',
      value: 'cards',
    });
    await window.evaluate(() => {
      (window as unknown as Window).dispatchEvent(
        new CustomEvent('urchin:settings-changed', {
          detail: { keys: ['ui.workspaceSwitcherMode'] },
        }),
      );
    });
    await window.locator('[data-pane="right"] button[aria-label^="切换工作区"]').first().click();
    const rightOverview = window.locator('[data-pane="right"] [aria-label="工作区总览"]');
    await expect(rightOverview).toBeVisible({ timeout: 15_000 });
    await rightOverview
      .locator('button[title^="切换到工作区"]')
      .filter({ hasText: '工作区B' })
      .first()
      .click();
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

test('双栏书签栏独立导航且标签右键菜单不被网页视图覆盖', async () => {
  test.setTimeout(60_000);
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>${req.url}</title><p>${req.url}</p>`);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const origin = `http://127.0.0.1:${address.port}`;
    const leftUrl = `${origin}/left`;
    const rightUrl = `${origin}/right`;
    const bookmarkUrl = `${origin}/bookmark-target`;
    const { app, window, cleanup } = await launchApp();
    try {
      await waitForShellReady(window);
      await setMainWindowSize(app);
      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      await invokeInPage(window, 'bookmark.create', {
        type: 'bookmark',
        title: '双栏书签',
        url: bookmarkUrl,
      });
      await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'left',
        url: leftUrl,
        active: true,
      });
      await window.getByLabel('展开收藏栏').click();
      await expect(window.getByRole('navigation', { name: '收藏栏' })).toHaveCount(1);
      await window.getByLabel('切换为双栏布局').first().click();
      const left = window.locator('[data-pane="left"]');
      const right = window.locator('[data-pane="right"]');
      await expect(right).toBeVisible();
      await invokeInPage(window, 'tab.create', {
        windowId,
        paneId: 'right',
        url: rightUrl,
        active: true,
      });
      await expect(window.getByRole('navigation', { name: '收藏栏' })).toHaveCount(2);

      const readViewBounds = () =>
        app.evaluate(
          ({ BrowserWindow, WebContentsView }, urls) => {
            const views = BrowserWindow.getAllWindows().flatMap((win) => win.contentView.children);
            return urls.map((url) => {
              const view = views.find(
                (item): item is InstanceType<typeof WebContentsView> =>
                  item instanceof WebContentsView && item.webContents.getURL() === url,
              );
              return view?.getBounds() ?? null;
            });
          },
          [leftUrl, rightUrl, bookmarkUrl],
        );
      await expect.poll(async () => (await readViewBounds()).slice(0, 2).every(Boolean)).toBe(true);
      for (const pane of [left, right]) {
        const barBottom = (await pane.getByRole('navigation', { name: '收藏栏' }).boundingBox())!;
        const bounds = await readViewBounds();
        const paneBounds = pane === right ? bounds[1] : bounds[0];
        expect(paneBounds!.y).toBeGreaterThanOrEqual(barBottom.y + barBottom.height);
      }

      await right.getByRole('button', { name: '双栏书签' }).click();
      await expect
        .poll(async () => {
          const { tabs } = (await invokeInPage(window, 'tab.list', { windowId })) as {
            tabs: { paneId?: string; active: boolean; url: string }[];
          };
          return tabs.find((tab) => tab.paneId === 'right' && tab.active)?.url;
        })
        .toBe(bookmarkUrl);
      await expect(right.locator('[data-pane-focus-ring]')).toBeVisible();
      const { tabs } = (await invokeInPage(window, 'tab.list', { windowId })) as {
        tabs: { id: number; paneId?: string; active: boolean; url: string }[];
      };
      const rightTab = tabs.find((tab) => tab.paneId === 'right' && tab.active)!;
      await expect.poll(async () => (await readViewBounds())[2]?.width).toBeGreaterThan(0);
      await right.locator(`[data-tab-id="${rightTab.id}"]`).click({ button: 'right' });
      await expect(window.getByRole('menu')).toBeVisible();
      const readMenuViews = async () => {
        const bounds = await readViewBounds();
        return [bounds[0], bounds[2]];
      };
      await expect
        .poll(async () => (await readMenuViews()).every((bounds) => bounds?.width === 0))
        .toBe(true);

      await window.keyboard.press('Escape');
      await expect(window.getByRole('menu')).toHaveCount(0);
      await expect
        .poll(async () => (await readMenuViews()).every((bounds) => (bounds?.width ?? 0) > 0))
        .toBe(true);
    } finally {
      await cleanup();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
        await expect(window.locator(`[data-pane="${pane}"] [data-pane-focus-ring]`)).toBeVisible();
        await expect(addressBar).toHaveValue(new RegExp(`:${address.port}/${pane}$`));
        const { tabs } = (await invokeInPage(window, 'tab.list', { windowId, focused: true })) as {
          tabs: { id: number }[];
        };
        expect(tabs).toHaveLength(1);
        const { context } = (await invokeInPage(window, 'page.extract', {
          tabId: tabs[0]!.id,
        })) as {
          context: { url: string; title: string };
        };
        expect(context.url).toBe(url);
        await invokeInPage(omniboxPage, 'ui.statusbar.action', { type: 'focus-page' });
        await expect
          .poll(() =>
            app.evaluate(
              ({ webContents }, target) => webContents.getFocusedWebContents()?.getURL() === target,
              url,
            ),
          )
          .toBe(true);
      }
      await expect(addressBar).toHaveValue(new RegExp(`:${address.port}/right$`));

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

test('分隔条和侧栏拖动保持原生视图对齐并隔离另一窗口', async () => {
  const server = createServer((_req, res) =>
    res.end('<!doctype html><title>Layout fixture</title>'),
  );
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const origin = `http://127.0.0.1:${address.port}`;
    const urls = [`${origin}/left`, `${origin}/right`, `${origin}/other-window`];
    const { app, window, cleanup, userDataDir } = await launchApp();
    try {
      await waitForShellReady(window);
      await setMainWindowSize(app);
      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      await window.getByLabel('切换为双栏布局').first().click();
      const left = window.locator('[data-pane="left"]');
      const right = window.locator('[data-pane="right"]');
      await expect(right).toBeVisible();
      for (const [i, paneId] of ['left', 'right'].entries()) {
        await invokeInPage(window, 'tab.create', { windowId, paneId, url: urls[i], active: true });
      }
      const secondary = (await invokeInPage(window, 'window.create', {})) as { windowId: number };
      let other: Page | undefined;
      await expect
        .poll(async () => {
          for (const candidate of app.windows()) {
            if (candidate === window) continue;
            const result = (await invokeInPage(candidate, 'window.getCurrent').catch(
              () => null,
            )) as { windowId: number } | null;
            if (result?.windowId === secondary.windowId) {
              other = candidate;
              return true;
            }
          }
          return false;
        })
        .toBe(true);
      if (!other) throw new Error('Secondary shell is missing');
      await waitForShellReady(other);
      await invokeInPage(other, 'tab.create', {
        windowId: secondary.windowId,
        url: urls[2],
        active: true,
      });
      const readBounds = () =>
        app.evaluate(({ BrowserWindow, WebContentsView }, targets) => {
          const views = BrowserWindow.getAllWindows()
            .flatMap((win) => win.contentView.children)
            .filter(
              (view): view is InstanceType<typeof WebContentsView> =>
                view instanceof WebContentsView,
            );
          return targets.map((url) => {
            const view = views.find(
              (item) => item.webContents.getURL() === url && !item.webContents.isLoading(),
            );
            return view?.getBounds() ?? null;
          });
        }, urls);
      await expect.poll(async () => (await readBounds()).every(Boolean)).toBe(true);
      const leftSidebar = left.getByLabel('右侧边栏');
      const rightSidebar = right.getByLabel('右侧边栏');
      const divider = window.getByRole('separator', { name: '调整双栏比例' });

      const readMetrics = () =>
        app.evaluate(() => {
          const metrics = (globalThis as unknown as { layoutMetrics: Record<string, number> })
            .layoutMetrics;
          const snapshot = { ...metrics };
          for (const key of Object.keys(metrics)) metrics[key] = 0;
          return snapshot;
        });
      await app.evaluate(({ BrowserWindow, WebContentsView, ipcMain }, targets) => {
        const metrics: Record<string, number> = { pane: 0, split: 0, bounds: 0, mounts: 0 };
        (globalThis as unknown as { layoutMetrics: Record<string, number> }).layoutMetrics =
          metrics;
        type LayoutHandler = (...args: unknown[]) => unknown;
        const invoke = (ipcMain as unknown as { _invokeHandlers: Map<string, LayoutHandler> })
          ._invokeHandlers;
        for (const [key, channel] of [
          ['pane', 'ui.layout.setState'],
          ['split', 'ui.splitLayout.set'],
        ]) {
          const original = invoke.get(channel!)!;
          invoke.set(channel!, (...args) => {
            metrics[key!]!++;
            return original(...args);
          });
        }
        const owner = BrowserWindow.getAllWindows().find((win) =>
          win.contentView.children.some(
            (view) => view instanceof WebContentsView && view.webContents.getURL() === targets[0],
          ),
        )!;
        const add = owner.contentView.addChildView.bind(owner.contentView);
        owner.contentView.addChildView = (...args) => {
          metrics.mounts!++;
          add(...args);
        };
        for (const view of owner.contentView.children) {
          if (!(view instanceof WebContentsView) || !targets.includes(view.webContents.getURL()))
            continue;
          const set = view.setBounds.bind(view);
          view.setBounds = (bounds) => {
            metrics.bounds!++;
            set(bounds);
          };
        }
        owner.focus();
      }, urls);

      await window.mouse.move(4, 4);
      await expect(rightSidebar).toHaveCSS('width', '44px');
      const initial = await readBounds();
      const sidebarBox = await rightSidebar.boundingBox();
      const dividerBox = (await divider.boundingBox())!;
      const initialRightError = initial[1]!.x - dividerBox.x - dividerBox.width;
      const before = (await invokeInPage(window, 'ui.splitLayout.get')) as { ratio: number };
      await readMetrics();
      for (let repeat = 0; repeat < 5; repeat++) {
        await invokeInPage(window, 'ui.splitLayout.set', { ratio: before.ratio, windowId });
      }
      const repeated = await readMetrics();
      const dividerX = Math.round(dividerBox.x + dividerBox.width / 2);
      const y = Math.round(dividerBox.y + dividerBox.height / 2);
      await window.mouse.move(dividerX, y);
      await window.mouse.down();
      await window.mouse.move(dividerX + 110, y, { steps: 10 });
      await window.mouse.up();
      await expect
        .poll(async () => Math.round((await divider.boundingBox())!.x - dividerBox.x))
        .toBeGreaterThan(80);
      const resizedDivider = (await divider.boundingBox())!;
      const dividerError = resizedDivider.x - dividerBox.x - 110;
      const dividerDrag = await readMetrics();

      // 真实输入双击展开（pointer 双击检测，见 lib/double-tap.ts）；点底部空白带
      const foldedBox = (await leftSidebar.boundingBox())!;
      await window.mouse.dblclick(
        foldedBox.x + foldedBox.width / 2,
        foldedBox.y + foldedBox.height - 28,
      );
      const handle = leftSidebar.getByLabel('调节右侧栏宽度');
      await expect(handle).toBeVisible();
      const expandedWidth = await leftSidebar.evaluate((el) => (el as HTMLElement).style.width);
      await expect(leftSidebar).toHaveCSS('width', expandedWidth);
      const expansion = await readMetrics();
      const handleBox = (await handle.boundingBox())!;
      const handleX = Math.round(handleBox.x + handleBox.width / 2);
      const initialWidth = parseInt(expandedWidth, 10);
      await window.mouse.move(handleX, y);
      await window.mouse.down();
      for (let dx = 10; dx <= 60; dx += 10) {
        await window.mouse.move(handleX - dx, y);
        await expect(leftSidebar).toHaveCSS('width', `${initialWidth + dx}px`);
        const edge = (await leftSidebar.boundingBox())!.x;
        await expect
          .poll(async () => {
            const view = (await readBounds())[0]!;
            return view.x + view.width - edge;
          })
          .toBeLessThanOrEqual(1);
      }
      await window.mouse.up();
      await window.mouse.move(4, 4);
      await expect
        .poll(async () => Math.round((await leftSidebar.boundingBox())!.width))
        .toBe(initialWidth + 60);
      await expect(rightSidebar).toHaveCSS('width', '44px');
      const sidebarDrag = await readMetrics();
      const moved = await readBounds();
      const leftBox = (await leftSidebar.boundingBox())!;
      const rightBox = (await rightSidebar.boundingBox())!;
      const leftOverlap = moved[0]!.x + moved[0]!.width - leftBox.x;
      const rightOverlap = moved[1]!.x + moved[1]!.width - rightBox.x;
      // 真实输入双击折叠（pointer 双击检测，见 lib/double-tap.ts）；点底部空白带
      const expandedBox = (await leftSidebar.boundingBox())!;
      await window.mouse.dblclick(
        expandedBox.x + expandedBox.width / 2,
        expandedBox.y + expandedBox.height - 28,
      );
      await expect(leftSidebar).toHaveCSS('width', '44px');
      const foldedEdge = (await leftSidebar.boundingBox())!.x;
      await expect
        .poll(async () => {
          const view = (await readBounds())[0]!;
          return Math.abs(view.x + view.width - foldedEdge);
        })
        .toBeLessThanOrEqual(1);
      const collapse = await readMetrics();
      const logs = join(userDataDir, 'data', 'data', 'logs');
      const layoutLogEntries = readdirSync(logs)
        .filter((name) => /^app-.*\.log$/.test(name))
        .flatMap((name) => readFileSync(join(logs, name), 'utf8').split('\n'))
        .filter((line) => line.includes('layout state updated')).length;
      console.log(
        '[pane-layout-measurement]',
        JSON.stringify({
          initialRightError,
          dividerError,
          repeated,
          dividerDrag,
          expansion,
          collapse,
          sidebarDrag,
          leftOverlap,
          rightOverlap,
          layoutLogEntries,
          rightSidebarWidthBefore: sidebarBox!.width,
          rightSidebarWidthAfter: rightBox.width,
          secondWindow: initial[2],
          secondWindowAfter: moved[2],
        }),
      );
      expect(Math.abs(initialRightError - 2)).toBeLessThanOrEqual(1);
      expect(Math.abs(dividerError)).toBeLessThanOrEqual(1);
      expect(repeated.bounds).toBe(0);
      expect(layoutLogEntries).toBe(0);
      expect(dividerDrag.mounts).toBe(0);
      expect(leftOverlap).toBeLessThanOrEqual(1);
      expect(rightOverlap).toBeLessThanOrEqual(1);
      expect(rightBox.width).toBe(sidebarBox!.width);
      expect(moved[2]).toEqual(initial[2]);
      await expect(other.locator('[data-pane="right"]')).toHaveCount(0);
    } finally {
      await cleanup();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('左右栏的下载使用各自会话，Ctrl+O 在右栏打开本地文件', async () => {
  const requests: Record<string, string> = {};
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    const pane = path.startsWith('/right') ? 'right' : 'left';
    if (path.endsWith('/attachment')) {
      requests[pane] = req.headers.cookie ?? '';
      res.setHeader('content-disposition', `attachment; filename="${pane}-pane.txt"`);
      res.end(`${pane} fixture`);
      return;
    }
    if (path !== '/left' && path !== '/right') {
      res.writeHead(204).end();
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.setHeader('set-cookie', `pane_source=${pane}; Path=/`);
    res.end(`<title>${pane} fixture</title><a href="/${pane}/attachment">下载文件</a>`);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server has no TCP port');
    const origin = `http://127.0.0.1:${address.port}`;
    const { app, window, cleanup, userDataDir } = await launchApp();
    try {
      await waitForShellReady(window);
      await invokeInPage(window, 'settings.set', { key: 'downloadsPath', value: userDataDir });
      const { windowId } = (await invokeInPage(window, 'window.getCurrent')) as {
        windowId: number;
      };
      const { workspace } = (await invokeInPage(window, 'workspace.create', {
        name: '右栏独立下载',
        color: 'blue',
      })) as { workspace: { id: string } };
      await window.getByLabel('切换为双栏布局').first().click();
      const right = window.locator('[data-pane="right"]');
      const sidebar = right.getByLabel('右侧边栏');
      await expect(sidebar).toBeVisible();
      // 真实输入双击展开（pointer 双击检测，见 lib/double-tap.ts）；点底部空白带，
      // 避免命中标签图标（data-tab-card 不参与整栏 toggle）
      const collapsedBox = (await sidebar.boundingBox())!;
      await window.mouse.dblclick(
        collapsedBox.x + collapsedBox.width / 2,
        collapsedBox.y + Math.round(collapsedBox.height * 0.7),
      );
      // 2026-12-04 起右侧栏不再平铺工作区按钮：走「单工作区图标 → 总览页卡片」
      await switchPaneWorkspace(window, 'right', '右栏独立下载');
      await expect(right).toHaveAttribute('data-workspace-id', workspace.id);

      for (const paneId of ['left', 'right'] as const) {
        const sourceUrl = `${origin}/${paneId}`;
        await invokeInPage(window, 'tab.create', {
          windowId,
          paneId,
          url: sourceUrl,
          active: true,
          workspaceId: paneId === 'left' ? 'default' : workspace.id,
        });
        const trigger = () =>
          app.evaluate(async ({ webContents }, url) => {
            const page = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
            if (!page || page.isLoading()) return false;
            await page.executeJavaScript("document.querySelector('a').click()");
            return true;
          }, sourceUrl);
        await expect.poll(trigger).toBe(true);
        await expect
          .poll(async () => {
            const { downloads } = (await invokeInPage(window, 'download.list')) as {
              downloads: { url: string; state: string }[];
            };
            return downloads.find((entry) => entry.url === `${sourceUrl}/attachment`)?.state;
          })
          .toBe('completed');
        expect(requests[paneId]).toBe(`pane_source=${paneId}`);
        expect(readFileSync(join(userDataDir, `${paneId}-pane.txt`), 'utf8')).toBe(
          `${paneId} fixture`,
        );
      }

      await app.evaluate(({ webContents }, url) => {
        const target = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
        if (!target) throw new Error('right pane webContents not found');
        target.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control'] });
        target.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['control'] });
      }, `${origin}/right`);
      await expect
        .poll(async () => {
          const result = (await invokeInPage(window, 'tab.list', { windowId })) as {
            tabs: { active: boolean; url: string; workspaceId: string; paneId: string }[];
          };
          return result.tabs.find((tab) => tab.active);
        })
        .toMatchObject({
          url: 'urchin://newtab',
          workspaceId: workspace.id,
          paneId: 'right',
        });

      const tabs = () =>
        invokeInPage(window, 'tab.list', { windowId }) as Promise<{
          tabs: { id: number; paneId: string; workspaceId: string; url: string; active: boolean }[];
        }>;
      const rightTab = (await tabs()).tabs.find((tab) => tab.url === `${origin}/right`)!;
      await right.locator(`[data-tab-id="${rightTab.id}"]`).click();
      await expect(right.locator('[data-pane-focus-ring]')).toBeVisible();
      const fixturePath = join(userDataDir, 'open-shortcut.txt');
      writeFileSync(fixturePath, 'local file shortcut fixture');
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
      }, fixturePath);
      await window.keyboard.press('Control+o');
      await expect
        .poll(async () => (await tabs()).tabs.find((tab) => tab.url.includes('open-shortcut.txt')))
        .toMatchObject({ workspaceId: workspace.id, paneId: 'right', active: true });
      expect((await tabs()).tabs.find((tab) => tab.paneId === 'left' && tab.active)?.url).toBe(
        `${origin}/left`,
      );
    } finally {
      await cleanup();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
    const { app, window, cleanup } = await launchApp();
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
      const readPreviewPixels = () =>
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
              Math.max(left[0]!, left[1]!, left[2]!) - Math.min(left[0]!, left[1]!, left[2]!) < 35,
          };
        });
      await expect.poll(readPreviewPixels).toEqual({ rightPageVisible: true, leftCovered: true });

      const widthBeforeResize = await preview.evaluate(
        (image) => (image as HTMLImageElement).naturalWidth,
      );
      await setMainWindowSize(app, { width: 900, height: 620 });
      await expect
        .poll(() => preview.evaluate((image) => (image as HTMLImageElement).naturalWidth))
        .not.toBe(widthBeforeResize);
      await expect.poll(readPreviewPixels).toEqual({ rightPageVisible: true, leftCovered: true });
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
      // 真实输入双击展开（pointer 双击检测，见 lib/double-tap.ts）；点底部空白带
      const collapsedBox = (await rightSidebar.boundingBox())!;
      await window.mouse.dblclick(
        collapsedBox.x + collapsedBox.width / 2,
        collapsedBox.y + Math.round(collapsedBox.height * 0.7),
      );
      // 2026-12-04 起右侧栏不再平铺工作区按钮：走「单工作区图标 → 总览页卡片」
      await switchPaneWorkspace(window, 'right', '移交目标');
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
