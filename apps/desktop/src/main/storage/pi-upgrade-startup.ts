/** 启动只选已核验布局，不在选择过程中迁移、删除或接管维护锁。 */
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { z } from 'zod';
import { PI_UPGRADE_ID } from './pi-upgrade-plan';
import { acquireUpgradeLock, releaseUpgradeLock, upgradeScope } from './pi-upgrade-files';
import {
  checkedUpgradePath,
  inspectPiUpgrade,
  inspectPiDatabase,
  PI_DATABASE_TABLES,
  upgradeSessionSchema,
  resolveUpgradePaths,
  type UpgradeDatabaseFactory,
  type UpgradeRoots,
  type Slot,
} from './pi-upgrade-inspect';
import { legacyPiAncillariesReady } from './pi-upgrade-review';

const activationSchema = z
  .object({
    version: z.literal(1),
    migrationId: z.literal(PI_UPGRADE_ID),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    instanceId: z.string().uuid(),
    source: z.enum(['legacyData', 'piLegacy', 'piTarget']),
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type PiStartupSelection =
  | { status: 'ready'; code: string; slot: 'legacyData' | 'piLegacy' | 'piTarget' }
  | { status: 'blocked'; code: string };
export function resolvePiRuntimeStorage(roots: UpgradeRoots, slot: Slot) {
  const paths = resolveUpgradePaths(roots);
  return { piDatabasePath: paths[slot], piDataDir: dirname(paths[slot]) };
}
/** 日常启动仅验schema/完整性/实例，不套用迁移的正文/行数上限，也不读配置值。 */
function inspectRuntimeDatabase(path: string, root: string, factory: UpgradeDatabaseFactory) {
  let db: ReturnType<UpgradeDatabaseFactory> | undefined;
  const guard = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) checkedUpgradePath(root, path + suffix);
  };
  try {
    guard();
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return { state: 'absent' as const };
    if (!stat.isFile()) return { state: 'invalid' as const };
    db = factory(path, true);
    db.exec('PRAGMA query_only=ON; BEGIN');
    const schema = z
      .array(z.object({ type: z.enum(['table', 'index']), name: z.string().max(128) }))
      .max(100)
      .parse(
        db
          .prepare("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 101")
          .all(),
      );
    const names = schema.filter((row) => row.type === 'table').map((row) => row.name);
    if (
      Object.keys(PI_DATABASE_TABLES).some((name) => !names.includes(name)) ||
      names.some((name) => !PI_DATABASE_TABLES[name] && name !== 'pi_upgrade_metadata')
    )
      throw Error('schema');
    for (const name of names) {
      const columns = z
        .array(z.object({ name: z.string() }))
        .parse(db.prepare('PRAGMA table_info("' + name + '")').all())
        .map((column) => column.name);
      if (
        JSON.stringify(columns) !==
        JSON.stringify(PI_DATABASE_TABLES[name] ?? ['migration_id', 'instance_id', 'receipts'])
      )
        throw Error('schema');
    }
    const versions = db
      .prepare(
        'SELECT CAST(version AS TEXT) AS version FROM schema_migrations ORDER BY version LIMIT 2',
      )
      .all();
    if (JSON.stringify(versions) !== JSON.stringify([{ version: '1' }])) throw Error('schema');
    let checked = false;
    for (const row of db.prepare('PRAGMA quick_check').iterate()) {
      if (checked || JSON.stringify(row) !== JSON.stringify({ quick_check: 'ok' }))
        throw Error('integrity');
      checked = true;
    }
    if (!checked) throw Error('integrity');
    for (const _row of db.prepare('PRAGMA foreign_key_check').iterate()) {
      void _row;
      throw Error('integrity');
    }
    const metadata = names.includes('pi_upgrade_metadata')
      ? z
          .array(
            z.object({ migration_id: z.literal(PI_UPGRADE_ID), instance_id: z.string().max(80) }),
          )
          .length(1)
          .parse(
            db.prepare('SELECT migration_id,instance_id FROM pi_upgrade_metadata LIMIT 2').all(),
          )[0]
      : undefined;
    db.exec('COMMIT');
    guard();
    const after = lstatSync(path);
    if (stat.dev !== after.dev || stat.ino !== after.ino) throw Error('identity');
    return { state: 'readable' as const, instanceId: metadata?.instance_id };
  } catch {
    return { state: 'invalid' as const };
  } finally {
    db?.close();
  }
}
export function inspectPiStartup(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
): PiStartupSelection {
  try {
    const paths = resolveUpgradePaths(roots);
    if (
      lstatSync(paths.lock, { throwIfNoEntry: false }) ||
      lstatSync(join(paths.stateDir, 'gate.json'), { throwIfNoEntry: false })
    )
      return { status: 'blocked', code: 'startup-maintenance-lock-present' };
    const snapshots = {
      legacyData: inspectRuntimeDatabase(paths.legacyData, paths.userData, factory),
      piLegacy: inspectRuntimeDatabase(paths.piLegacy, paths.userData, factory),
      piTarget: inspectRuntimeDatabase(paths.piTarget, paths.userData, factory),
    };
    if (Object.values(snapshots).some((state) => state.state === 'invalid'))
      return { status: 'blocked', code: 'startup-database-invalid' };
    const sources = (['legacyData', 'piLegacy'] as const).filter(
      (slot) => snapshots[slot].state === 'readable',
    );
    if (sources.length > 1) return { status: 'blocked', code: 'startup-multiple-legacy-sources' };
    const journal = lstatSync(paths.journal, { throwIfNoEntry: false });
    const activationPath = checkedUpgradePath(
      paths.userData,
      join(paths.stateDir, 'activation.json'),
    );
    if (!journal) {
      if (lstatSync(activationPath, { throwIfNoEntry: false }))
        return { status: 'blocked', code: 'startup-orphan-activation' };
      if (snapshots.piTarget.state === 'absent')
        return {
          status: 'ready',
          code: sources.length ? 'startup-legacy-preserved' : 'startup-fresh',
          slot: sources[0] ?? 'piTarget',
        };
      if (
        sources.length ||
        snapshots.piTarget.state !== 'readable' ||
        snapshots.piTarget.instanceId
      )
        return { status: 'blocked', code: 'startup-unreviewed-target' };
      return { status: 'ready', code: 'startup-canonical', slot: 'piTarget' };
    }
    if (!journal.isFile() || journal.size > 256000)
      return { status: 'blocked', code: 'startup-journal-invalid' };
    const session = upgradeSessionSchema.parse(JSON.parse(readFileSync(paths.journal, 'utf8')));
    if (
      session.phase === 'rolled-back' &&
      session.mode === 'in-place' &&
      session.source === 'piTarget' &&
      !sources.length
    ) {
      const original = inspectPiDatabase(paths.piTarget, paths.userData, factory).state;
      if (original.state === 'readable' && original.fingerprint === session.sourceFingerprint)
        return { status: 'ready', code: 'startup-rolled-back', slot: 'piTarget' };
    }
    if (session.phase !== 'completed')
      return { status: 'blocked', code: 'startup-maintenance-incomplete' };
    const target = snapshots.piTarget;
    if (target.state !== 'readable' || target.instanceId !== session.instanceId)
      return { status: 'blocked', code: 'startup-target-mismatch' };
    if (session.source !== 'piTarget') {
      const source = inspectPiDatabase(paths[session.source], paths.userData, factory).state;
      if (
        source.state !== 'readable' ||
        source.fingerprint !== session.sourceFingerprint ||
        sources.length !== 1 ||
        sources[0] !== session.source
      )
        return { status: 'blocked', code: 'startup-legacy-source-changed' };
    } else if (sources.length)
      return { status: 'blocked', code: 'startup-unexpected-legacy-source' };
    const stat = lstatSync(activationPath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size > 4096)
      return { status: 'blocked', code: 'startup-activation-required' };
    const parsed = activationSchema.safeParse(JSON.parse(readFileSync(activationPath, 'utf8')));
    if (!parsed.success) return { status: 'blocked', code: 'startup-activation-invalid' };
    const activation = parsed.data;
    if (
      activation.scope !== upgradeScope(paths) ||
      activation.instanceId !== session.instanceId ||
      activation.source !== session.source ||
      activation.sourceFingerprint !== session.sourceFingerprint
    )
      return { status: 'blocked', code: 'startup-activation-mismatch' };
    return { status: 'ready', code: 'startup-activated', slot: 'piTarget' };
  } catch {
    return { status: 'blocked', code: 'startup-inspection-failed' };
  }
}

