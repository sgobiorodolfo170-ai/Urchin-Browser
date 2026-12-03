/**
 * Backup 域 · 备份范围与档案格式（单一真源）
 *
 * 依据：docs/contracts/H-存储层.md ST7（备份与导出）+ FR-SEC-04/05：
 * - 可备份：书签/历史/设置（urchin.db 快照）、AI 对话（pi 库快照）、
 *   documents（笔记 suji + 剪藏 clipper）、summaries、editor-drafts、pages、
 *   favicons（已获取的站点图标缓存；2026-12-01 用户反馈：恢复后重新联网获取
 *   不便。体积受 FaviconService 自身约束——单文件 ≤1MB、总量 ≤4096 个文件；
 *   恢复后 mtime 重置视为新鲜，7 天 TTL 内无需重新联网）；
 * - 永不备份：全部密钥库（pi/secrets、<dataDir>/secrets 的 .enc 密文）、
 *   API 密钥（provider_config / pi.apiKey / providers.config）、Cookie 与登录态。
 * - 不备份（体积或可再生成）：downloads（用户自留原件）、screenshots/logs
 *   （缓存/日志）、extensions（命名空间库在线 WAL，冷拷贝有撕裂风险，暂缓）、
 *   cookies（会话数据）。
 *
 * 档案布局（zip）：
 *   manifest.json          —— 格式版本 + 范围描述，恢复时先校验
 *   urchin.db              —— 主库在线快照（better-sqlite3 backup()，含 WAL 内容）
 *   pi.db                  —— pi 库在线快照（includesAiConversations=true 时存在）
 *   <scopeDir>/...         —— BACKUP_SCOPE_DIRS 文档树与图标缓存
 */
import { join } from 'node:path';
import { z } from 'zod';

/**
 * 随备份打包的 <dataDir> 子目录（存在才打包；恢复时整目录替换）。
 *
 * favicons 于 2026-12-01 纳入（用户指令：恢复备份后站点图标不应重新联网获取）。
 * 向后兼容：旧档案 scopeDirs 不含 favicons，恢复时跳过（图标按需重新联网获取，
 * 与旧行为一致）；旧版本应用读到含 favicons 的新档案会在 manifest 校验时报错，
 * 属前向防线的预期拒绝。formatVersion 维持 1 不变。
 */
export const BACKUP_SCOPE_DIRS = [
  'documents',
  'summaries',
  'editor-drafts',
  'pages',
  'favicons',
] as const;
export type BackupScopeDir = (typeof BACKUP_SCOPE_DIRS)[number];

/** 档案格式版本：manifest.formatVersion 不是本版本时拒绝恢复（前向防线）。 */
export const BACKUP_FORMAT_VERSION = 1;

/** 单条目解压后大小上限（512MB）：异常大文件跳过并告警，不拖垮主进程。 */
export const BACKUP_MAX_FILE_BYTES = 512 * 1024 * 1024;
/** 档案条目总数上限。 */
export const BACKUP_MAX_ENTRIES = 100_000;
/** 解包累计字节数上限（zip 炸弹防御）。 */
export const BACKUP_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

/** 档案内固定条目名。 */
export const MANIFEST_ENTRY = 'manifest.json';
export const MAIN_DB_ENTRY = 'urchin.db';
export const PI_DB_ENTRY = 'pi.db';

/** 恢复标记文件名（位于 userData 根）。 */
export const PENDING_RESTORE_FILE = 'pending-restore.json';

/** 备份 manifest（strict：未知字段直接拒绝，防跨版本漂移）。 */
export const backupManifestSchema = z
  .object({
    formatVersion: z.literal(BACKUP_FORMAT_VERSION),
    appVersion: z.string().min(1),
    createdAt: z.string().min(1),
    /** pi 库快照是否在档案内（pi 库缺失/快照失败时为 false，仅文档树备份） */
    includesAiConversations: z.boolean(),
    /** 实际打包的 <dataDir> 子目录 */
    scopeDirs: z.array(z.enum(BACKUP_SCOPE_DIRS)),
  })
  .strict();
export type BackupManifest = z.infer<typeof backupManifestSchema>;

/** 恢复标记（userData/pending-restore.json）：导入成功后写入，下次启动由 apply-restore 消费。 */
export const pendingRestoreSchema = z
  .object({
    version: z.literal(1),
    /** 暂存目录绝对路径（userData/pending-restore-<ts>/） */
    stagingDir: z.string().min(1),
    createdAt: z.string().min(1),
    appVersion: z.string().min(1),
    manifest: backupManifestSchema,
  })
  .strict();
export type PendingRestore = z.infer<typeof pendingRestoreSchema>;

/**
 * 汇总条目名 → 暂存目录内的安全落盘路径；非法写法返回 null。
 *
 * 防御：绝对路径、盘符、反斜杠、`.`/`..` 段、空段一律拒绝；条目名必须落在
 * 档案白名单根（manifest / 两库快照 / BACKUP_SCOPE_DIRS）之下，其余拒绝——
 * 即使 yauzl 内部 validateFileName 放行，也不允许写出暂存目录之外。
 */
export function safeEntryTarget(stagingDir: string, entryName: string): string | null {
  if (!entryName || entryName.includes('\\')) return null;
  if (/^[a-zA-Z]:/.test(entryName) || entryName.startsWith('/')) return null;
  const parts = entryName.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  const allowedRoots = [MANIFEST_ENTRY, MAIN_DB_ENTRY, PI_DB_ENTRY, ...BACKUP_SCOPE_DIRS];
  const inScope = allowedRoots.some(
    (root) => entryName === root || entryName.startsWith(root + '/'),
  );
  if (!inScope) return null;
  // parts 已通过白名单与 `..` 清洗，按平台分隔符落盘
  return join(stagingDir, ...parts);
}

/**
 * 导出净化 SQL（在库快照副本上逐条执行，绝不触碰在线库）。
 * 逐条容错执行：pi 旧槽位库可能缺表/缺列，失败仅记录不影响其余净化。
 */
export const MAIN_DB_SANITIZE_SQL = [
  // 数据目录指针是本机布局（DD1）：恢复时保留目标机自身的数据目录设置，避免把
  // 源机器的绝对路径带过去（其余目录类设置——downloadsPath/clipper.saveDir——保留）。
  "DELETE FROM settings WHERE key = 'settings:data.directory'",
] as const;

export const PI_DB_SANITIZE_SQL = [
  // ST7：API 密钥永不导出。provider_config:<id> 可含 apiKey 覆盖
  // （M11 时代写入，退役后由 piConfigProvider 只读兼容），pi.apiKey 为防御性兜底
  // （常规走密钥库）。
  "DELETE FROM settings WHERE key LIKE 'provider_config:%'",
  "DELETE FROM settings WHERE key = 'pi.apiKey'",
  // 密文在 pi/secrets（不随备份）；索引一并清空，恢复后由用户重新录入凭据。
  'DELETE FROM provider_secrets_index',
  // providers.config 可承载密钥类配置，统一置空以守住「永不导出」边界。
  "UPDATE providers SET config = '{}'",
] as const;

/** 默认备份文件名：UrchinBackup-YYYYMMDD-HHmmss.zip（本机时区）。 */
export function defaultBackupFileName(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `UrchinBackup-${date}-${time}.zip`;
}
