/**
 * IPC 调用错误解包（渲染层通用）。
 *
 * 主进程 typedInvoke 以 `[CODE] message` 形式抛错；UI 只需要可读的 message。
 * 单独放在 lib/ 供各功能复用，workspaces/types.ts 保留同名 re-export 以兼容
 * 既有导入。
 */
export function extractIpcMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/^\[[A-Z_]+\]\s*/, '');
}