/** 仅显式维护所有步骤完成后调用；不存在跨库/文件原子提交，不自动覆盖旧回执。 */
export function activatePiUpgrade(roots: UpgradeRoots, factory: UpgradeDatabaseFactory) {
  const inspected = inspectPiUpgrade(roots, factory);
  if (!inspected.ok || inspected.session?.phase !== 'completed')
    return { status: 'blocked' as const, code: 'activation-upgrade-incomplete' };
  const { paths, session } = inspected;
  const lease = acquireUpgradeLock(paths);
  try {
    const fresh = inspectPiUpgrade(roots, factory);
    if (
      !fresh.ok ||
      JSON.stringify(fresh.session) !== JSON.stringify(session) ||
      fresh.snapshots.piTarget.state.state !== 'readable' ||
      fresh.snapshots.piTarget.state.instanceId !== session.instanceId
    )
      return { status: 'blocked' as const, code: 'activation-target-changed' };
    if (session.source !== 'piTarget') {
      const source = fresh.snapshots[session.source].state;
      if (source.state !== 'readable' || source.fingerprint !== session.sourceFingerprint)
        return { status: 'blocked' as const, code: 'activation-source-changed' };
    }
    if (session.source === 'legacyData' && !legacyPiAncillariesReady(paths))
      return { status: 'blocked' as const, code: 'legacy-provider-artifacts-require-adapter' };
    const receipt = activationSchema.parse({
      version: 1,
      migrationId: PI_UPGRADE_ID,
      scope: upgradeScope(paths),
      instanceId: session.instanceId,
      source: session.source,
      sourceFingerprint: session.sourceFingerprint,
    });
    const path = checkedUpgradePath(paths.userData, join(paths.stateDir, 'activation.json'));
    if (lstatSync(path, { throwIfNoEntry: false })) {
      if (
        lstatSync(path).size > 4096 ||
        JSON.stringify(activationSchema.parse(JSON.parse(readFileSync(path, 'utf8')))) !==
          JSON.stringify(receipt)
      )
        return { status: 'blocked' as const, code: 'activation-receipt-conflict' };
      return { status: 'no-op' as const, code: 'activation-already-completed' };
    }
    if (fresh.snapshots.piTarget.state.fingerprint !== session.stagedFingerprint)
      return { status: 'blocked' as const, code: 'activation-target-changed' };
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(receipt));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return { status: 'completed' as const, code: 'activation-completed' };
  } catch {
    return { status: 'blocked' as const, code: 'activation-failed' };
  } finally {
    releaseUpgradeLock(paths, lease);
  }
}
