/** CUT-B 离线检查；数据库只读打开，错误只暴露固定代码，正文/凭据不进入诊断。 */
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { z } from 'zod';
import { PI_UPGRADE_ID, type PiUpgradeInventory } from './pi-upgrade-plan';
import { ordinaryPiProviderConfig } from './pi-upgrade-config';

export interface UpgradeDatabase {
  prepare(sql: string): {
    all(...params: readonly unknown[]): unknown[];
    iterate(...params: readonly unknown[]): Iterable<unknown>;
    run(...params: readonly unknown[]): unknown;
  };
  exec(sql: string): void;
  backup(destination: string): Promise<unknown>;
  close(): void;
}
export type UpgradeDatabaseFactory = (path: string, readOnly: boolean) => UpgradeDatabase;
export interface UpgradeRoots {
  readonly userData: string;
  readonly data: string;
}
export type Slot = keyof PiUpgradeInventory['databases'];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const upgradeSessionSchema = z
  .object({
    version: z.literal(1),
    migrationId: z.literal(PI_UPGRADE_ID),
    instanceId: id,
    mode: z.enum(['new-target', 'in-place']).optional(),
    phase: z.enum([
      'prepared',
      'snapshotted',
      'applying',
      'validated',
      'published',
      'completed',
      'restoring',
      'rolled-back',
    ]),
    source: z.enum(['legacyData', 'piLegacy', 'piTarget']),
    sourceFingerprint: digest,
    mainFingerprint: digest,
    planDigest: digest,
    stagedFingerprint: digest.optional(),
    stageIdentity: z
      .string()
      .regex(/^\d+:\d+$/)
      .optional(),
  })
  .strict();
export type UpgradeSession = z.infer<typeof upgradeSessionSchema>;
const receiptSchema = z
  .array(z.object({ key: z.string().max(128), digest, evidenceId: id }).strict())
  .max(1000);
export interface OwnershipEvidence {
  readonly key: string;
  readonly valueDigest: string;
  readonly evidenceId: string;
  readonly database?: Slot;
}
export const upgradeHash = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** 只接受显式绝对根；所有固定子路径逐段拒绝符号链接/硬链接。 */
export function checkedUpgradePath(
  root: string,
  path: string,
  allowPublicationLink = false,
): string {
  const rel = relative(root, path);
  if (!rel || rel.startsWith('..' + sep) || rel === '..' || isAbsolute(rel))
    throw new Error('invalid-path');
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (
      stat.isSymbolicLink() ||
      (stat.isFile() &&
        stat.nlink !== 1 &&
        !(allowPublicationLink && current === path && stat.nlink === 2))
    )
      throw new Error('invalid-path');
    if (realpathSync(current) !== current) throw new Error('invalid-path');
  }
  return path;
}

