/**
 * 工作区分区安全维护。
 *
 * 设计边界：
 * - 注册表不可信（损坏 / 未知版本 / 首次运行）时只报告，不移动或删除任何目录；
 * - 仅处理 Partitions 根下名称严格匹配的自定义工作区目录；
 * - 隔离不删除数据：确认后的孤儿分区同盘重命名到隔离区，并保留可恢复台账；
 * - 永久删除（candidate / quarantined）需 UI 二次确认，主进程仅接受严格校验过的目标；
 * - 符号链接、junction、路径逃逸和恢复目标冲突一律拒绝。
 */
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createLogger } from '@urchin/logger';
import {
  buildPartitionSummary,
  type CookieStatsReader,
  type PartitionSummary,
} from './workspace-partition-summary';
import type { WorkspaceRegistry, WorkspaceRegistryTrust } from './workspace-registry';

const log = createLogger('workspace-partition-recovery');
const PARTITION_PREFIX = 'urchin-workspace-';
const QUARANTINE_DIRECTORY = '.urchin-quarantine';
const LEDGER_VERSION = 1;
const WORKSPACE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;

export type WorkspacePartitionCandidate = { workspaceId: string; name: string } & PartitionSummary;

export interface WorkspacePartitionSkipped {
  name: string;
  reason: 'protected' | 'unsafe-entry' | 'invalid-name';
}

export type QuarantinedWorkspacePartition = {
  workspaceId: string;
  originalName: string;
  quarantineName: string;
  movedAt: number;
  status: 'moving' | 'quarantined';
  conflict: boolean;
} & PartitionSummary;

export interface WorkspacePartitionInspection {
  trust: WorkspaceRegistryTrust;
  canQuarantine: boolean;
  candidates: WorkspacePartitionCandidate[];
  skipped: WorkspacePartitionSkipped[];
  quarantined: QuarantinedWorkspacePartition[];
}

interface LedgerEntry {
  workspaceId: string;
  originalName: string;
  quarantineName: string;
  movedAt: number;
  status: 'moving' | 'quarantined';
}

interface Ledger {
  version: typeof LEDGER_VERSION;
  entries: LedgerEntry[];
}

export interface WorkspacePartitionRecoveryOptions {
  partitionsRoot: string;
  ledgerPath: string;
  registry: WorkspaceRegistry;
  /** 待恢复快照、活动标签等仍可能引用的工作区，禁止隔离与删除。 */
  getProtectedWorkspaceIds: () => ReadonlySet<string>;
  /** Cookie 摘要读取（生产默认只读 Cookies SQLite；单测注入桩）。 */
  readonly readCookieStats?: CookieStatsReader;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

async function assertPlainDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`拒绝操作链接或非目录路径：${path}`);
  }
}

function parseWorkspaceId(name: string): string | null {
  if (!name.startsWith(PARTITION_PREFIX)) return null;
  const workspaceId = name.slice(PARTITION_PREFIX.length);
  return WORKSPACE_ID_PATTERN.test(workspaceId) ? workspaceId : null;
}

function parseLedger(raw: unknown): Ledger {
  if (!raw || typeof raw !== 'object') throw new Error('分区隔离台账损坏');
  const value = raw as Partial<Ledger>;
  if (value.version !== LEDGER_VERSION || !Array.isArray(value.entries)) {
    throw new Error('分区隔离台账版本未知或格式损坏');
  }
  const seen = new Set<string>();
  for (const entry of value.entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !WORKSPACE_ID_PATTERN.test(entry.workspaceId) ||
      entry.originalName !== `${PARTITION_PREFIX}${entry.workspaceId}` ||
      basename(entry.quarantineName) !== entry.quarantineName ||
      !Number.isFinite(entry.movedAt) ||
      (entry.status !== 'moving' && entry.status !== 'quarantined') ||
      seen.has(entry.workspaceId)
    ) {
      throw new Error('分区隔离台账包含无效条目');
    }
    seen.add(entry.workspaceId);
  }
  return { version: LEDGER_VERSION, entries: value.entries };
}

export class WorkspacePartitionRecovery {
  private readonly partitionsRoot: string;
  private readonly quarantineRoot: string;
  private readonly ledgerPath: string;

