/** 已有目标的离线事务升级与显式回退；备份不删除，未接入启动。 */
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { planPiUpgrade } from './pi-upgrade-plan';
import {
  acquireUpgradeLock,
  releaseUpgradeLock,
  reserveUpgradeStage,
  upgradeScope,
  writeUpgradeSession,
  type UpgradeLock,
} from './pi-upgrade-files';
import {
  databaseFingerprint,
  databaseUpgradeEntries,
  inspectPiDatabase,
  inspectPiUpgrade,
  resolveUpgradePaths,
  upgradeHash,
  type InspectionResult,
  type OwnershipEvidence,
  type UpgradeDatabaseFactory,
  type UpgradePaths,
  type UpgradeRoots,
  type UpgradeSession,
} from './pi-upgrade-inspect';
import type { UpgradeExecutionResult } from './pi-upgrade-execute';

type Inspection = Extract<InspectionResult, { ok: true }>;
interface Options {
  readonly maintenance: 'offline';
  readonly ownershipEvidence?: readonly OwnershipEvidence[];
  readonly afterPhase?: (phase: UpgradeSession['phase'] | 'linked' | 'committed') => void;
}
const blocked = (code: string): UpgradeExecutionResult => ({ status: 'blocked', code });
function checkBackupIdentity(paths: UpgradePaths, session: UpgradeSession): boolean {
  const stat = lstatSync(paths.stage, { bigint: true, throwIfNoEntry: false });
  return !!stat && session.stageIdentity === `${stat.dev}:${stat.ino}`;
}