export function resolveUpgradePaths(roots: UpgradeRoots, allowPendingPublication = false) {
  const canonical = (root: string) => {
    if (!isAbsolute(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory())
      throw new Error('invalid-path');
    return realpathSync(resolve(root));
  };
  const userData = canonical(roots.userData);
  const data = canonical(roots.data);
  const stateDir = checkedUpgradePath(userData, join(userData, 'pi', '.cut01'));
  return {
    userData,
    data,
    stateDir,
    main: checkedUpgradePath(data, join(data, 'urchin.db')),
    legacyData: checkedUpgradePath(userData, join(userData, 'data', 'ai.db')),
    piLegacy: checkedUpgradePath(userData, join(userData, 'pi', 'ai.db')),
    piTarget: checkedUpgradePath(userData, join(userData, 'pi', 'pi.db'), allowPendingPublication),
    journal: checkedUpgradePath(userData, join(stateDir, 'journal.json')),
    stage: checkedUpgradePath(userData, join(stateDir, 'snapshot.db'), allowPendingPublication),
    lock: checkedUpgradePath(userData, join(stateDir, 'lock.json')),
  };
}
export type UpgradePaths = ReturnType<typeof resolveUpgradePaths>;

const rowSchema = z.object({ key: z.string().max(128), value: z.string().max(8192) }).strict();
const tables: Record<string, readonly string[]> = {
  conversations: ['id', 'tab_id', 'provider_id', 'created_at', 'updated_at', 'streaming_state'],
  conversation_messages: ['id', 'conversation_id', 'role', 'content', 'metadata', 'created_at'],
  providers: [
    'id',
    'package_path',
    'manifest',
    'config',
    'enabled',
    'installed_at',
    'last_used_at',
  ],
  provider_secrets_index: ['provider_id', 'key_name'],
  settings: ['key', 'value', 'updated_at'],
  schema_migrations: ['version', 'applied_at'],
};
export const PI_DATABASE_TABLES = tables;
const quote = (name: string) => '"' + name.replace(/"/g, '""') + '"';
const field = (value: unknown): unknown => {
  if (value === null) return ['null'];
  if (typeof value === 'string') {
    if (value.length > 4 * 1024 * 1024) throw new Error('inspection-limit');
    return ['text', value];
  }
  if (typeof value === 'number' || typeof value === 'bigint') return [typeof value, String(value)];
  if (value instanceof Uint8Array) {
    if (value.byteLength > 4 * 1024 * 1024) throw new Error('inspection-limit');
    return ['blob', Buffer.from(value).toString('hex')];
  }
  throw new Error('invalid-database');
};

/** 在调用方已建立的读事务内流式核验；逻辑指纹包含 schema 和所有表行（含WAL可见数据）。 */
export function databaseFingerprint(db: UpgradeDatabase): string {
  const schema = z
    .array(z.object({ type: z.string(), name: z.string().max(128), sql: z.string().nullable() }))
    .max(100)
    .parse(
      db
        .prepare(
          "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
        )
        .all(),
    );
  if (schema.some((s) => !['table', 'index'].includes(s.type)))
    throw new Error('unsupported-schema');
  const names = schema.filter((s) => s.type === 'table').map((s) => s.name);
  for (const name of Object.keys(tables))
    if (!names.includes(name)) throw new Error('invalid-database');
  if (names.some((n) => !tables[n] && n !== 'pi_upgrade_metadata'))
    throw new Error('unsupported-schema');
  const versions = db
    .prepare('SELECT CAST(version AS TEXT) AS version FROM schema_migrations ORDER BY version')
    .all();
  if (JSON.stringify(versions) !== JSON.stringify([{ version: '1' }]))
    throw new Error('unsupported-schema');
  const hash = createHash('sha256').update(JSON.stringify(schema));
  let count = 0;
  let bytes = 0;
  for (const name of names.sort()) {
    const columns = z
      .array(z.object({ name: z.string().max(128) }))
      .parse(db.prepare(`PRAGMA table_info(${quote(name)})`).all())
      .map((c) => c.name);
    const expected = tables[name] ?? ['migration_id', 'instance_id', 'receipts'];
    if (JSON.stringify(columns) !== JSON.stringify(expected)) throw new Error('unsupported-schema');
    hash.update(JSON.stringify(name));
    for (const raw of db
      .prepare(`SELECT * FROM ${quote(name)} ORDER BY ${columns.map(quote).join(',')}`)
      .iterate()) {
      if (++count > 100_000) throw new Error('inspection-limit');
      const row = z.record(z.unknown()).parse(raw);
      const text = JSON.stringify(columns.map((column) => field(row[column])));
      bytes += Buffer.byteLength(text);
      if (bytes > 64 * 1024 * 1024) throw new Error('inspection-limit');
      hash.update(text);
    }
  }
  return hash.digest('hex');
}

function identity(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.isSymbolicLink()) throw new Error('invalid-path');
  return `${stat.dev}:${stat.ino}`;
}
function guardDatabasePath(root: string, path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) checkedUpgradePath(root, path + suffix);
}
export function inspectPiDatabase(path: string, root: string, factory: UpgradeDatabaseFactory) {
  guardDatabasePath(root, path);
  if (!lstatSync(path, { throwIfNoEntry: false }))
    return {
      state: { state: 'absent' } as PiUpgradeInventory['databases']['piLegacy'],
      settings: [],
      receipts: [],
      legacyKeys: [] as string[],
    };
  const fileIdentity = identity(path);
  let db: UpgradeDatabase | undefined;
  try {
    db = factory(path, true);
    db.exec('PRAGMA query_only=ON; BEGIN');
    if (
      JSON.stringify(db.prepare('PRAGMA quick_check').all()) !==
      JSON.stringify([{ quick_check: 'ok' }])
    )
      throw new Error('invalid-database');
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('invalid-database');
    const fingerprint = databaseFingerprint(db);
    // 旧Pi库内的助手键不能当作已完成命名迁移直接复制；只取键名，不回传其值。
    const legacyKeys = z
      .array(z.object({ key: z.string().max(128) }))
      .max(1000)
      .parse(
        db
          .prepare(
            "SELECT key FROM settings WHERE key LIKE 'settings:ai.%' OR key LIKE 'settings:summary.%' OR key IN ('settings:pi.providerProfiles','settings:pi.apiKey') ORDER BY key LIMIT 1001",
          )
          .all(),
      )
      .map((row) => row.key);
    const configs = z
      .array(z.object({ key: z.string().max(128), value: z.unknown() }))
      .max(1000)
      .parse(
        db
          .prepare(
            "SELECT key,CASE WHEN length(value)<=8192 THEN value ELSE NULL END AS value FROM settings WHERE key LIKE 'provider_config:%' UNION ALL SELECT 'provider/' || id AS key,CASE WHEN length(config)<=8192 THEN config ELSE NULL END AS value FROM providers LIMIT 1001",
          )
          .all(),
      );
    for (const row of configs) if (!ordinaryPiProviderConfig(row.value)) legacyKeys.push(row.key);
    const providerSecrets = z
      .array(z.object({ provider_id: z.string().max(128), key_name: z.string().max(128) }))
      .max(1000)
      .parse(
        db
          .prepare(
            'SELECT provider_id,key_name FROM provider_secrets_index ORDER BY provider_id,key_name LIMIT 1001',
          )
          .all(),
      );
    // 全局Pi凭据执行器不能冒充任意提供商凭据适配器；索引未适配时阻断整库切换。
    for (const row of providerSecrets)
      legacyKeys.push(
        `provider-secret/${upgradeHash(JSON.stringify([row.provider_id, row.key_name]))}`,
      );
    const settings = z
      .array(rowSchema)
      .max(1000)
      .parse(
        db
          .prepare(
            "SELECT key,value FROM settings WHERE key IN ('settings:ai.model','settings:ai.providerId','settings:ai.baseUrl','settings:pi.model','settings:pi.providerId','settings:pi.baseUrl') ORDER BY key LIMIT 1001",
          )
          .all(),
      )
      .map((r) => ({ key: r.key, rawJson: r.value }));
    const hasMetadata =
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pi_upgrade_metadata'")
        .all().length > 0;
    const metadata = hasMetadata
      ? z
          .array(
            z.object({
              migration_id: z.literal(PI_UPGRADE_ID),
              instance_id: id,
              receipts: z.string().max(256_000),
            }),
          )
          .length(1)
          .parse(db.prepare('SELECT * FROM pi_upgrade_metadata').all())[0]
      : undefined;
    const receipts = metadata ? receiptSchema.parse(JSON.parse(metadata.receipts)) : [];
    db.exec('COMMIT');
    guardDatabasePath(root, path);
    if (identity(path) !== fileIdentity) throw new Error('changed-during-inspection');
    return {
      state: {
        state: 'readable',
        schemaVersion: 1,
        fingerprint,
        consistentSnapshot: true,
        ...(metadata ? { instanceId: metadata.instance_id } : {}),
      } as PiUpgradeInventory['databases']['piLegacy'],
      settings,
      receipts,
      legacyKeys,
    };
  } catch {
    return {
      state: { state: 'invalid' } as PiUpgradeInventory['databases']['piLegacy'],
      settings: [],
      receipts: [],
      legacyKeys: [] as string[],
    };
  } finally {
    db?.close();
  }
}

