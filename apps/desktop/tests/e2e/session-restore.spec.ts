import { test, electron } from './helpers/electron-test';
/**
 * E2E 测试：重启后恢复工作区与已打开标签（TP4 + TP7 持久化闭环）
 *
 * 回归背景（2026-11-09）：SettingsManager 构造时只加载 DEFAULT_SETTINGS 中登记的键，
 * `session.lastTabs` / `workspaces.registry` 漏登记 → 退出时落盘正常、重启却读不回，
 * 表现为「自定义工作区丢失 + 上次打开的网页标签不再恢复」。
 *
 * 覆盖链路（同一 userData 两次启动）：
 * 1. 首次启动：创建工作区 + 在默认工作区/新工作区各开一个网页标签；
 * 2. 优雅退出（before-quit → performCleanup 写 session.lastTabs）；
 * 3. 同一 userData 重启：工作区元数据仍在、全部工作区标签恢复；
 * 4. 切到自定义工作区：上次打开的标签恢复全部标签。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * 真实输入双击侧栏底部空白带（pointer 双击检测，见 src/renderer/lib/double-tap.ts）。
 * 右侧栏 toggle 不再监听 DOM dblclick，dispatchEvent('dblclick') 不触发；走真实
 * 输入管线（合成 pointer 事件）且点底部空白带，避免命中标签图标（不参与整栏 toggle）。
 */
async function dblclickSidebarBlank(
  window: Page,
  sidebar: ReturnType<Page['locator']>,
): Promise<void> {
  const box = (await sidebar.boundingBox())!;
  await window.mouse.dblclick(box.x + box.width / 2, box.y + box.height - 28);
}

