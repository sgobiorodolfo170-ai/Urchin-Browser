/**
 * 资源消耗构成诊断（非测试，手动运行）
 *
 * 用途：把「内存总额」拆成可归因的维度，避免凭感觉优化。输出三张快照：
 *   1. 冷启动空闲（1 个 newtab）
 *   2. 10 个标签全部活跃渲染
 *   3. 冻结 8 个后台标签后
 * 并列出每个进程的类型/内存/所属窗口，以及环境里是否存在纯 UI 辅助窗口。
 *
 * 运行：pnpm --filter @urchin/desktop profile:resource（需先 pnpm build）
 * 结论口径：Electron 的 app.getAppMetrics() 采样 workingSetSize，含共享内存，
 * 各进程相加会略高于任务管理器「私有工作集」，只用于对比优化前后。
 */
import { _electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(__dirname, '..', '..', '..');
const userDataDir = mkdtempSync(join(tmpdir(), 'urchin-profile-'));

/** 打印内存快照：总量 / 按进程类型 / 窗口归属 / 进程明细 */
async function snapshot(app, label) {
  const info = await app.evaluate(({ BrowserWindow, app: electronApp }) => {
    const windows = BrowserWindow.getAllWindows().map((win) => ({
      id: win.id,
      pid: win.webContents.getOSProcessId(),
      url: win.webContents.getURL().slice(0, 110),
      visible: win.isVisible(),
    }));
    const metrics = electronApp.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      memMB: +(((m.memory?.workingSetSize ?? 0) * 1024) / 1024 / 1024).toFixed(1),
      cpu: +(m.cpu?.percentCPUUsage ?? 0).toFixed(1),
    }));
    return { windows, metrics };
  });

  const total = info.metrics.reduce((sum, m) => sum + m.memMB, 0);
  const byType = new Map();
  for (const m of info.metrics) byType.set(m.type, (byType.get(m.type) ?? 0) + m.memMB);

  console.log(`\n===== ${label} =====`);
  console.log(`总计 ${total.toFixed(1)} MB / ${info.metrics.length} 个进程`);
  console.log(
    '按类型: ' +
      [...byType.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([type, mb]) => `${type}=${mb.toFixed(1)}MB`)
        .join(' | '),
  );
  for (const m of [...info.metrics].sort((a, b) => b.memMB - a.memMB)) {
    const owner = info.windows.filter((w) => w.pid === m.pid).map((w) => w.url);
    console.log(
      `  ${m.type.padEnd(7)} pid=${String(m.pid).padEnd(6)} ${String(m.memMB).padStart(7)}MB ` +
        `cpu=${String(m.cpu).padStart(4)}% ${owner.length > 0 ? `win=${owner.join(',')}` : ''}`,
    );
  }
  return total;
}

const app = await _electron.launch({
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
  timeout: 40_000,
});

const window = await app.firstWindow();
await window.waitForLoadState('domcontentloaded');
await new Promise((resolve) => setTimeout(resolve, 4000));
const invoke = (channel, req = {}) =>
  window.evaluate(
    async ([ch, payload]) => globalThis.window.urchin.invoke(ch, payload),
    [channel, req],
  );

const idle = await snapshot(app, '冷启动空闲（1 个 newtab）');

const { windowId } = await invoke('window.getCurrent');
const created = [];
for (let index = 0; index < 9; index += 1) {
  const { tab } = await invoke('tab.create', {
    windowId,
    url: `about:blank#t${index}`,
    active: false,
  });
  created.push(tab.id);
}
await new Promise((resolve) => setTimeout(resolve, 2500));
const tenTabs = await snapshot(app, '10 个标签（全部活跃渲染）');

for (const tabId of created.slice(0, 8)) {
  await invoke('tab.setFrozen', { tabId, frozen: true });
}
await new Promise((resolve) => setTimeout(resolve, 3000));
const frozen = await snapshot(app, '冻结 8 个后台标签后');

console.log(
  `\n增量：空闲 ${idle.toFixed(0)}MB → 10 标签 ${tenTabs.toFixed(0)}MB（每标签约 ` +
    `${((tenTabs - idle) / 10).toFixed(0)}MB）→ 冻结 8 个后 ${frozen.toFixed(0)}MB` +
    `（回收 ${(tenTabs - frozen).toFixed(0)}MB）`,
);

await app.close();
