import { test, electron } from './helpers/electron-test';
/**
 * E2E 回归：收藏夹悬浮面板（独立子窗口，悬浮于网页之上）
 *
 * 2026-08-14 设计（用户原始意图）：
 * - 点击地址栏收藏夹按钮 → 由下往上弹出小窗口，悬浮置顶在网页之上
 * - 只覆盖网页右下角弹窗面积，网页不被隐藏、不被让出
 *
 * 验证信号（可机器判定）：
 * 1. 点击收藏夹按钮 → 出现第二个 BrowserWindow（悬浮面板），尺寸 280×430
 * 2. 主窗口 BrowserView 尺寸不变（网页未被隐藏/让出）
 * 3. 面板定位在主窗口内容区右下角
 * 4. 面板内容可见（收藏夹/历史/下载选项卡，走真实加载链路；断言容忍空态，
 *    不依赖开发共享书签库——2026-11-09 起双变量隔离，空 fixture 库同样断言）
 * 5. 再次点击 → 面板关闭
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getStatusBarPage, waitForShellReady } from './helpers/status-bar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function launchApp(): Promise<{ electronApp: ElectronApplication; window: Page }> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-panel-'));

  const electronApp = await electron.launch({
    cwd: appPath,
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: userDataDir,
      // 双变量配对（范式 bookmark-folder-delete.spec.ts:44-48 / 文档 §三.8）：URCHIN_TEST_USER_DATA
      // 隔离 userData，URCHIN_TEST_DATA_DIR 隔离 DD1 数据目录——只设前者时启动日志/cookies/书签读取
      // 仍指向开发共享数据目录 apps/desktop/data。
      URCHIN_TEST_DATA_DIR: join(userDataDir, 'data'),
      NODE_OPTIONS: '',
    },
    timeout: 30_000,
  });
  const window = await electronApp.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  // 壳就绪后再找悬浮层：悬浮层由渲染层首帧后的 ui.statusbar.sync 懒创建（见 helper 注释）
  await waitForShellReady(window);
  return { electronApp, window };
}

/** 列出所有 BrowserWindow 的尺寸、位置与 URL */
async function listWindows(electronApp: ElectronApplication): Promise<{
  count: number;
  bounds: { x: number; y: number; width: number; height: number }[];
  urls: string[];
}> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const wins = BrowserWindow.getAllWindows();
    return {
      count: wins.length,
      bounds: wins.map((w) => w.getBounds()),
      urls: wins.map((w) => w.webContents.getURL()),
    };
  });
}

/**
 * 判定窗口是否为底部悬浮状态栏。
 *
 * ⚠ 不能用 includes('view=statusbar')：悬浮球是 `?view=statusbar-ball`，会误命中。
 */
function isStatusBarUrl(url: string): boolean {
  try {
    return new URL(url).searchParams.get('view') === 'statusbar';
  } catch {
    return false;
  }
}

/** 读取主窗口活跃 BrowserView 的 bounds（验证网页未被隐藏/让出） */
async function readActiveViewBounds(
  electronApp: ElectronApplication,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return electronApp.evaluate(({ BrowserWindow, WebContentsView }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const view = win.contentView.children.find(
        (child): child is InstanceType<typeof WebContentsView> => child instanceof WebContentsView,
      );
      if (view) return view.getBounds();
    }
    return null;
  });
}

