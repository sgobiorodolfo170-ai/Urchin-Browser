/**
 * Backup 域 · 恢复暂存（backup.restoreFromFile 的业务实现）
 *
 * 流程：yauzl 打开档案 → 逐条目校验（白名单布局 / 大小与条目数上限 / 逃逸写法）
 * → 解包到 <userData>/pending-restore-<ts>/ → 写恢复标记（重启生效）。
 *
 * 安全边界：
 * - 条目名经 safeEntryTarget 清洗（绝对路径 / .. / 盘符 / 白名单外根一律拒绝）；
 * - 非普通文件条目（链接/特殊文件）拒绝（同 pi-web-host file-archives 先例）；
 * - 累计解压字节与条目数设上限（zip 炸弹防御）；
 * - 暂存目录位于 userData 内，与在线数据完全隔离，应用发生在下次启动。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { openPromise } from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { createLogger } from '@urchin/logger';
import {
  BACKUP_MAX_ENTRIES,
  BACKUP_MAX_FILE_BYTES,
  BACKUP_MAX_TOTAL_BYTES,
  backupManifestSchema,
  MANIFEST_ENTRY,
  PI_DB_ENTRY,
  safeEntryTarget,
  type BackupManifest,
} from './scope';
import { readPendingRestore, writePendingRestore } from './pending-restore';

const log = createLogger('backup-stage');

export interface StageRestoreDeps {
  readonly archivePath: string;
  readonly userDataPath: string;
  readonly now?: Date;
}

export interface StageRestoreResult {
  readonly stagingDir: string;
  readonly manifest: BackupManifest;
}

/** 读取单个 zip 条目全部内容（大小受 BACKUP_MAX_FILE_BYTES 约束）。 */
async function readEntryBytes(zip: ZipFile, entry: Entry): Promise<Buffer> {
  if (entry.uncompressedSize > BACKUP_MAX_FILE_BYTES) {
    throw new Error(`条目过大：${entry.fileName}`);
  }
  const stream = await new Promise<NodeJS.ReadableStream>((resolveStream, reject) => {
    zip.openReadStream(entry, (err, s) => {
      if (err) reject(err);
      else if (s) resolveStream(s);
      else reject(new Error('openReadStream 未返回流'));
    });
  });
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of stream) {
    const buf = chunk as Buffer;
    received += buf.byteLength;
    if (received > BACKUP_MAX_FILE_BYTES) throw new Error(`条目过大：${entry.fileName}`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function stageRestoreFromArchive(deps: StageRestoreDeps): Promise<StageRestoreResult> {
  const { archivePath, userDataPath } = deps;
  const stagingDir = join(
    userDataPath,
    'pending-restore-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
  );

  // autoClose:false：条目循环结束后还要读 manifest 与解包内容，
  // 不能让 yauzl 在 'end' 时自动关闭（finally 中显式 close）
  const zip = await openPromise(archivePath, {
    lazyEntries: true,
    strictFileNames: true,
    autoClose: false,
  });
  // abort 统一收口：关 zip、抛出
  const entries = new Map<string, Entry>();
  let count = 0;
  let totalBytes = 0;
  try {
    await new Promise<void>((ok, fail) => {
      // 事件回调内的异常必须转成 Promise 拒绝（同步裸抛会变成 uncaughtException）
      const abort = (err: unknown) => fail(err instanceof Error ? err : new Error(String(err)));
      zip.on('error', abort);
      zip.on('end', () => ok());
      zip.on('entry', (entry: Entry) => {
        // 第一阶段：同步校验并登记条目（解包在 manifest 校验后统一进行）。
        // ⚠ 用 .then(fn).catch(abort) 而非 .then(fn, abort)：本 Node 构建（v24.22.3）
        // 实测存在回归——onFulfilled 同步 throw 不会被第二参数 onRejected 捕获
        // （异常逃逸成 unhandledRejection，本循环悬挂）；.catch 形式与 async/await
        // 语义正常（2026-11-29 对照实验，见单测 backup-stage-restore）。
        void Promise.resolve()
          .then(() => {
            // 目录条目（fileName 以 / 结尾）不落盘——目录在写文件时按需创建
            if (!entry.fileName.endsWith('/')) {
              const target = safeEntryTarget(stagingDir, entry.fileName);
              if (!target) throw new Error(`档案含非法条目：${entry.fileName}`);
              const type = (entry.externalFileAttributes >>> 16) & 0o170000;
              // 外部属性可缺省（0）；缺省时按普通文件处理
              if (type !== 0 && type !== 0o100000) {
                throw new Error('档案包含链接或特殊文件条目，已拒绝');
              }
              totalBytes += entry.uncompressedSize;
              if (totalBytes > BACKUP_MAX_TOTAL_BYTES) {
                throw new Error('档案解压总量超出上限（zip 炸弹防御）');
              }
              if (++count > BACKUP_MAX_ENTRIES) {
                throw new Error('档案条目数超出上限');
              }
              entries.set(entry.fileName, entry);
            }
            zip.readEntry();
          })
          .catch(abort);
      });
      zip.readEntry();
    });

    // manifest 必须存在且通过校验（formatVersion 不符时 zod literal 抛错）
    const manifestEntry = entries.get(MANIFEST_ENTRY);
    if (!manifestEntry) throw new Error('备份档案缺少 manifest.json，不是有效的顽童浏览器备份');
    const manifest = backupManifestSchema.parse(
      JSON.parse((await readEntryBytes(zip, manifestEntry)).toString('utf8')),
    );

    // manifest 与档案内容一致性：声明包含 AI 对话就必须有 pi.db 快照
    if (manifest.includesAiConversations && !entries.has(PI_DB_ENTRY)) {
      throw new Error('档案声明包含 AI 对话但缺少 pi.db 快照，档案不完整');
    }
    if (manifest.scopeDirs.length === 0 && !entries.has('urchin.db')) {
      throw new Error('备份档案为空（既无主库快照也无文档树）');
    }

    // 解包（manifest 已校验，按条目逐个写出；目录按需创建）。
    // 条目内容已全部读入内存（大小受 BACKUP_MAX_FILE_BYTES 约束），直接写文件
    // 即可，无需再过 pipeline。
    for (const [name, entry] of entries) {
      if (name === MANIFEST_ENTRY) continue; // manifest 单独保存在标记里，不落暂存
      const target = safeEntryTarget(stagingDir, name);
      if (!target) throw new Error(`档案含非法条目：${name}`); // 不可达：第一阶段已校验
      const bytes = await readEntryBytes(zip, entry);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
    }

    // 覆盖旧恢复安排：先清旧暂存目录，再原子覆盖标记（避免删标记后的空窗）
    const previous = readPendingRestore(userDataPath);
    if (previous) {
      await rm(previous.stagingDir, { recursive: true, force: true }).catch(ignoreRmError);
    }
    writePendingRestore(userDataPath, {
      version: 1,
      stagingDir,
      createdAt: (deps.now ?? new Date()).toISOString(),
      appVersion: manifest.appVersion,
      manifest,
    });
    log.info('restore staged, effective after restart', {
      archive: archivePath,
      includesAiConversations: manifest.includesAiConversations,
      scopeDirs: manifest.scopeDirs,
      entries: count,
    });
    return { stagingDir, manifest };
  } catch (error) {
    // 校验/解包失败：清掉半成品暂存目录；旧标记未被触碰（覆盖发生在全部成功之后）
    await rm(stagingDir, { recursive: true, force: true }).catch(ignoreRmError);
    throw error;
  } finally {
    zip.close();
  }
}

/** rm 清理失败不追责（force 模式下仅剩权限类错误），保持主流程语义。 */
function ignoreRmError(): undefined {
  return undefined;
}
