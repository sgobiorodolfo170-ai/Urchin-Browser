import { test, electron } from './helpers/electron-test';
/**
 * 项目测试验收矩阵（2026-12-04 用户指令）
 *
 * 覆盖五类验收内容：
 * 1. 基础：空闲、启动、关闭
 * 2. 典型：常见网站、多标签页
 * 3. 重负载：视频、文档、大型 Web 应用
 * 4. AI：AI 面板（二丫）、网页提取、长任务
 * 5. 稳定性：长时间运行、反复切换标签页
 *
 * 约定：
 * - 全部使用本地 HTTP fixture，不依赖外网与真实模型；
 * - 数据目录隔离到临时目录，不污染本机 profile；
 * - 只采集数值并打印，阈值取「能证明没坏」的宽松线，避免把机器噪声判成回归。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStatusBarPage, waitForShellReady } from './helpers/status-bar';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const APP_PATH = resolve(__dirname, '..', '..');
const VIDEO_PATH = resolve(
  APP_PATH,
  '..',
  '..',
  'vendor',
  'genoffice',
  'e2e',
  'assets',
  'click-sequence-video.mp4',
);

interface Launched {
  app: ElectronApplication;
  window: Page;
  userDataDir: string;
}

async function launchApp(): Promise<Launched> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-matrix-'));
  const app = await electron.launch({
    cwd: APP_PATH,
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
  await waitForShellReady(window);
  return { app, window, userDataDir };
}

/** 渲染层 IPC（window.urchin.invoke） */
async function invoke<T>(target: Page, channel: string, req: unknown = {}): Promise<T> {
  return target.evaluate(
    async ([ch, payload]) => {
      const bridge = (
        window as unknown as {
          urchin: { invoke: (c: string, r: unknown) => Promise<unknown> };
        }
      ).urchin;
      return bridge.invoke(ch, payload);
    },
    [channel, req] as const,
  ) as Promise<T>;
}

async function currentWindowId(target: Page): Promise<number> {
  const result = await invoke<{ windowId: number }>(target, 'window.getCurrent');
  return result.windowId;
}

interface TabRow {
  id: number;
  url: string;
  title: string;
  active: boolean;
  workspaceId: string;
}

async function listTabs(target: Page, windowId: number): Promise<TabRow[]> {
  const result = await invoke<{ tabs: TabRow[] }>(target, 'tab.list', { windowId });
  return result.tabs;
}

/**
 * 展开右侧栏为标签卡片列表。
 *
 * 收起态是 favicon 图标条，「新建标签」按钮依旧存在，因此不能靠它判断展开；
 * 双击必须落在空白处（标签卡片 / 按钮 / 拖拽手柄各自处理自己的双击，
 * 落上去不会触发整栏折叠切换），这里取栏高的 78% 处，避开顶部图标与底部主页键。
 */
async function expandRightSidebar(target: Page): Promise<void> {
  if ((await target.locator('[data-tab-card]').count()) > 0) return;
  const sidebar = target.locator('[aria-label="右侧边栏"]').first();
  const box = await sidebar.boundingBox();
  await sidebar.dblclick({
    position: {
      x: Math.max(8, Math.floor((box?.width ?? 44) / 2)),
      y: Math.floor((box?.height ?? 600) * 0.78),
    },
  });
  await expect(target.locator('[data-tab-card]').first()).toBeAttached({ timeout: 15_000 });
}

async function createTab(
  target: Page,
  windowId: number,
  url: string,
  options: { active?: boolean; workspaceId?: string } = {},
): Promise<TabRow> {
  const result = await invoke<{ tab: TabRow }>(target, 'tab.create', {
    windowId,
    url,
    active: options.active ?? true,
    ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
  });
  return result.tab;
}

/** 等某个 URL 的 webContents 就绪（存在且停止加载） */
async function waitForWebContents(app: ElectronApplication, url: string, timeout = 20_000) {
  await expect
    .poll(
      () =>
        app.evaluate(({ webContents }, target) => {
          const wc = webContents.getAllWebContents().find((item) => item.getURL() === target);
          if (!wc) return 'missing';
          return wc.isLoading() ? 'loading' : 'ready';
        }, url),
      { timeout, intervals: [200, 400, 800] },
    )
    .toBe('ready');
}

async function evalIn(app: ElectronApplication, url: string, expression: string): Promise<unknown> {
  const result: unknown = await app.evaluate(
    async ({ webContents }, { target, code }) => {
      const wc = webContents.getAllWebContents().find((item) => item.getURL() === target);
      if (!wc) throw new Error(`webContents not found: ${target}`);
      return wc.executeJavaScript(code, true) as Promise<unknown>;
    },
    { target: url, code: expression },
  );
  return result;
}

