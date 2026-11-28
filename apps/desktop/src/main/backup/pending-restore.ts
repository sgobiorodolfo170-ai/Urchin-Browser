/**
 * Backup 域 · 恢复标记（pending restore marker）
 *
 * 「导入备份」成功后写入 <userData>/pending-restore.json + 暂存目录；
 * 下次启动由 apply-restore 在任何数据库打开之前消费（写指针/标记 + 重启生效，
 * 与 DD1 数据目录迁移 migrateFrom 同构）。清空时同时删除标记与暂存目录。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLogger } from '@urchin/logger';
import { pendingRestoreSchema, PENDING_RESTORE_FILE, type PendingRestore } from './scope';

const log = createLogger('backup-pending');

export function pendingRestorePath(userDataPath: string): string {
  return join(userDataPath, PENDING_RESTORE_FILE);
}

/** 读取恢复标记；不存在或 schema 不符（跨版本字段漂移）一律返回 null。 */
export function readPendingRestore(userDataPath: string): PendingRestore | null {
  const path = pendingRestorePath(userDataPath);
  if (!existsSync(path)) return null;
  try {
    return pendingRestoreSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    log.warn('pending restore marker unreadable, ignoring', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 写入恢复标记（临时文件 + rename 原子落盘，同 suji-persistence 惯例）。 */
export function writePendingRestore(userDataPath: string, pending: PendingRestore): void {
  const path = pendingRestorePath(userDataPath);
  const temporary = `${path}.${randomUUID()}.tmp`;
  mkdirSync(userDataPath, { recursive: true });
  writeFileSync(temporary, JSON.stringify(pending), 'utf8');
  renameSync(temporary, path);
}

/** 清空恢复标记与其暂存目录（幂等）。 */
export function clearPendingRestore(userDataPath: string): void {
  const marker = readPendingRestore(userDataPath);
  if (marker) {
    rmSync(marker.stagingDir, { recursive: true, force: true });
  }
  rmSync(pendingRestorePath(userDataPath), { force: true });
}
