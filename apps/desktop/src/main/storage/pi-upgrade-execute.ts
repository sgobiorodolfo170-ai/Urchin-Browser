/** CUT-B 离线新目标执行器；未接入启动，源库与主库始终保留。 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import {
  acquireUpgradeLock,
  releaseUpgradeLock,
  reserveUpgradeStage,
  writeUpgradeSession,
  type UpgradeLock,
} from './pi-upgrade-files';
import { executePiInPlaceUpgrade } from './pi-upgrade-in-place';
import { planPiUpgrade } from './pi-upgrade-plan';
import {
  checkedUpgradePath,
  databaseFingerprint,
  inspectPiDatabase,
  inspectPiUpgrade,
  resolveUpgradePaths,
  upgradeHash,
  upgradeInspectionHash,
  upgradeSessionSchema,
  type OwnershipEvidence,
  type UpgradeDatabaseFactory,
  type UpgradeRoots,
  type UpgradeSession,
  type UpgradePaths,
} from './pi-upgrade-inspect';

type Phase = UpgradeSession['phase'];
export interface UpgradeExecutionResult {
  readonly status: 'completed' | 'no-op' | 'blocked';
  readonly code: string;
}

/** 故障注入只用于隔离测试；调用方须先停用相关写服务，禁止在UI事件处理中运行。 */
export async function executePiUpgrade(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  options: {
    readonly maintenance: 'offline';
    readonly ownershipEvidence?: readonly OwnershipEvidence[];
    readonly expectedInspectionHash?: string;
    readonly afterPhase?: (phase: Phase | 'linked' | 'committed') => void;
  },
): Promise<UpgradeExecutionResult> {
  let lock: UpgradeLock | undefined;
  let lockPaths: UpgradePaths | undefined;
  try {
    if (options?.maintenance !== 'offline')
      return { status: 'blocked', code: 'offline-maintenance-required' };
    // 唯一例外是“发布link已成功、stage尚未unlink”的可恢复双链接，稍后严格校验。
    const paths = resolveUpgradePaths(roots, true);
    lock = acquireUpgradeLock(paths);
    lockPaths = paths;

    const publishTarget = lstatSync(paths.piTarget, { throwIfNoEntry: false });
    const publishStage = lstatSync(paths.stage, { throwIfNoEntry: false });
    if (publishTarget?.nlink === 2 || publishStage?.nlink === 2) {
      // 不推断任意硬链接归属：仅接受同一journal的已验证生成物，且两条路径指向同一文件。
      if (lstatSync(paths.journal).size > 256_000) throw new Error('publication-conflict');
      const raw = readFileSync(paths.journal, 'utf8');
      const session = upgradeSessionSchema.parse(JSON.parse(raw));
      if (
        !['validated', 'published'].includes(session.phase) ||
        publishTarget?.nlink !== 2 ||
        publishStage?.nlink !== 2 ||
        publishTarget.ino !== publishStage.ino ||
        publishTarget.dev !== publishStage.dev
      )
        throw new Error('publication-conflict');
      const db = factory(paths.stage, true);
      try {
        const rows = db.prepare('SELECT instance_id FROM pi_upgrade_metadata').all() as {
          instance_id: string;
        }[];
        if (rows.length !== 1 || rows[0]?.instance_id !== session.instanceId)
          throw new Error('publication-conflict');
      } finally {
        db.close();
      }
      checkedUpgradePath(paths.userData, paths.stage, true);
      unlinkSync(paths.stage);
    }
    const inspection = inspectPiUpgrade(roots, factory, options.ownershipEvidence);
    if (!inspection.ok) throw new Error('inspection-failed');
    if (
      options.expectedInspectionHash &&
      upgradeInspectionHash(inspection) !== options.expectedInspectionHash
    )
      return { status: 'blocked', code: 'reviewed-inspection-changed' };
    let session = inspection.session;
    const firstPlan = planPiUpgrade(inspection.inventory);
    if (
      session?.mode === 'in-place' ||
      (!session && firstPlan.decision === 'migrate' && !firstPlan.databaseOperation)
    ) {
      return await executePiInPlaceUpgrade(inspection, factory, options);
    }
    if (session && ['applying', 'restoring', 'rolled-back'].includes(session.phase))
      throw new Error('inspection-failed');
    const plannedInventory = { ...inspection.inventory };
    if (session && session.phase !== 'completed') {
      // 恢复不重放已发布动作；先重构原“目标缺失”的计划，再核对全部来源前置条件。
      plannedInventory.journal = { state: 'absent' };
      plannedInventory.databases = {
        ...inspection.inventory.databases,
        piTarget: { state: 'absent' },
      };
      plannedInventory.currentSettings = inspection.snapshots[session.source].settings.filter(
        (row) => row.key.startsWith('settings:pi.'),
      );
    }
    const plan = planPiUpgrade(plannedInventory);
    if (session?.phase === 'completed') {
      const actual = planPiUpgrade(inspection.inventory);
      return actual.decision === 'no-op'
        ? { status: 'no-op', code: 'already-completed' }
        : { status: 'blocked', code: 'journal-mismatch' };
    }
    if (plan.decision === 'no-op') return { status: 'no-op', code: 'nothing-to-upgrade' };
    if (plan.decision !== 'migrate')
      return { status: 'blocked', code: plan.reasons[0] ?? 'blocked-plan' };
    if (!plan.databaseOperation)
      return { status: 'blocked', code: 'in-place-upgrade-not-supported' };
    const source = plan.databaseOperation.source;
    const sourceState = inspection.snapshots[source].state;
    if (sourceState.state !== 'readable') throw new Error('source-changed');
    const planDigest = upgradeHash(JSON.stringify(plan));
    if (
      session &&
      (session.source !== source ||
        session.sourceFingerprint !== sourceState.fingerprint ||
        session.mainFingerprint !== inspection.mainFingerprint ||
        session.planDigest !== planDigest)
    )
      throw new Error('source-changed');
    const save = (state: UpgradeSession) => writeUpgradeSession(paths, state);
    const movePhase = (phase: Phase, stagedFingerprint?: string) => {
      session = { ...session!, phase, ...(stagedFingerprint ? { stagedFingerprint } : {}) };
      save(session);
      options.afterPhase?.(phase);
    };
    if (!session) {
      if (lstatSync(paths.stage, { throwIfNoEntry: false })) throw new Error('unowned-stage');
      session = {
        version: 1,
        migrationId: plan.migrationId,
        instanceId: randomUUID(),
        phase: 'prepared',
        source,
        sourceFingerprint: sourceState.fingerprint,
        mainFingerprint: inspection.mainFingerprint,
        planDigest,
      };
      save(session);
      options.afterPhase?.('prepared');
    }
    if (session.phase === 'prepared') {
      if (lstatSync(paths.stage, { throwIfNoEntry: false }))
        throw new Error('partial-snapshot-requires-review');
      session = reserveUpgradeStage(paths, session);
      const db = factory(paths[source], true);
      try {
        await db.backup(paths.stage);
      } finally {
        db.close();
      }
      const snapshot = inspectPiDatabase(paths.stage, paths.userData, factory);
      if (
        snapshot.state.state !== 'readable' ||
        snapshot.state.fingerprint !== session.sourceFingerprint
      )
        throw new Error('snapshot-mismatch');
      movePhase('snapshotted');
    }
    if (session.phase === 'snapshotted') {
      const snapshot = inspectPiDatabase(paths.stage, paths.userData, factory);
      if (snapshot.state.state !== 'readable') throw new Error('snapshot-invalid');
      const receipts = inspection.mainRows.map((row) => {
        const entry = inspection.inventory.legacySettings.find((e) => e.key === row.key);
        if (entry?.attribution.owner !== 'pi') throw new Error('source-changed');
        return {
          key: row.key,
          digest: upgradeHash(row.value),
          evidenceId: entry.attribution.evidenceId,
        };
      });
      if (!snapshot.state.instanceId) {
        if (snapshot.state.fingerprint !== session.sourceFingerprint)
          throw new Error('snapshot-mismatch');
        const db = factory(paths.stage, false);
        try {
          db.exec('BEGIN IMMEDIATE');
          if (databaseFingerprint(db) !== session.sourceFingerprint)
            throw new Error('source-changed');
          for (const op of plan.settingsOperations) {
            const row = inspection.inventory.legacySettings.find(
              (r) => r.entryId === op.entryId && r.key === op.sourceKey,
            );
            if (
              !row ||
              upgradeHash(JSON.stringify(JSON.parse(row.rawJson))) !== op.expectedValueDigest
            )
              throw new Error('source-changed');
            db.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)').run(
              op.targetKey,
              row.rawJson,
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
          db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
        } finally {
          db.close();
        }
      }
      const verified = inspectPiDatabase(paths.stage, paths.userData, factory);
      if (
        verified.state.state !== 'readable' ||
        verified.state.instanceId !== session.instanceId ||
        JSON.stringify(verified.receipts) !== JSON.stringify(receipts)
      )
        throw new Error('stage-verification-failed');
      for (const op of plan.settingsOperations) {
        const value = verified.settings.find((s) => s.key === op.targetKey)?.rawJson;
        if (!value || upgradeHash(JSON.stringify(JSON.parse(value))) !== op.expectedValueDigest)
          throw new Error('stage-verification-failed');
      }
      if ((plan.settingsRemovals ?? []).some((op) => verified.legacyKeys.includes(op.sourceKey)))
        throw new Error('stage-verification-failed');
      const f = openSync(paths.stage, 'r+');
      try {
        fsyncSync(f);
      } finally {
        closeSync(f);
      }
      movePhase('validated', verified.state.fingerprint);
    }
    if (session.phase === 'validated') {
      const beforePublish = inspectPiUpgrade(roots, factory, options.ownershipEvidence);
      if (
        !beforePublish.ok ||
        beforePublish.mainFingerprint !== session.mainFingerprint ||
        JSON.stringify(beforePublish.snapshots[source].state) !== JSON.stringify(sourceState)
      )
        throw new Error('source-changed');
      const targetExists = lstatSync(paths.piTarget, { throwIfNoEntry: false });
      if (!targetExists) {
        const staged = inspectPiDatabase(paths.stage, paths.userData, factory);
        if (
          staged.state.state !== 'readable' ||
          staged.state.fingerprint !== session.stagedFingerprint
        )
          throw new Error('snapshot-mismatch');
        // link是原子不覆盖创建；不使用会覆盖并发目标的rename(stage,target)。
        checkedUpgradePath(paths.userData, paths.piTarget);
        linkSync(paths.stage, paths.piTarget);
        options.afterPhase?.('linked');
        checkedUpgradePath(paths.userData, paths.stage, true);
        unlinkSync(paths.stage);
      }
      const published = inspectPiDatabase(paths.piTarget, paths.userData, factory);
      if (
        published.state.state !== 'readable' ||
        published.state.instanceId !== session.instanceId ||
        published.state.fingerprint !== session.stagedFingerprint
      )
        throw new Error('publication-conflict');
      movePhase('published');
    }
    if (session.phase === 'published') {
      const published = inspectPiDatabase(paths.piTarget, paths.userData, factory);
      if (
        published.state.state !== 'readable' ||
        published.state.instanceId !== session.instanceId ||
        published.state.fingerprint !== session.stagedFingerprint
      )
        throw new Error('publication-conflict');
      movePhase('completed');
    }
    return { status: 'completed', code: 'source-preserved' };
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const known = [
      'inspection-failed',
      'publication-conflict',
      'source-changed',
      'unowned-stage',
      'partial-snapshot-requires-review',
      'snapshot-mismatch',
      'snapshot-invalid',
      'stage-verification-failed',
    ];
    const osCode = (error as { code?: string } | null)?.code;
    return {
      status: 'blocked',
      code:
        osCode === 'ENOSPC'
          ? 'no-space'
          : osCode === 'EEXIST'
            ? 'busy-or-target-exists'
            : known.includes(code)
              ? code
              : 'upgrade-interrupted',
    };
  } finally {
    if (lock && lockPaths) {
      try {
        releaseUpgradeLock(lockPaths, lock);
      } catch {
        /* 无法确认锁归属时保留，后续显式处理。 */
      }
    }
  }
}
