import { test, electron } from './helpers/electron-test';
/**
 * E2E：手机互传最小闭环（2026-12-10 用户指令）
 *
 * 回归点：
 * 1. 主进程必须用 qrcode 的 Node 实现生成二维码（Vite 曾把浏览器构建打进主进程，
 *    点击入口即抛「You need to specify a canvas element」，2026-12-11 实测）；
 * 2. ws 的可选原生依赖不能被打包（否则 ≥32 字节消息抛 unmask 错误，上传/下载中断）；
 * 3. 互传页是标签页（2026-12-11 用户指令），拖拽文件可登记为发送项。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** 启动 Electron 应用（隔离 userData / 数据目录，与其它 spec 同款 env 块） */
async function launchApp(): Promise<{
  electronApp: ElectronApplication;
  window: Page;
  userDataDir: string;
}> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-phone-link-'));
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
  return { electronApp, window, userDataDir };
}

/** 点击左侧栏手机按钮，等互传标签页渲染出二维码，返回配对地址。 */
async function openPhoneLink(window: Page): Promise<string> {
  await window.getByRole('button', { name: '手机互传' }).click();
  await expect(window.locator('[data-phone-link-page]')).toBeVisible();
  await expect(window.getByAltText('手机互传二维码')).toBeVisible({ timeout: 15_000 });
  return (await window.locator('[data-phone-link-page] p.font-mono').textContent())?.trim() ?? '';
}

test.describe('手机互传', () => {
  test('点击入口在标签页打开互传页，手机页可通过局域网地址访问', async () => {
    const { electronApp, window } = await launchApp();
    try {
      const url = await openPhoneLink(window);
      expect(url).toMatch(/^http:\/\/[\d.]+:\d+\/\?t=/);

      // 手机端页面由同一局域网服务返回，含配对令牌即可连接。
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('手机互传');
    } finally {
      await electronApp.close();
    }
  });

  test('手机页连接后可上传文件到电脑，并下载电脑提供的文件', async () => {
    // 主窗口叫 appWindow：页面上下文里的 window 必须指 DOM window（下面量尺寸要用）。
    const { electronApp, window: appWindow, userDataDir } = await launchApp();
    try {
      const url = await openPhoneLink(appWindow);
      const page = appWindow.locator('[data-phone-link-page]');

      // 用真实 Chromium 渲染进程扮演手机：新开隐藏窗口加载手机页
      // （同源 HTTP + 真实 WebSocket，不 mock 任何东西）。
      const mobilePromise = electronApp.waitForEvent('window');
      await electronApp.evaluate(async ({ BrowserWindow }, target) => {
        const mobile = new BrowserWindow({
          show: false,
          width: 480,
          height: 720,
          webPreferences: { backgroundThrottling: false },
        });
        await mobile.loadURL(target);
      }, url);
      const mobile = await mobilePromise;
      await mobile.waitForLoadState('domcontentloaded');
      await expect(mobile.locator('#status')).toHaveText(/已连接/, { timeout: 15_000 });

      // 手机尺寸适配（2026-12-11）：最窄常见机型 320px 不得横向溢出，
      // 主操作按钮触控高度 ≥44px（iOS HIG / Material 下限）。
      await mobile.setViewportSize({ width: 320, height: 700 });
      const layout = await mobile.evaluate(() => {
        const height = (selector: string): number =>
          document.querySelector(selector)?.getBoundingClientRect().height ?? 0;
        return {
          viewport: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          pickHeight: height('#pick'),
          statusHeight: height('#status'),
        };
      });
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewport);
      expect(layout.pickHeight).toBeGreaterThanOrEqual(44);
      expect(layout.statusHeight).toBeGreaterThanOrEqual(24);

      // 手机 → 电脑：通过隐藏 file input 注入文件，等待服务端落盘回执。
      await mobile.locator('#file').setInputFiles({
        name: 'phone-e2e.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('来自手机的测试文件'),
      });
      await expect(mobile.locator('#uploads li')).toContainText('已送达', { timeout: 15_000 });
      await expect(page.getByText('phone-e2e.txt')).toBeVisible();

      // 电脑 → 手机：把文件从中转区拖到互传页的拖放区（真实 DragEvent + DataTransfer）。
      const offerPath = join(userDataDir, 'offer-from-pc.txt');
      writeFileSync(offerPath, 'x'.repeat(4096));
      await appWindow.evaluate((filePath) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData(
          'application/x-urchin-transit',
          JSON.stringify({
            id: 'e2e-transit',
            kind: 'file',
            title: 'offer-from-pc.txt',
            addedAt: Date.now(),
            filePath,
          }),
        );
        const target = document.querySelector('[data-phone-dropzone]');
        target?.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        );
      }, offerPath);
      await expect(page.getByText('offer-from-pc.txt')).toBeVisible();

      // 手机页捕获 Blob 本体，校验下载内容与大小。
      await mobile.evaluate(() => {
        const holder = window as unknown as { __phoneBlobs: Blob[] };
        holder.__phoneBlobs = [];
        const original = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob: Blob): string => {
          holder.__phoneBlobs.push(blob);
          return original(blob);
        };
      });
      await mobile.getByRole('button', { name: '下载' }).first().click();
      await expect
        .poll(
          () =>
            mobile.evaluate(async () => {
              const blob = (window as unknown as { __phoneBlobs: Blob[] }).__phoneBlobs[0];
              return blob ? (await blob.arrayBuffer()).byteLength : -1;
            }),
          { timeout: 15_000 },
        )
        .toBe(4096);
    } finally {
      await electronApp.close();
    }
  });
});
