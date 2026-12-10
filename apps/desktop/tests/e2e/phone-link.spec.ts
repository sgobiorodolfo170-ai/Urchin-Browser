import { test, electron } from './helpers/electron-test';
/**
 * E2E：手机互传最小闭环（2026-12-10 用户指令）
 *
 * 回归点：主进程必须用 qrcode 的 Node 实现生成二维码。Vite 默认优先
 * package.json 的 browser 字段，曾把浏览器构建打进主进程，点击入口即抛
 * 「You need to specify a canvas element」（2026-12-11 实测）。
 * 同时验证手机端页面可通过二维码里的局域网地址真实打开。
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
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

test.describe('手机互传', () => {
  test('点击入口生成二维码，手机页可通过局域网地址打开', async () => {
    const { electronApp, window } = await launchApp();
    try {
      await window.getByRole('button', { name: '手机互传' }).click();
      const dialog = window.getByRole('dialog', { name: '手机互传' });
      await expect(dialog).toBeVisible();

      // 二维码由主进程生成：canvas 构建会在这里抛错（回归点）。
      await expect(dialog.getByAltText('手机互传二维码')).toBeVisible({ timeout: 15_000 });
      const url = (await dialog.locator('p.font-mono').textContent())?.trim() ?? '';
      expect(url).toMatch(/^http:\/\/[\d.]+:\d+\/\?t=/);

      // 手机端页面由同一局域网服务返回，含配对令牌即可连接。
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('手机互传');

      await dialog.getByRole('button', { name: '关闭手机互传' }).click();
      await expect(dialog).toHaveCount(0);
    } finally {
      await electronApp.close();
    }
  });
});