/** 仅由已持有合作式主锁的执行器调用。 */
export async function executePiInPlaceUpgrade(
  inspection: Inspection,
  factory: UpgradeDatabaseFactory,
  options: Options,
): Promise<UpgradeExecutionResult> {
  const { paths } = inspection;
  let session = inspection.session;
  if (session?.source !== 'piTarget' && session) return blocked('in-place-session-mismatch');
  if (session?.phase === 'completed')
    return planPiUpgrade(inspection.inventory).decision === 'no-op'
      ? { status: 'no-op', code: 'already-completed' }
      : blocked('journal-mismatch');
  if (session && ['restoring', 'rolled-back'].includes(session.phase))
    return blocked('rollback-review-required');
  const original =
    session && session.phase !== 'prepared'
      ? inspectPiDatabase(paths.stage, paths.userData, factory)
      : inspection.snapshots.piTarget;
  if (original.state.state !== 'readable') return blocked('backup-invalid');
  const originalFingerprint = original.state.fingerprint;
  const inventory = {
    ...inspection.inventory,
    journal: { state: 'absent' as const },
    databases: { ...inspection.inventory.databases, piTarget: original.state },
    currentSettings: original.settings.filter((row) => row.key.startsWith('settings:pi.')),
    legacySettings: inspection.inventory.legacySettings
      .filter((entry) => !entry.database)
      .concat(databaseUpgradeEntries(original, 'piTarget', options.ownershipEvidence ?? [])),
  };
  const plan = planPiUpgrade(inventory);
  if (plan.decision !== 'migrate' || plan.databaseOperation)
    return blocked('in-place-plan-changed');
  const planDigest = upgradeHash(JSON.stringify(plan));
  if (
    session &&
    (session.sourceFingerprint !== originalFingerprint ||
      session.planDigest !== planDigest ||
      session.mainFingerprint !== inspection.mainFingerprint)
  )
    return blocked('source-changed');
  const move = (phase: UpgradeSession['phase'], stagedFingerprint?: string) => {
    session = { ...session!, phase, ...(stagedFingerprint ? { stagedFingerprint } : {}) };
    writeUpgradeSession(paths, session);
    options.afterPhase?.(phase);
  };
  if (!session) {
    if (original.state.instanceId || lstatSync(paths.stage, { throwIfNoEntry: false }))
      return blocked('unowned-backup');
    session = {
      version: 1,
      migrationId: plan.migrationId,
      mode: 'in-place',
      source: 'piTarget',
      phase: 'prepared',
      instanceId: randomUUID(),
      sourceFingerprint: originalFingerprint,
      mainFingerprint: inspection.mainFingerprint,
      planDigest,
    };
    writeUpgradeSession(paths, session);
    options.afterPhase?.('prepared');
  }
  if (session.phase === 'prepared') {
    if (lstatSync(paths.stage, { throwIfNoEntry: false }))
      return blocked('partial-snapshot-requires-review');
    session = reserveUpgradeStage(paths, session);
    const db = factory(paths.piTarget, true);
    try {
      await db.backup(paths.stage);
    } finally {
      db.close();
    }
    const backup = inspectPiDatabase(paths.stage, paths.userData, factory);
    if (backup.state.state !== 'readable' || backup.state.fingerprint !== originalFingerprint)
      return blocked('backup-mismatch');
    move('snapshotted');
  }
  if (!checkBackupIdentity(paths, session)) return blocked('backup-owner-changed');
  const receipts = inspection.mainRows.map((row) => {
    const entry = inspection.inventory.legacySettings.find((e) => e.key === row.key);
    if (entry?.attribution.owner !== 'pi') throw new Error('source-changed');
    return {
      key: row.key,
      digest: upgradeHash(row.value),
      evidenceId: entry.attribution.evidenceId,
    };
  });
  const current = inspectPiDatabase(paths.piTarget, paths.userData, factory);
  if (current.state.state !== 'readable') return blocked('target-invalid');
  const alreadyCommitted =
    current.state.instanceId === session.instanceId &&
    current.state.fingerprint === session.stagedFingerprint;
  if (!alreadyCommitted && current.state.fingerprint !== originalFingerprint)
    return blocked('target-changed');
  if (!alreadyCommitted) {
    const fresh = inspectPiUpgrade(
      { userData: paths.userData, data: paths.data },
      factory,
      options.ownershipEvidence,
    );
    if (!fresh.ok || fresh.mainFingerprint !== session.mainFingerprint)
      return blocked('source-changed');
    const db = factory(paths.piTarget, false);
    let committed = false;
    try {
      db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      // 与写操作在同一事务内比较，不能用事务外检查替代目标版本前提。
      if (databaseFingerprint(db) !== originalFingerprint) throw new Error('target-changed');
      for (const op of plan.settingsOperations) {
        const entry = inventory.legacySettings.find(
          (e) => e.entryId === op.entryId && e.key === op.sourceKey,
        );
        if (
          !entry ||
          upgradeHash(JSON.stringify(JSON.parse(entry.rawJson))) !== op.expectedValueDigest
        )
          throw new Error('source-changed');
        db.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)').run(
          op.targetKey,
          entry.rawJson,
          Date.now(),
        );
      }
      for (const removal of plan.settingsRemovals ?? []) {
        const rows = db
          .prepare('SELECT value FROM settings WHERE key=?')
          .all(removal.sourceKey) as { value: string }[];
        if (rows.length !== 1 || upgradeHash(rows[0]!.value) !== removal.rawDigest)
          throw new Error('source-changed');
        db.prepare('DELETE FROM settings WHERE key=?').run(removal.sourceKey);
      }
      db.exec(
        'CREATE TABLE pi_upgrade_metadata (migration_id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, receipts TEXT NOT NULL)',
      );
      db.prepare('INSERT INTO pi_upgrade_metadata VALUES (?,?,?)').run(
        session.migrationId,
        session.instanceId,
        JSON.stringify(receipts),
      );
      move('applying', databaseFingerprint(db));
      db.exec('COMMIT');
      committed = true;
      options.afterPhase?.('committed');
    } finally {
      if (!committed) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* COMMIT回执未知时留给摘要对账。 */
        }
      }
      db.close();
    }
  }
  const verified = inspectPiDatabase(paths.piTarget, paths.userData, factory);
  if (
    verified.state.state !== 'readable' ||
    verified.state.fingerprint !== session.stagedFingerprint ||
    verified.state.instanceId !== session.instanceId ||
    JSON.stringify(verified.receipts) !== JSON.stringify(receipts)
  )
    return blocked('target-verification-failed');
  for (const op of plan.settingsOperations) {
    const raw = verified.settings.find((s) => s.key === op.targetKey)?.rawJson;
    if (!raw || upgradeHash(JSON.stringify(JSON.parse(raw))) !== op.expectedValueDigest)
      return blocked('target-verification-failed');
  }
  move('validated');
  move('completed');
  return { status: 'completed', code: 'in-place-backup-preserved' };
}

/** 只读回退预览，绑定原备份、当前目标、journal和作用域；摘要不是通用授权票据。 */
export function reviewPiInPlaceRollback(roots: UpgradeRoots, factory: UpgradeDatabaseFactory) {
  const inspected = inspectPiUpgrade(roots, factory);
  if (
    !inspected.ok ||
    inspected.session?.mode !== 'in-place' ||
    inspected.session.source !== 'piTarget'
  )
    return { ok: false as const, code: 'rollback-unavailable' };
  const { session, paths } = inspected;
  const backup = inspectPiDatabase(paths.stage, paths.userData, factory);
  const target = inspected.snapshots.piTarget;
  if (
    !checkBackupIdentity(paths, session) ||
    backup.state.state !== 'readable' ||
    backup.state.fingerprint !== session.sourceFingerprint ||
    target.state.state !== 'readable'
  )
    return { ok: false as const, code: 'backup-invalid' };
  if (
    target.state.fingerprint !== session.sourceFingerprint &&
    !(
      target.state.instanceId === session.instanceId &&
      target.state.fingerprint === session.stagedFingerprint
    )
  )
    return { ok: false as const, code: 'target-changed' };
  return {
    ok: true as const,
    reviewHash: upgradeHash(
      JSON.stringify([
        upgradeScope(paths),
        session,
        backup.state,
        target.state,
        inspected.mainFingerprint,
      ]),
    ),
  };
}

