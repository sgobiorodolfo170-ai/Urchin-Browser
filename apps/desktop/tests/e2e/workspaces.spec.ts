import { test, electron } from './helpers/electron-test';
/**
 * E2E 测试：工作区（TP7）Cookie 隔离 + 切换恢复 + 卡片总览页
 *
 * 覆盖路径：
 * 1. 本地 HTTP 服务提供 /login?name=<会话名> 与 /whoami：
 *    - /login 设置 Cookie account=<会话名>，返回标题/正文携带该会话名
 *    - /whoami 读取 Cookie 显示当前会话（无 Cookie = 未登录）
 * 2. 启动应用 → 顶部工作区图标打开总览页 → 新建工作区「工作A」→ 点卡片切过去
 *    （2026-12-04 起右侧栏两态都只有单个工作区图标，新建/管理/切换全走总览页卡片）
 * 3. 在工作区A 登录 alice → 卡片右键「编辑工作区」打开管理对话框 → 切回默认工作区登录 bob
 * 4. 切回工作区A 应恢复 alice 会话（最近激活标签）
 * 5. 折叠右侧栏 → 悬停顶部工作区图标滚动滚轮 → 切到默认工作区恢复 bob 会话
 * 6. cards 模式（点击卡片）：点工作区图标 → 打开 urchin://workspaces 总览页，
 *    卡片网格展示全部工作区 + 新建卡；点工作区卡 → 关闭总览页并切换到对应工作区
 *
 * 引擎注入：无（纯本地 HTTP fixture，不 mock 页面）。
 */
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getOmniboxPage, getStatusBarPage, setMainWindowSize } from './helpers/status-bar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** 构造会话页：<title> 与正文都携带会话名，便于侧栏标签标题断言。 */
function sessionPageHtml(session: string, path: string): string {
  const name = session || '未登录';
  return `<!doctype html>
<html lang="zh">
<head><meta charset="utf-8"><title>sess:${name}</title></head>
<body><h1>session=${name}</h1><p>path=${path}</p></body>
</html>`;
}

/**
 * 本地假服务：
 * - GET /login?name=<会话名> → Set-Cookie account=<会话名>，正文显示该会话
 * - GET /whoami           → 读 Cookie，显示当前会话（无 Cookie = 未登录）
 */
function startWorkspaceServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/login') {
      const name = url.searchParams.get('name') ?? '';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Set-Cookie', `account=${encodeURIComponent(name)}; Path=/`);
      res.end(sessionPageHtml(name, '/login'));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/whoami') {
      const cookie = req.headers.cookie ?? '';
      const match = /(?:^|;\s*)account=([^;]+)/.exec(cookie);
      const name = match ? decodeURIComponent(match[1] ?? '') : '';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(sessionPageHtml(name, '/whoami'));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolvePromise({ server, port });
    });
  });
}

/** 启动 Electron 应用（独立 userData，隔离既有会话）。 */
async function launchApp(): Promise<{ electronApp: ElectronApplication; window: Page }> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-workspaces-'));
  const electronApp = await electron.launch({
    cwd: appPath,
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: userDataDir,
      // 数据目录也隔离到临时目录：工作区切换模式（ui.workspaceSwitcherMode）存在
      // 设置库中，共享 apps/desktop/data 会让用例互相污染（如 cards 模式残留）。
      URCHIN_TEST_DATA_DIR: join(userDataDir, 'data'),
      NODE_OPTIONS: '',
    },
    timeout: 30_000,
  });
  const window = await electronApp.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  // 与 CI runner 同尺寸（1024×720）：布局类回归只在窄窗口复现
  await setMainWindowSize(electronApp);
  return { electronApp, window };
}

/** 派发 aside 的双击（确定性切换折叠/展开）。
 *  右侧栏 toggle 改用自研 pointer 双击检测（lib/double-tap.ts）后 DOM dblclick
 *  不再触发，改为合成 pointerdown/up ×2。仍不用真实 mouse.dblclick：鼠标移入
 *  会触发悬停自动展开，导致定位/展开状态漂移。 */
async function toggleRightSidebar(window: Page): Promise<void> {
  await window.mouse.move(10, 10);
  const tap = async (): Promise<void> =>
    window
      .locator('[aria-label="右侧边栏"]')
      .first()
      .evaluate((el) => {
        const init: PointerEventInit = {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          isPrimary: true,
          clientX: 20,
          clientY: 300,
        };
        el.dispatchEvent(new PointerEvent('pointerdown', init));
        el.dispatchEvent(new PointerEvent('pointerup', init));
      });
  await tap();
  await tap();
  await window.waitForTimeout(50);
}

/** 展开右侧边栏（确定性，非悬停预览）；移开鼠标后仍保持展开。 */
async function expandRightSidebar(window: Page): Promise<void> {
  await toggleRightSidebar(window);
  await window.mouse.move(10, 10);
  await window
    .getByRole('button', { name: '新建标签' })
    .waitFor({ state: 'visible', timeout: 15_000 });
}

