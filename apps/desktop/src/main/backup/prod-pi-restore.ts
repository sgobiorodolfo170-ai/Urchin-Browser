/**
 * Backup 域 · pi 库恢复规划（生产实现）
 *
 * pi 存储有严格的升级槽位机制（storage/pi-upgrade-*）：启动时由
 * inspectPiStartup 在 piTarget（pi/pi.db）/ piLegacy（pi/ai.db）/
 * legacyData（data/ai.db）三个槽位中选出当前生效库，并对 instance_id、
 * 维护日志、激活回执做一致性校验。外部整文件替换 pi 库若不感知这套机制：
 * - 写错槽位 → 恢复内容被无视；
 * - 写入带 instance_id 的库到 piTarget → startup-unreviewed-target 维护死锁。
 *
 * 因此恢复规划在应用时（任何库打开之前）现场重跑一次只读的 inspectPiStartup：
 * - 维护日志存在（.cut01/journal.json）→ 跳过（此刻槽位状态不可外插）；
 * - 槽位选择 blocked → 跳过（启动本来就要走维护复核，不插手）；
 * - ready → 把暂存快照写入当前生效槽位，并在写完后剥离 pi_upgrade_metadata
 *   行（实例绑定随源机器失效；剥离后 daily boot 视作 canonical/legacy 槽位正常启用）。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadPiUpgradeDatabaseFactory,
  resolveUpgradePaths,
  type UpgradeDatabaseFactory,
} from '../storage/pi-upgrade-inspect';
import { inspectPiStartup } from '../storage/pi-upgrade-startup';
import type { PiRestorePlan } from './apply-restore';

/** pi 维护状态目录（与 pi-upgrade-inspect resolveUpgradePaths.stateDir 一致）。 */
const PI_UPGRADE_STATE_DIR = join('pi', '.cut01');
/** pi 库实例绑定表（升级行；存在则剥离）。 */
const PI_UPGRADE_METADATA_TABLE = 'pi_upgrade_metadata';

/** 生产规划器：只读检查 + 槽位选择 + 写后剥离。 */
export function createProdPiRestorePlan() {
  return async ({
    userDataPath,
    dataDir,
  }: {
    userDataPath: string;
    dataDir: string;
  }): Promise<PiRestorePlan> => {
    // 维护会话进行中：槽位状态由维护流程独占，外部替换会破坏一致性 → 跳过
    if (existsSync(join(userDataPath, PI_UPGRADE_STATE_DIR, 'journal.json'))) {
      return { action: 'skip', reason: 'pi 存储处于维护流程中' };
    }
    const roots = { userData: userDataPath, data: dataDir };
    let factory: UpgradeDatabaseFactory;
    try {
      factory = await loadPiUpgradeDatabaseFactory();
    } catch {
      return { action: 'skip', reason: 'better-sqlite3 不可用' };
    }
    const selection = inspectPiStartup(roots, factory);
    if (selection.status !== 'ready') {
      return { action: 'skip', reason: 'pi 存储需要维护复核（' + selection.code + '）' };
    }
    const paths = resolveUpgradePaths(roots);
    const slotPath = paths[selection.slot];
    return {
      action: 'copy',
      slotPath,
      postCopy: (target) => stripPiUpgradeMetadata(target, factory),
    };
  };
}

/** 打开目标库（写模式）剥离 pi_upgrade_metadata 行；表不存在则无需处理。 */
function stripPiUpgradeMetadata(dbPath: string, factory: UpgradeDatabaseFactory): void {
  const db = factory(dbPath, false);
  try {
    const rows = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '" +
          PI_UPGRADE_METADATA_TABLE +
          "'",
      )
      .all();
    if (rows.length > 0) {
      db.exec('DELETE FROM ' + PI_UPGRADE_METADATA_TABLE);
    }
  } finally {
    db.close();
  }
}
