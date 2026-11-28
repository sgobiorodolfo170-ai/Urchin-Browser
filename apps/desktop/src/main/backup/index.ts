/**
 * Backup 域 · 模块出口
 *
 * 数据备份与恢复（设置-数据页入口，H-存储层 ST7）：
 * - create-backup：在线快照两库 + 净化 + 文档树 → zip 档案；
 * - stage-restore：档案校验 + 安全解包到暂存区 + 恢复标记；
 * - apply-restore：下次启动在任何数据库打开之前落位（重启生效）。
 */
export { registerBackupHandlers, type BackupHandlerDeps } from './register-handlers';
export {
  applyPendingRestore,
  type ApplyRestoreDeps,
  type ApplyRestoreResult,
  type PlanPiRestoreFn,
  type PiRestorePlan,
} from './apply-restore';
export { createProdPiRestorePlan } from './prod-pi-restore';
