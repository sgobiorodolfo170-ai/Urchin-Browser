/** 显式离线恢复：只归档可证明归属的死锁/生成物，不自动删除未知现场。 */
import { randomUUID, createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  checkedUpgradePath,
  inspectPiDatabase,
  inspectPiUpgrade,
  resolveUpgradePaths,
  upgradeHash,
  upgradeSessionSchema,
  type UpgradeDatabaseFactory,
  type UpgradePaths,
  type UpgradeRoots,
} from './pi-upgrade-inspect';
import {
  readBoundedUpgradeFile,
  upgradeLockSchema,
  upgradeScope,
  withUpgradeGate,
  writeUpgradeSession,
} from './pi-upgrade-files';

type RecoveryAction = 'archive-dead-lock' | 'archive-partial-snapshot' | 'resume-complete-snapshot';
function processState(pid: number): 'live' | 'dead' | 'unknown' {
  try {
    process.kill(pid, 0);
    return 'live';
  } catch (error) {
    return (error as { code?: string }).code === 'ESRCH' ? 'dead' : 'unknown';
  }
}
function artifact(paths: UpgradePaths, path: string, allowLink = false) {
  checkedUpgradePath(paths.userData, path, allowLink);
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 128n * 1024n * 1024n) throw new Error('unsupported-artifact');
  const fd = openSync(path, 'r');
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(65536);
  try {
    let bytes;
    while ((bytes = readSync(fd, chunk, 0, chunk.length, null)) > 0)
      hash.update(chunk.subarray(0, bytes));
  } finally {
    closeSync(fd);
  }
  return {
    identity: `${stat.dev}:${stat.ino}`,
    size: String(stat.size),
    modified: String(stat.mtimeNs),
    digest: hash.digest('hex'),
  };
}
function review(roots: UpgradeRoots, factory: UpgradeDatabaseFactory, insideGate = false) {
  try {
    const paths = resolveUpgradePaths(roots, true);
    if (!insideGate && lstatSync(join(paths.stateDir, 'gate.json'), { throwIfNoEntry: false }))
      return { ok: false as const, code: 'recovery-gate-present' };
    const lockArtifact = artifact(paths, paths.lock);
    const journalArtifact = artifact(paths, paths.journal);
    const stageArtifact = artifact(paths, paths.stage, true);
    const journal = journalArtifact
      ? upgradeSessionSchema.parse(JSON.parse(readBoundedUpgradeFile(paths, paths.journal)))
      : undefined;
    const lock = lockArtifact
      ? upgradeLockSchema.safeParse(JSON.parse(readBoundedUpgradeFile(paths, paths.lock)))
      : undefined;
    const lockState = !lockArtifact
      ? 'absent'
      : !lock?.success || lock.data.scope !== upgradeScope(paths)
        ? 'unrecognized'
        : processState(lock.data.pid);
    const actions: RecoveryAction[] = [];
    let stageState = 'absent';
    if (lockState === 'dead') actions.push('archive-dead-lock');
    if (stageArtifact) {
      stageState = 'unproven';
      const sidecars = ['-wal', '-shm', '-journal'].some((suffix) =>
        lstatSync(paths.stage + suffix, { throwIfNoEntry: false }),
      );
      if (journal?.phase === 'prepared' && journal.stageIdentity === stageArtifact.identity) {
        const inspected = inspectPiUpgrade(roots, factory);
        if (inspected.ok) {
          const source = inspected.snapshots[journal.source].state;
          if (
            source.state === 'readable' &&
            source.fingerprint === journal.sourceFingerprint &&
            inspected.mainFingerprint === journal.mainFingerprint
          ) {
            const staged = inspectPiDatabase(paths.stage, paths.userData, factory).state;
            const complete =
              staged.state === 'readable' && staged.fingerprint === source.fingerprint;
            stageState = complete ? 'complete' : sidecars ? 'unproven' : 'partial';
            if (lockState === 'absent' && (complete || !sidecars))
              actions.push(complete ? 'resume-complete-snapshot' : 'archive-partial-snapshot');
          }
        }
      }
    }
    // SQLite的SHM是可重建读缓存；不把其锁位/读标记当正文版本。
    // WAL绑定其实际内容，完整性仍由一致读事务内的逻辑指纹证明。
    for (const suffix of ['-wal', '-shm', '-journal'])
      checkedUpgradePath(paths.userData, paths.stage + suffix);
    const walArtifact = artifact(paths, paths.stage + '-wal');
    return {
      ok: true as const,
      lockState,
      stageState,
      actions,
      reviewHash: upgradeHash(
        JSON.stringify([
          upgradeScope(paths),
          lockArtifact,
          journalArtifact,
          stageArtifact,
          walArtifact,
          lockState,
          stageState,
        ]),
      ),
      paths,
    };
  } catch {
    return { ok: false as const, code: 'recovery-unavailable' };
  }
}
export function reviewPiUpgradeRecovery(roots: UpgradeRoots, factory: UpgradeDatabaseFactory) {
  const result = review(roots, factory);
  if (!result.ok) return result;
  const { paths: _paths, ...report } = result;
  void _paths;
  return report;
}
export function recoverPiUpgrade(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  options: {
    readonly maintenance: 'offline';
    readonly action: RecoveryAction;
    readonly expectedReviewHash: string;
  },
) {
  try {
    if (options?.maintenance !== 'offline')
      return { ok: false as const, code: 'offline-maintenance-required' };
    const paths = resolveUpgradePaths(roots, true);
    return withUpgradeGate(paths, () => {
      const current = review(roots, factory, true);
      if (
        !current.ok ||
        current.reviewHash !== options.expectedReviewHash ||
        !current.actions.includes(options.action)
      )
        return { ok: false as const, code: 'recovery-review-changed' };
      if (options.action === 'archive-dead-lock') {
        const raw = readBoundedUpgradeFile(paths, paths.lock);
        const owner = upgradeLockSchema.parse(JSON.parse(raw));
        if (owner.scope !== upgradeScope(paths) || processState(owner.pid) !== 'dead')
          return { ok: false as const, code: 'lock-owner-not-dead' };
        const archive = checkedUpgradePath(
          paths.userData,
          join(paths.stateDir, `recovered-lock-${randomUUID()}.json`),
        );
        const fd = openSync(archive, 'wx', 0o600);
        try {
          writeFileSync(fd, raw);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        if (readBoundedUpgradeFile(paths, paths.lock) !== raw || processState(owner.pid) !== 'dead')
          return { ok: false as const, code: 'lock-owner-changed' };
        unlinkSync(paths.lock);
        return { ok: true as const, code: 'dead-lock-archived' };
      }
      const session = upgradeSessionSchema.parse(
        JSON.parse(readBoundedUpgradeFile(paths, paths.journal)),
      );
      if (options.action === 'resume-complete-snapshot') {
        writeUpgradeSession(paths, { ...session, phase: 'snapshotted' });
        return { ok: true as const, code: 'snapshot-promoted' };
      }
      const archive = checkedUpgradePath(
        paths.userData,
        join(paths.stateDir, `partial-snapshot-${randomUUID()}.db`),
      );
      copyFileSync(paths.stage, archive, constants.COPYFILE_EXCL);
      const fd = openSync(archive, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const original = artifact(paths, paths.stage);
      const copied = artifact(paths, archive);
      if (
        !original ||
        original.digest !== copied?.digest ||
        original.identity !== session.stageIdentity
      )
        return { ok: false as const, code: 'snapshot-owner-changed' };
      // 仅去除已归档、经review绑定的生成物；不触碰主库、源库、目标或其他文件。
      unlinkSync(paths.stage);
      const next = { ...session };
      delete next.stageIdentity;
      delete next.stagedFingerprint;
      writeUpgradeSession(paths, next);
      return { ok: true as const, code: 'partial-snapshot-archived' };
    });
  } catch {
    return { ok: false as const, code: 'recovery-interrupted' };
  }
}
