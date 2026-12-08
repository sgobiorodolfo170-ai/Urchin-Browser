import { test, electron } from './helpers/electron-test';
/**
 * E2E 测试：标签内存维护三动作（2026-12-04 用户指令；ADR-029）。
 *
 * 覆盖路径（tab.maintenance 与工作区图标右键菜单共用同一套 TabManager 逻辑，
 * 原生菜单本身无法被 Playwright 点击，故直接走 IPC 驱动）：
 * 1. release-idle：后台标签渲染进程真的退出（进程级断言），标签仍留在列表里，
 *    且 **frozen 保持 false**（无冷冻标识）；
 * 2. 点击被释放的标签 → 自动重建渲染进程并回到原 URL/标题；
 * 3. freeze-all：活动标签不冻、后台标签变 frozen；
 * 4. close-all：除固定外全部关闭，窗口清空后兜底留一个主页标签。
 *
 * 引擎注入：无（本地 HTTP fixture）。
 */
import { expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setMainWindowSize } from './helpers/status-bar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

interface TabView {
  readonly id: number;
  readonly windowId: number;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly frozen: boolean;
  readonly workspaceId?: string;
}

/** 本地假站点：每页标题 page-<n>，便于验证「重新加载后回到原页面」。 */
function startPageServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const n = url.searchParams.get('n') ?? '0';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>page-${n}</title></head><body><h1>page ${n}</h1></body></html>`,
    );
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolvePromise({ server, port });
    });
  });
}

/** 启动独立 userData/data 的实例，避免污染既有会话与设置。 */
async function launchApp() {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-maintenance-'));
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
  const window = await electronApp.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  await setMainWindowSize(electronApp);
  return { electronApp, window };
}

/** 统一走页面里的 window.urchin.invoke，避免每个用例重复写类型逃逸。 */
async function invoke<T>(page: Page, channel: string, request: unknown): Promise<T> {
  return page.evaluate(
    async (payload) => {
      const urchin = (
        window as unknown as {
          urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
        }
      ).urchin;
      return urchin.invoke(payload.channel, payload.request);
    },
    { channel, request },
  ) as Promise<T>;
}

async function listTabs(page: Page): Promise<TabView[]> {
  const result = await invoke<{ tabs: TabView[] }>(page, 'tab.list', {});
  return result.tabs;
}

/** 读取某个 URL 对应 webContents 的渲染进程 PID（0 = 进程已退出/不存在）。 */
function rendererPid(
  electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'],
  url: string,
): Promise<number> {
  return electronApp.evaluate(({ webContents }, target) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === target);
    return contents?.getOSProcessId() ?? 0;
  }, url);
}

test.describe('标签内存维护', () => {
  test('releases idle tabs without a frozen marker, reloads on click, then freezes and closes', async () => {
    const { server, port } = await startPageServer();
    const base = `http://127.0.0.1:${port}`;
    const { electronApp, window } = await launchApp();

    try {
      const windowId = (await listTabs(window))[0]!.windowId;

      // 1) 建三个真实页面标签（最后一个保持活动）
      const urls = [1, 2, 3].map((n) => `${base}/page?n=${n}`);
      for (const url of urls) {
        await invoke(window, 'tab.create', { windowId, url, active: true });
      }
      const created = await listTabs(window);
      const createdTabs = urls.map((url) => created.find((tab) => tab.url === url));
      expect(createdTabs.every((tab) => tab !== undefined)).toBe(true);
      const [first, second, third] = createdTabs as TabView[];
      expect(second!.frozen).toBe(false);
      expect(third!.frozen).toBe(false);

      // 三个页面都真实加载（渲染进程存在）
      const pids = new Map<string, number>();
      for (const url of urls) {
        await expect
          .poll(() => rendererPid(electronApp, url), { timeout: 20_000 })
          .toBeGreaterThan(0);
        pids.set(url, await rendererPid(electronApp, url));
      }

      // 2) 一键释放：后台标签的渲染进程必须真的退出
      const release = await invoke<{ affected: number; skipped: number }>(
        window,
        'tab.maintenance',
        { windowId, action: 'release-idle' },
      );
      expect(release.affected).toBeGreaterThanOrEqual(2);
      for (const url of [urls[0]!, urls[1]!]) {
        const pid = pids.get(url)!;
        await expect
          .poll(
            () =>
              electronApp.evaluate(
                ({ app }, targetPid) =>
                  app.getAppMetrics().every((metric) => metric.pid !== targetPid),
                pid,
              ),
            { timeout: 20_000 },
          )
          .toBe(true);
      }

      // 标签仍在、无冷冻标识（用户要求「无冷冻标识」，这里断言快照真的没有 frozen）
      const released = await listTabs(window);
      for (const url of [urls[0]!, urls[1]!]) {
        expect(released.find((tab) => tab.url === url)).toMatchObject({ frozen: false });
      }

      // 3) 点击被释放的标签：自动重新加载并回到原页面
      await invoke(window, 'tab.setActive', { tabId: first!.id });
      await expect
        .poll(async () => (await listTabs(window)).find((tab) => tab.id === first!.id), {
          timeout: 20_000,
        })
        .toMatchObject({ url: urls[0], title: 'page-1', active: true, frozen: false });
      await expect
        .poll(() => rendererPid(electronApp, urls[0]!), { timeout: 20_000 })
        .toBeGreaterThan(0);

      // 4) 一键冷冻：活动标签不冻，后台标签变 frozen（已释放的第二个跳过）
      const freeze = await invoke<{ affected: number; skipped: number }>(
        window,
        'tab.maintenance',
        { windowId, action: 'freeze-all' },
      );
      expect(freeze.affected).toBeGreaterThanOrEqual(1);
      const frozen = await listTabs(window);
      expect(frozen.find((tab) => tab.id === first!.id)).toMatchObject({ frozen: false });
      expect(frozen.find((tab) => tab.id === third!.id)).toMatchObject({ frozen: true });

      // 4.5) 一键解冻（2026-12-04 用户指令）：冷冻的全部恢复，当前页保持不变
      const unfreeze = await invoke<{ affected: number; skipped: number }>(
        window,
        'tab.maintenance',
        { windowId, action: 'unfreeze-all' },
      );
      expect(unfreeze.affected).toBeGreaterThanOrEqual(1);
      const thawed = await listTabs(window);
      expect(thawed.find((tab) => tab.id === third!.id)).toMatchObject({ frozen: false });
      expect(thawed.find((tab) => tab.id === first!.id)).toMatchObject({
        active: true,
        frozen: false,
      });
      // 2026-12-05：批量解冻不激活、不加载、无运行——这里不再断言渲染进程
      // 自动重建（与旧语义相反）。用户点击标签后才开始激活与加载（IPC 直调
      // 等价于侧栏点击），下面 poll 到的进程即由点击触发。
      await invoke(window, 'tab.setActive', { tabId: third!.id });
      await expect
        .poll(() => rendererPid(electronApp, urls[2]!), { timeout: 20_000 })
        .toBeGreaterThan(0);

      // 4.6) 工作区级冷冻/解冻（总览页卡片菜单的能力面，走同一通道）
      const wsFreeze = await invoke<{ affected: number; workspaceId?: string }>(
        window,
        'tab.maintenance',
        { windowId, action: 'freeze-workspace', workspaceId: 'default' },
      );
      expect(wsFreeze.workspaceId).toBe('default');
      expect(wsFreeze.affected).toBeGreaterThanOrEqual(1);
      const wsFrozen = await listTabs(window);
      // 只断言三个已知页面标签（冷冻活动标签后主进程可能兜底新建主页标签，
      // 那是既有「冷冻激活页后接任」语义，不属于本断言范围）
      for (const tab of createdTabs) {
        expect(wsFrozen.find((item) => item.id === tab!.id)).toMatchObject({ frozen: true });
      }

      const wsUnfreeze = await invoke<{ affected: number }>(window, 'tab.maintenance', {
        windowId,
        action: 'unfreeze-workspace',
        workspaceId: 'default',
      });
      expect(wsUnfreeze.affected).toBeGreaterThanOrEqual(1);
      const wsThawed = await listTabs(window);
      for (const tab of createdTabs) {
        expect(wsThawed.find((item) => item.id === tab!.id)).toMatchObject({ frozen: false });
      }

      // 5) 一键关闭：固定标签之外全部关闭，窗口兜底留一个主页标签
      const close = await invoke<{ affected: number; skipped: number }>(window, 'tab.maintenance', {
        windowId,
        action: 'close-all',
      });
      expect(close.affected).toBeGreaterThanOrEqual(3);
      const remaining = await listTabs(window);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ url: 'urchin://newtab', active: true });
    } finally {
      await electronApp.close();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});
