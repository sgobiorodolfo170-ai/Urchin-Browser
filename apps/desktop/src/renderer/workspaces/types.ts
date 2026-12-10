/**
 * Workspace（工作区）渲染层类型定义（TP7）。
 * 与主进程契约 @urchin/ipc-contract 的 workspaceSchema 对齐。
 */

export type WorkspaceColor = 'blue' | 'green' | 'amber' | 'rose' | 'violet' | 'cyan';

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly color: WorkspaceColor;
  readonly icon?: string;
  readonly isDefault: boolean;
  readonly createdAt: number;
}

export const DEFAULT_WORKSPACE_ID = 'default';
export const INCOGNITO_WORKSPACE_ID = 'incognito';

/** IPC 调用错误解包：实现迁至 lib/ipc-error.ts，此处 re-export 兼容既有导入。 */
export { extractIpcMessage } from '../lib/ipc-error';
