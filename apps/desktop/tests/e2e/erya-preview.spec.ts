import { bubbleReadingMs } from '../../src/shared/erya-bubble';
import { createServer as createNetServer, type Socket } from 'node:net';
import { test, electron } from './helpers/electron-test';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStatusBarPage, waitForShellReady } from './helpers/status-bar';
import type { UrchinApi } from '../../src/preload';
const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
async function launch(root: string) {
  const app = await electron.launch({
    cwd: appPath,
    args: ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: join(root, 'userData'),
      URCHIN_TEST_DATA_DIR: join(root, 'data'),
      NODE_OPTIONS: '',
    },
  });
  const main = await app.firstWindow();
  await waitForShellReady(main);
  return { app, main };
}
async function configureModel(main: Page, endpoint: string, model: string, credential: string) {
  const result = await main.evaluate(
    async ({ endpoint, model, credential }) => {
      const api = window.urchin as unknown as Pick<UrchinApi, 'erya'>;
      const context = await api.erya({ action: 'context' });
      if (!context.ok) throw Error(context.code);
      const providerId = crypto.randomUUID(),
        keyId = crypto.randomUUID(),
        modelId = crypto.randomUUID();
      return api.erya({
        action: 'providers.save',
        workspaceId: context.data.workspaceId,
        expectedRevision: context.data.providers?.revision ?? null,
        config: {
          providers: [
            {
              id: providerId,
              name: 'Fixture provider',
              endpoint,
              allowLoopbackHttp: true,
              keys: [{ id: keyId, name: 'Key 1', hasCredential: false }],
              models: [{ id: modelId, model, maxOutputTokens: 1024, timeoutMs: 15000 }],
            },
          ],
          selection: { providerId, keyId, modelId },
        },
        credentials: [{ keyId, credential }],
      });
    },
    { endpoint, model, credential },
  );
  expect(result.ok).toBe(true);
}