/** 设置工作区切换模式（cards / wheel）并广播，避免上个用例持久化的模式互相干扰。 */
async function setSwitcherMode(window: Page, mode: 'cards' | 'wheel'): Promise<void> {
  await window.evaluate(async (value) => {
    const urchin = (
      window as unknown as {
        urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
      }
    ).urchin;
    await urchin.invoke('settings.set', { key: 'ui.workspaceSwitcherMode', value });
    (window as unknown as Window).dispatchEvent(
      new CustomEvent('urchin:settings-changed', {
        detail: { keys: ['ui.workspaceSwitcherMode'] },
      }),
    );
  }, mode);
}

/**
 * 打开工作区总览页（2026-12-04 起展开态与折叠态都只有单个工作区图标）。
 * 已在总览页时不重复点图标（再点会 toggle 关闭）。
 */
async function openOverview(window: Page): Promise<Locator> {
  await setSwitcherMode(window, 'cards');
  const overview = window.locator('[aria-label="工作区总览"]');
  if (!(await overview.isVisible())) {
    await window
      .getByRole('button', { name: /^切换工作区/ })
      .first()
      .click();
  }
  await expect(overview).toBeVisible({ timeout: 15_000 });
  return overview;
}

/** 总览页内的某张工作区卡。 */
function workspaceCard(window: Page, name: string): Locator {
  return window.locator('button[title^="切换到工作区"]').filter({ hasText: name }).first();
}

/**
 * 在总览页新建工作区（替代已移除的展开态「+ 新建工作区」），创建后留在总览页。
 */
async function createWorkspaceInOverview(window: Page, name: string): Promise<void> {
  const overview = await openOverview(window);
  await overview.getByRole('button', { name: '新建工作区' }).click();
  const input = overview.getByPlaceholder('工作区名称');
  await input.fill(name);
  await input.press('Enter');
  await expect(workspaceCard(window, name)).toBeVisible({ timeout: 15_000 });
  await expect(overview).toBeVisible();
}

/** 通过总览页卡片切换工作区（点卡即切换并关闭总览页）。 */
async function switchWorkspaceViaCard(window: Page, name: string): Promise<void> {
  await openOverview(window);
  await workspaceCard(window, name).click();
  await expect(window.locator('[aria-label="工作区总览"]')).toBeHidden();
}

/** 通过卡片右键菜单打开管理工作区对话框（替代原工作区选项卡右键）。 */
async function openWorkspaceManagerViaCard(window: Page, name: string): Promise<Locator> {
  await openOverview(window);
  await workspaceCard(window, name).click({ button: 'right' });
  await window.getByRole('menuitem', { name: '编辑工作区' }).click();
  const manager = window.getByRole('dialog', { name: `管理工作区 ${name}` });
  await expect(manager).toBeVisible();
  return manager;
}

/** 在地址栏导航并等待输入框 URL 变化（内部页地址栏在主窗口；外部页在悬浮状态栏）。 */
async function navigateAndWait(
  electronApp: ElectronApplication,
  window: Page,
  base: string,
  path: string,
): Promise<void> {
  const omniboxPage = await getOmniboxPage(electronApp, window);
  const omniboxInput = omniboxPage.getByRole('textbox', { name: '地址栏' });
  await omniboxInput.fill(`${base}${path}`);
  await omniboxInput.press('Enter');
  // 导航完成后地址栏在悬浮状态栏（外部页）
  const statusBar = await getStatusBarPage(electronApp);
  await expect(statusBar.getByRole('textbox', { name: '地址栏' })).toHaveValue(
    new RegExp(`${base.replace('.', '\\.')}${path.replace('?', '\\?').replace('=', '\\=')}`),
    {
      timeout: 15_000,
    },
  );
}

async function expectVisibleSession(electronApp: ElectronApplication, name: string): Promise<void> {
  await expect
    .poll(
      () =>
        electronApp.evaluate(({ BrowserWindow, WebContentsView }) =>
          BrowserWindow.getAllWindows()
            .flatMap((win) => win.contentView.children)
            .filter((view) => view instanceof WebContentsView && view.getBounds().width > 0)
            .map((view) => (view as InstanceType<typeof WebContentsView>).webContents.getTitle())
            .filter((title) => title.startsWith('sess:')),
        ),
      { timeout: 20_000 },
    )
    .toEqual([`sess:${name}`]);
}