export type InspectionResult = ReturnType<typeof inspectPiUpgrade>;
export function upgradeInspectionHash(inspection: Extract<InspectionResult, { ok: true }>): string {
  return upgradeHash(
    JSON.stringify([
      inspection.paths.userData,
      inspection.paths.data,
      Object.values(inspection.snapshots).map((snapshot) => snapshot.state),
      inspection.mainFingerprint,
      inspection.session ?? null,
    ]),
  );
}
export function databaseUpgradeEntries(
  snapshot: ReturnType<typeof inspectPiDatabase>,
  slot: Slot,
  evidence: readonly OwnershipEvidence[],
): PiUpgradeInventory['legacySettings'] {
  return snapshot.legacyKeys.map((key) => {
    const row = snapshot.settings.find((item) => item.key === key);
    const rule = evidence.find((item) => item.database === slot && item.key === key);
    return {
      entryId: upgradeHash(`database/${slot}/${key}`),
      key,
      database: slot,
      rawJson: row?.rawJson ?? '"redacted"',
      attribution:
        row && rule?.valueDigest === upgradeHash(row.rawJson)
          ? { owner: 'pi' as const, evidenceId: rule.evidenceId }
          : { owner: 'unknown' as const },
    };
  });
}
/** ownershipEvidence 必须由可信升级规则提供，不接受renderer或模型推断。缺省全部unknown。 */
export function inspectPiUpgrade(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  ownershipEvidence: readonly OwnershipEvidence[] = [],
) {
  try {
    const paths = resolveUpgradePaths(roots);
    const snapshots = {
      legacyData: inspectPiDatabase(paths.legacyData, paths.userData, factory),
      piLegacy: inspectPiDatabase(paths.piLegacy, paths.userData, factory),
      piTarget: inspectPiDatabase(paths.piTarget, paths.userData, factory),
    };
    let mainRows: z.infer<typeof rowSchema>[] = [];
    guardDatabasePath(paths.data, paths.main);
    if (lstatSync(paths.main, { throwIfNoEntry: false })) {
      const fileIdentity = identity(paths.main);
      const db = factory(paths.main, true);
      try {
        db.exec('PRAGMA query_only=ON; BEGIN');
        mainRows = z
          .array(rowSchema)
          .max(1000)
          .parse(
            db
              .prepare(
                "SELECT key,CASE WHEN key IN ('settings:ai.model','settings:ai.providerId','settings:ai.baseUrl','settings:pi.model','settings:pi.providerId','settings:pi.baseUrl') THEN value ELSE '\"redacted\"' END AS value FROM settings WHERE key LIKE 'settings:ai.%' OR key LIKE 'settings:pi.%' OR key LIKE 'settings:summary.%' ORDER BY key LIMIT 1001",
              )
              .all(),
          );
        db.exec('COMMIT');
        guardDatabasePath(paths.data, paths.main);
        if (identity(paths.main) !== fileIdentity) throw new Error('changed-during-inspection');
      } finally {
        db.close();
      }
    }
    let session: UpgradeSession | undefined;
    if (lstatSync(paths.journal, { throwIfNoEntry: false })) {
      if (lstatSync(paths.journal).size > 256_000) throw new Error('invalid-journal');
      session = upgradeSessionSchema.parse(JSON.parse(readFileSync(paths.journal, 'utf8')));
    }
    const evidence = new Map<string, OwnershipEvidence>();
    for (const item of ownershipEvidence) {
      const evidenceKey = `${item.database ?? 'main'}/${item.key}`;
      if (
        evidence.has(evidenceKey) ||
        (item.database !== undefined &&
          !['legacyData', 'piLegacy', 'piTarget'].includes(item.database)) ||
        !id.safeParse(item.evidenceId).success ||
        !digest.safeParse(item.valueDigest).success
      )
        throw new Error('invalid-evidence');
      evidence.set(evidenceKey, item);
    }
    const receipts = session?.phase === 'completed' ? snapshots.piTarget.receipts : [];
    const authority =
      session && session.phase !== 'completed' && session.mode !== 'in-place'
        ? session.source
        : snapshots.piTarget.state.state === 'readable'
          ? 'piTarget'
          : snapshots.piLegacy.state.state === 'readable'
            ? 'piLegacy'
            : 'legacyData';
    const databaseLegacyEntries = databaseUpgradeEntries(
      snapshots[authority],
      authority,
      ownershipEvidence,
    );
    const inventory: PiUpgradeInventory = {
      databases: {
        legacyData: snapshots.legacyData.state,
        piLegacy: snapshots.piLegacy.state,
        piTarget: snapshots.piTarget.state,
      },
      journal: !session
        ? { state: 'absent' }
        : session.phase === 'completed'
          ? {
              state: 'completed',
              migrationId: session.migrationId,
              targetInstanceId: session.instanceId,
            }
          : { state: 'in-progress', migrationId: session.migrationId },
      legacySettings: mainRows
        .filter(
          (row) => !receipts.some((r) => r.key === row.key && r.digest === upgradeHash(row.value)),
        )
        .map((row): PiUpgradeInventory['legacySettings'][number] => {
          const rule = evidence.get(`main/${row.key}`);
          return {
            entryId: upgradeHash(row.key),
            key: row.key,
            rawJson: row.value,
            attribution:
              rule?.valueDigest === upgradeHash(row.value)
                ? { owner: 'pi' as const, evidenceId: rule.evidenceId }
                : { owner: 'unknown' as const },
          };
        })
        .concat(databaseLegacyEntries),
      currentSettings:
        snapshots.piTarget.state.state === 'readable'
          ? snapshots.piTarget.settings
          : snapshots.piLegacy.state.state === 'readable'
            ? snapshots.piLegacy.settings
            : snapshots.legacyData.settings,
    };
    inventory.currentSettings = inventory.currentSettings.filter((row) =>
      row.key.startsWith('settings:pi.'),
    );
    return {
      ok: true as const,
      paths,
      inventory,
      snapshots,
      session,
      mainRows,
      mainFingerprint: upgradeHash(JSON.stringify(mainRows)),
    };
  } catch {
    return { ok: false as const, code: 'inspection-failed' as const };
  }
}

/** 惰性加载生产驱动；此入口未接线，不会在普通启动加载原生模块。 */
export async function loadPiUpgradeDatabaseFactory(): Promise<UpgradeDatabaseFactory> {
  const { default: Database } = await import('better-sqlite3');
  return (path, readOnly) =>
    new Database(path, {
      readonly: readOnly,
      fileMustExist: true,
      timeout: 1000,
    }) as unknown as UpgradeDatabase;
}
