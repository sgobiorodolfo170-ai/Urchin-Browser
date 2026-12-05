export interface ManagedApplication {
  close(): Promise<void>;
  process(): { pid?: number; exitCode: number | null; signalCode: string | null };
  /**
   * 请求应用自行退出（`app.quit()`）。
   *
   * 为什么需要它：Playwright 的 `close()` 逐个 target 收尾，多标签/多辅助窗口场景
   * 实测要 5s+（旧实现在 3s 就超预算走 taskkill，日志刷「关闭超时或失败」）；
   * 而真实 `app.quit()` 走 before-quit → 窗口关闭 → 会话落盘，实测 300~450ms。
   * 先 quit 才能既快又覆盖正常清理路径。
   */
  requestQuit?(): Promise<void>;
}

/**
 * 进程表里仍需等到 PID 真正消失：`taskkill /F` 只保证信号送达，
 * 窗口销毁与前台焦点交接可能滞后；下一个用例若立刻启动，
 * 会和仍在退出的实例抢焦点（症状：`webContents.isFocused()` 轮询超时）。
 */
async function waitForPidExit(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function hasExited(app: ManagedApplication): boolean {
  const child = app.process();
  return child.exitCode !== null || child.signalCode !== null;
}

/** 在预算内完成 promise（失败也算完成，避免异常打断收尾链） */
async function withinBudget(work: Promise<unknown>, budgetMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = await Promise.race([
    Promise.resolve()
      .then(() => work)
      .then(
        () => true,
        () => false,
      ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), budgetMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return finished;
}

/**
 * 三级关闭：真实 quit → Playwright close → 外部强杀。
 *
 * 预算分开（2026-12-04）：正常退出与兜底不再共用 3s。旧实现里「多标签正常退出
 * 比 3s 慢」会被当成失败直接强杀，日志里全是「关闭超时」，掩盖了真实退出耗时；
 * 现在 quit 给 5s、close 兜底给 2s，只有前两级都失败才强杀（并保留告警）。
 */
export async function closeManagedApplication(
  app: ManagedApplication,
  terminate: (pid: number) => Promise<void>,
  quitTimeout = 3000,
  closeFallbackTimeout = 1500,
): Promise<void> {
  if (hasExited(app)) return;
  const pid = app.process().pid;

  // 1. 真实退出：覆盖 before-quit / 会话落盘 / 分区清理，且最快。
  //    requestQuit 本身也压预算——主线程 hang 时 evaluate 永不返回（见 launch.spec
  //    「主线程无响应时关闭有期限」），不能让它把整条收尾链拖死。
  if (pid !== undefined && app.requestQuit) {
    await withinBudget(app.requestQuit(), 1500);
    if (await waitForPidExit(pid, quitTimeout)) return;
  }

  // 2. Playwright close 兜底（quit 被前端拦下、或没有 requestQuit 的调用方）
  if (!hasExited(app)) {
    await withinBudget(app.close(), closeFallbackTimeout);
    if (pid !== undefined && (await waitForPidExit(pid, closeFallbackTimeout))) return;
    if (pid === undefined && hasExited(app)) return;
  }

  // 3. 外部强杀：走到这里说明前两级都没能在预算内退出
  if (pid !== undefined && !hasExited(app)) {
    await terminate(pid);
    await waitForPidExit(pid, 5000);
  }
}