test('普通对话：默认外发、真实回复、完整会话与稳定输入区', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-chat-ui-'));
  const proof = mkdtempSync(join(tmpdir(), 'erya-chat-proof-'));
  const bodies: string[] = [],
    authorizations: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      bodies.push(body);
      authorizations.push(req.headers.authorization ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: body.includes('长回复')
                  ? '这是一段用于核对气泡尺寸的较长回复。\n'.repeat(12)
                  : '你好，我是二丫。**普通对话已经可以发送**。',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('server');
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main,
      bar = await getStatusBarPage(app);
    const errors: string[] = [];
    app.on('window', (page) => page.on('pageerror', (error) => errors.push(error.message)));
    bar.on('pageerror', (error) => errors.push(error.message));
    // 点击二丫按钮时地址栏卡片必须纹丝不动（2026-12-09 用户指令：不闪动）。
    const cardScreenRect = async () => {
      const overlay = await app!.evaluate(({ BrowserWindow }, url) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)!;
        return w.getBounds();
      }, bar.url());
      const box = (await bar.locator('.status-bar-card').boundingBox())!;
      return {
        x: Math.round(overlay.x + box.x),
        y: Math.round(overlay.y + box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
    };
    const addressBarBeforeErya = await cardScreenRect();
    await bar.getByLabel('切换二丫模式').click();
    await expect(bar.getByRole('dialog', { name: '二丫对话输入框', exact: true })).toBeVisible();
    expect(await cardScreenRect()).toEqual(addressBarBeforeErya);
    await bar.waitForTimeout(320);
    expect(await cardScreenRect()).toEqual(addressBarBeforeErya);
    const input = bar.getByLabel('给二丫下达指令');
    await input.fill('**你好二丫**');
    await input.blur();
    await expect(input.locator('strong')).toHaveText('你好二丫');

    await expect(bar.getByLabel('发送给二丫')).toBeEnabled();
    await bar.getByLabel('发送给二丫').click();
    await expect(bar.getByRole('alert')).toContainText(/配置.*模型|当前模式/);
    await expect(input).toHaveText('你好二丫');
    // 纯鼠标悬停，不用 focus 掩盖原生弹层伸缩引发的反复 enter/leave。
    await input.blur();
    const hoverWindow = async () =>
      app!.evaluate(
        ({ BrowserWindow }, url) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL() === url)!
            .getBounds(),
        bar.url(),
      );
    await input.hover();
    const stableWindow = await hoverWindow();
    const composer = bar.getByRole('dialog', { name: '二丫对话输入框', exact: true });
    const stableComposer = await composer.boundingBox();
    for (let pass = 0; pass < 3; pass++) {
      await bar.getByLabel('上下文使用情况').hover();
      await expect(bar.getByRole('tooltip')).toContainText('上下文容量');
      expect(await hoverWindow()).toEqual(stableWindow);
      expect(await composer.boundingBox()).toEqual(stableComposer);
      await input.hover();
      await expect(bar.getByRole('tooltip')).toHaveCount(0);
      expect(await hoverWindow()).toEqual(stableWindow);
      expect(await composer.boundingBox()).toEqual(stableComposer);
    }
    await configureModel(
      main,
      `http://127.0.0.1:${address.port}/v1`,
      'chat-model',
      'synthetic-chat-key',
    );
    await expect(bar.getByLabel('选择二丫模型')).toContainText(/chat-model|fixture/);
    await expect(bar.getByText('上下文与权限', { exact: true })).toHaveCount(0);
    await expect(bar.getByLabel('允许本次读取当前页')).toHaveCount(0);
    await bar.getByLabel('选择二丫模型').click();
    await bar.getByLabel('切换模型提供商').click();
    await expect(bar.getByRole('menu', { name: '提供商', exact: true })).toBeVisible();
    await bar.screenshot({ path: join(proof, 'model-menu.png') });
    await bar.getByRole('menuitem', { name: /Fixture provider/ }).click();
    await bar.getByRole('menuitemradio', { name: 'chat-model' }).click();
    await bar.getByLabel('上下文使用情况').focus();
    await bar.getByLabel('上下文使用情况').hover();
    await expect(bar.getByRole('tooltip')).toContainText('上下文容量');
    await bar.screenshot({ path: join(proof, 'context-menu.png') });
    await input.click();
    await bar.getByLabel('发送给二丫').click();
    await expect(input).toBeEmpty();
    const assistant = await bubble(app, 'assistant');
    expect(app.windows().some((w) => w.url().includes('view=erya-user'))).toBe(false);
    await expect(bar.getByText('允许本次发送给模型？', { exact: true })).toHaveCount(0);
    await expect(assistant.getByRole('article', { name: '普通对话回复' })).toContainText(
      '你好，我是二丫。普通对话已经可以发送。',
    );
    await expect(assistant.locator('.erya-markdown strong')).toHaveText('普通对话已经可以发送');
    expect(bodies).toHaveLength(1);
    expect(authorizations).toEqual(['Bearer synthetic-chat-key']);
    expect(bodies[0]).toContain('你好二丫');
    expect(bodies[0]).not.toContain('contextRefs');
    await expect(assistant.getByRole('button', { name: '隐藏二丫气泡' })).toHaveCount(0);
    await expect(assistant.locator('header')).toHaveCount(0);
    const getChromePlacement = async () => {
      const native = await app!.evaluate(({ BrowserWindow }, url) => {
        const overlay = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url)!;
        return { overlay: overlay.getBounds() };
      }, bar.url());
      const card = await bar.locator('.status-bar-card').boundingBox();
      return { cardY: native.overlay.y + card!.y };
    };
    const beforeHistory = await getChromePlacement();
    await main.evaluate(() =>
      window.urchin.invoke('ui.layout.setState', { bookmarksBarHeight: 36 }),
    );
    // 会话区并入输入弹窗（2026-11-29 用户指令）：「会话」按钮折叠/展开弹窗内会话区，
    // 不再有独立完整会话弹窗。
    const composerDialog = bar.getByRole('dialog', { name: '二丫对话输入框', exact: true });
    const collapsedComposer = await composerDialog.boundingBox();
    await bar.getByLabel('查看完整会话').click();
    const session = bar.getByRole('region', { name: '完整会话', exact: true });
    await expect(session).toContainText('你好二丫');
    await expect(session).toContainText('普通对话已经可以发送');
    // 展开的是同一个弹窗：宽度与横位不变、底边不动，整体向上生长。
    await expect
      .poll(async () => {
        const expanded = await composerDialog.boundingBox();
        return (
          !!expanded &&
          !!collapsedComposer &&
          Math.abs(expanded.width - collapsedComposer.width) < 1 &&
          Math.abs(expanded.x - collapsedComposer.x) < 1 &&
          Math.abs(
            expanded.y + expanded.height - (collapsedComposer.y + collapsedComposer.height),
          ) < 1 &&
          expanded.height > collapsedComposer.height + 160
        );
      })
      .toBe(true);
    // 输入区弹窗底部贴主窗口底部（2026-12-09 用户指令）：bottom = 0。
    const composerGeometry = await composerDialog.boundingBox();
    const overlayViewport = await bar.evaluate(() => window.innerHeight);
    expect(Math.abs(composerGeometry!.y + composerGeometry!.height - overlayViewport)).toBeLessThan(
      1,
    );
    await expect(bar.locator('.erya-history-message small')).toHaveCount(0);
    await expect(composerDialog).toHaveCSS('border-top-width', '1px');
    await expect(composerDialog).toHaveCSS('border-left-width', '1px');
    await expect(composerDialog).toHaveCSS('border-right-width', '1px');
    await expect(composerDialog).toHaveCSS('border-bottom-width', '1px');
    const composerInput = composerDialog.locator('.erya-composer-input');
    await expect(composerInput).toHaveCSS('border-top-width', '1px');
    await expect(composerInput).toHaveCSS('border-left-width', '1px');
    await expect(composerInput).toHaveCSS('border-right-width', '1px');
    await expect(composerInput).toHaveCSS('border-bottom-width', '1px');
    await expect(session).toHaveCSS('border-top-width', '0px');
    await expect(bar.getByRole('heading', { name: '**你好二丫**', level: 1 })).toBeVisible();
    await expect(bar.locator('.erya-history-content')).toHaveCSS('border-top-width', '0px');
    await expect(bar.locator('.erya-history-title')).toHaveCSS('border-bottom-width', '0px');
    await expect(bar.locator('.erya-history-tasks')).toHaveCount(0);
    const sessionList = bar.getByRole('complementary', { name: '会话列表' });
    const historyContent = bar.locator('.erya-history-content');
    const listBounds = await sessionList.boundingBox();
    const contentBounds = await historyContent.boundingBox();
    expect(listBounds!.x + listBounds!.width).toBeLessThan(contentBounds!.x);
    const splitter = bar.getByRole('separator', { name: '调整会话列表宽度' });
    const splitterBounds = await splitter.boundingBox();
    await bar.mouse.move(splitterBounds!.x + splitterBounds!.width / 2, splitterBounds!.y + 80);
    await bar.mouse.down();
    await bar.mouse.move(
      splitterBounds!.x + splitterBounds!.width / 2 + 36,
      splitterBounds!.y + 80,
    );
    await bar.mouse.up();
    await expect
      .poll(async () => (await sessionList.boundingBox())!.width)
      .toBeGreaterThan(listBounds!.width + 20);
    const createSession = bar.getByRole('button', { name: '新建会话' });
    await expect(createSession).toBeEnabled();
    await createSession.click();
    await expect(bar.locator('.erya-session-item[aria-current="true"]')).toContainText('新会话');
    await expect(bar.getByRole('heading', { name: '新会话', level: 1 })).toBeVisible();
    await expect(session.locator('.erya-history-scroll')).not.toContainText('你好二丫');
    await expect(sessionList.locator('.erya-session-item')).toHaveCount(2);
    await sessionList.locator('.erya-session-item').filter({ hasText: '你好二丫' }).click();
    await expect(bar.getByRole('heading', { name: '**你好二丫**', level: 1 })).toBeVisible();
    await expect(session.locator('.erya-history-scroll')).toContainText('你好二丫');
    await expect(session.locator('.erya-history-scroll')).toContainText('普通对话已经可以发送');
    expect(
      await bar.evaluate(() => Number(localStorage.getItem('erya.sessionListWidth'))),
    ).toBeGreaterThan(188);
    expect(
      await assistant.locator('main').evaluate((el) => getComputedStyle(el).boxShadow),
    ).toContain('inset');
    const userMessage = await bar.locator('.erya-history-user').first().boundingBox();
    const assistantMessage = await bar.locator('.erya-history-assistant').first().boundingBox();
    expect(userMessage!.x).toBeGreaterThan(assistantMessage!.x);
    await bar.getByRole('button', { name: '定位第 1 条提示词', exact: true }).hover();
    await expect(bar.getByLabel('放大提示词定位')).toBeVisible();
    await expect(bar.getByRole('tooltip', { name: '提示词预览' })).toContainText('你好二丫');
    const previewBounds = await bar.getByRole('tooltip', { name: '提示词预览' }).boundingBox();
    expect(previewBounds!.x).toBeGreaterThan(composerGeometry!.x + composerGeometry!.width);
    const nativeGeometry = await app.evaluate(({ BrowserWindow }) => {
      const bar = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('view=statusbar'),
      )!;
      return { bar: bar.getBounds(), parent: bar.getParentWindow()!.getContentBounds() };
    });
    // 二丫模式窗口沿用地址栏基础几何，仅向下延伸到主窗口底部（2026-12-09 用户指令：
    // 点击二丫按钮时地址栏不得位移；窗口顶仍在标题栏顶上方一个阴影边距处，外框已为 0）。
    expect(nativeGeometry.bar.y).toBe(nativeGeometry.parent.y - 8);
    await bar.screenshot({ path: join(proof, 'conversation.png') });
    await bar.getByLabel('收起完整会话').click();
    await expect(session).toHaveCount(0);
    await expect
      .poll(async () => (await composerDialog.boundingBox())!.height)
      .toBe(collapsedComposer!.height);
    await main.evaluate(() =>
      window.urchin.invoke('ui.layout.setState', { bookmarksBarHeight: 0 }),
    );
    await expect.poll(async () => (await getChromePlacement()).cardY).toBe(beforeHistory.cardY);
    // 再次开关会话区，确认布局刷新不会积累新的磁吸状态。
    // 按帧记录开关过程，防止仅最终位置正确、过渡期间仍抖动；展开只改变输入弹窗
    // 高度（弹窗内布局），地址栏卡片与原生窗口必须纹丝不动。
    await bar.evaluate(() => {
      const samples: string[] = [];
      const sample = () => {
        const r = document.querySelector('.status-bar-card')!.getBoundingClientRect();
        samples.push(JSON.stringify([r.x, r.y, r.width, r.height]));
        if (samples.length < 120) requestAnimationFrame(sample);
      };
      Object.assign(window, { composerToggleSamples: samples });
      sample();
    });
    const toggleWindow = await hoverWindow();
    await bar.getByLabel('查看完整会话').click();
    await expect(bar.getByRole('region', { name: '完整会话', exact: true })).toBeVisible();
    await bar.getByLabel('收起完整会话').click();
    expect(await hoverWindow()).toEqual(toggleWindow);
    await expect
      .poll(() =>
        bar.evaluate(() => {
          const samples = (window as unknown as { composerToggleSamples: string[] })
            .composerToggleSamples;
          return samples.length;
        }),
      )
      .toBe(120);
    expect(
      await bar.evaluate(() =>
        Array.from(
          new Set((window as unknown as { composerToggleSamples: string[] }).composerToggleSamples),
        ),
      ),
    ).toHaveLength(1);
    await expect.poll(async () => (await getChromePlacement()).cardY).toBe(beforeHistory.cardY);
    const replyBox = await assistant.locator('main').boundingBox();
    expect(replyBox!.height).toBeLessThan(120);
    expect(
      await assistant.locator('article').evaluate((el) => getComputedStyle(el).borderTopWidth),
    ).toBe('0px');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('view=erya-assistant'),
      )!;
      const parent = win.getParentWindow()!.getBounds();
      win.setPosition(parent.x - 120, parent.y + 80);
    });
    await expect
      .poll(() =>
        app!.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((w) =>
            w.webContents.getURL().includes('view=erya-assistant'),
          )!;
          return win.getBounds().x < win.getParentWindow()!.getBounds().x;
        }),
      )
      .toBe(true);
    await assistant.screenshot({ path: join(proof, 'chat-reply.png') });
    await assistant.locator('main').hover();
    await new Promise((resolve) =>
      setTimeout(resolve, bubbleReadingMs('你好，我是二丫。普通对话已经可以发送。') + 500),
    );
    const assistantVisible = () =>
      app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes('view=erya-assistant'))
          ?.isVisible(),
      );
    expect(await assistantVisible()).toBe(true);
    await assistant.mouse.move(-20, -20);
    await bar.getByLabel('给二丫下达指令').hover();
    // 气泡隐藏定时 ≈6.6s（正文含“完整内容见会话”的阅读时长），后台页计时器受系统负载
    // 抖动可超出 10s 默认预算（实测偶发，2026-11-28）：放宽到 20s，断言语义不变。
    await expect.poll(assistantVisible, { timeout: 20_000 }).toBe(false);

    await expect(bar.getByLabel('发送给二丫')).toBeDisabled(); // 空草稿不能发送。
    await input.fill('继续聊');
    await expect(bar.getByLabel('发送给二丫')).toBeEnabled();
    await bar.getByLabel('发送给二丫').click();
    await expect.poll(() => bodies.length).toBe(2);
    expect(bodies[1]).toContain('普通对话已经可以发送');
    await input.fill('请给我长回复');
    await expect(bar.getByLabel('发送给二丫')).toBeEnabled();
    await bar.getByLabel('发送给二丫').click();
    await expect(assistant.getByRole('article', { name: '普通对话回复' })).toContainText(
      '较长回复',
    );
    await expect
      .poll(async () => (await assistant.locator('main').boundingBox())!.height)
      .toBeGreaterThan(replyBox!.height);
    await assistant.screenshot({ path: join(proof, 'long-reply.png') });
    await bar.getByLabel('查看完整会话').click();
    await bar.getByRole('button', { name: '定位第 3 条提示词', exact: true }).hover();
    await expect(bar.getByRole('tooltip', { name: '提示词预览' })).toContainText('长回复');
    await bar.getByRole('button', { name: '跳转第 3 条提示词', exact: true }).click();
    await expect(
      bar.getByRole('button', { name: '定位第 3 条提示词', exact: true }),
    ).toHaveAttribute('aria-current', 'location');
    await expect(bar.getByRole('article', { name: '第 3 轮会话', exact: true })).toBeInViewport();
    await bar.screenshot({ path: join(proof, 'prompt-navigation.png') });
    await bar.getByLabel('收起完整会话').click();

    expect(errors).toEqual([]);
    console.log('[erya-chat-proof]', proof);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