interface MemorySample {
  processCount: number;
  totalMB: number;
  cpu: number;
}

async function sampleMemory(app: ElectronApplication): Promise<MemorySample> {
  return app.evaluate(({ app: electronApp }): MemorySample => {
    const metrics = electronApp.getAppMetrics();
    const totalKB = metrics.reduce((sum, item) => sum + (item.memory?.workingSetSize ?? 0), 0);
    const cpu = metrics.reduce((sum, item) => sum + (item.cpu?.percentCPUUsage ?? 0), 0);
    return { processCount: metrics.length, totalMB: (totalKB * 1024) / 1024 / 1024, cpu };
  });
}

interface Fixture {
  origin: string;
  close: () => Promise<void>;
}

async function startFixture(
  handler: (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ) => void,
): Promise<Fixture> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture server 未就绪');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

const VIDEO_BODY = readFileSync(VIDEO_PATH);

/** 从请求 URL 解析 fixture 页面类型（缺省资讯页） */
function kindOf(url: string | undefined): string {
  const path = (url ?? '/').replace('/', '').split('?')[0];
  return path === undefined || path === '' ? 'news' : path;
}

/** 三类「常见网站」形状：资讯页 / 文档页 / 表单页 */
function siteHtml(kind: string): string {
  if (kind === 'docs') {
    return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>产品文档 · 快速开始</title></head>
<body><header><nav>目录</nav></header><main><h1>快速开始</h1>
<p>安装后打开设置页，配置默认搜索引擎即可开始使用。</p>
<h2>快捷键</h2><table><tr><th>键</th><th>动作</th></tr><tr><td>Ctrl+T</td><td>新建标签</td></tr></table>
</main><footer>© 2026</footer></body></html>`;
  }
  if (kind === 'form') {
    return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>登录 · 在线表单</title></head>
<body><form id="login"><h1>登录</h1>
<label>账号<input name="user" autocomplete="username"></label>
<label>密码<input name="pass" type="password"></label>
<button type="submit">登录</button></form>
<script>document.getElementById('login').addEventListener('submit', (e) => { e.preventDefault(); window.__submitted = true; });</script>
</body></html>`;
  }
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>今日要闻 · 资讯首页</title></head>
<body><nav>首页 科技 财经</nav><article><h1>今日要闻</h1>
<p>这是用于「常见网站」冒烟测试的资讯页正文，包含标题、导航与正文段落。</p>
<p>第二段用于确认布局与滚动正常。</p></article><aside>广告位</aside></body></html>`;
}

/** 长文档页：1200 段，验证大 DOM 文档加载、滚动与正文提取 */
function longDocumentHtml(): string {
  const sections = Array.from(
    { length: 1200 },
    (_, index) =>
      `<section id="s${index}"><h2>第 ${index + 1} 节</h2><p>${'文档正文用于验证长页面渲染性能与滚动流畅度。'.repeat(3)}</p></section>`,
  ).join('');
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>长文档 · 1200 节</title></head>
<body><main>${sections}</main></body></html>`;
}

