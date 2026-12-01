/**
 * Backup 域 · 恢复应用（下次启动消费恢复标记）
 *
 * 调用点：main/index.ts whenReady 内、better-sqlite3 启动守卫与 pi 维护分支之后、
 * pi 升级槽位选择（select-startup）与 StorageLayer 构造之前——保证所有被替换的
 * 文件此刻都未被任何连接打开。
 *
 * 应用逻辑：
 * - 主库：清掉在线残留的 -wal/-shm，快照文件原子替换 <dataDir>/urchin.db；
 * - scopeDirs：整目录替换（rm + cp，语义为「恢复 = 以备份内容覆盖」，UI 已确认）；
 *   favicons 同语义——备份之后的新缓存图标会被覆盖掉，缺失的图标回到按需
 *   联网获取的正常缓存生命周期（恢复文件 mtime 重置，7 天 TTL 内视为新鲜）；
 * - pi 库：经 planPiRestore（生产实现感知 pi 升级槽位机制）写入当前生效槽位并
 *   剥离 pi_upgrade_metadata 实例绑定——外部整文件替换若不做剥离，会在
 *   startup-unreviewed-target 等检查上触发「启动需维护复核」死锁。
 *
 * 失败策略：应用失败不阻断浏览器启动——弹窗提示（生产注入 dialog.showErrorBox）、
 * 清掉标记防启动循环、暂存目录改名保留现场供排查。
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '@urchin/logger';
import { MAIN_DB_ENTRY, PI_DB_ENTRY, type BackupManifest } from './scope';
import { clearPendingRestore, readPendingRestore } from './pending-restore';

const log = createLogger('backup-apply');

/** pi 恢复计划：由注入方决定把暂存的 pi.db 写到哪个槽位、要不要剥离实例元数据。 */
export interface PiRestorePlan {
  readonly action: 'copy' | 'skip';
  /** copy 时：当前生效的 pi 库槽位文件路径 */
  readonly slotPath?: string;
  /** copy 时：写完后执行的收尾（生产实现剥离 pi_upgrade_metadata） */
  readonly postCopy?: (slotPath: string) => void | Promise<void>;
  /** skip 时：原因（写入日志与 UI 说明） */
  readonly reason?: string;
}

/** 规划器允许同步实现（单测 stub）或异步实现（生产感知 pi 槽位机制）。 */
export type PlanPiRestoreFn = (input: {
  readonly userDataPath: string;
  readonly dataDir: string;
}) => PiRestorePlan | Promise<PiRestorePlan>;

export interface ApplyRestoreDeps {
  readonly userDataPath: string;
  readonly dataDir: string;
  readonly planPiRestore?: PlanPiRestoreFn;
  readonly showErrorBox?: (title: string, content: string) => void;
}

export interface ApplyRestoreResult {
  /** 是否消费了恢复标记（无标记时 false，其余字段无意义） */
  readonly applied: boolean;
  readonly mainRestored: boolean;
  readonly scopeDirsRestored: readonly string[];
  readonly piRestored: boolean;
  /** pi 部分被跳过时的说明（透传给日志/弹窗） */
  readonly piNote?: string;
  /** 应用过程出错时的简要信息（已弹窗 + 清标记，此处仅供日志） */
  readonly error?: string;
}

/** 原子替换文件：先写临时副本再 rename 覆盖目标。 */
function replaceFile(source: string, target: string): void {
  const temporary = target + '.restore-tmp';
  copyFileSync(source, temporary);
  renameSync(temporary, target);
}

/** 清掉目标库的 WAL 残留副文件（旧库会话留下的 -wal/-shm 与新内容不匹配）。 */
function removeWalSidecars(dbPath: string): void {
  rmSync(dbPath + '-wal', { force: true });
  rmSync(dbPath + '-shm', { force: true });
}