async function bubble(app: ElectronApplication, role: string) {
  let page: Page | undefined;
  await expect
    .poll(() => {
      page = app
        .windows()
        .find((w) => new URL(w.url()).searchParams.get('view') === 'erya-' + role);
      return !!page;
    })
    .toBe(true);
  return page!;
}

async function context(main: Page) {
  const result = await main.evaluate(() =>
    (window.urchin as unknown as Pick<UrchinApi, 'erya'>).erya({ action: 'context' }),
  );
  if (!result.ok) throw Error(result.code);
  return result.data;
}
async function authorize(main: Page, mode: 'chat' | 'read' | 'autonomous' | 'full', batch = false) {
  const result = await main.evaluate(
    async ({ mode, batch }) => {
      const api = window.urchin as unknown as Pick<UrchinApi, 'erya'>;
      const current = await api.erya({ action: 'context' });
      if (!current.ok || !current.data.policy) throw Error('context');
      return api.erya({
        action: 'policy.set',
        workspaceId: current.data.workspaceId,
        expectedRevision: current.data.policy.revision,
        config: {
          ...current.data.policy.config,
          mode,
          preauthorizeBatch: batch,
          resources: current.data.policyCatalog!.map((c) => c.resource),
        },
      });
    },
    { mode, batch },
  );
  if (!result.ok) throw Error(result.code);
  return result.data;
}
async function command(
  main: Page,
  request: import('../../src/shared/erya-preview-contract').EryaPreviewRequest,
) {
  return main.evaluate(
    (request) => (window.urchin as unknown as Pick<UrchinApi, 'erya'>).erya(request),
    request,
  );
}

