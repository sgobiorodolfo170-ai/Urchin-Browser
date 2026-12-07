/**
 * 工作区分区摘要：为「遗留分区维护」列表提供显示名与悬停用的站点信息。
 *
 * 设计边界：
 * - 只读：仅打开分区目录内的 Cookies SQLite（better-sqlite3 readonly），不写盘；
 * - 容错：Cookie 库缺失/锁定/损坏时返回 0 条与空站点列表，不阻断分区扫描；
 * - 原生模块按需加载：顶层 import better-sqlite3 会让主进程共享 chunk 在
 *   安装未完成时加载即崩（见 storage/sqlite-factory.ts 的事故记录）；
 * - 单测通过注入 reader 绕过原生模块，断言显示名与站点格式化。
 */
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@urchin/logger';

const log = createLogger('workspace-partition-summary');
const MAX_SITES = 30;

export interface CookieStats {
  cookieCount: number;
  /** Cookie host_key 去重后的站点域名（保留前导点，UI 负责格式化为网址）。 */
  sites: string[];
}

export interface PartitionSummary {
  /** 形如「2026-12-07 14:23:45 · cookie-56」。 */
  displayName: string;
  /** 分区目录最后修改时间（毫秒），来源不依赖已删除的注册表元数据。 */
  modifiedAt: number;
  cookieCount: number;
  sites: string[];
}

export type CookieStatsReader = (partitionDir: string) => Promise<CookieStats>;

/** 无 Cookie 库时的空摘要，供注入 reader 的调用方复用。 */
export const EMPTY_COOKIE_STATS: Readonly<CookieStats> = { cookieCount: 0, sites: [] };

/** 本地时间格式化到秒，避免 UTC 与用户可见时间错位。 */
export function formatTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** 显示名 = 日期到秒 + cookie 条数（用户指定格式，例：2026-12-07 14:23:45 · cookie-56）。 */
export function formatPartitionDisplayName(modifiedAt: number, cookieCount: number): string {
  return `${formatTimestamp(modifiedAt)} · cookie-${cookieCount}`;
}

/**
 * 生产 reader：只读打开 <partitionDir>/Cookies。
 * better-sqlite3 为动态 import，原生模块缺失时只影响摘要（降级为 0 条），不影响浏览器。
 */
export const readCookieStats: CookieStatsReader = async (partitionDir) => {
  // Electron/Chromium 不同版本把 Cookie 库放在分区根或 Network/ 子目录，两者都兼容。
  const cookiePath = [join(partitionDir, 'Cookies'), join(partitionDir, 'Network', 'Cookies')].find(
    (candidate) => existsSync(candidate),
  );
  if (!cookiePath) return { ...EMPTY_COOKIE_STATS };
  try {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(cookiePath, { readonly: true, fileMustExist: true });
    try {
      const row = db.prepare('SELECT COUNT(*) AS count FROM cookies').get() as
        { count?: number } | undefined;
      const siteRows = db
        .prepare(
          'SELECT DISTINCT host_key FROM cookies WHERE host_key IS NOT NULL AND host_key <> ? ' +
            'ORDER BY host_key LIMIT ?',
        )
        .all('', MAX_SITES) as { host_key?: string }[];
      return {
        cookieCount: typeof row?.count === 'number' ? row.count : 0,
        sites: siteRows
          .map((item) => item.host_key?.trim() ?? '')
          .filter((site) => site.length > 0),
      };
    } finally {
      db.close();
    }
  } catch (error) {
    // ENOENT 是正常的空分区；其他（锁/损坏/原生模块缺失）也只降级摘要，不阻断扫描。
    log.debug('read partition cookie stats failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ...EMPTY_COOKIE_STATS };
  }
};

/** 组合目录 mtime 与 Cookie 统计，生成一条分区摘要。 */
export async function buildPartitionSummary(
  partitionDir: string,
  reader: CookieStatsReader = readCookieStats,
): Promise<PartitionSummary> {
  const stats = await reader(partitionDir);
  let modifiedAt = 0;
  try {
    const info = await stat(partitionDir);
    modifiedAt = info.mtimeMs;
  } catch {
    // 目录在扫描与摘要之间被移除时给出 0 时间，不抛错中断整个检查。
  }
  return {
    displayName: formatPartitionDisplayName(modifiedAt, stats.cookieCount),
    modifiedAt,
    cookieCount: stats.cookieCount,
    sites: stats.sites,
  };
}
