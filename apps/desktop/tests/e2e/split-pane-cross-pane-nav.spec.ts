/**
 * 双栏跨栏导航回归（2026-12-01 用户报告）
 *
 * 场景：左栏打开 A 工作区、右栏打开 C 工作区；在右栏 C 的主页点书签，
 * 网页应落在右栏，而不是左栏。
 *
 * 缺陷成因（三处叠加，修复见 App.tsx handlePaneNavigate / use-split-panes.ts）：
 * 1. handlePaneNavigate 直接用渲染层记录的 rightActiveTabId 发 tab.loadUrl，
 *    不校验该标签真实 paneId；
 * 2. 右栏候选过滤把另一栏的非活动标签纳入，并在 doSelectTab 之前就记为
 *    右栏活动标签；
 * 3. 主进程 setActive 对「已 active 且属另一栏」的标签只转移焦点、不迁移
 *    paneId，于是记录与真实归属长期不一致；BrowserView 按 tab.paneId 定位，
 *    网页就画在了另一栏。
 */
import { test, expect } from '@playwright/test';
import { electron } from './helpers/electron-test';
import { setMainWindowSize, waitForShellReady } from './helpers/status-bar';
import { switchPaneWorkspace } from './helpers/pane-workspace';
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
  userDataDir: string;
  cleanup: () => Promise<void>;
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-cross-pane-'));
  const app = await electron.launch({
    cwd: resolve(__dirname, '..', '..'),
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
  return { app, window, userDataDir, cleanup: async () => app.close() };
}

async function invoke(window: Page, channel: string, req: unknown = {}): Promise<unknown> {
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

interface TabView {
  id: number;
  url: string;
  active: boolean;
  paneId?: 'left' | 'right';
  workspaceId: string;
}

test('右栏独立工作区在主页点书签时，网页落在右栏而非左栏', async () => {
  test.setTimeout(90_000);
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>${req.url}</title><p>${req.url}</p>`);
  });
  // 先等 listening 再启动应用：once() 必须在 listen() 之后立即注册，
  // 否则事件已触发却永远等不到（本用例曾因此 90s 超时）。
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const { app, window, cleanup } = await launchApp();
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture server has no port');
    const origin = `http://127.0.0.1:${address.port}`;
    const leftUrl = `${origin}/workspace-a`;
    const bookmarkUrl = `${origin}/bookmark-target`;

    await waitForShellReady(window);
    await setMainWindowSize(app);
    const { windowId } = (await invoke(window, 'window.getCurrent')) as { windowId: number };

    // 书签：站点组内只有单页，主页点击即 onNavigate（走 handlePaneNavigate）
    await invoke(window, 'bookmark.create', {
      type: 'bookmark',
      title: '跨栏书签',
      url: bookmarkUrl,
    });

    // 左栏：默认工作区（A）打开一个网页
    await invoke(window, 'tab.create', {
      windowId,
      url: leftUrl,
      active: true,
      workspaceId: 'default',
      paneId: 'left',
    });

    // 关键前提（缺陷触发条件）：左栏在 C 工作区留下一个「非活动」标签，
    // 同时右栏停留在 C 工作区主页。
    // 旧实现的右栏候选过滤 (paneId==='right' || !active) 会把左栏这种标签
    // 纳入并直接记为右栏活动标签；主进程因该标签已 active 而不迁移 paneId，
    // 于是「右栏记录」指向左栏标签 —— 右栏主页点书签就导航到了左栏。
    const { workspace } = (await invoke(window, 'workspace.create', {
      name: '右栏工作区C',
      color: 'blue',
    })) as { workspace: { id: string } };
    await invoke(window, 'tab.create', {
      windowId,
      url: `${origin}/workspace-c-residual`,
      active: true,
      workspaceId: workspace.id,
      paneId: 'left',
    });

    // 开启双栏，右栏切到独立的 C 工作区
    await window.getByLabel('切换为双栏布局').first().click();
    await expect(window.locator('[data-pane="right"]')).toBeVisible();

    const rightSidebar = window.locator('[data-pane="right"] [aria-label="右侧边栏"]');
    const sidebarBox = (await rightSidebar.boundingBox())!;
    // 折叠态（44px）→ 双击空白带展开（pointer 双击检测，与既有用例同一入口）；
    // 落点取栏高 70%，避开顶部工作区图标与底部主页键
    if (sidebarBox.width < 100) {
      await window.mouse.dblclick(
        sidebarBox.x + sidebarBox.width / 2,
        sidebarBox.y + Math.round(sidebarBox.height * 0.7),
      );
      await expect(
        window.locator('[data-pane="right"]').getByRole('button', { name: '新建标签' }),
      ).toBeVisible();
    }
    // 2026-12-04 起右侧栏不再平铺工作区按钮：走「单工作区图标 → 总览页卡片」
    await switchPaneWorkspace(window, 'right', '右栏工作区C');
    await window.mouse.move(4, 4);

    // 让右栏停在 C 工作区的主页，同时让 C 的一个标签留在左栏且非活动——
    // 这是缺陷的完整触发态：右栏记录可能与真实归属不一致。
    const { tabs: inC } = (await invoke(window, 'tab.list', { windowId })) as { tabs: TabView[] };
    const cTabs = inC.filter((t) => t.workspaceId === workspace.id);
    expect(cTabs.length).toBeGreaterThan(0);

    // 1) 在右栏新建一个 C 主页标签（active），作为右栏门户
    const { tab: cHome } = (await invoke(window, 'tab.create', {
      windowId,
      url: 'urchin://newtab',
      active: true,
      workspaceId: workspace.id,
      paneId: 'right',
    })) as { tab: TabView };

    // 2) 把原先那个 C 残留标签移回左栏并激活它，再切回左栏 A 网页 ——
    //    最终：左栏=A 网页(active) + C 残留(非 active)，右栏=C 主页(active)
    const residual = cTabs.find((t) => t.id !== cHome.id)!;
    await invoke(window, 'tab.moveToPane', { tabId: residual.id, paneId: 'left' });
    const { tabs: aTabs } = (await invoke(window, 'tab.list', { windowId })) as {
      tabs: TabView[];
    };
    const aTab = aTabs.find((t) => t.url === leftUrl)!;
    await invoke(window, 'tab.setActive', { tabId: aTab.id, paneId: 'left' });

    // 断言触发态已就位：右栏=C 主页，左栏残留 C 标签非活动
    await expect
      .poll(async () => {
        const { tabs } = (await invoke(window, 'tab.list', { windowId })) as { tabs: TabView[] };
        const rightActive = tabs.find((t) => t.active && t.paneId === 'right');
        const residualTab = tabs.find((t) => t.id === residual.id);
        return {
          right: rightActive
            ? { url: rightActive.url, workspaceId: rightActive.workspaceId }
            : null,
          residual: residualTab ? { paneId: residualTab.paneId, active: residualTab.active } : null,
        };
      })
      .toEqual({
        right: { url: 'urchin://newtab', workspaceId: workspace.id },
        residual: { paneId: 'left', active: false },
      });

    const tabsBefore = ((await invoke(window, 'tab.list', { windowId })) as { tabs: TabView[] })
      .tabs;
    const leftActiveBefore = tabsBefore.find((t) => t.active && t.paneId === 'left');
    expect(leftActiveBefore?.url).toBe(leftUrl);

    // 关键操作：在右栏主页点击书签。
    // 主页「常用网站」按域名归集站点（NewTabPage groupSitePages），按钮名是域名，
    // 不是书签标题；同域名只有一条书签时点击即 onNavigate（单页站点直接跳转）。
    const rightPane = window.locator('[data-pane="right"]');
    // 主页同时渲染「常用网站」(书签来源) 与「最近浏览」两个区域，同域名会出现
    // 两个同名按钮；书签路径必须点「常用网站」区内的那个。
    const siteName = new URL(bookmarkUrl).host;
    const siteButton = rightPane
      .locator('[data-testid="frequent-sites"]')
      .getByRole('button', { name: siteName, exact: true });
    await expect(siteButton).toBeVisible({ timeout: 20_000 });
    await siteButton.click();

    // 断言：书签导航必须落在右栏，且左栏仍停在原网页（缺陷时会被左栏标签接管）
    await expect
      .poll(async () => {
        const { tabs } = (await invoke(window, 'tab.list', { windowId })) as { tabs: TabView[] };
        return tabs.find((t) => t.active && t.paneId === 'right')?.url;
      })
      .toBe(bookmarkUrl);

    const tabsAfter = ((await invoke(window, 'tab.list', { windowId })) as { tabs: TabView[] })
      .tabs;
    const leftActiveAfter = tabsAfter.find((t) => t.active && t.paneId === 'left');
    expect(leftActiveAfter?.url).toBe(leftUrl);
    expect(leftActiveAfter?.workspaceId).toBe('default');

    // 补充证据：该网页的原生视图必须落在窗口右半区。
    // BrowserView 按 tab.paneId 计算 bounds（view-integration.ts:423），归属错误
    // 就会画在左半区——正是用户看到「网页出现在左栏」的直接成因。
    //
    // 窗口定位注意：BrowserWindow.getAllWindows() 同时包含悬浮状态栏/悬浮球等
    // 辅助窗口（它们不经过 WindowManager，直接用 new BrowserWindow 创建，且加载
    // 同一份 renderer 产物）。因此不能按索引取 [0]，必须挑出真正持有网页视图的
    // 那个窗口——主窗口是唯一挂载 WebContentsView 的。
    const readBookmarkViewX = () =>
      app.evaluate(({ BrowserWindow, WebContentsView }, prefix) => {
        for (const win of BrowserWindow.getAllWindows()) {
          for (const child of win.contentView.children) {
            if (!(child instanceof WebContentsView)) continue;
            if (!child.webContents.getURL().startsWith(prefix)) continue;
            return { x: child.getBounds().x, contentWidth: win.getContentBounds().width };
          }
        }
        return null;
      }, bookmarkUrl);
    await expect
      .poll(
        async () => {
          const geo = await readBookmarkViewX();
          return geo != null && geo.x > Math.round(geo.contentWidth * 0.4);
        },
        { message: '右栏网页的原生视图应挂在窗口右半区' },
      )
      .toBe(true);
    const { tabs: finalTabs } = (await invoke(window, 'tab.list', { windowId })) as {
      tabs: TabView[];
    };
    const bookmarkTabs = finalTabs.filter((t) => t.url === bookmarkUrl);
    expect(bookmarkTabs).toHaveLength(1);
    expect(bookmarkTabs[0]).toMatchObject({
      paneId: 'right',
      active: true,
      workspaceId: workspace.id,
    });
    // 左栏没有任何标签被导航到书签地址（缺陷时为左栏标签接管）
    expect(finalTabs.some((t) => t.url === bookmarkUrl && t.paneId === 'left')).toBe(false);
  } finally {
    await cleanup();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