export async function applyPendingRestore(deps: ApplyRestoreDeps): Promise<ApplyRestoreResult> {
  const marker = readPendingRestore(deps.userDataPath);
  if (!marker)
    return { applied: false, mainRestored: false, scopeDirsRestored: [], piRestored: false };

  const { stagingDir, manifest } = marker;
  try {
    const result = await applyManifest(stagingDir, manifest, deps);
    clearPendingRestore(deps.userDataPath);
    log.info('pending restore applied', {
      mainRestored: result.mainRestored,
      scopeDirs: result.scopeDirsRestored,
      piRestored: result.piRestored,
      piNote: result.piNote,
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('pending restore apply failed; aborting restore to avoid boot loop', {
      error: message,
    });
    // 失败现场：先改名暂存目录保留供排查，再清标记（clearPendingRestore 按标记
    // 内的原路径删除——改名后为 no-op，不会误删现场；顺序颠倒会先删掉现场）。
    // 标记必须清掉，防每次启动重复失败形成启动循环。
    try {
      renameSync(stagingDir, stagingDir + '-failed');
    } catch {
      // 暂存目录不存在（整体丢失）则无现场可保留，不影响后续清理
    }
    clearPendingRestore(deps.userDataPath);
    deps.showErrorBox?.(
      '数据恢复未完成',
      '从备份恢复数据时出现问题，本次启动已跳过恢复。备份文件仍保留在原处，可重新导入重试。',
    );
    return {
      applied: false,
      mainRestored: false,
      scopeDirsRestored: [],
      piRestored: false,
      error: message,
    };
  }
}

async function applyManifest(
  stagingDir: string,
  manifest: BackupManifest,
  deps: ApplyRestoreDeps,
): Promise<ApplyRestoreResult> {
  if (!existsSync(stagingDir)) {
    throw new Error('恢复暂存目录不存在（可能已被清理），恢复中止');
  }

  // 1. 主库替换（manifest v1 必含主库；缺失视为档案损坏走失败路径）
  const stagingMainDb = join(stagingDir, MAIN_DB_ENTRY);
  if (!existsSync(stagingMainDb)) {
    throw new Error('恢复暂存缺少主库快照（urchin.db），恢复中止');
  }
  const targetMainDb = join(deps.dataDir, MAIN_DB_ENTRY);
  mkdirSync(deps.dataDir, { recursive: true });
  removeWalSidecars(targetMainDb);
  replaceFile(stagingMainDb, targetMainDb);

  // 2. scope 目录整目录替换
  const scopeDirsRestored: string[] = [];
  for (const dir of manifest.scopeDirs) {
    const source = join(stagingDir, dir);
    if (!existsSync(source)) continue;
    rmSync(join(deps.dataDir, dir), { recursive: true, force: true });
    cpSync(source, join(deps.dataDir, dir), { recursive: true });
    scopeDirsRestored.push(dir);
  }

  // 3. pi 库（可选：旧档案/快照失败的备份不含）
  let piRestored = false;
  let piNote: string | undefined;
  const stagingPiDb = join(stagingDir, PI_DB_ENTRY);
  if (manifest.includesAiConversations && existsSync(stagingPiDb)) {
    if (!deps.planPiRestore) {
      piNote = 'pi 恢复规划器不可用，AI 对话本次未恢复';
      log.warn('planPiRestore missing, skip pi restore');
    } else {
      const plan = await deps.planPiRestore({
        userDataPath: deps.userDataPath,
        dataDir: deps.dataDir,
      });
      if (plan.action === 'skip') {
        piNote = 'AI 对话本次未恢复（' + (plan.reason ?? '未知原因') + '）';
      } else if (plan.slotPath) {
        removeWalSidecars(plan.slotPath);
        replaceFile(stagingPiDb, plan.slotPath);
        await plan.postCopy?.(plan.slotPath);
        piRestored = true;
      }
    }
  } else if (!manifest.includesAiConversations) {
    piNote = '备份不含 AI 对话';
  }

  return {
    applied: true,
    mainRestored: true,
    scopeDirsRestored,
    piRestored,
    piNote,
  };
}
