/**
 * Workspace（工作区）模块入口
 *
 * 依据：契约 D TP7 / 契约 B §3.1 workspace.* / 04-模块全景 M2/M7
 * 职责：工作区元数据注册表 + session 分区解析 + IPC handler。
 */
export { WorkspaceRegistry } from './workspace-registry';
export type {
  WorkspacePersistence,
  WorkspaceRegistryTrust,
  WorkspaceStoredRecord,
} from './workspace-registry';
export { WorkspaceSessionManager, partitionForWorkspace } from './workspace-session-manager';
export { WorkspacePartitionRecovery } from './workspace-partition-recovery';
export type {
  QuarantinedWorkspacePartition,
  WorkspacePartitionCandidate,
  WorkspacePartitionInspection,
  WorkspacePartitionRecoveryOptions,
  WorkspacePartitionSkipped,
} from './workspace-partition-recovery';
export { registerWorkspaceHandlers } from './register-handlers';
export type { WorkspaceHandlerDeps } from './register-handlers';
export { installIncognitoSessionCleaner } from './incognito-session';
export type {
  IncognitoSessionCleanerDeps,
  IncognitoTabManagerLike,
  IncognitoTabSnapshotLike,
} from './incognito-session';
export { selectWorkspaceIcon } from './workspace-icon';
export { createWorkspaceMetricsSampler } from './workspace-metrics';
export type {
  WorkspaceDebuggerLike,
  WorkspaceMetricsSampler,
  WorkspaceMetricsTarget,
} from './workspace-metrics';
