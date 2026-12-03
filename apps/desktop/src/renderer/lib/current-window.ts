/**
 * 当前渲染进程所属窗口 id 获取（多窗口支持）。
 *
 * 背景（2026-08-19）：标签/书签可拖出到新窗口后，新窗口是 windowId=2+。
 * 渲染层此前到处硬编码 windowId=1（tab.list / tab.create），导致新窗口
 * 的 UI 组件全部操作原窗口的标签——功能失效。
 *
 * 方案：首次调用经 window.getCurrent IPC 让主进程按 sender 反查所属窗口，
 * 结果模块级缓存（每个窗口的渲染进程有独立 JS 上下文，缓存天然隔离）。
 * 异常/测试环境（返回值无 windowId）回退 1，保证既有行为不破坏。
 *
 * 2026-12-04 加固：**失败结果不再写入缓存**。
 * 历史写法把异常时回退的 1 一并缓存，一旦首次调用偶发失败（主进程繁忙导致
 * IPC 超时/拒绝），该窗口此后所有标签操作都永久指向 windowId=1：症状是
 * 「新标签/打开工作区偶发不生效、且重试永远不生效」，排查时极难联想到窗口 id。
 * 现在只有确认到真实窗口 id 才缓存，失败仅本次回退、下次重新询问；并发调用
 * 共享同一在途请求，避免重复 IPC。
 */

let cachedWindowId: number | null = null;
/** 在途查询（并发调用合并；成功后写入 cachedWindowId）。 */
let inFlight: Promise<number> | null = null;

/** 获取当前窗口 id（首次调用走 IPC，成功后同步缓存）。 */
export async function getCurrentWindowId(): Promise<number> {
  if (cachedWindowId !== null) return cachedWindowId;
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<number> => {
    try {
      const res = (await window.urchin.invoke('window.getCurrent', {})) as {
        windowId?: number;
      };
      if (res && typeof res.windowId === 'number' && res.windowId > 0) {
        cachedWindowId = res.windowId;
        return res.windowId;
      }
      // 返回值不含有效 id（测试/异常环境）：本次回退 1，不污染缓存。
      return 1;
    } catch {
      return 1;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