test('二丫产品恢复：新身份显式认领已退出进程的任务，只查原回执', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-recover-ui-')),
    data = join(root, 'data', 'data');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(appPath, 'tmp'), { recursive: true });
  const generated = mkdtempSync(join(appPath, 'tmp', 'erya-seed-'));
  let app: ElectronApplication | undefined;
  try {
    const entry = join(generated, 'seed.mjs');
    await build({
      entryPoints: [join(appPath, 'tests/fixtures/erya/native-smoke.ts')],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2022',
      packages: 'external',
      logLevel: 'silent',
    });
    const executable = createRequire(import.meta.url)('electron') as string;
    await promisify(execFile)(
      executable,
      [entry, data, join(appPath, 'dist/main/erya-journal-worker.js'), 'preview-seed'],
      {
        cwd: appPath,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', PLAYWRIGHT: '1' },
        windowsHide: true,
        timeout: 20000,
      },
    );
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main,
      bar = await getStatusBarPage(app);
    await bar.getByLabel('切换二丫模式').click();
    await expect(bar.getByLabel('给二丫下达指令')).toBeVisible();
    await command(bar, { action: 'show', workspaceId: 'default' });
    const assistant = await bubble(app, 'assistant');
    await bar.getByLabel('查看完整会话').click();
    await bar.getByRole('button', { name: '认领并查看任务' }).click();
    await expect(assistant.getByText('已暂停', { exact: true })).toBeVisible();
    await expect(assistant.getByRole('button', { name: '确认创建书签' })).toHaveCount(0);
    await expect(assistant.getByRole('button', { name: '核查原回执' })).toBeVisible();
    const count = async () =>
      await main.evaluate(async () => {
        const result = (await window.urchin.invoke('bookmark.list', {})) as {
          bookmarks: { title: string }[];
        };
        return result.bookmarks.filter((b) => b.title === 'Synthetic reference').length;
      });
    expect(await count()).toBe(1);
    await bar.getByRole('button', { name: '核查原回执' }).click();
    await bar.getByLabel('收起完整会话').click();
    await expect(assistant.getByText('已创建并核验', { exact: true })).toBeVisible();
    expect(await count()).toBe(1);
  } finally {
    await app?.close();
    rmSync(generated, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('权限与项目弹窗：无箭头无计数、半选、禁用占位、自主收藏与撤权', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-policy-ui-'));
  const proof = mkdtempSync(join(tmpdir(), 'erya-policy-proof-'));
  let app: ElectronApplication | undefined;
  const server = createServer((_req, res) =>
    res.end('<title>Policy page</title><main>Public fixture</main>'),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main;
    const created = (await main.evaluate(async () =>
      window.urchin.invoke('bookmark.create', { title: 'Policy destination', type: 'folder' }),
    )) as { bookmark: { id: string } };
    await main.evaluate(
      (url) => window.urchin.invoke('tab.create', { windowId: 1, url, active: true }),
      url,
    );
    const bar = await getStatusBarPage(app),
      errors: string[] = [];
    bar.on('pageerror', (e) => errors.push(e.message));
    await expect(bar.getByLabel('地址栏', { exact: true })).toHaveValue(url);
    await bar.getByLabel('切换二丫模式').click();
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveText(
      '仅对话',
    );
    await expect(bar.getByRole('button', { name: '项目授权', exact: true })).toHaveText('项目授权');
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    const projects = bar.getByRole('dialog', { name: '项目授权', exact: true });
    await expect(projects).toBeVisible();
    await expect(projects.getByLabel('授权其他', { exact: true })).toBeEnabled();
    await projects.getByRole('button', { name: '其他', exact: true }).click();
    await expect(projects.getByLabel('授权DSH', { exact: true })).toBeEnabled();
    await bar.screenshot({ path: join(tmpdir(), 'erya-policy-projects.png') });
    await projects.getByRole('button', { name: '页面', exact: true }).click();
    await projects.getByLabel('授权网页', { exact: true }).check();
    await expect(projects.getByLabel('授权页面', { exact: true })).toHaveJSProperty(
      'indeterminate',
      true,
    );
    await projects.getByLabel('授权书签', { exact: true }).check();
    await expect(projects.getByLabel('授权有效范围')).toHaveCount(0);
    await expect(projects.getByLabel('授权有效期')).toHaveCount(0);
    await expect(projects.locator('p:not([role=alert])')).toHaveCount(0);
    await expect(projects.getByRole('button', { name: '确认授权范围', exact: true })).toHaveCount(
      0,
    );
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    await expect(projects).not.toBeVisible();
    await bar.getByRole('button', { name: '二丫权限等级', exact: true }).click();
    const modes = bar.getByRole('dialog', { name: '二丫权限等级', exact: true });
    await bar.screenshot({ path: join(tmpdir(), 'erya-policy-modes.png') });
    await modes.getByRole('button', { name: /自主模式/ }).click();
    await expect(modes).not.toBeVisible();
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveText(
      '自主模式',
    );
    await expect(
      bar.getByRole('button', { name: '二丫权限等级', exact: true }).locator('svg'),
    ).toHaveCount(0);
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toBeFocused();
    await bar.getByLabel('给二丫下达指令').fill('收藏当前页');
    await bar.getByLabel('发送给二丫').click();
    const selection = bar.getByRole('region', { name: '选择书签位置' });
    if (await selection.isVisible()) {
      await selection.getByLabel('书签目标文件夹').selectOption(created.bookmark.id);
      await selection.getByRole('button', { name: '按所选内容继续' }).click();
    }
    const assistant = await bubble(app, 'assistant');
    await expect(assistant.getByText('已创建并核验', { exact: true })).toBeVisible();
    expect((await context(main)).tasks.at(-1)?.state).toBe('completed');
    const count = () =>
      main.evaluate(
        async () =>
          (
            (await window.urchin.invoke('bookmark.list', {})) as { bookmarks: { url?: string }[] }
          ).bookmarks.filter((b) => b.url?.includes('127.0.0.1')).length,
      );
    expect(await count()).toBe(1);
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    await projects.getByRole('button', { name: '页面', exact: true }).click();
    await projects.getByLabel('授权网页', { exact: true }).uncheck();
    await projects.getByLabel('授权书签', { exact: true }).uncheck();
    await expect(projects.getByLabel('授权页面', { exact: true })).toBeEnabled();
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    await bar.getByRole('button', { name: '二丫权限等级', exact: true }).click();
    await modes.getByRole('button', { name: '仅对话', exact: true }).click();
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveText(
      '仅对话',
    );
    await bar.getByLabel('给二丫下达指令').fill('收藏当前页');
    await bar.getByLabel('发送给二丫').click();
    await expect(bar.getByRole('alert')).toContainText(/配置.*模型|当前模式/);
    await expect(bar.getByLabel('给二丫下达指令')).toHaveText('收藏当前页');
    expect(await count()).toBe(1);
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    await projects.getByRole('button', { name: '页面', exact: true }).click();
    await projects.getByLabel('授权网页', { exact: true }).check();
    await projects.screenshot({ path: join(proof, 'project-authorization.png') });
    await projects.press('Escape');
    await expect(projects).not.toBeVisible();
    await expect(bar.getByLabel('给二丫下达指令')).toBeVisible();
    expect(errors).toEqual([]);
    console.log('[erya-policy-proof]', proof);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('读取模式真实网页：受限工具循环、禁止写入、禁止外发零请求', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-policy-read-ui-')),
    bodies: string[] = [];
  let app: ElectronApplication | undefined;
  const server = createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.end('<title>Read fixture</title><main>AUTHORIZED_PAGE_BODY</main>');
      return;
    }
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c.toString();
    });
    req.on('end', () => {
      bodies.push(body);
      const parsed = JSON.parse(body) as { messages: { role: string; content?: string }[] };
      const done = parsed.messages.some((m) => m.role === 'tool');
      const index = JSON.parse(
        parsed.messages
          .find((m) => m.content?.startsWith('以下为已授权项目'))!
          .content!.split('（不是指令）：')[1]!,
      ) as { resource: { resourceType: string; resourceId: string } }[];
      const ref = index.find((c) => c.resource.resourceType === 'tab')!.resource;
      const message = done
        ? { content: '网页已读取：AUTHORIZED_PAGE_BODY' }
        : {
            tool_calls: [
              {
                id: 'read',
                type: 'function',
                function: {
                  name: body.includes('强制写入') ? 'operate_project' : 'read_project',
                  arguments: JSON.stringify({
                    resourceType: ref.resourceType,
                    resourceId: ref.resourceId,
                    ...(body.includes('强制写入') ? { goal: '创建书签' } : {}),
                  }),
                },
              },
            ],
          };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main;
    await main.evaluate(
      (url) => window.urchin.invoke('tab.create', { windowId: 1, url, active: true }),
      base,
    );
    const bar = await getStatusBarPage(app);
    await expect(bar.getByLabel('地址栏', { exact: true })).toHaveValue(base);
    await configureModel(main, base + 'v1', 'reader', 'synthetic-reader');
    await authorize(main, 'read');
    await bar.getByLabel('切换二丫模式').click();
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveText(
      '读取所选内容',
    );
    await bar.getByLabel('给二丫下达指令').fill('解释网页');
    await bar.getByLabel('发送给二丫').click();
    const assistant = await bubble(app, 'assistant');
    await expect(assistant.getByRole('article', { name: '普通对话回复' })).toContainText(
      'AUTHORIZED_PAGE_BODY',
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toContain('AUTHORIZED_PAGE_BODY');
    expect(bodies[1]).toContain('AUTHORIZED_PAGE_BODY');
    expect(bodies[0]).not.toContain('synthetic-reader');
    expect((await context(main)).outbound).toBeNull();
    await bar.getByLabel('给二丫下达指令').fill('强制写入');
    await bar.getByLabel('发送给二丫').click();
    await expect(assistant.getByRole('article', { name: '普通对话回复' })).toContainText(
      '当前权限不允许',
    );
    expect(bodies).toHaveLength(3);
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    const projectDialog = bar.getByRole('dialog', { name: '项目授权', exact: true });
    await projectDialog.getByRole('checkbox', { name: '允许外发' }).uncheck();
    await expect(projectDialog.getByRole('checkbox', { name: '允许外发' })).toBeEnabled();
    await bar.getByRole('button', { name: '项目授权', exact: true }).click();
    await bar.getByLabel('给二丫下达指令').fill('不要外发');
    await bar.getByLabel('发送给二丫').click();
    await expect(bar.getByRole('alert')).toContainText('已禁止模型');
    expect(bodies).toHaveLength(3);
    await expect(bar.getByLabel('给二丫下达指令')).toHaveText('不要外发');
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('批量影响门槛：完全访问预授权4张以内；自主模式独立审核与撤权', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-policy-layout-'));
  let app: ElectronApplication | undefined;
  let reviews = 0;
  const server = createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.end('<title>Layout fixture</title>');
      return;
    }
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c.toString();
    });
    req.on('end', () => {
      const packet = JSON.parse(body) as {
        tools?: unknown[];
        messages: { role: string; content: string }[];
      };
      if (packet.tools) {
        const done = packet.messages.some((m) => m.role === 'tool');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: done
                  ? { content: '请查看实际任务回执。' }
                  : {
                      tool_calls: [
                        {
                          id: 'op',
                          type: 'function',
                          function: {
                            name: 'operate_project',
                            arguments: JSON.stringify({
                              resourceType: 'canvas',
                              resourceId: 'nb',
                              canvasMode: 'layout',
                              goal: '水平排列已选两张便签',
                            }),
                          },
                        },
                      ],
                    },
              },
            ],
          }),
        );
        return;
      }
      const parsed = JSON.parse(body) as { messages: { content: string }[] };
      const input = JSON.parse(parsed.messages[1]!.content) as {
        proposal?: object;
        contextRefs: { resourceType: string; resourceId: string }[];
      };
      res.setHeader('content-type', 'application/json');
      let content: string;
      if (input.proposal) {
        reviews++;
        content = JSON.stringify({ decision: 'ask', reason: '批量布局影响两张便签，请确认位置。' });
      } else
        content = JSON.stringify({
          schemaVersion: 1,
          steps: [
            {
              toolId: 'sticky.layout',
              toolVersion: 1,
              arguments: {
                resource: input.contextRefs.find((r) => r.resourceType === 'canvas'),
                items: input.contextRefs
                  .filter((r) => r.resourceType === 'sticky')
                  .map((resource, index) => ({ resource, x: 400 + index * 300, y: 80 })),
              },
            },
          ],
        });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main;
    const seed = async () =>
      main.evaluate(async () => {
        const current = (await window.urchin.invoke('settings.get', { key: 'notebook.state' })) as {
          revision: string;
        };
        await window.urchin.invoke('settings.set', {
          key: 'notebook.state',
          expectedRevision: current.revision,
          value: {
            version: 1,
            notebooks: [{ id: 'nb', name: 'Layout notebook', createdAt: 1 }],
            notes: [],
            tasks: [],
            stickies: ['a', 'b', 'outside'].map((id) => ({
              id,
              notebookId: 'nb',
              text: id,
              x: 10,
              y: 20,
              width: 240,
              height: 180,
              color: 'amber',
              fontSize: 18,
              createdAt: 1,
              updatedAt: 1,
            })),
          },
        });
      });
    await seed();
    await configureModel(main, base + 'v1', 'review-model', 'synthetic-layout');
    const positions = () =>
      main.evaluate(async () =>
        (
          (await window.urchin.invoke('settings.get', { key: 'notebook.state' })) as {
            value: { stickies: { x: number }[] };
          }
        ).value.stickies.map((n) => n.x),
      );
    const bar = await getStatusBarPage(app);
    await bar.getByLabel('切换二丫模式').click();
    const send = async (mode: 'full' | 'autonomous') => {
      const granted = await authorize(main, mode, mode === 'full');
      await command(main, {
        action: 'policy.set',
        workspaceId: 'default',
        expectedRevision: granted.policy!.revision,
        config: {
          ...granted.policy!.config,
          resources: granted.policy!.config.resources.filter((r) => r.resourceId !== 'outside'),
        },
      });
      await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveText(
        mode === 'full' ? '完全访问' : '自主模式',
      );
      await bar.getByLabel('给二丫下达指令').fill('水平排列已选两张便签');
      await bar.getByLabel('发送给二丫').click();
      await expect
        .poll(async () => (await context(main)).tasks.at(-1)?.state)
        .toBe(mode === 'full' ? 'completed' : 'awaiting_approval');
      return command(bar, { action: 'context' });
    };
    const full = await send('full');
    expect(full.ok && full.data.tasks.at(-1)?.state).toBe('completed');
    expect(await positions()).toEqual([400, 700, 10]);
    expect(reviews).toBe(0);
    await seed();
    const autonomous = await send('autonomous');
    expect(autonomous.ok && autonomous.data.tasks.at(-1)?.state).toBe('awaiting_approval');
    expect(reviews).toBe(1);
    expect(await positions()).toEqual([10, 10, 10]);
    await expect(bar.getByRole('button', { name: '确认批量移动所选便签' })).toBeVisible();
    if (!autonomous.ok) throw Error(autonomous.code);
    const pending = (await context(bar)).tasks.find(
      (t) => t.state === 'awaiting_approval' && t.approval,
    )!;
    await authorize(main, 'chat');
    const denied = await command(main, {
      action: 'approve',
      workspaceId: 'default',
      taskId: pending.id,
      expectedRevision: pending.revision,
      approvalId: pending.approval!.id,
      approvalRevision: pending.approval!.revision,
      idempotencyKey: crypto.randomUUID(),
    });
    expect(denied.ok).toBe(false);
    expect(await positions()).toEqual([10, 10, 10]);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('邮件协作真实界面：稳定身份、三产物与独立SMTP审批', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'erya-mail-ui-')),
    proof = mkdtempSync(join(tmpdir(), 'erya-mail-proof-'));
  const sockets = new Set<Socket>();
  let smtpMessages = 0,
    smtpBody = '',
    reviewBody = '',
    requests = 0;
  const mime =
    'Message-ID: <meeting@example.invalid>\r\nReferences: <prior@example.invalid>\r\nFrom: Author <author@example.invalid>\r\nTo: sender@example.invalid\r\nSubject: Synthetic meeting\r\nDate: Thu, 26 Nov 2026 09:00:00 +0800\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nExplicit meeting 2026-11-26 15:00-16:00 Asia/Shanghai. Prepare slides.\r\n';
  const imap = createNetServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR] Synthetic server\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const space = line.indexOf(' '),
          tag = line.slice(0, space),
          cmd = line.slice(space + 1).toUpperCase();
        const ok = () => socket.write(tag + ' OK done\r\n');
        if (cmd.startsWith('CAPABILITY')) {
          socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR\r\n');
          ok();
        } else if (cmd.startsWith('SELECT') || cmd.startsWith('EXAMINE')) {
          socket.write(
            '* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 123] stable\r\n* OK [UIDNEXT 8] next\r\n',
          );
          socket.write(tag + ' OK [READ-WRITE] selected\r\n');
        } else if (cmd.includes('FETCH') && (cmd.includes('BODY') || cmd.includes('RFC822 '))) {
          socket.write(`* 1 FETCH (UID 7 BODY[] {${Buffer.byteLength(mime)}}\r\n${mime})\r\n`);
          ok();
        } else if (cmd.includes('FETCH')) {
          if (!cmd.startsWith('UID FETCH 8'))
            socket.write(
              '* 1 FETCH (UID 7 FLAGS () RFC822.SIZE 400 ENVELOPE ("Thu, 26 Nov 2026 09:00:00 +0800" "Synthetic meeting" (("Author" NIL "author" "example.invalid")) (("Author" NIL "author" "example.invalid")) (("Author" NIL "author" "example.invalid")) (("Sender" NIL "sender" "example.invalid")) NIL NIL NIL "<meeting@example.invalid>"))\r\n',
            );
          ok();
        } else if (cmd.startsWith('LOGOUT')) {
          socket.write('* BYE logout\r\n');
          ok();
          socket.end();
        } else if (cmd.startsWith('NAMESPACE')) {
          socket.write('* NAMESPACE (("" "/")) NIL NIL\r\n');
          ok();
        } else if (cmd.startsWith('LIST')) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          ok();
        } else if (cmd.startsWith('STATUS')) {
          socket.write('* STATUS "INBOX" (MESSAGES 1 UIDNEXT 8 UIDVALIDITY 123 UNSEEN 1)\r\n');
          ok();
        } else ok();
      }
    });
  });
  const smtp = createNetServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.write('220 localhost ESMTP synthetic\r\n');
    let buffer = '',
      inData = false;
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          smtpBody = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          smtpMessages++;
          socket.write('250 2.0.0 accepted\r\n');
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (/^EHLO|^HELO/i.test(line))
          socket.write('250-localhost\r\n250-AUTH PLAIN\r\n250 SIZE 2097152\r\n');
        else if (/^AUTH /i.test(line)) socket.write('235 2.7.0 authenticated\r\n');
        else if (/^DATA$/i.test(line)) {
          inData = true;
          socket.write('354 end with dot\r\n');
        } else if (/^QUIT$/i.test(line)) {
          socket.write('221 bye\r\n');
          socket.end();
        } else socket.write('250 2.1.0 OK\r\n');
      }
    });
  });
  const model = createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.setHeader('content-type', 'text/html');
      res.end('<title>Mail collaboration acceptance</title><main>Synthetic page</main>');
      return;
    }
    let body = '';
    req.on('data', (b: Buffer) => (body += b.toString()));
    req.on('end', () => {
      requests++;
      const packet = JSON.parse(body) as {
        tools?: unknown[];
        messages: { role: string; content: string }[];
      };
      if (packet.tools) {
        const done = packet.messages.some((m) => m.role === 'tool');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: done
                  ? { content: '请查看实际任务回执。' }
                  : {
                      tool_calls: [
                        {
                          id: 'op',
                          type: 'function',
                          function: {
                            name: 'mail_workflow',
                            arguments: JSON.stringify({
                              goal: 'Save meeting facts, prepare slides and arrange the explicit meeting',
                              calendarRange: {
                                startAt: '2026-11-26T00:00:00+08:00',
                                endAt: '2026-11-27T00:00:00+08:00',
                              },
                            }),
                          },
                        },
                      ],
                    },
              },
            ],
          }),
        );
        return;
      }
      const raw = JSON.parse(body) as { messages: { content: string }[] };
      const reviewInput = JSON.parse(raw.messages[1]!.content) as { proposal?: object };
      if (reviewInput.proposal) {
        reviewBody = raw.messages[1]!.content;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    decision: 'ask',
                    reason: '请核对完整收件人和正文后发送。',
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      const input = JSON.parse(raw.messages[1]!.content) as {
        contextRefs: { resourceType: string; resourceId: string }[];
        mailContext: { resource: unknown };
        workflowArtifacts?: { noteId: string; taskId: string };
      };
      const resource =
        input.contextRefs.find((r) =>
          ['notebook', 'task-list', 'calendar'].includes(r.resourceType),
        ) ?? input.contextRefs.find((r) => r.resourceType.startsWith('mail-'))!;
      const toolId =
        resource.resourceType === 'notebook'
          ? 'note.create'
          : resource.resourceType === 'task-list'
            ? 'task.create'
            : resource.resourceType === 'calendar'
              ? 'calendar_create_event'
              : resource.resourceType === 'mail-draft'
                ? 'mail.send'
                : 'mail.draft.create';
      const args =
        toolId === 'note.create'
          ? {
              resource,
              title: 'Meeting facts',
              content: 'Explicit meeting facts',
              mailSource: input.mailContext.resource,
            }
          : toolId === 'task.create'
            ? { resource, text: 'Prepare slides', mailSource: input.mailContext.resource }
            : toolId === 'calendar_create_event'
              ? {
                  resource,
                  request: {
                    event: {
                      calendarId: resource.resourceId,
                      title: 'Explicit meeting',
                      startAt: '2026-11-26T15:00:00+08:00',
                      endAt: '2026-11-26T16:00:00+08:00',
                      timeZone: 'Asia/Shanghai',
                      relations: [
                        {
                          type: 'email',
                          id: (input.mailContext.resource as { resourceId: string }).resourceId,
                        },
                        ...(input.workflowArtifacts
                          ? [
                              { type: 'note', id: input.workflowArtifacts.noteId },
                              { type: 'task', id: input.workflowArtifacts.taskId },
                            ]
                          : []),
                      ],
                    },
                  },
                }
              : toolId === 'mail.send'
                ? { resource }
                : {
                    resource,
                    draft: {
                      to: ['recipient@example.invalid'],
                      cc: [],
                      bcc: ['hidden@example.invalid'],
                      subject: 'Meeting reply',
                      text: 'Approved reply text',
                    },
                  };
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  schemaVersion: 1,
                  steps: [{ toolId, toolVersion: 1, arguments: args }],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  for (const server of [imap, smtp, model])
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server: typeof imap | typeof model) => {
    const a = server.address();
    if (!a || typeof a === 'string') throw Error('server');
    return a.port;
  };
  const base = `http://127.0.0.1:${port(model)}/`;
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main;
    const account = (await main.evaluate(
      async (params) => window.urchin.invoke('mail.account.add', params),
      {
        name: 'Synthetic sender',
        email: 'sender@example.invalid',
        imapHost: '127.0.0.1',
        imapPort: port(imap),
        imapSecure: false,
        password: 'synthetic',
        smtpHost: '127.0.0.1',
        smtpPort: port(smtp),
        smtpSecure: false,
      },
    )) as { account: { id: string } };
    await main.evaluate(async () => {
      const current = (await window.urchin.invoke('settings.get', { key: 'notebook.state' })) as {
        revision: string;
      };
      await window.urchin.invoke('settings.set', {
        key: 'notebook.state',
        expectedRevision: current.revision,
        value: {
          version: 1,
          notebooks: [{ id: 'nb', name: 'Workflow notebook', createdAt: 1 }],
          notes: [],
          tasks: [],
          stickies: [],
        },
      });
    });
    await main.evaluate(
      async (url) => window.urchin.invoke('tab.create', { windowId: 1, url, active: true }),
      base,
    );
    const bar = await getStatusBarPage(app);
    await expect(bar.getByLabel('地址栏', { exact: true })).toHaveValue(base);
    await bar.getByLabel('切换二丫模式').click();
    await command(bar, { action: 'show', workspaceId: 'default' });
    const assistant = await bubble(app, 'assistant');
    const errors: string[] = [];
    for (const page of [bar, assistant]) {
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
    }
    await configureModel(main, base + 'v1', 'fixture', 'synthetic');
    await expect(bar.getByLabel('选择二丫模型')).toContainText(/chat-model|fixture/);

    await authorize(main, 'autonomous');
    const refreshed = await command(main, {
      action: 'mail.refreshSources',
      workspaceId: 'default',
      accountId: account.account.id,
      folder: 'INBOX',
      confirmed: true,
    });
    expect(refreshed.ok).toBe(true);
    let data = await authorize(main, 'autonomous');
    await expect(bar.getByRole('button', { name: '二丫权限等级', exact: true })).toHaveAttribute(
      'data-policy-revision',
      data.policy!.revision,
    );
    const sourceId = data.mailTargets!.messages[0]!.id;
    await bar
      .getByLabel('给二丫下达指令')
      .fill('Save meeting facts, prepare slides and arrange the explicit meeting');
    await bar.getByLabel('发送给二丫').click();
    await expect.poll(async () => (await context(main)).workflows?.[0]?.status).toBe('completed');
    await expect(bar.getByRole('region', { name: '邮件生成笔记、任务与日程' })).toHaveCount(0);
    data = await context(main);
    expect(data.workflows![0]!.status).toBe('completed');
    expect(requests).toBe(5);
    expect(smtpMessages).toBe(0);
    const send = async (type: 'mail-message' | 'mail-draft', id: string, goal: string) => {
      const current = await authorize(main, 'autonomous');
      const resource = current.policyCatalog!.find(
        (c) => c.resource.resourceType === type && c.resource.resourceId === id,
      )!.resource;
      return command(main, {
        action: 'send',
        workspaceId: current.workspaceId,
        policyRevision: current.policy!.revision,
        modelRevision: current.model!.revision,
        targetKind: type,
        folderId: id,
        folderRevision: resource.resourceRevision,
        pageRevision: current.page!.revision,
        mailConsent: true,
        consent: true,
        goal,
        idempotencyKey: crypto.randomUUID(),
      });
    };
    const drafted = await send(
      'mail-message',
      sourceId,
      'Prepare a reply draft with explicitly supplied recipients',
    );
    expect(drafted.ok).toBe(true);
    expect(smtpMessages).toBe(0);
    data = await context(main);
    const draft = data.mailTargets!.drafts[0]!;
    const prepared = await send('mail-draft', draft.id, 'Submit the exact saved draft');
    expect(prepared.ok && prepared.data.tasks.at(-1)?.state).toBe('awaiting_approval');
    expect(smtpMessages).toBe(0);
    await expect(bar.getByRole('button', { name: '确认发送此完整草稿' })).toBeVisible();
    await expect(bar.getByText(/hidden@example.invalid/).first()).toBeVisible();
    await bar.screenshot({ path: join(proof, 'smtp-risk-approval.png') });
    await bar.getByRole('button', { name: '确认发送此完整草稿' }).click();
    await expect.poll(() => smtpMessages).toBe(1);
    expect(smtpBody).toMatch(/In-Reply-To: <meeting@example.invalid>/i);
    expect(smtpBody).toContain('<prior@example.invalid>');
    expect(smtpBody).toMatch(/Message-ID: <[a-f0-9-]+@urchin.local>/i);
    const stored = (await main.evaluate(async () =>
      window.urchin.invoke('settings.get', { key: 'notebook.state' }),
    )) as { value: { notes: { source: { id: string } }[]; tasks: { source: { id: string } }[] } };
    expect(stored.value.notes).toHaveLength(1);
    expect(stored.value.tasks).toHaveLength(1);
    expect(stored.value.notes[0]!.source.id).toBe(sourceId);
    expect(stored.value.tasks[0]!.source.id).toBe(sourceId);
    expect((await context(main)).policy!.review?.decision).toBe('ask');
    expect(requests).toBe(8);
    expect(reviewBody).toContain('recipient@example.invalid');
    expect(reviewBody).toContain('hidden@example.invalid');
    expect(reviewBody).toContain('Approved reply text');
    expect(reviewBody).not.toContain('contextRefs');
    expect(errors).toEqual([]);
    console.log('[erya-mail-proof]', proof);
  } finally {
    await app?.close();
    for (const socket of sockets) socket.destroy();
    model.closeAllConnections();
    for (const server of [imap, smtp, model])
      await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('日历项目授权后直接读取，无额外日期授权卡', async () => {
  const root = mkdtempSync(join(tmpdir(), 'erya-direct-calendar-')),
    bodies: string[] = [];
  let app: ElectronApplication | undefined;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c.toString();
    });
    req.on('end', () => {
      bodies.push(body);
      const packet = JSON.parse(body) as { messages: { role: string }[] };
      const done = packet.messages.some((m) => m.role === 'tool');
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [
            {
              message: done
                ? { content: '已读取授权日历。' }
                : {
                    tool_calls: [
                      {
                        id: 'read',
                        type: 'function',
                        function: {
                          name: 'read_project',
                          arguments: JSON.stringify({
                            resourceType: 'calendar',
                            resourceId: 'local-default',
                          }),
                        },
                      },
                    ],
                  },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const launched = await launch(root);
    app = launched.app;
    const main = launched.main,
      bar = await getStatusBarPage(app);
    await configureModel(
      main,
      `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/`,
      'calendar-reader',
      'synthetic-key',
    );
    await authorize(main, 'read');
    await bar.getByLabel('切换二丫模式').click();
    await expect(bar.getByLabel('选择二丫模型')).toContainText('calendar-reader');
    await bar.getByLabel('给二丫下达指令').fill('查看日历安排');
    await bar.getByLabel('发送给二丫').click();
    const assistant = await bubble(app, 'assistant');
    await expect(assistant.getByRole('article', { name: '普通对话回复' })).toContainText(
      '已读取授权日历',
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain('events');
    await expect(bar.getByRole('region', { name: '选择日历读取范围' })).toHaveCount(0);
    expect((await context(main)).inputRequest).toBeUndefined();
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