/** 本地页面：标题固定，便于断言标签恢复后的 title。 */
function startPageServer(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      '<!doctype html><html lang="zh"><head><meta charset="utf-8">' +
        '<title>restore-page</title></head><body><h1>restore</h1></body></html>',
    );
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolvePromise({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

/** 启动 Electron（指定 userData/data 目录，便于重启复用同一份数据库）。 */
async function launchApp(userDataDir: string): Promise<{
  electronApp: ElectronApplication;
  window: Page;
}> {
  const electronApp = await electron.launch({
    cwd: resolve(__dirname, '..', '..'),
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
  // 恢复的网页也可能先发出 window 事件，须选择带浏览器 preload 的主界面。
  let window: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const candidate of electronApp.windows()) {
          if (await candidate.evaluate(() => 'urchin' in globalThis.window).catch(() => false)) {
            window = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return { electronApp, window: window! };
}

interface TabView {
  url: string;
  title: string;
  workspaceId: string;
  active: boolean;
  windowId: number;
  paneId?: 'left' | 'right';
}

/** 读当前全部标签（渲染层经既有 urchin.invoke 通道，不 mock 主进程）。 */
async function listTabs(window: Page): Promise<TabView[]> {
  return window.evaluate(async () => {
    const urchin = (
      window as unknown as {
        urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
      }
    ).urchin;
    const res = (await urchin.invoke('tab.list', {})) as { tabs: TabView[] };
    return res.tabs;
  });
}

test.describe('重启恢复（TP4 / TP7）', () => {
  test('should defer custom-workspace tabs and preserve them across two restarts', async () => {
    test.setTimeout(120_000);
    const { server, base } = await startPageServer();
    const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-session-restore-'));
    const defaultUrl = `${base}/restore`;
    const workspaceUrl = `${base}/restore?ws=1`;

    let electronApp: ElectronApplication | undefined;
    try {
      // ── 1. 首次启动：建工作区、开两个网页标签 ──
      const first = await launchApp(userDataDir);
      electronApp = first.electronApp;
      const window = first.window;

      const created = await window.evaluate(
        async (urls: { defaultUrl: string; workspaceUrl: string }) => {
          const urchin = (
            window as unknown as {
              urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
            }
          ).urchin;
          const list = (await urchin.invoke('tab.list', {})) as { tabs: TabView[] };
          const windowId = list.tabs[0]?.windowId;
          if (windowId == null) throw new Error('no window');
          const wsRes = (await urchin.invoke('workspace.create', {
            name: '重启工作区',
            color: 'violet',
          })) as { workspace: { id: string } };
          // 默认工作区：后台网页标签（主进程启动时直接恢复）
          await urchin.invoke('tab.create', {
            windowId,
            url: urls.defaultUrl,
            active: false,
            workspaceId: 'default',
          });
          // 新工作区：再开一个并激活（重启后切到该工作区时懒恢复）
          await urchin.invoke('tab.create', {
            windowId,
            url: urls.workspaceUrl,
            active: true,
            workspaceId: wsRes.workspace.id,
          });
          return { windowId, workspaceId: wsRes.workspace.id };
        },
        { defaultUrl, workspaceUrl },
      );

      // 等两个页面都加载出标题（确保落盘的是可用快照，而非空标题）
      await expect
        .poll(
          async () => (await listTabs(window)).filter((t) => t.title === 'restore-page').length,
          {
            timeout: 20_000,
          },
        )
        .toBe(2);

      // ── 2. 优雅退出：触发 before-quit → performCleanup 写 session.lastTabs ──
      const closed = electronApp.waitForEvent('close');
      await electronApp.evaluate(({ app }) => app.quit()).catch(() => undefined);
      await closed;
      electronApp = undefined;

      // ── 3. 同一 userData 重启：工作区与默认工作区标签恢复 ──
      const second = await launchApp(userDataDir);
      electronApp = second.electronApp;
      const restarted = second.window;

      const state = await restarted.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
          }
        ).urchin;
        const ws = (await urchin.invoke('workspace.list', {})) as {
          workspaces: { id: string; name: string }[];
        };
        const tabs = (await urchin.invoke('tab.list', {})) as { tabs: TabView[] };
        return { workspaces: ws.workspaces, tabs: tabs.tabs };
      });

      expect(state.workspaces.map((w) => w.name)).toContain('重启工作区');
      expect(
        state.tabs.some((t) => t.workspaceId === 'default' && t.url.startsWith(defaultUrl)),
      ).toBe(true);

      // 未访问自定义工作区就再次退出：不能用默认工作区快照覆盖其标签。
      expect(
        state.tabs.filter((t) => t.workspaceId === created.workspaceId).map((t) => t.url),
      ).toEqual([]);
      const closedAgain = electronApp.waitForEvent('close');
      await electronApp.evaluate(({ app }) => app.quit()).catch(() => undefined);
      await closedAgain;
      electronApp = undefined;
      const third = await launchApp(userDataDir);
      electronApp = third.electronApp;
      expect(
        (await listTabs(third.window))
          .filter((t) => t.workspaceId === created.workspaceId)
          .map((t) => t.url),
      ).toEqual([]);
      const restoredWindow = third.window;

      // ── 4. 切到自定义工作区：显示上次打开的标签 ──
      await restoredWindow.mouse.move(10, 10);
      // 右侧栏 toggle 为 pointer 双击检测（lib/double-tap.ts），合成 dblclick 不再触发，
      // 改走真实输入管线双击底部空白带（悬停自动展开默认关闭，无状态漂移）
      await dblclickSidebarBlank(
        restoredWindow,
        restoredWindow.locator('[aria-label="右侧边栏"]').first(),
      );
      await restoredWindow
        .getByRole('button', { name: '新建标签' })
        .waitFor({ state: 'visible', timeout: 15_000 });
      await restoredWindow
        .getByRole('button', { name: /重启工作区/ })
        .first()
        .click();

      await expect
        .poll(
          async () =>
            (await listTabs(restoredWindow)).some(
              (t) => t.workspaceId === created.workspaceId && t.url.startsWith(workspaceUrl),
            ),
          { timeout: 20_000 },
        )
        .toBe(true);
    } finally {
      await electronApp?.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  // 2026-12-01 用户报告回归：点 ✕ 关闭窗口的退出路径中，窗口销毁（window-closed →
  // removeWindowTabs）先于 before-quit 清空 TabManager，退出保存读到空集合，
  // session.window 被覆盖为空——重启后右侧边栏标签全部丢失。
  // app.quit() 路径（上一条用例）不会命中该时序，必须真实走窗口 close 销毁链路。
  test('persists tabs when quitting via window close button destruction path', async () => {
    test.setTimeout(120_000);
    const { server, base } = await startPageServer();
    const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-window-close-session-'));
    const urlA = `${base}/close-a`;
    const urlB = `${base}/close-b`;

    let electronApp: ElectronApplication | undefined;
    try {
      // ── 1. 首次启动：默认工作区开两个网页标签 ──
      const first = await launchApp(userDataDir);
      electronApp = first.electronApp;
      const window = first.window;
      await window.evaluate(
        async (urls: string[]) => {
          const urchin = (
            window as unknown as {
              urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
            }
          ).urchin;
          const list = (await urchin.invoke('tab.list', {})) as { tabs: TabView[] };
          const windowId = list.tabs[0]?.windowId;
          if (windowId == null) throw new Error('no window');
          for (const [index, url] of urls.entries()) {
            await urchin.invoke('tab.create', {
              windowId,
              url,
              active: index === 0,
              workspaceId: 'default',
            });
          }
        },
        [urlA, urlB],
      );
      await expect
        .poll(
          async () => (await listTabs(window)).filter((t) => t.title === 'restore-page').length,
          { timeout: 20_000 },
        )
        .toBe(2);

      // ── 2. 模拟点 ✕：直接 close 主窗口（走 close → 销毁 → window-closed 链路，
      //     而非 app.quit()），进程应经 window-all-closed → before-quit 自行退出 ──
      const exited = electronApp.waitForEvent('close');
      await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error('no window to close');
        win.close();
      });
      await exited;
      electronApp = undefined;

      // ── 3. 同一 userData 重启：两个网页标签都应恢复（修复前此处保存为空）──
      const second = await launchApp(userDataDir);
      electronApp = second.electronApp;
      const restoredUrls = (await listTabs(second.window))
        .filter((t) => t.workspaceId === 'default')
        .map((t) => t.url);
      expect(restoredUrls.some((u) => u.startsWith(urlA))).toBe(true);
      expect(restoredUrls.some((u) => u.startsWith(urlB))).toBe(true);
    } finally {
      await electronApp?.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});

for (const mode of ['shared', 'separate'] as const) {
  test(`restores right focus and defers the left pane across two restarts (${mode})`, async () => {
    test.setTimeout(120_000);
    const { server, base } = await startPageServer();
    const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-pane-session-'));
    const leftUrl = `${base}/pane-left`;
    const rightUrl = `${base}/pane-right`;
    let instance: Awaited<ReturnType<typeof launchApp>> | undefined;
    const stop = async () => {
      if (!instance) return;
      const { electronApp } = instance;
      const closed = electronApp.waitForEvent('close');
      await electronApp.evaluate(({ app }) => app.quit()).catch(() => undefined);
      await closed;
      instance = undefined;
    };

    try {
      instance = await launchApp(userDataDir);
      const { window } = instance;
      await window.getByLabel('切换为双栏布局').click();
      await expect
        .poll(async () =>
          (await listTabs(window)).some((tab) => tab.paneId === 'right' && tab.active),
        )
        .toBe(true);
      const leftSidebar = window.locator('[data-pane="left"]').getByLabel('右侧边栏');
      const rightSidebar = window.locator('[data-pane="right"]').getByLabel('右侧边栏');
      const leftHandle = leftSidebar.getByRole('separator', { name: '调节右侧栏宽度' });
      const rightHandle = rightSidebar.getByRole('separator', { name: '调节右侧栏宽度' });
      if (!(await leftHandle.isVisible())) await dblclickSidebarBlank(window, leftSidebar);
      await expect(leftHandle).toBeVisible();
      const expandedWidth = await leftSidebar.evaluate((el) => (el as HTMLElement).style.width);
      await expect(leftSidebar).toHaveCSS('width', expandedWidth);
      const start = (await leftHandle.boundingBox())!;
      const startWidth = (await leftSidebar.boundingBox())!.width;
      const x = Math.round(start.x + start.width / 2);
      const y = Math.round(start.y + start.height / 2);
      await window.mouse.move(x, y);
      await window.mouse.down();
      await window.mouse.move(x + Math.round(startWidth - 168), y, { steps: 5 });
      await window.mouse.up();
      await window.mouse.move(4, 4);
      let rightWorkspace = 'default';
      if (mode === 'separate') {
        const { workspace } = (await window.evaluate(() =>
          globalThis.window.urchin.invoke('workspace.create', {
            name: '右栏重启工作区',
            color: 'blue',
          }),
        )) as { workspace: { id: string } };
        rightWorkspace = workspace.id;
        if (!(await rightHandle.isVisible())) await dblclickSidebarBlank(window, rightSidebar);
        await rightSidebar.getByRole('button', { name: '右栏重启工作区', exact: true }).click();
        await window.mouse.move(4, 4);
      }
      if (await rightHandle.isVisible()) await dblclickSidebarBlank(window, rightSidebar);
      await expect(rightHandle).toHaveCount(0);

      const rightTabId = await window.evaluate(
        async ({ leftUrl, rightUrl, rightWorkspace }) => {
          const { windowId } = (await globalThis.window.urchin.invoke('window.getCurrent', {})) as {
            windowId: number;
          };
          await globalThis.window.urchin.invoke('tab.create', {
            windowId,
            url: leftUrl,
            active: true,
            workspaceId: 'default',
            paneId: 'left',
          });
          const { tab } = (await globalThis.window.urchin.invoke('tab.create', {
            windowId,
            url: rightUrl,
            active: true,
            workspaceId: rightWorkspace,
            paneId: 'right',
          })) as { tab: { id: number } };
          await globalThis.window.urchin.invoke('ui.splitLayout.set', { ratio: 0.62, windowId });
          return tab.id;
        },
        { leftUrl, rightUrl, rightWorkspace },
      );
      await rightSidebar.locator(`[data-tab-id="${rightTabId}"]`).click();
      await window.mouse.move(4, 4);
      const readLayout = (shell: Page) =>
        shell.evaluate(() => globalThis.window.urchin.invoke('ui.sessionLayout.get', {}));
      await expect
        .poll(() => readLayout(window))
        .toMatchObject({
          enabled: true,
          ratio: 0.62,
          focusedPane: 'right',
          left: { workspaceId: 'default', sidebar: { expanded: true, width: 168 } },
          right: { workspaceId: rightWorkspace, sidebar: { expanded: false } },
        });
      const layout = await readLayout(window);
      await stop();

      for (let restart = 0; restart < 2; restart++) {
        instance = await launchApp(userDataDir);
        const { window } = instance;
        const left = window.locator('[data-pane="left"]');
        const right = window.locator('[data-pane="right"]');
        await expect(right.locator('[data-pane-focus-ring]')).toBeVisible();
        await expect(left.getByRole('button', { name: '恢复此栏' })).toBeVisible();
        await expect
          .poll(async () => (await left.getByLabel('右侧边栏').boundingBox())?.width)
          .toBe(168);
        await expect
          .poll(async () => (await right.getByLabel('右侧边栏').boundingBox())?.width)
          .toBe(44);
        await expect.poll(() => readLayout(window)).toEqual(layout);
        const tabs = await listTabs(window);
        expect(
          tabs.some((tab) => tab.url === rightUrl && tab.paneId === 'right' && tab.active),
        ).toBe(true);
        expect(tabs.some((tab) => tab.url === leftUrl)).toBe(false);
        if (restart === 0) await stop();
      }
      const restored = instance.window;
      await restored.getByRole('button', { name: '恢复此栏' }).click();
      await expect
        .poll(async () =>
          (await listTabs(restored)).some(
            (tab) => tab.url === leftUrl && tab.paneId === 'left' && tab.active,
          ),
        )
        .toBe(true);
      await expect(restored.locator('[data-pane="left"] [data-pane-focus-ring]')).toBeVisible();
    } finally {
      await instance?.electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
}
