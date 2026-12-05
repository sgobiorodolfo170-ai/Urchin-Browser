import { expect, type Page } from '@playwright/test';
/**
 * 双栏场景里「把某一栏切到指定工作区」的共用入口。
 *
 * 背景（2026-12-04 重构）：右侧栏展开态不再平铺工作区图标，改为顶部单个
 * 「切换工作区：<名>」图标 + 栏内总览页卡片。旧用例直接点
 * `getByRole('button', { name: '<工作区名>' })` 会 30s 超时。
 *
 * 现路径：
 * 1. 把 `ui.workspaceSwitcherMode` 设为 `cards`（wheel 模式下点击是滚轮提示，不打开总览）；
 * 2. 点该栏顶部工作区图标 → 打开该栏总览页；
 * 3. 在总览页点 `title="切换到工作区 <名>"` 卡片。
 *
 * 调用方负责断言切换结果（如 `data-workspace-id` 属性）。
 */
async function invokeInPage(window: Page, channel: string, req: unknown = {}): Promise<unknown> {
  return window.evaluate(
    ({ channel: c, req: r }) => {
      const bridge = (
        window as unknown as {
          urchin: { invoke: (ch: string, rq: unknown) => Promise<unknown> };
        }
      ).urchin;
      return bridge.invoke(c, r);
    },
    { channel, req },
  );
}

/** 把 `pane` 栏切换到名为 `workspaceName` 的工作区（走真实 UI 点击，非 IPC） */
export async function switchPaneWorkspace(
  window: Page,
  pane: 'left' | 'right',
  workspaceName: string,
): Promise<void> {
  await invokeInPage(window, 'settings.set', {
    key: 'ui.workspaceSwitcherMode',
    value: 'cards',
  });
  await window.evaluate(() => {
    // 渲染层用 CustomEvent 广播设置变更（与 split-panes.spec 同一路径）；
    // 这里避开外层名为 window 的 Page 参数，显式取全局 window
    (globalThis as unknown as { window: Window }).window.dispatchEvent(
      new CustomEvent('urchin:settings-changed', {
        detail: { keys: ['ui.workspaceSwitcherMode'] },
      }),
    );
  });

  const switcher = window.locator(`[data-pane="${pane}"] button[aria-label^="切换工作区"]`).first();
  await expect(switcher).toBeVisible({ timeout: 15_000 });
  await switcher.click();

  const overview = window.locator(`[data-pane="${pane}"] [aria-label="工作区总览"]`);
  await expect(overview).toBeVisible({ timeout: 15_000 });
  const card = overview
    .locator('button[title^="切换到工作区"]')
    .filter({ hasText: workspaceName })
    .first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
  await expect(overview).toBeHidden({ timeout: 15_000 });
}