  constructor(private readonly options: WorkspacePartitionRecoveryOptions) {
    this.partitionsRoot = resolve(options.partitionsRoot);
    this.quarantineRoot = join(this.partitionsRoot, QUARANTINE_DIRECTORY);
    this.ledgerPath = resolve(options.ledgerPath);
  }

  /** 扫描孤儿分区与隔离台账，不写磁盘。 */
  async inspect(): Promise<WorkspacePartitionInspection> {
    const ledger = await this.readLedger();
    const protectedIds = this.options.getProtectedWorkspaceIds();
    const candidates: WorkspacePartitionCandidate[] = [];
    const skipped: WorkspacePartitionSkipped[] = [];
    let entries: Dirent[] = [];
    try {
      await assertPlainDirectory(this.partitionsRoot);
      entries = await readdir(this.partitionsRoot, { withFileTypes: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    for (const entry of entries) {
      if (entry.name === QUARANTINE_DIRECTORY || !entry.name.startsWith(PARTITION_PREFIX)) continue;
      const workspaceId = parseWorkspaceId(entry.name);
      if (!workspaceId) {
        skipped.push({ name: entry.name, reason: 'invalid-name' });
        continue;
      }
      if (entry.isSymbolicLink()) {
        skipped.push({ name: entry.name, reason: 'unsafe-entry' });
        continue;
      }
      try {
        await assertPlainDirectory(join(this.partitionsRoot, entry.name));
      } catch {
        skipped.push({ name: entry.name, reason: 'unsafe-entry' });
        continue;
      }
      if (this.options.registry.has(workspaceId) || protectedIds.has(workspaceId)) {
        skipped.push({ name: entry.name, reason: 'protected' });
        continue;
      }
      candidates.push({
        workspaceId,
        name: entry.name,
        ...(await buildPartitionSummary(
          join(this.partitionsRoot, entry.name),
          this.options.readCookieStats,
        )),
      });
    }

    const quarantined: QuarantinedWorkspacePartition[] = [];
    for (const entry of ledger.entries) {
      quarantined.push({
        ...entry,
        conflict: await this.pathExists(join(this.partitionsRoot, entry.originalName)),
        ...(await buildPartitionSummary(
          join(this.quarantineRoot, entry.quarantineName),
          this.options.readCookieStats,
        )),
      });
    }
    const trust = this.options.registry.trust;
    return {
      trust,
      canQuarantine: trust === 'valid',
      candidates,
      skipped,
      quarantined,
    };
  }

  /** 将确认过的孤儿分区同盘移动到隔离区；任何失败都保留可追踪状态。 */
  async quarantine(workspaceIds: readonly string[]): Promise<{ quarantined: number }> {
    if (this.options.registry.trust !== 'valid') {
      throw new Error('工作区注册表不可信，已跳过分区隔离');
    }
    const inspection = await this.inspect();
    const candidates = new Map(inspection.candidates.map((item) => [item.workspaceId, item]));
    const uniqueIds = [...new Set(workspaceIds)];
    for (const workspaceId of uniqueIds) {
      if (!WORKSPACE_ID_PATTERN.test(workspaceId) || !candidates.has(workspaceId)) {
        throw new Error(`分区不是可隔离的孤儿工作区：${workspaceId}`);
      }
    }

    const ledger = await this.readLedger();
    await mkdir(this.quarantineRoot, { recursive: true });
    await assertPlainDirectory(this.quarantineRoot);
    for (const workspaceId of uniqueIds) {
      const candidate = candidates.get(workspaceId)!;
      const source = join(this.partitionsRoot, candidate.name);
      const quarantineName = `${workspaceId}-${randomUUID()}`;
      const target = join(this.quarantineRoot, quarantineName);
      const entry: LedgerEntry = {
        workspaceId,
        originalName: candidate.name,
        quarantineName,
        movedAt: Date.now(),
        status: 'moving',
      };
      ledger.entries.push(entry);
      await this.writeLedger(ledger);
      try {
        await assertPlainDirectory(source);
        await rename(source, target);
        entry.status = 'quarantined';
        await this.writeLedger(ledger);
      } catch (error) {
        // 台账已先记录 moving；若移动后写台账失败，尽力回滚，失败则保留 moving 供下次恢复。
        try {
          if (await this.pathExists(target)) await rename(target, source);
          ledger.entries = ledger.entries.filter((item) => item !== entry);
          await this.writeLedger(ledger);
        } catch (rollbackError) {
          log.error('workspace partition quarantine rollback failed', {
            workspaceId,
            error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
          });
        }
        throw error;
      }
    }
    return { quarantined: uniqueIds.length };
  }

  /** 从隔离区恢复；原路径已有数据时停止，绝不覆盖。 */
  async restore(workspaceId: string): Promise<{ restored: true }> {
    if (!WORKSPACE_ID_PATTERN.test(workspaceId)) throw new Error('非法工作区 id');
    const ledger = await this.readLedger();
    const entry = ledger.entries.find((item) => item.workspaceId === workspaceId);
    if (!entry) throw new Error(`没有可恢复的分区：${workspaceId}`);
    const source = join(this.quarantineRoot, entry.quarantineName);
    const target = join(this.partitionsRoot, entry.originalName);
    await assertPlainDirectory(this.quarantineRoot);
    await assertPlainDirectory(source);
    if (await this.pathExists(target)) throw new Error('原分区路径已有数据，已停止恢复');
    await rename(source, target);
    try {
      ledger.entries = ledger.entries.filter((item) => item !== entry);
      await this.writeLedger(ledger);
    } catch (error) {
      try {
        await rename(target, source);
        await this.writeLedger(ledger);
      } catch (rollbackError) {
        log.error('workspace partition restore rollback failed', {
          workspaceId,
          error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      }
      throw error;
    }
    return { restored: true as const };
  }

  /**
   * 永久删除分区目录（不可恢复，UI 必须二次确认）。
   * - candidate：必须仍是当前 inspect 认定的孤儿，且注册表可信；
   * - quarantined：必须在台账中；先摘台账再删目录，删失败则恢复台账，
   *   避免留下「目录已删、台账还在」的幽灵条目。
   */
  async delete(workspaceId: string, scope: 'candidate' | 'quarantined'): Promise<void> {
    if (!WORKSPACE_ID_PATTERN.test(workspaceId)) throw new Error('非法工作区 id');
    if (this.options.registry.trust !== 'valid') {
      throw new Error('工作区注册表不可信，已跳过分区删除');
    }

    if (scope === 'candidate') {
      const inspection = await this.inspect();
      const candidate = inspection.candidates.find((item) => item.workspaceId === workspaceId);
      if (!candidate) throw new Error(`分区不是可删除的孤儿工作区：${workspaceId}`);
      const source = join(this.partitionsRoot, candidate.name);
      if (basename(source) !== candidate.name) throw new Error('分区路径逃逸，已拒绝删除');
      await assertPlainDirectory(source);
      await rm(source, { recursive: true });
      log.warn('workspace partition permanently deleted', { workspaceId, scope });
      return;
    }

    const ledger = await this.readLedger();
    const entry = ledger.entries.find((item) => item.workspaceId === workspaceId);
    if (!entry) throw new Error(`没有可删除的隔离分区：${workspaceId}`);
    const source = join(this.quarantineRoot, entry.quarantineName);
    if (basename(source) !== entry.quarantineName) throw new Error('隔离路径逃逸，已拒绝删除');
    await assertPlainDirectory(this.quarantineRoot);
    await assertPlainDirectory(source);
    const originalEntries = ledger.entries;
    ledger.entries = originalEntries.filter((item) => item !== entry);
    await this.writeLedger(ledger);
    try {
      await rm(source, { recursive: true });
    } catch (error) {
      ledger.entries = originalEntries;
      try {
        await this.writeLedger(ledger);
      } catch (rollbackError) {
        log.error('workspace partition delete rollback failed', {
          workspaceId,
          error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      }
      throw error;
    }
    log.warn('workspace partition permanently deleted', { workspaceId, scope });
  }

  private async readLedger(): Promise<Ledger> {
    let raw: string;
    try {
      const stat = await lstat(this.ledgerPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('分区隔离台账路径不安全');
      raw = await readFile(this.ledgerPath, 'utf8');
    } catch (error) {
      if (isMissing(error)) return { version: LEDGER_VERSION, entries: [] };
      throw error;
    }
    return parseLedger(JSON.parse(raw) as unknown);
  }

  private async writeLedger(ledger: Ledger): Promise<void> {
    await mkdir(dirname(this.ledgerPath), { recursive: true });
    const temporary = `${this.ledgerPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    await rename(temporary, this.ledgerPath);
  }

  private async pathExists(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}
