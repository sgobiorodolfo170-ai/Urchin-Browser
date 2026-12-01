/**
 * Backup 域 · 备份打包（backup.create 的业务实现）
 *
 * 流程：workDir 建临时快照 → 主库/pi 库在线 backup() + 净化 → manifest →
 * yazl 流式写 zip（库快照 + BACKUP_SCOPE_DIRS 文档树/图标缓存直接从源目录入包）。
 *
 * 设计理由：
 * - 快照与打包分离：净化必须在快照副本上做，绝不变更在线库；
 * - 文档树不落临时目录，addFile 直接引用源路径，少一次整树复制；
 * - 任何一步失败都清掉半成品目标文件与 workDir，不留垃圾。
 */
import { createWriteStream } from 'node:fs';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ZipFile } from 'yazl';
import { createLogger } from '@urchin/logger';
import {
  BACKUP_FORMAT_VERSION,
  BACKUP_MAX_ENTRIES,
  BACKUP_MAX_FILE_BYTES,
  backupManifestSchema,
  MAIN_DB_ENTRY,
  MAIN_DB_SANITIZE_SQL,
  MANIFEST_ENTRY,
  PI_DB_ENTRY,
  PI_DB_SANITIZE_SQL,
  BACKUP_SCOPE_DIRS,
} from './scope';
import {
  defaultSnapshotDatabaseFactory,
  sanitizeSnapshot,
  snapshotDatabase,
  type SnapshotDatabaseFactory,
} from './prod-sqlite';

const log = createLogger('backup-create');

export interface CreateBackupDeps {
  /** 用户数据目录（DD1，urchin.db 与文档树所在） */
  readonly dataDir: string;
  /** userData 根（临时快照 workDir 落点，随 userData 隔离） */
  readonly userDataPath: string;
  /** pi 库实际生效路径（StorageLayer.piDatabasePath；null/不存在则跳过 AI 快照） */
  readonly piDatabasePath: string | null;
  /** 目标 zip 落盘路径（另存对话框已确认） */
  readonly targetPath: string;
  readonly appVersion: string;
  readonly now?: Date;
  /** 生产默认 better-sqlite3 快照工厂；单测注入假实现（如仅复制文件） */
  readonly snapshotDatabaseFactory?: SnapshotDatabaseFactory;
}

export interface CreateBackupResult {
  /** pi 库是否成功进入档案 */
  readonly piIncluded: boolean;
  /** 打包的文档树文件数 */
  readonly fileCount: number;
  /** 实际打包的 scope 目录 */
  readonly scopeDirs: readonly string[];
}

/** 递归收集目录下普通文件的相对路径（跨平台分隔符统一为 '/'）。
 *
 * `.tmp` 结尾的文件不入包：favicons 等目录的原子写盘（临时文件 + rename）会
 * 留下写一半的中间态，打包半截内容既浪费体积也可能把垃圾带进恢复现场。
 */
function collectTreeFiles(
  rootDir: string,
): readonly { readonly abs: string; readonly rel: string }[] {
  const rels = readdirSync(rootDir, { recursive: true, encoding: 'utf8' });
  const files: { abs: string; rel: string }[] = [];
  for (const rel of rels) {
    if (rel.endsWith('.tmp')) continue;
    const abs = join(rootDir, rel);
    if (!statSync(abs).isFile()) continue;
    files.push({ abs, rel: relative(rootDir, abs).split(sep).join('/') });
  }
  return files;
}

export async function createBackupArchive(deps: CreateBackupDeps): Promise<CreateBackupResult> {
  const { dataDir, userDataPath, targetPath, appVersion } = deps;
  const now = deps.now ?? new Date();
  const workDir = join(userDataPath, 'backup-work-' + randomUUID());
  mkdirSync(workDir, { recursive: true });

  try {
    // 1. 主库在线快照 + 净化（必须成功，否则整体失败）
    const factory = deps.snapshotDatabaseFactory ?? (await defaultSnapshotDatabaseFactory());
    const mainSnapshot = join(workDir, MAIN_DB_ENTRY);
    await snapshotDatabase(factory, join(dataDir, MAIN_DB_ENTRY), mainSnapshot);
    await sanitizeSnapshot(factory, mainSnapshot, MAIN_DB_SANITIZE_SQL);

    // 2. pi 库快照 + 净化（best-effort：失败降级为「不含 AI 对话」的备份，不整体失败）
    let piIncluded = false;
    if (deps.piDatabasePath && existsSync(deps.piDatabasePath)) {
      try {
        const piSnapshot = join(workDir, PI_DB_ENTRY);
        await snapshotDatabase(factory, deps.piDatabasePath, piSnapshot);
        await sanitizeSnapshot(factory, piSnapshot, PI_DB_SANITIZE_SQL, (sql, error) =>
          log.warn('pi snapshot sanitize statement skipped', {
            sql,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        piIncluded = true;
      } catch (error) {
        log.warn('pi database snapshot failed, archive will exclude AI conversations', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 3. 收集文档树（存在才打包；超限单文件跳过并告警）
    const treeFiles: { abs: string; zipName: string }[] = [];
    const includedDirs: string[] = [];
    for (const dir of BACKUP_SCOPE_DIRS) {
      const absDir = join(dataDir, dir);
      if (!existsSync(absDir)) continue;
      const files = collectTreeFiles(absDir);
      for (const file of files) {
        if (statSync(file.abs).size > BACKUP_MAX_FILE_BYTES) {
          log.warn('backup file exceeds size limit, skipped', { dir, rel: file.rel });
          continue;
        }
        treeFiles.push({ abs: file.abs, zipName: dir + '/' + file.rel });
      }
      includedDirs.push(dir);
    }
    const entryCount = 2 /* manifest + urchin.db */ + (piIncluded ? 1 : 0) + treeFiles.length;
    if (entryCount > BACKUP_MAX_ENTRIES) {
      throw new Error(`备份条目数超限（${entryCount} > ${BACKUP_MAX_ENTRIES}）`);
    }

    // 4. manifest（构建后过一遍 schema，保证写入档案的描述自洽）
    const manifest = backupManifestSchema.parse({
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion,
      createdAt: now.toISOString(),
      includesAiConversations: piIncluded,
      scopeDirs: includedDirs,
    });

    // 5. 流式打包
    const zip = new ZipFile();
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), MANIFEST_ENTRY);
    zip.addFile(mainSnapshot, MAIN_DB_ENTRY);
    if (piIncluded) zip.addFile(join(workDir, PI_DB_ENTRY), PI_DB_ENTRY);
    for (const file of treeFiles) {
      zip.addFile(file.abs, file.zipName);
    }
    const output = createWriteStream(targetPath);
    await new Promise<void>((resolve, reject) => {
      zip.outputStream.on('error', reject);
      output.on('error', reject);
      output.on('close', () => resolve());
      zip.outputStream.pipe(output);
      zip.end();
    });

    log.info('backup archive created', {
      path: targetPath,
      piIncluded,
      scopeDirs: includedDirs,
      files: treeFiles.length,
    });
    return { piIncluded, fileCount: treeFiles.length, scopeDirs: includedDirs };
  } catch (error) {
    // 失败清场：半成品目标文件与 workDir 都不留
    rmSync(targetPath, { force: true });
    throw error;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