test.describe('工作区（TP7）', () => {
  test('should isolate cookies between workspaces and restore last active tab on switch', async () => {
    const { server, port } = await startWorkspaceServer();
    const base = `http://127.0.0.1:${port}`;
    const { electronApp, window } = await launchApp();

    try {
      await expandRightSidebar(window);

      // ── 总览页新建工作区：先验证取消语义，再创建「工作A」（创建后留在总览页） ──
      const overview = await openOverview(window);
      await overview.getByRole('button', { name: '新建工作区' }).click();
      const nameInput = overview.getByPlaceholder('工作区名称');
      await nameInput.fill('取消的工作区');
      // 总览页新建面板无「取消」按钮：Esc / 点遮罩收起（原选项卡条面板的取消语义）
      await nameInput.press('Escape');
      await expect(nameInput).toBeHidden();
      await expect(workspaceCard(window, '取消的工作区')).toHaveCount(0);
      await overview.getByRole('button', { name: '新建工作区' }).click();
      await nameInput.fill('工作A');
      await nameInput.press('Enter');
      // 创建后留在总览页，卡片出现「工作A」
      await expect(workspaceCard(window, '工作A')).toBeVisible({ timeout: 15_000 });

      // ── 点「工作A」卡片切过去（空工作区自动新建主页标签）→ 登录 alice ──
      await switchWorkspaceViaCard(window, '工作A');
      await navigateAndWait(electronApp, window, base, '/login?name=alice');
      await expectVisibleSession(electronApp, 'alice');
      // ── 卡片右键 → 编辑工作区：打开管理工作区对话框（对话框需盖住网页视图） ──
      const manager = await openWorkspaceManagerViaCard(window, '工作A');
      await expect(manager.getByRole('textbox').first()).toHaveValue('工作A');
      await manager.getByRole('button', { name: '取消', exact: true }).click();
      await expect(manager).toBeHidden();
      // 验证 /whoami 在同一会话看到 alice（Cookie 已写入分区）
      await navigateAndWait(electronApp, window, base, '/whoami');
      await expectVisibleSession(electronApp, 'alice');

      // ── 切回默认工作区：默认分区无 alice Cookie → 登录 bob ──
      await switchWorkspaceViaCard(window, '默认工作区');
      await navigateAndWait(electronApp, window, base, '/login?name=bob');
      await expectVisibleSession(electronApp, 'bob');

      // ── 切回工作区A：恢复 alice 会话（最近激活标签），bob 不可见 ──
      await switchWorkspaceViaCard(window, '工作A');
      await expectVisibleSession(electronApp, 'alice');

      // ── 折叠右侧栏：顶部工作区图标滚轮 → 切回默认工作区（bob） ──
      // 显式切回 wheel 模式（开发模式数据目录共享 apps/desktop/data/urchin.db，
      // 上一个 cards 用例可能已持久化 cards，这里恢复默认以测试滚轮循环链路）
      await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('settings.set', { key: 'ui.workspaceSwitcherMode', value: 'wheel' });
        (window as unknown as Window).dispatchEvent(
          new CustomEvent('urchin:settings-changed', {
            detail: { keys: ['ui.workspaceSwitcherMode'] },
          }),
        );
      });
      // 折叠右侧栏（pointer 双击检测，见 toggleRightSidebar 注释）
      await toggleRightSidebar(window);
      // 移开鼠标，避免悬停自动展开把折叠态的 switcher 顶掉（滚动切换目标随之消失）
      await window.mouse.move(10, 10);
      const switcher = window.locator('[aria-label^="切换工作区"]').first();
      await expect(switcher).toBeVisible({ timeout: 15_000 });
      // 向按钮派发 wheel（bubbles）触发折叠态滚轮切换。
      // 说明：不用 Playwright mouse.wheel——在 Electron/Windows 下经合成鼠标
      // 路由到按钮的 wheel 偶发不达；直接 dispatch 到元素可确定性验证
      // onWheel→切换链路（鼠标已移开，折叠态保持稳定）。
      //
      // ⚠ 方向必须是「向上」（deltaY < 0）：切换器按 `idx + dir` 非循环移动
      // （到首/尾即停，见 App.handleCycleWorkspace）。当前在工作区A（列表末尾），
      // 向下滚会越界返回、不发生切换；向上滚才回到默认工作区。
      await switcher.evaluate((el) => {
        el.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }),
        );
      });
      // 固定席位参与循环：工作A → 无痕工作区 → 默认工作区。
      await expect(switcher).toHaveAttribute('aria-label', /无痕工作区/, { timeout: 15_000 });
      await window.waitForTimeout(150);
      await switcher.evaluate((el) => {
        el.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }),
        );
      });
      // 再等待 switcher 反映当前工作区已切回默认（React 状态同步，比标签 title 快）
      await expect(switcher).toHaveAttribute('aria-label', /默认工作区/, { timeout: 15_000 });
      await expectVisibleSession(electronApp, 'bob');
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  test('should isolate incognito workspace cookies and skip history recording', async () => {
    const { server, port } = await startWorkspaceServer();
    const base = `http://127.0.0.1:${port}`;
    const { electronApp, window } = await launchApp();

    try {
      await expandRightSidebar(window);
      await navigateAndWait(electronApp, window, base, '/login?name=bob');
      await expectVisibleSession(electronApp, 'bob');

      // 经总览页卡片切到无痕工作区（2026-12-04：展开态不再平铺工作区图标）
      await switchWorkspaceViaCard(window, '无痕工作区');
      await navigateAndWait(electronApp, window, base, '/whoami');
      await expectVisibleSession(electronApp, '未登录');
      await navigateAndWait(electronApp, window, base, '/login?name=incognito');
      await expectVisibleSession(electronApp, 'incognito');

      const privateHistory = await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        return (await urchin.invoke('history.search', { query: 'incognito', limit: 20 })) as {
          entries: unknown[];
        };
      });
      expect(privateHistory.entries).toEqual([]);

      await switchWorkspaceViaCard(window, '默认工作区');
      await expectVisibleSession(electronApp, 'bob');
      await switchWorkspaceViaCard(window, '无痕工作区');
      await expectVisibleSession(electronApp, 'incognito');
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  test('should create a workspace with a custom icon selected from the file system', async () => {
    const { electronApp, window } = await launchApp();
    const iconPath = resolve(__dirname, '../../src/renderer/public/browser-icon.png');

    try {
      await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('settings.set', { key: 'ui.workspaceSwitcherMode', value: 'cards' });
        (window as unknown as Window).dispatchEvent(
          new CustomEvent('urchin:settings-changed', {
            detail: { keys: ['ui.workspaceSwitcherMode'] },
          }),
        );
      });
      await window
        .getByRole('button', { name: /^切换工作区/ })
        .first()
        .click();
      const overview = window.locator('[aria-label="工作区总览"]');
      await expect(overview).toBeVisible({ timeout: 15_000 });
      await overview.getByRole('button', { name: '新建工作区' }).click();

      await electronApp.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
      }, iconPath);
      const picker = overview.getByRole('button', { name: '选择工作区图标' });
      await picker.click();
      await expect(picker.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/);

      await overview.getByPlaceholder('工作区名称').fill('图标工作区');
      await overview.getByRole('button', { name: '创建工作区' }).click();
      const card = overview.locator('[data-workspace-card-id]').filter({ hasText: '图标工作区' });
      await expect(card.locator('[data-workspace-avatar-image]')).toHaveAttribute(
        'src',
        /^data:image\/png;base64,/,
      );
      const saved = await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        return (await urchin.invoke('workspace.list', {})) as {
          workspaces: { name: string; icon?: string }[];
        };
      });
      expect(saved.workspaces.find((workspace) => workspace.name === '图标工作区')?.icon).toMatch(
        /^data:image\/png;base64,/,
      );
    } finally {
      await electronApp.close();
    }
  });

  test('should replace default and incognito workspace icons from the manager dialog', async () => {
    const { electronApp, window } = await launchApp();
    const iconPath = resolve(__dirname, '../../src/renderer/public/browser-icon.png');

    try {
      await expandRightSidebar(window);
      await electronApp.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
      }, iconPath);

      for (const { id, name } of [
        { id: 'default', name: '默认工作区' },
        { id: 'incognito', name: '无痕工作区' },
      ]) {
        // 管理入口：总览页卡片右键 → 编辑工作区（2026-12-04 起取代选项卡右键）
        const manager = await openWorkspaceManagerViaCard(window, name);
        await expect(manager.locator('input').first()).toBeDisabled();
        const picker = manager.getByRole('button', { name: '选择工作区图标' });
        await picker.click();
        await expect(picker.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/);
        await manager.getByRole('button', { name: '保存' }).click();
        await expect(manager).toBeHidden();
        const saved = await window.evaluate(async () => {
          const urchin = (
            window as unknown as {
              urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
            }
          ).urchin;
          return (await urchin.invoke('workspace.list', {})) as {
            workspaces: { id: string; icon?: string }[];
          };
        });
        expect(saved.workspaces.find((workspace) => workspace.id === id)?.icon).toMatch(
          /^data:image\/png;base64,/,
        );
        // 总览页卡片头像反映新图标
        await expect(
          workspaceCard(window, name).locator('[data-workspace-avatar-image]'),
        ).toHaveAttribute('src', /^data:image\/png;base64,/);
      }

      const saved = await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        return (await urchin.invoke('workspace.list', {})) as {
          workspaces: { id: string; icon?: string }[];
        };
      });
      expect(saved.workspaces.find((workspace) => workspace.id === 'default')?.icon).toMatch(
        /^data:image\/png;base64,/,
      );
      expect(saved.workspaces.find((workspace) => workspace.id === 'incognito')?.icon).toMatch(
        /^data:image\/png;base64,/,
      );
    } finally {
      await electronApp.close();
    }
  });

  test('should open workspaces overview page and switch via cards in cards mode', async () => {
    const { server, port } = await startWorkspaceServer();
    const base = `http://127.0.0.1:${port}`;
    const { electronApp, window } = await launchApp();

    try {
      // ── 总览页创建「工作A」并从卡片切过去（空工作区自动新建主页标签）──
      await expandRightSidebar(window);
      await createWorkspaceInOverview(window, '工作A');
      await switchWorkspaceViaCard(window, '工作A');
      await navigateAndWait(electronApp, window, base, '/login?name=metrics');

      // ── 折叠右侧栏，切到「点击卡片」模式后点顶部图标打开总览页 ──
      await toggleRightSidebar(window);
      await setSwitcherMode(window, 'cards');
      const switcher = window.getByRole('button', { name: /^切换工作区/ }).first();
      await switcher.click();
      // 总览页成为激活标签（仅卡片网格，无标题/说明文案）
      const overviewPage = window.locator('[aria-label="工作区总览"]');
      await expect(overviewPage).toBeVisible({
        timeout: 15_000,
      });
      // 卡片列出全部工作区 + 新建卡（卡片按钮 title=切换到工作区 <名称>）
      const overview = window.locator('button[title^="切换到工作区"]');
      await expect(overview.filter({ hasText: '工作A' })).toBeVisible();
      await expect(overview.filter({ hasText: '默认' })).toBeVisible();
      await expect(overview.nth(1)).toHaveAttribute('title', '切换到工作区 无痕工作区');
      const workACard = overview.filter({ hasText: '工作A' }).first();
      const cardMetrics = workACard.locator('[data-workspace-card-metrics="true"]');
      await expect(cardMetrics).toBeVisible();
      await expect(cardMetrics.locator('[data-workspace-memory]')).not.toContainText('—');
      await expect(cardMetrics.locator('[data-workspace-upload]')).not.toContainText('—');
      await expect(cardMetrics.locator('[data-workspace-download]')).not.toContainText('—');
      expect(await cardMetrics.locator('[data-workspace-memory]').innerText()).not.toBe('内存 0 B');
      await expect(workACard.locator('[data-workspace-card-name]')).toHaveCSS('font-size', '13px');
      const newCard = window.getByRole('button', { name: '新建工作区' });
      await expect(newCard).toBeVisible();
      // 新建卡只保留「+」图标，不再显示可见文字（aria-label 仍保留可访问名称）
      await expect(newCard).not.toHaveText('新建工作区');
      // 新建卡内底色必须比窗口底色更暗（亮色 rgba(0,0,0,.14) / 暗色更深）
      expect(await newCard.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
        'rgba(0, 0, 0, 0)',
      );

      // ── 窗口级背景：标题栏同色为顶部基调，向下渐变 + 极淡品牌色径向光晕 ──
      const windowBg = window.locator('[data-app-window-bg="true"]');
      const bgImage = await windowBg.evaluate((el) => getComputedStyle(el).backgroundImage);
      expect(bgImage).toContain('linear-gradient');
      expect(bgImage).toContain('radial-gradient');
      // 总览页自身透明，直接透出窗口级渐变（不再有独立背景造成色带）
      const overviewBg = await overviewPage.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(overviewBg).toBe('rgba(0, 0, 0, 0)');

      // ── 单页 9 卡布局（2026-11-13）：卡片未超屏（2 工作区 + 新建卡 = 3 卡）时网格不可滚动 ──
      const overviewGrid = window.locator('[data-workspace-grid="true"]');
      const scrollState = await overviewGrid.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));
      expect(scrollState.scrollHeight).toBe(scrollState.clientHeight);

      // ── 3D 悬浮：内层视觉层随指针倾斜，移开后复位（命中区不抖动） ──
      const cardVisual = workACard.locator('[data-workspace-card-visual="true"]');
      const restingTransform = await cardVisual.evaluate((el) => getComputedStyle(el).transform);
      const cardBox = await workACard.boundingBox();
      expect(cardBox).not.toBeNull();
      if (cardBox) {
        await window.mouse.move(
          cardBox.x + cardBox.width * 0.78,
          cardBox.y + cardBox.height * 0.28,
        );
      }
      await expect
        .poll(() => cardVisual.evaluate((el) => getComputedStyle(el).transform), { timeout: 3_000 })
        .not.toBe(restingTransform);
      await window.mouse.move(10, 10);
      await expect
        .poll(() => cardVisual.evaluate((el) => getComputedStyle(el).transform), { timeout: 3_000 })
        .toBe(restingTransform);

      // ── 点击「工作A」卡片 → 总览页关闭，切到工作A（图标反映） ──
      await workACard.click();
      await expect(overviewPage).toBeHidden();
      await expect(window.getByRole('button', { name: /^切换工作区/ }).first()).toHaveAttribute(
        'title',
        /工作A/,
      );

      // ── 再次打开总览页 → 点击「默认」卡片 → 切回默认工作区 ──
      await window
        .getByRole('button', { name: /^切换工作区/ })
        .first()
        .click();
      await expect(overviewPage).toBeVisible({
        timeout: 15_000,
      });
      await overview.filter({ hasText: '默认' }).click();
      await expect(overviewPage).toBeHidden();
      await expect(window.getByRole('button', { name: /^切换工作区/ }).first()).toHaveAttribute(
        'title',
        /默认工作区/,
      );

      // ── 总览页内新建（2026-11-15 用户指令）：创建后留在总览页，新卡居「新建」卡之前 ──
      await window
        .getByRole('button', { name: /^切换工作区/ })
        .first()
        .click();
      await expect(overviewPage).toBeVisible({ timeout: 15_000 });
      await window.getByRole('button', { name: '新建工作区' }).click();
      const createInput = window.getByPlaceholder('工作区名称');
      await createInput.fill('工作C');
      await createInput.press('Enter');
      // 总览页不关闭；面板收起（输入框消失）；新卡出现在「新建」卡之前（末位）
      await expect(overviewPage).toBeVisible({ timeout: 15_000 });
      await expect(createInput).toHaveCount(0);
      const createdOverview = window.locator('button[title^="切换到工作区"]');
      await expect(createdOverview.filter({ hasText: '工作C' })).toBeVisible();
      const orderTitles = await overviewPage.evaluate((el) =>
        Array.from(el.querySelectorAll('button')).map(
          (b) => b.getAttribute('aria-label') ?? b.getAttribute('title') ?? '',
        ),
      );
      expect(orderTitles).toEqual([
        '切换到工作区 默认工作区',
        '切换到工作区 无痕工作区',
        '切换到工作区 工作A',
        '切换到工作区 工作C',
        '新建工作区',
      ]);
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  test('should release a frozen tab renderer and reload it on unfreeze', async () => {
    const { server, port } = await startWorkspaceServer();
    const base = `http://127.0.0.1:${port}`;
    const targetUrl = `${base}/login?name=freeze`;
    const { electronApp, window } = await launchApp();

    try {
      await navigateAndWait(electronApp, window, base, '/login?name=freeze');
      const tabId = await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        const result = (await urchin.invoke('tab.list', { focused: true })) as {
          tabs: { id: number }[];
        };
        return result.tabs[0]?.id ?? 0;
      });
      expect(tabId).toBeGreaterThan(0);
      let rendererPid = 0;
      await expect
        .poll(
          async () => {
            rendererPid = await electronApp.evaluate(({ webContents }, url) => {
              const contents = webContents
                .getAllWebContents()
                .find((candidate) => candidate.getURL() === url);
              return contents?.getOSProcessId() ?? 0;
            }, targetUrl);
            return rendererPid;
          },
          { timeout: 15_000 },
        )
        .toBeGreaterThan(0);

      await window.evaluate(async (id) => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('tab.setFrozen', { tabId: id, frozen: true });
      }, tabId);

      await expect
        .poll(
          () =>
            electronApp.evaluate(
              ({ app }, pid) => app.getAppMetrics().every((metric) => metric.pid !== pid),
              rendererPid,
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      const frozenTab = await window.evaluate(async (id) => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        const result = (await urchin.invoke('tab.list', {})) as {
          tabs: Record<string, unknown>[];
        };
        return result.tabs.find((tab) => tab.id === id);
      }, tabId);
      expect(frozenTab).toMatchObject({ url: targetUrl, active: false, frozen: true });

      await window.evaluate(async (id) => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('tab.setFrozen', { tabId: id, frozen: false });
      }, tabId);

      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const urchin = (
                window as unknown as {
                  urchin: { invoke: (channel: string, request: unknown) => Promise<unknown> };
                }
              ).urchin;
              const result = (await urchin.invoke('tab.list', {})) as {
                tabs: { id: number; active: boolean; frozen: boolean }[];
              };
              return result.tabs.find((tab) => tab.id === id)?.active === true;
            }, tabId),
          { timeout: 15_000 },
        )
        .toBe(true);
      await expect
        .poll(
          () =>
            electronApp.evaluate(({ webContents }, url) => {
              const contents = webContents
                .getAllWebContents()
                .find((candidate) => candidate.getURL() === url);
              return !!contents && contents.getOSProcessId() > 0;
            }, targetUrl),
          { timeout: 15_000 },
        )
        .toBe(true);
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  test('should cap the overview at 9 cards per screen with the add card last and scroll the rest', async () => {
    const { electronApp, window } = await launchApp();

    // 判定每张卡片是否完全落在滚动视口内（首屏 9 卡断言用）。
    const cardVisibility = (): Promise<{ title: string; visible: boolean }[]> =>
      window.locator('[data-workspace-grid="true"]').evaluate((el) => {
        const gridRect = el.getBoundingClientRect();
        return Array.from(el.querySelectorAll('button')).map((btn) => {
          const r = btn.getBoundingClientRect();
          return {
            title: btn.getAttribute('title') ?? '',
            visible: r.height > 0 && r.top >= gridRect.top - 1 && r.bottom <= gridRect.bottom + 1,
          };
        });
      });

    try {
      // ── cards 模式（设置直写，与既有用例同一机制）──
      await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('settings.set', { key: 'ui.workspaceSwitcherMode', value: 'cards' });
        (window as unknown as Window).dispatchEvent(
          new CustomEvent('urchin:settings-changed', {
            detail: { keys: ['ui.workspaceSwitcherMode'] },
          }),
        );
      });

      // ── 在总览页内连续创建 9 个工作区（默认 + 9 = 10 个；创建后留在总览页）──
      for (const name of [
        '工作A',
        '工作B',
        '工作C',
        '工作D',
        '工作E',
        '工作F',
        '工作G',
        '工作H',
        '工作I',
      ]) {
        await createWorkspaceInOverview(window, name);
      }
      const overviewPage = window.locator('[aria-label="工作区总览"]');
      const grid = window.locator('[data-workspace-grid="true"]');
      await expect(overviewPage).toBeVisible();
      // 连续创建时点末位「新建」卡会把页面滚到底部（Playwright 自动滚动）：
      // 断首屏 9 卡前先滚回顶部，否则「首屏」其实是末屏。
      await grid.evaluate((el) => {
        el.scrollTop = 0;
      });

      // ── 卡片总数 = 11 个工作区（含两个固定席位）+「新建」卡 = 12 > 9 → 网格可滚动 ──
      const wsCards = window.locator('button[title^="切换到工作区"]');
      await expect(wsCards).toHaveCount(11);
      await expect(grid.evaluate((el) => el.scrollHeight > el.clientHeight)).resolves.toBe(true);

      // ── 首屏恰好 9 卡完全可见：两个固定卡 + 工作A~G；工作H、工作I与新建卡折下 ──
      let cards = await cardVisibility();
      expect(cards.filter((c) => c.visible)).toHaveLength(9);
      // 首屏末卡是工作G（第 9 卡位）
      expect(cards.find((c) => c.title.endsWith('工作G'))?.visible).toBe(true);
      // 「新建」卡无 title（仅 aria-label=新建工作区），恒居末位、首屏不可见
      expect(cards.find((c) => c.title === '')?.visible).toBe(false);
      // 工作H、工作I不在首屏，需滚动查看
      expect(cards.find((c) => c.title.endsWith('工作H'))?.visible).toBe(false);
      expect(cards.find((c) => c.title.endsWith('工作I'))?.visible).toBe(false);

      // ── 滚到底 → 最后一个工作区卡与「新建」卡都完全可见（滑块滚动查看） ──
      await grid.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect
        .poll(
          async () => {
            cards = await cardVisibility();
            const lastWs = cards.find((c) => c.title.endsWith('工作I'))?.visible ?? false;
            const addCard = cards.find((c) => c.title === '')?.visible ?? false;
            return lastWs && addCard;
          },
          { timeout: 5_000 },
        )
        .toBe(true);
    } finally {
      await electronApp.close();
    }
  });

  test('should reorder cards by drag with default and add cards pinned', async () => {
    const { electronApp, window } = await launchApp();

    // 卡片单元格顺序（含「新建」卡）：新建卡读 aria-label，工作区卡读 title。
    const cellOrder = (): Promise<string[]> =>
      window
        .locator('[data-workspace-grid="true"]')
        .evaluate((el) =>
          Array.from(el.querySelectorAll('button')).map(
            (b) => b.getAttribute('aria-label') ?? b.getAttribute('title') ?? '',
          ),
        );

    try {
      // ── cards 模式（设置直写，与既有用例同一机制）──
      await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
          }
        ).urchin;
        await urchin.invoke('settings.set', { key: 'ui.workspaceSwitcherMode', value: 'cards' });
        (window as unknown as Window).dispatchEvent(
          new CustomEvent('urchin:settings-changed', {
            detail: { keys: ['ui.workspaceSwitcherMode'] },
          }),
        );
      });

      // ── 总览页内创建两个自定义工作区；固定席位为默认 + 无痕 ──
      for (const name of ['工作A', '工作B']) {
        await createWorkspaceInOverview(window, name);
      }

      // ── 总览页仍在：初始序 [默认, 无痕, 工作A, 工作B, 新建卡] ──
      const overviewPage = window.locator('[aria-label="工作区总览"]');
      await expect(overviewPage).toBeVisible();
      const wsCards = window.locator('button[title^="切换到工作区"]');
      await expect(wsCards).toHaveCount(4);
      await expect
        .poll(cellOrder)
        .toEqual([
          '切换到工作区 默认工作区',
          '切换到工作区 无痕工作区',
          '切换到工作区 工作A',
          '切换到工作区 工作B',
          '新建工作区',
        ]);

      // ── 指针拖拽「工作B」到「工作A」槽位（真实 mouse 输入：跨阈值启动 + 悬停交换）──
      const boxB = await wsCards.filter({ hasText: '工作B' }).boundingBox();
      const boxA = await wsCards.filter({ hasText: '工作A' }).boundingBox();
      expect(boxB).not.toBeNull();
      expect(boxA).not.toBeNull();
      if (boxB && boxA) {
        await window.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
        await window.mouse.down();
        await window.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2, { steps: 10 });
        await window.mouse.up();
      }

      // ── 展示序变为 [默认, 无痕, 工作B, 工作A, 新建卡]：两个固定卡与「新建」卡原位未动 ──
      await expect
        .poll(cellOrder, { timeout: 5_000 })
        .toEqual([
          '切换到工作区 默认工作区',
          '切换到工作区 无痕工作区',
          '切换到工作区 工作B',
          '切换到工作区 工作A',
          '新建工作区',
        ]);

      // ── 持久化：workspace.list 返回新顺序（注册表 order 字段落盘）──
      const persisted = await window.evaluate(async () => {
        const urchin = (
          window as unknown as {
            urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
          }
        ).urchin;
        const res = (await urchin.invoke('workspace.list', {})) as {
          workspaces: { name: string }[];
        };
        return res.workspaces.map((w) => w.name);
      });
      expect(persisted).toEqual(['默认工作区', '无痕工作区', '工作B', '工作A']);
    } finally {
      await electronApp.close();
    }
  });

  test('should freeze every tab of a workspace from the card context menu', async () => {
    const { server, port } = await startWorkspaceServer();
    const base = `http://127.0.0.1:${port}`;
    const { electronApp, window } = await launchApp();

    try {
      // 工作区A + 一个真实网页标签
      await createWorkspaceInOverview(window, '工作A');
      await switchWorkspaceViaCard(window, '工作A');
      await navigateAndWait(electronApp, window, base, '/login?name=freeze');

      // 总览页卡片右键 → 冷冻工作区（2026-12-04 新增）
      await openOverview(window);
      await workspaceCard(window, '工作A').click({ button: 'right' });
      await expect(window.getByRole('menuitem', { name: '编辑工作区' })).toBeVisible();
      await window.getByRole('menuitem', { name: '冷冻工作区' }).click();

      // 该工作区的网页标签全部冷冻（语义同标签冷冻），总览页自身不被冷冻
      await expect
        .poll(
          () =>
            window.evaluate(async () => {
              const urchin = (
                window as unknown as {
                  urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
                }
              ).urchin;
              const result = (await urchin.invoke('tab.list', { windowId: 1 })) as {
                tabs: { url: string; workspaceId?: string; frozen: boolean; active: boolean }[];
              };
              const workspaceTabs = result.tabs.filter(
                (tab) =>
                  tab.workspaceId !== 'default' &&
                  tab.workspaceId !== 'incognito' &&
                  tab.workspaceId !== undefined,
              );
              return {
                webFrozen: workspaceTabs
                  .filter((tab) => !tab.url.startsWith('urchin://workspaces'))
                  .every((tab) => tab.frozen),
                overviewFrozen: workspaceTabs
                  .filter((tab) => tab.url.startsWith('urchin://workspaces'))
                  .some((tab) => tab.frozen),
                webCount: workspaceTabs.filter((tab) => !tab.url.startsWith('urchin://workspaces'))
                  .length,
              };
            }),
          { timeout: 15_000 },
        )
        .toEqual({ webFrozen: true, overviewFrozen: false, webCount: 1 });

      // 「冷冻工作区」与「解冻工作区」并列常驻（2026-12-09 用户指令），点击解冻即全部解冻
      await openOverview(window);
      await workspaceCard(window, '工作A').click({ button: 'right' });
      await expect(window.getByRole('menuitem', { name: '冷冻工作区' })).toBeVisible();
      await window.getByRole('menuitem', { name: '解冻工作区' }).click();

      await expect
        .poll(
          () =>
            window.evaluate(async () => {
              const urchin = (
                window as unknown as {
                  urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
                }
              ).urchin;
              const result = (await urchin.invoke('tab.list', { windowId: 1 })) as {
                tabs: { url: string; workspaceId?: string; frozen: boolean }[];
              };
              return result.tabs
                .filter(
                  (tab) =>
                    tab.workspaceId !== 'default' &&
                    tab.workspaceId !== 'incognito' &&
                    tab.workspaceId !== undefined &&
                    !tab.url.startsWith('urchin://workspaces'),
                )
                .every((tab) => tab.frozen === false);
            }),
          { timeout: 15_000 },
        )
        .toBe(true);
      // 解冻后「冷冻工作区」菜单项仍常驻（与解冻并列），由 workspace-overview-metrics 单测覆盖
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});
