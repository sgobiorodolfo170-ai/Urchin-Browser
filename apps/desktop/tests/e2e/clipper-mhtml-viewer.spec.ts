import { test, electron } from './helpers/electron-test';
/**
 * M26 MHTML 查看器 E2E：在同一真实 Electron 实例中生成 MHTML，再经 file.openPath
 * 交给宿主只读查看器，验证 Chromium 解析标题。命令行参数解析由 file-association 单测覆盖。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const APP_PATH = resolve(__dirname, '..', '..');
const MHTML_TITLE = 'MHTML 查看器测试';
const LAUNCH_TIMEOUT_MS = 60_000;
const FIRST_WINDOW_TIMEOUT_MS = 60_000;
const DIAGNOSTICS_TIMEOUT_MS = 5_000;

function launchEnv(dataDir: string): Record<string, string> {
  return {
    ...(process.env as Record<string, string>),
    NODE_ENV: 'production',
    PLAYWRIGHT: '1',
    URCHIN_TEST_USER_DATA: dataDir,
    URCHIN_TEST_DATA_DIR: dataDir,
    NODE_OPTIONS: '',
  };
}

async function waitForFirstWindow(app: ElectronApplication): Promise<Page> {
  try {
    return await app.firstWindow({ timeout: FIRST_WINDOW_TIMEOUT_MS });
  } catch (error) {
    const child = app.process();
    console.error('[clipper-mhtml-viewer] firstWindow failed', {
      pid: child.pid ?? null,
      exitCode: child.exitCode,
      signalCode: child.signalCode,
      playwrightWindows: app.windows().map((window) => window.url()),
      error,
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const diagnostics = await Promise.race([
        app.evaluate(({ BrowserWindow, webContents }) => ({
          browserWindowCount: BrowserWindow.getAllWindows().length,
          webContents: webContents.getAllWebContents().map((contents) => ({
            id: contents.id,
            url: contents.getURL(),
            type: contents.getType(),
            loading: contents.isLoading(),
            destroyed: contents.isDestroyed(),
          })),
        })),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error(`Electron diagnostics timed out after ${DIAGNOSTICS_TIMEOUT_MS}ms`)),
            DIAGNOSTICS_TIMEOUT_MS,
          );
        }),
      ]);
      console.error('[clipper-mhtml-viewer] Electron diagnostics', diagnostics);
    } catch (diagnosticError) {
      console.error('[clipper-mhtml-viewer] diagnostics unavailable', diagnosticError);
    } finally {
      if (timer) clearTimeout(timer);
    }
    throw error;
  }
}

async function generateMhtml(app: ElectronApplication, filePath: string): Promise<void> {
  await app.evaluate(
    async ({ BrowserWindow }, args) => {
      const [target, title] = args as [string, string];
      const win = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      try {
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><article><p>只读 MHTML 查看器正文</p></article></body></html>`;
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        await win.webContents.savePage(target, 'MHTML');
      } finally {
        win.destroy();
      }
    },
    [filePath, MHTML_TITLE],
  );
}

test('MHTML 文件通过宿主只读查看器打开并解析标题', async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), 'urchin-mhtml-file-'));
  const file = join(root, 'viewer-test.mhtml');
  const app = await electron.launch({
    cwd: APP_PATH,
    args: ['.'],
    env: launchEnv(join(root, 'data')),
    timeout: LAUNCH_TIMEOUT_MS,
  });
  try {
    const shell = await waitForFirstWindow(app);
    await shell.waitForLoadState('domcontentloaded');
    await generateMhtml(app, file);
    await shell.evaluate(async (path) => {
      const current = (await globalThis.window.urchin.invoke('window.getCurrent', {})) as {
        windowId: number;
      };
      await globalThis.window.urchin.invoke('file.openPath', { path, windowId: current.windowId });
    }, file);
    await expect
      .poll(
        async () =>
          app.evaluate(({ webContents }) => {
            const target = webContents
              .getAllWebContents()
              .find((wc) => /\.mhtml(?:\?|$)/i.test(decodeURIComponent(wc.getURL())));
            return target ? { url: target.getURL(), title: target.getTitle() } : null;
          }),
        { timeout: 20_000 },
      )
      .toMatchObject({ title: MHTML_TITLE });
  } finally {
    await app.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