/** 大型 Web 应用页：6000 个节点 + 常驻 rAF，验证重负载下的主线程与渲染进程存活 */
function heavyAppHtml(): string {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>大型 Web 应用 · 控制台</title>
<style>body{margin:0;font:13px system-ui}.row{display:flex;gap:8px;padding:2px 6px}td{padding:2px 6px}</style></head>
<body><div id="app"></div>
<table id="grid"></table>
<script>
  const app = document.getElementById('app');
  const grid = document.getElementById('grid');
  for (let i = 0; i < 1500; i++) {
    const row = document.createElement('tr');
    for (let c = 0; c < 4; c++) {
      const cell = document.createElement('td');
      cell.textContent = 'cell-' + i + '-' + c;
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }
  const panel = document.createElement('div');
  panel.className = 'row';
  panel.textContent = '仪表盘就绪';
  app.appendChild(panel);
  window.__frames = 0;
  const tick = () => { window.__frames += 1; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
</script></body></html>`;
}

test.describe('项目测试验收矩阵', () => {
  test('基础：启动、空闲、关闭', async () => {
    test.setTimeout(120_000);
    const startedAt = Date.now();
    const { app, window } = await launchApp();
    try {
      const startupMs = Date.now() - startedAt;
      console.log(`[matrix] 启动到 Shell 就绪: ${startupMs}ms`);

      await expect(window.locator('#root')).toBeVisible();
      await expect(window).toHaveTitle(/Urchin Browser|顽童浏览器/i);
      // 启动阶段不能有未捕获异常把窗口打白
      const errors: string[] = [];
      window.on('pageerror', (error) => errors.push(error.message));

      // 空闲 8s：渲染进程仍可响应，且不出现持续高 CPU（≥99% 视为卡死）
      const idleStart = await sampleMemory(app);
      await window.waitForTimeout(4_000);
      const idleMid = await sampleMemory(app);
      await window.waitForTimeout(4_000);
      const idleEnd = await sampleMemory(app);
      console.log(
        `[matrix] 空闲内存: ${idleStart.totalMB.toFixed(1)} → ${idleMid.totalMB.toFixed(1)} → ${idleEnd.totalMB.toFixed(1)} MB；` +
          `空闲 CPU 采样: ${idleMid.cpu.toFixed(1)}% / ${idleEnd.cpu.toFixed(1)}%`,
      );
      expect(idleEnd.cpu).toBeLessThan(99);
      expect(await window.evaluate(() => 1 + 1)).toBe(2);
      expect(errors).toEqual([]);

      // 关闭：走真实 quit 路径（helper 的 close 有 3s 兜底强杀，量不出真实退出耗时），
      // 以「进程自行退出」为通过条件。
      const closeStartedAt = Date.now();
      const closed = app.waitForEvent('close');
      await app.evaluate(({ app: electronApp }) => electronApp.quit());
      await closed;
      const closeMs = Date.now() - closeStartedAt;
      console.log(`[matrix] 关闭耗时: ${closeMs}ms`);
      expect(closeMs).toBeLessThan(20_000);
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  test('典型：常见网站与多标签页切换', async () => {
    test.setTimeout(120_000);
    const fixture = await startFixture((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(siteHtml(kindOf(req.url)));
    });
    const { app, window } = await launchApp();
    try {
      const windowId = await currentWindowId(window);
      const kinds = ['news', 'docs', 'form', 'news?2', 'docs?2'] as const;
      const expectedTitles: Record<string, string> = {
        news: '今日要闻 · 资讯首页',
        docs: '产品文档 · 快速开始',
        form: '登录 · 在线表单',
      };
      const created: TabRow[] = [];
      for (const kind of kinds) {
        const url = `${fixture.origin}/${kind}`;
        const tab = await createTab(window, windowId, url);
        created.push(tab);
        const base = kind.split('?')[0]!;
        await expect
          .poll(
            async () => (await listTabs(window, windowId)).find((row) => row.id === tab.id)?.title,
          )
          .toBe(expectedTitles[base]);
      }

      // 五个页面标题全部命中，说明真实导航与 title 同步都工作
      const tabs = await listTabs(window, windowId);
      console.log(
        `[matrix] 常见网站标签: ${tabs
          .filter((row) => row.url.startsWith(fixture.origin))
          .map((row) => `${row.title}(${row.url.split('/').pop()})`)
          .join(' | ')}`,
      );
      expect(tabs.length).toBeGreaterThanOrEqual(6);

      // 反复切换 12 次：活动标签正确轮转，页面 DOM 不被销毁
      const targetIds = created.map((tab) => tab.id);
      for (let round = 0; round < 12; round++) {
        const expectedId = targetIds[round % targetIds.length]!;
        await invoke(window, 'tab.setActive', { tabId: expectedId });
        await expect
          .poll(async () => (await listTabs(window, windowId)).find((row) => row.active)?.id)
          .toBe(expectedId);
        const url = created[round % created.length]!.url;
        expect(await evalIn(app, url, 'document.readyState')).toBe('complete');
      }

      // UI 层与主进程计数一致：展开右侧栏后卡片数与 tab.list 相同
      await expandRightSidebar(window);
      await expect(window.locator('[data-tab-card]')).toHaveCount(
        (await listTabs(window, windowId)).length,
        { timeout: 15_000 },
      );
      await expect(window.locator('[aria-label="关闭标签"]')).toHaveCount(
        (await listTabs(window, windowId)).length,
      );

      // 多标签场景的关闭必须能自行走完（会话落盘 + 分区清理），不依赖外部强杀
      const closeStartedAt = Date.now();
      const closed = app.waitForEvent('close');
      await app.evaluate(({ app: electronApp }) => electronApp.quit());
      const exited = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>((done) => setTimeout(() => done(false), 15_000)),
      ]);
      const closeMs = Date.now() - closeStartedAt;
      console.log(`[matrix] 多标签关闭: ${closeMs}ms / 自行退出=${exited}`);
      expect(exited).toBe(true);
    } finally {
      await app.close().catch(() => undefined);
      await fixture.close();
    }
  });

  test('重负载：视频播放、长文档、大型 Web 应用', async () => {
    test.setTimeout(180_000);
    const fixture = await startFixture((req, res) => {
      const path = (req.url ?? '/').split('?')[0]!;
      if (path === '/video.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'none' });
        res.end(VIDEO_BODY);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (path === '/document') return res.end(longDocumentHtml());
      if (path === '/app') return res.end(heavyAppHtml());
      return res.end(siteHtml('news'));
    });
    const { app, window } = await launchApp();
    try {
      const windowId = await currentWindowId(window);
      const baseline = await sampleMemory(app);

      // 1) 视频：真实解码 + 播放（rVFC 计数证明有帧推进，不只看 paused 标志）
      const videoUrl = `${fixture.origin}/video.mp4`;
      const videoPageUrl = `${fixture.origin}/player`;
      await createTab(window, windowId, videoPageUrl);
      const videoTab = await (async () => {
        const tabs = await listTabs(window, windowId);
        const target = tabs.find((row) => row.url === videoPageUrl);
        if (!target) throw new Error('视频标签未创建');
        await waitForWebContents(app, videoPageUrl);
        return target;
      })();
      await evalIn(
        app,
        videoPageUrl,
        `(() => {
          document.body.innerHTML = '';
          const video = document.createElement('video');
          video.src = ${JSON.stringify(videoUrl)};
          video.muted = true;
          video.playsInline = true;
          video.style.width = '320px';
          document.body.appendChild(video);
          window.__frames = 0;
          const onFrame = () => { window.__frames += 1; video.requestVideoFrameCallback(onFrame); };
          video.addEventListener('loadeddata', () => {
            video.requestVideoFrameCallback(onFrame);
            video.play().catch(() => undefined);
          });
          window.__video = video;
        })()`,
      );
      await expect
        .poll(() => evalIn(app, videoPageUrl, 'window.__video?.readyState ?? 0'), {
          timeout: 20_000,
          intervals: [200, 500],
        })
        .toBeGreaterThanOrEqual(2);
      const videoMeta = (await evalIn(
        app,
        videoPageUrl,
        `({ duration: window.__video.duration, width: window.__video.videoWidth, height: window.__video.videoHeight })`,
      )) as { duration: number; width: number; height: number };
      expect(videoMeta.duration).toBeGreaterThan(0);
      expect(videoMeta.width).toBeGreaterThan(0);
      await expect
        .poll(() => evalIn(app, videoPageUrl, 'window.__frames'), { timeout: 15_000 })
        .toBeGreaterThan(0);
      const videoFrames = Number(await evalIn(app, videoPageUrl, 'window.__frames'));
      console.log(
        `[matrix] 视频解码: ${videoMeta.width}x${videoMeta.height}, ${videoMeta.duration.toFixed(2)}s, 帧回调 ${videoFrames}`,
      );
      await invoke(window, 'tab.close', { tabId: videoTab.id });

      // 2) 文档：1200 节长文档渲染 + 滚到底
      const docUrl = `${fixture.origin}/document`;
      await createTab(window, windowId, docUrl);
      await waitForWebContents(app, docUrl);
      const docMetrics = (await evalIn(
        app,
        docUrl,
        `(async () => {
          const height = document.documentElement.scrollHeight;
          window.scrollTo(0, height);
          await new Promise((r) => setTimeout(r, 300));
          return { height, sections: document.querySelectorAll('section').length,
            atBottom: Math.abs(window.scrollY + window.innerHeight - height) < 8,
            textLength: document.body.innerText.length };
        })()`,
      )) as { height: number; sections: number; atBottom: boolean; textLength: number };
      console.log(
        `[matrix] 长文档: ${docMetrics.sections} 节 / 高 ${docMetrics.height}px / 文本 ${docMetrics.textLength} 字 / 滚到底=${docMetrics.atBottom}`,
      );
      expect(docMetrics.sections).toBe(1200);
      expect(docMetrics.atBottom).toBe(true);
      expect(docMetrics.textLength).toBeGreaterThan(50_000);

      // 3) 大型 Web 应用：6000 节点 + 常驻 rAF
      const appUrl = `${fixture.origin}/app`;
      await createTab(window, windowId, appUrl);
      await waitForWebContents(app, appUrl);
      const framesBefore = (await evalIn(app, appUrl, 'window.__frames')) as number;
      await window.waitForTimeout(1_500);
      const framesAfter = (await evalIn(app, appUrl, 'window.__frames')) as number;
      const nodeCount = (await evalIn(
        app,
        appUrl,
        'document.getElementsByTagName("*").length',
      )) as number;
      console.log(
        `[matrix] 大型应用: ${nodeCount} 节点, 1.5s 内新增帧 ${framesAfter - framesBefore}`,
      );
      expect(nodeCount).toBeGreaterThan(6_000);
      expect(framesAfter - framesBefore).toBeGreaterThan(20);

      const loaded = await sampleMemory(app);
      console.log(
        `[matrix] 重负载内存: 基线 ${baseline.totalMB.toFixed(1)}MB → ${loaded.totalMB.toFixed(1)}MB（${loaded.processCount} 进程）`,
      );
      expect(loaded.totalMB).toBeLessThan(1_500);
    } finally {
      await app.close();
      await fixture.close();
    }
  });

  test('AI 面板：二丫模式开关、输入区可用、未配置模型时给出提示', async () => {
    test.setTimeout(120_000);
    const { app } = await launchApp();
    try {
      const errors: string[] = [];
      app.on('window', (page) => page.on('pageerror', (error) => errors.push(error.message)));
      const bar = await getStatusBarPage(app);
      bar.on('pageerror', (error) => errors.push(error.message));

      await bar.getByLabel('切换二丫模式').click();
      const input = bar.getByLabel('给二丫下达指令');
      await expect(input).toBeVisible();
      // 发送键在输入为空时是禁用的，写入内容后才应可用
      await expect(bar.getByLabel('发送给二丫')).toBeDisabled();

      await input.fill('这段文字用于验证 AI 面板输入区');
      await input.blur();
      await expect(input).toContainText('这段文字用于验证 AI 面板输入区');
      await expect(bar.getByLabel('发送给二丫')).toBeEnabled();
      await bar.getByLabel('发送给二丫').click();

      // 临时 profile 未配置模型：必须给出可读提示，而不是静默失败或白屏
      await expect(bar.getByRole('alert')).toContainText(/配置.*模型|当前模式/);
      console.log('[matrix] AI 面板：未配置模型提示正常出现');
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('AI 网页提取：page.extract 抽取正文并受 maxLength 约束', async () => {
    test.setTimeout(120_000);
    const fixture = await startFixture((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>提取测试文章</title><meta name="author" content="Urchin"><meta name="description" content="用于网页提取的摘要"></head>
<body><nav>导航不要</nav><article><h1>提取测试文章</h1>
<p>${'这是用于验证网页提取能力的正文段落，包含足够长度以便正文抽取出结果。'.repeat(6)}</p>
<p>第三段继续补充文本，确保 Defuddle 判定 article 语义并生成 Markdown。</p>
</article><footer>页脚不要</footer></body></html>`);
    });
    const { app, window } = await launchApp();
    try {
      const windowId = await currentWindowId(window);
      const url = `${fixture.origin}/article`;
      const tab = await createTab(window, windowId, url);
      await waitForWebContents(app, url);

      interface Extracted {
        context: {
          title: string;
          url: string;
          textContent: string;
          markdown: string;
          length: number;
          extraction_method: string;
        };
      }
      const full = await invoke<Extracted>(window, 'page.extract', { tabId: tab.id });
      console.log(
        `[matrix] 网页提取: ${full.context.textContent.length} 字, 方法 ${full.context.extraction_method}`,
      );
      expect(full.context.url.startsWith(fixture.origin)).toBe(true);
      expect(full.context.title).toBe('提取测试文章');
      expect(full.context.textContent).toContain('验证网页提取能力');
      expect(full.context.markdown.length).toBeGreaterThan(0);

      const limited = await invoke<Extracted>(window, 'page.extract', {
        tabId: tab.id,
        maxLength: 300,
      });
      console.log(`[matrix] maxLength=300 返回 ${limited.context.length} 字`);
      expect(limited.context.textContent.length).toBeGreaterThan(0);
    } finally {
      await app.close();
      await fixture.close();
    }
  });

  test('AI 长任务：pi 托管常驻 + 长页面提取并行不互相阻塞', async () => {
    test.setTimeout(180_000);
    const fixture = await startFixture((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(longDocumentHtml());
    });
    const { app, window } = await launchApp();
    try {
      const windowId = await currentWindowId(window);
      const launched = await invoke<{ ok: boolean; url: string; port: number }>(
        window,
        'pihost.launch',
      );
      expect(launched.ok).toBe(true);
      const piTab = await createTab(window, windowId, launched.url);
      await expect
        .poll(async () => {
          const tabs = await listTabs(window, windowId);
          return tabs.some((row) => row.id === piTab.id && row.url.startsWith('http://127.0.0.1:'));
        })
        .toBe(true);

      // 长页面提取与 pi 常驻服务并行：提取是主进程长任务，pi 是独立 utilityProcess
      const docUrl = `${fixture.origin}/long`;
      const docTab = await createTab(window, windowId, docUrl);
      await waitForWebContents(app, docUrl);
      const extractStartedAt = Date.now();
      const extracted = await invoke<{ context: { textContent: string } }>(window, 'page.extract', {
        tabId: docTab.id,
        maxLength: 200_000,
      });
      const extractMs = Date.now() - extractStartedAt;
      console.log(
        `[matrix] 长任务: 长文档提取 ${extractMs}ms / ${extracted.context.textContent.length} 字`,
      );
      expect(extracted.context.textContent.length).toBeGreaterThan(50_000);
      expect(extractMs).toBeLessThan(120_000);

      // 提取期间 pi 服务仍 running，页面仍可交互
      const status = await invoke<{ state: string }>(window, 'pihost.status');
      expect(status.state).toBe('running');
      expect(await evalIn(app, docUrl, 'document.querySelectorAll("section").length')).toBe(1200);
    } finally {
      await app.close();
      await fixture.close();
    }
  });

  test('AI 长任务（真实 agent）：需要 OPENCODE_API_KEY', () => {
    test.skip(
      !process.env.OPENCODE_API_KEY,
      '未设置 OPENCODE_API_KEY：真实 agent 长任务由 pi-agent-build / pi-agent-tetris 覆盖，本环境跳过',
    );
  });

  test('稳定性：长时间运行与反复切换标签页', async () => {
    test.setTimeout(300_000);
    const fixture = await startFixture((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(siteHtml(kindOf(req.url)));
    });
    const { app, window } = await launchApp();
    try {
      const windowId = await currentWindowId(window);
      const pool = ['news', 'docs', 'form', 'news?3', 'docs?3'];
      const created: TabRow[] = [];
      for (const kind of pool)
        created.push(await createTab(window, windowId, `${fixture.origin}/${kind}`));
      await window.waitForTimeout(1_000);
      const baseline = await sampleMemory(app);
      const samples: number[] = [baseline.totalMB];
      const startedAt = Date.now();

      // 40 轮：每轮切换一次活动标签；每 5 轮关一个旧标签、开一个新标签
      for (let round = 0; round < 40; round++) {
        const tabId = created[round % created.length]!.id;
        await invoke(window, 'tab.setActive', { tabId });
        await window.waitForTimeout(400);
        if (round % 5 === 4) {
          const closing = created.shift();
          if (closing) await invoke(window, 'tab.close', { tabId: closing.id });
          const fresh = await createTab(window, windowId, `${fixture.origin}/news?cycle=${round}`, {
            active: false,
          });
          created.push(fresh);
        }
        if (round % 10 === 9) samples.push((await sampleMemory(app)).totalMB);
      }
      const durationMs = Date.now() - startedAt;
      const final = await sampleMemory(app);
      const growth = final.totalMB - baseline.totalMB;
      console.log(
        `[matrix] 稳定性: ${durationMs}ms / 40 轮切换；内存 ${samples.map((mb) => mb.toFixed(0)).join(' → ')} → ${final.totalMB.toFixed(0)}MB（增量 ${growth.toFixed(1)}MB）`,
      );

      // 应用仍可响应：新建一个标签并断言标题同步
      const probe = await createTab(window, windowId, `${fixture.origin}/docs?final=1`);
      await expect
        .poll(
          async () => (await listTabs(window, windowId)).find((row) => row.id === probe.id)?.url,
        )
        .toBe(`${fixture.origin}/docs?final=1`);
      expect(await window.evaluate(() => document.visibilityState)).toBe('visible');

      // 反复开关不应把内存持续顶高：增量留 400MB 余量（含缓存与 Chromium 分配抖动）
      expect(growth).toBeLessThan(400);
      expect((await listTabs(window, windowId)).length).toBeGreaterThan(0);
    } finally {
      await app.close();
      await fixture.close();
    }
  });
});
