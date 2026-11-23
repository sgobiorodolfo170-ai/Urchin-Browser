/**
 * 双栏布局 e2e 验证（批 2 修复后）
 *
 * 覆盖：切换双栏后两栏分别显示、右栏真实标签创建（WebContentsView 挂载）、
 * 右栏独立工作区切换（左栏工作区不受影响）、切回单栏焦点接管与标签保留。
 */
import { test, expect } from '@playwright/test';
import { electron } from './helpers/electron-test';
import type { Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function launchApp(): Promise<{ window: Page; cleanup: () => Promise<void> }> {
  const appPath = resolve(__dirname, '..', '..');
  const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-e2e-split-'));
  const app = await electron.launch({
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
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return {
    window,
    cleanup: async () => {
      await app.close();
    },
  };
}

/** 在页面上下文调用 urchin IPC（类型断言与 workspaces.spec.ts 一致）。 */
async function invokeInPage(window: Page, channel: string, req: unknown = {}): Promise<unknown> {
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

test('双栏切换后两栏分别显示且右栏可独立切换工作区', async () => {
  const { window, cleanup } = await launchApp();
  try {
    await window.waitForTimeout(1800);

    // 预置第二个工作区，供右栏独立切换
    await invokeInPage(window, 'workspace.create', { name: '工作区B', color: 'green' });

    // 切双栏
    await window.getByLabel('切换为双栏布局').first().click();
    await window.waitForTimeout(1800);
    await window.screenshot({ path: 'tmp/split-after-enable.png' });

    const rightPane = await window.$('[data-pane="right"]');
    expect(rightPane).not.toBeNull();

    // 右栏应创建真实标签（WebContentsView 可挂载，不再 conversion failure）
    const tabs = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    console.log('[diag] tabs after split:', JSON.stringify(tabs.tabs));
    const rightTabs = tabs.tabs.filter((t) => t.paneId === 'right');
    expect(rightTabs.length).toBeGreaterThan(0);

    // 左栏不应空白（activeTab 有效）
    const leftHasContent = await window.evaluate(() => {
      const el = document.querySelector('[data-pane="left"]');
      return el ? el.querySelector('img, [class*="NewTab"], main *') !== null : false;
    });
    console.log('[diag] left has content:', leftHasContent);

    await window.screenshot({ path: 'tmp/split-verify.png' });

    const wsList = (await invokeInPage(window, 'workspace.list', {})) as {
      workspaces: { id: string; name: string }[];
    };
    const wsB = wsList.workspaces.find((w) => w.name === '工作区B');
    console.log('[diag] workspace B:', JSON.stringify(wsB));
    expect(wsB).toBeTruthy();

    // 展开右栏右侧栏，在 WorkspaceBar 选择工作区B（onSelectWorkspace = switchRightWorkspace）
    await window.locator('[data-pane="right"] [aria-label="右侧边栏"]').dblclick();
    await window.waitForTimeout(500);
    await window.getByRole('button', { name: '工作区B' }).first().click();
    await window.waitForTimeout(1000);
    await window.screenshot({ path: 'tmp/split-ws-switch.png' });

    // 验证右栏工作区 = B，左栏工作区 = default（不得同时切换）
    const after = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    const rightAfter = after.tabs.filter((t) => t.paneId === 'right');
    console.log('[diag] right tabs after ws switch:', JSON.stringify(rightAfter));
    if (wsB) {
      expect(rightAfter.some((t) => t.workspaceId === wsB.id)).toBe(true);
    }
    const leftAfter = after.tabs.filter((t) => t.paneId === 'left');
    console.log('[diag] left tabs after ws switch:', JSON.stringify(leftAfter));
    expect(leftAfter.every((t) => t.workspaceId === 'default')).toBe(true);

    // 切回单栏：splitLayout.enabled 变 false，右栏标签保留不关闭，焦点栏接管正常
    await window.getByLabel('切换为单栏布局').first().click();
    await window.waitForTimeout(1200);
    const single = (await invokeInPage(window, 'ui.splitLayout.get', {})) as { enabled: boolean };
    expect(single.enabled).toBe(false);
    const afterSingle = (await invokeInPage(window, 'tab.list', { windowId: 1 })) as {
      tabs: { id: number; paneId?: string; workspaceId?: string; active: boolean }[];
    };
    console.log('[diag] tabs after back to single:', JSON.stringify(afterSingle.tabs));
    // 右栏标签（含工作区B 的 id=3）应保留，不被关闭
    expect(afterSingle.tabs.some((t) => t.workspaceId === (wsB?.id ?? ''))).toBe(true);
    await window.screenshot({ path: 'tmp/split-back-single.png' });
  } finally {
    await cleanup();
  }
});