export function restorePiInPlaceUpgrade(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  options: Parameters<typeof restoreInPlaceSynchronously>[2],
): Promise<UpgradeExecutionResult> {
  return Promise.resolve(restoreInPlaceSynchronously(roots, factory, options));
}

function restoreInPlaceSynchronously(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  options: {
    readonly maintenance: 'offline';
    readonly expectedReviewHash: string;
    readonly afterPhase?: (phase: 'restoring' | 'restored' | 'rolled-back') => void;
  },
): UpgradeExecutionResult {
  let lease: UpgradeLock | undefined;
  let paths: UpgradePaths | undefined;
  try {
    if (options?.maintenance !== 'offline') return blocked('offline-maintenance-required');
    paths = resolveUpgradePaths(roots);
    lease = acquireUpgradeLock(paths);
    const review = reviewPiInPlaceRollback(roots, factory);
    if (!review.ok || review.reviewHash !== options.expectedReviewHash)
      return blocked('rollback-review-changed');
    const inspected = inspectPiUpgrade(roots, factory);
    if (!inspected.ok || !inspected.session) return blocked('rollback-unavailable');
    let session = inspected.session;
    const target = inspected.snapshots.piTarget.state;
    if (target.state !== 'readable') return blocked('target-invalid');
    if (session.phase === 'rolled-back' && target.fingerprint === session.sourceFingerprint)
      return { status: 'no-op', code: 'already-rolled-back' };
    session = { ...session, phase: 'restoring' };
    writeUpgradeSession(paths, session);
    options.afterPhase?.('restoring');
    if (target.fingerprint !== session.sourceFingerprint) {
      const backup = inspectPiDatabase(paths.stage, paths.userData, factory);
      if (
        backup.state.state !== 'readable' ||
        backup.state.fingerprint !== session.sourceFingerprint
      )
        return blocked('backup-invalid');
      const originalKeys = new Set(backup.settings.map((s) => s.key));
      const backupDb = factory(paths.stage, true);
      let oldRows: { key: string; value: string; updated_at: number }[];
      try {
        backupDb.exec('BEGIN');
        if (databaseFingerprint(backupDb) !== session.sourceFingerprint)
          throw new Error('backup-invalid');
        oldRows = backupDb
          .prepare(
            "SELECT key,value,updated_at FROM settings WHERE key IN ('settings:ai.model','settings:ai.providerId','settings:ai.baseUrl')",
          )
          .all() as typeof oldRows;
        backupDb.exec('COMMIT');
      } finally {
        backupDb.close();
      }
      const db = factory(paths.piTarget, false);
      let committed = false;
      try {
        db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
        if (databaseFingerprint(db) !== session.stagedFingerprint)
          throw new Error('target-changed');
        // 仅撤回本升级新增的白名单键和元数据；提交前必须与原备份完整指纹相同。
        for (const key of ['settings:pi.model', 'settings:pi.providerId', 'settings:pi.baseUrl']) {
          if (!originalKeys.has(key)) db.prepare('DELETE FROM settings WHERE key=?').run(key);
        }
        for (const row of oldRows) {
          const present = db.prepare('SELECT key FROM settings WHERE key=?').all(row.key);
          if (!present.length)
            db.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)').run(
              row.key,
              row.value,
              row.updated_at,
            );
        }
        db.exec('DROP TABLE pi_upgrade_metadata');
        if (databaseFingerprint(db) !== session.sourceFingerprint)
          throw new Error('restore-mismatch');
        db.exec('COMMIT');
        committed = true;
      } finally {
        if (!committed) {
          try {
            db.exec('ROLLBACK');
          } catch {
            /* COMMIT回执未知由下次完整指纹对账。 */
          }
        }
        db.close();
      }
    }
    options.afterPhase?.('restored');
    const restored = inspectPiDatabase(paths.piTarget, paths.userData, factory);
    if (
      restored.state.state !== 'readable' ||
      restored.state.fingerprint !== session.sourceFingerprint
    )
      return blocked('restore-verification-failed');
    writeUpgradeSession(paths, { ...session, phase: 'rolled-back' });
    options.afterPhase?.('rolled-back');
    return { status: 'completed', code: 'original-target-restored' };
  } catch {
    return blocked('rollback-interrupted');
  } finally {
    if (paths && lease) {
      try {
        releaseUpgradeLock(paths, lease);
      } catch {
        /* 保留无法核实的锁。 */
      }
    }
  }
}
