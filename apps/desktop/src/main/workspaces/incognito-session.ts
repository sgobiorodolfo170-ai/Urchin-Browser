/**
 * 无痕工作区会话清理（2026-12-04 用户指令）
 *
 * 背景与约束：
 * - 无痕工作区走 `session.fromPartition('urchin-workspace-incognito')`（不带 `persist:`），
 *   Cookie/存储只在内存、退出进程即消失——**不落盘这一点已经成立**。
 * - 但「内存分区」在**进程生命周期内一直存活**：关闭标签只会销毁 webContents
 *   （tab-manager.remove 只摘集合 + destroy，不碰 session），于是再次在同一无痕
 *   工作区打开网页时，上次的 Cookie 仍在 → 用户看到「临时登录的标签关掉了，
 *   重开还是登录态」。这不是落盘泄漏，而是会话没被清空。
 * - 因此本模块在**该工作区最后一个标签关闭时**清空内存分区（Cookie/localStorage/
 *   IndexedDB/Service Worker/缓存/认证缓存），让「关掉即失效」可得。
 *
 * 为什么按「剩余标签数为 0」判定而不是「关一个清一次」：
 * 无痕分区是**跨窗口共享**的（同一 workspaceId → 同一 session）。若每次关标签都清，
 * 用户在另一窗口正在用的无痕标签会被顺手登出。只有全部无痕标签都关闭后，
 * 才没有任何页面还在使用这份登录态，此时清理是唯一安全的时机。
 *
 * 参照 genoffice/integration.ts、deepseek-harness/tab-lifecycle.ts 的既有约定：
 * `removed` 事件发出时被移除的标签已从 TabManager 集合删除，`query()` 返回的即
 * 「剩余存活标签」，无需自行维护计数。
 */
import { INCOGNITO_WORKSPACE_ID } from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';

const log = createLogger('incognito-session');

/** 清理所需的标签快照最小投影（只读 workspaceId）。 */
export interface IncognitoTabSnapshotLike {
  readonly workspaceId?: string;
}

/** TabManager 最小投影：只需查询剩余标签与订阅移除事件。 */
export interface IncognitoTabManagerLike {
  on(event: 'removed', listener: (snapshot: IncognitoTabSnapshotLike) => void): unknown;
  off(event: 'removed', listener: (snapshot: IncognitoTabSnapshotLike) => void): unknown;
  query(info: { windowId?: number }): readonly IncognitoTabSnapshotLike[];
}

export interface IncognitoSessionCleanerDeps {
  readonly tabs: IncognitoTabManagerLike;
  /** 清空无痕分区（由 WorkspaceSessionManager.clearData 提供）。 */
  readonly clearSessionData: () => Promise<void>;
}

/**
 * 安装「无痕工作区最后一个标签关闭 → 清空内存分区」监听。
 *
 * @returns 卸载函数（窗口退出/测试清理用）。
 */
export function installIncognitoSessionCleaner(deps: IncognitoSessionCleanerDeps): () => void {
  /** 清理进行中标记：连续关闭多个无痕标签时避免重复触发同一轮清空。 */
  let clearing = false;

  const onRemoved = (snapshot: IncognitoTabSnapshotLike): void => {
    if ((snapshot.workspaceId ?? '') !== INCOGNITO_WORKSPACE_ID) return;
    // 仍有存活的无痕标签（本窗口或其它窗口）→ 登录态还要继续用，不清。
    const remaining = deps.tabs.query({});
    if (remaining.some((tab) => tab.workspaceId === INCOGNITO_WORKSPACE_ID)) return;
    if (clearing) return;
    clearing = true;
    void deps
      .clearSessionData()
      .then(() => log.info('incognito session data cleared after last tab closed'))
      .catch((error: unknown) => {
        // 清理失败不阻断用户操作：分区本身是内存态，最迟进程退出即消失。
        log.warn('failed to clear incognito session data', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        clearing = false;
      });
  };

  deps.tabs.on('removed', onRemoved);

  return () => {
    deps.tabs.off('removed', onRemoved);
  };
}