test('收藏夹按钮弹出悬浮面板（子窗口置顶于网页之上）', async () => {
  const { electronApp, window } = await launchApp();

  try {
    // 1. 导航到真实网页
    await window.evaluate(async () => {
      const u = window as unknown as {
        urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
      };
      await u.urchin.invoke('tab.loadUrl', { tabId: 1, url: 'https://example.com' });
    });
    await window.waitForTimeout(2500);

    // 面板打开前的状态：主窗口 + 悬浮球 + 底部悬浮状态栏（dev.120 起悬浮球是
    // 独立窗口，窗口总数恒为 3，不再随「是否外部页」变化）。
    // 因此不用魔法数字断言总数，只断言「状态栏窗口存在」+ 记录基线供后续相对比较。
    await expect
      .poll(async () => (await listWindows(electronApp)).urls.some(isStatusBarUrl), {
        timeout: 15_000,
        message: '应存在底部悬浮状态栏子窗口（?view=statusbar）',
      })
      .toBe(true);
    const before = await listWindows(electronApp);
    const baseCount = before.count;
    const viewBefore = await readActiveViewBounds(electronApp);
    expect(viewBefore).not.toBeNull();

    // 2. 点击收藏夹按钮 → 弹出悬浮面板（收藏夹按钮位于悬浮状态栏子窗口）
    const statusBar = await getStatusBarPage(electronApp);
    await statusBar.getByLabel('收藏夹').click();
    let during = await listWindows(electronApp);
    try {
      await expect
        .poll(
          async () => {
            during = await listWindows(electronApp);
            return during.bounds.some((b) => b.width === 280 && b.height === 430);
          },
          {
            timeout: 15_000,
            message: '点击收藏夹按钮后应出现 280×430 的悬浮面板子窗口',
          },
        )
        .toBe(true);
    } catch (e) {
      // 失败时输出实际窗口快照（数量/尺寸），便于定位创建时序竞态
      console.log('[bookmark-panel-debug] windows =', JSON.stringify(during));
      throw e;
    }
    expect(during.count).toBe(baseCount + 1); // 基线窗口 + 悬浮面板

    // 面板为右下角小窗：280×430
    const panelBounds = during.bounds.find((b) => b.width === 280 && b.height === 430);
    expect(panelBounds).toBeTruthy();

    // 面板定位：地址栏上方、右侧栏左侧，且不遮挡网页滚动条（让出 17px + 2px 间隙）。
    // 主窗口 = 挂载了 BrowserView 的那个；面板 = 280×430 的 frameless 小窗。
    const mainBounds = await electronApp.evaluate(({ BrowserWindow, WebContentsView }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.contentView.children.some((child) => child instanceof WebContentsView)) {
          return win.getBounds();
        }
      }
      return null;
    });
    expect(mainBounds).not.toBeNull();
    // 布局：右侧栏 44（折叠）+ 底部地址栏 48；滚动条 17 + 间隙 2
    const expectedX = mainBounds!.x + mainBounds!.width - 44 - 17 - 280 - 2;
    const expectedY = mainBounds!.y + mainBounds!.height - 48 - 17 - 430 - 2;
    // 允许少量偏差（窗口边框/缩放）
    expect(Math.abs(panelBounds!.x - expectedX)).toBeLessThan(16);
    expect(Math.abs(panelBounds!.y - expectedY)).toBeLessThan(16);

    // 3. 网页未被隐藏/让出：BrowserView 尺寸不变（全宽）
    const viewDuring = await readActiveViewBounds(electronApp);
    expect(viewDuring!.width).toBe(viewBefore!.width);
    expect(viewDuring!.width).toBeGreaterThan(500);

    // 4. 面板内容可见：三选项卡（收藏夹/历史/下载）走真实加载链路。
    //    「真实数据」指真实渲染/IPC 链路而非开发共享书签库——断言容忍空态，
    //    双变量隔离后空库渲染「暂无书签」即可满足（不 fixture 注入，决策见文件头）。
    // 注意 windows() 包含主窗口 renderer + BrowserView 网页 + 面板窗口（3 个 page），
    // 必须按 URL 定位面板窗口。
    // P2 Session 4（2026-11-05）：面板页面由 urchin://panel 内联 HTML 迁移为 React
    // 构建产物（dist/renderer/panel.html，loadFile 加载），按 panel.html 定位。
    // 时序说明（dev.111 加固）：Playwright 的页面注册晚于原生窗口创建——
    // 面板窗口已存在（上文 bounds 断言通过）但 url() 尚未变为 panel.html，
    // 故轮询页面列表直到出现（曾出现「窗口有、页面列表没有」的偶发失败）。
    let panelWindow = electronApp.windows().find((w) => w.url().includes('panel.html'));
    try {
      await expect
        .poll(
          () => {
            panelWindow = electronApp.windows().find((w) => w.url().includes('panel.html'));
            return Boolean(panelWindow);
          },
          {
            timeout: 15_000,
            message: '面板窗口（panel.html）应出现在 Playwright 页面列表',
          },
        )
        .toBe(true);
    } catch (e) {
      // 失败时输出当前所有 page 的 URL，便于定位注册时序问题
      console.log(
        '[bookmark-panel-debug] pages =',
        JSON.stringify(electronApp.windows().map((w) => w.url())),
      );
      throw e;
    }
    expect(panelWindow).toBeTruthy();
    await panelWindow!.waitForLoadState('domcontentloaded');
    await expect(panelWindow!.getByText('收藏夹').first()).toBeVisible();
    await expect(panelWindow!.getByText('历史记录').first()).toBeVisible();
    await expect(panelWindow!.getByText('下载列表').first()).toBeVisible();
    // 书签选项卡走真实加载链路（隔离空 fixture 库 → 暂无书签；不依赖开发共享书签库）
    await expect(panelWindow!.getByText(/暂无书签|加载失败/).first()).toBeVisible({
      timeout: 5000,
    });
    await panelWindow!.getByText('下载列表').first().click();
    await expect(panelWindow!.getByText('暂无下载记录')).toBeVisible();
    await panelWindow!.getByRole('button', { name: '下载选项' }).click();
    await expect(panelWindow!.getByRole('menuitem', { name: '下载目录关联设置' })).toBeVisible();

    // 5. 点击主窗口（面板外任意处）→ 面板失焦自动关闭
    //    面板以 show() 抢焦点；真实鼠标点击主窗口时 OS 将焦点切回主窗口 → 面板 blur。
    //    Playwright 的 CDP mouse.click 会被 BrowserView 覆盖区域吃掉、不触发 OS 焦点切换，
    //    因此用 Electron 原生 focus() 忠实模拟"点击主窗口"的焦点行为。
    await electronApp.evaluate(({ BrowserWindow, WebContentsView }) => {
      // 主窗口 = 挂载了 WebContentsView 的窗口（面板窗口无网页视图）
      const main = BrowserWindow.getAllWindows().find((w) =>
        w.contentView.children.some((child) => child instanceof WebContentsView),
      );
      main?.focus();
    });
    await window.waitForTimeout(800);
    // 失焦关闭同为异步（blur → 主进程 close）：轮询回落到基线窗口数
    await expect
      .poll(async () => (await listWindows(electronApp)).count, {
        timeout: 5_000,
        message: `主窗口失焦后面板应自动关闭（窗口数回到基线 ${baseCount}）`,
      })
      .toBe(baseCount);
    const afterOutside = await listWindows(electronApp);
    expect(afterOutside.count).toBe(baseCount);
  } finally {
    await electronApp.close();
  }
});
