/** CUT-B 纯计划器：只解释可信检查快照，不打开数据库、不写文件、不迁移凭据。 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const PI_UPGRADE_ID = 'cut01-pi-storage-v1' as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const database = z.discriminatedUnion('state', [
  z.object({ state: z.literal('absent') }).strict(),
  z.object({ state: z.literal('invalid') }).strict(),
  z
    .object({
      state: z.literal('readable'),
      schemaVersion: z.number().int().nonnegative(),
      fingerprint: digest,
      instanceId: id.optional(),
      consistentSnapshot: z.boolean(),
    })
    .strict(),
]);
const inventorySchema = z
  .object({
    databases: z.object({ legacyData: database, piLegacy: database, piTarget: database }).strict(),
    journal: z.discriminatedUnion('state', [
      z.object({ state: z.literal('absent') }).strict(),
      z.object({ state: z.enum(['in-progress', 'failed']), migrationId: id }).strict(),
      z.object({ state: z.literal('completed'), migrationId: id, targetInstanceId: id }).strict(),
    ]),
    legacySettings: z
      .array(
        z
          .object({
            entryId: id,
            key: z.string().min(1).max(128),
            rawJson: z.string().max(8192),
            database: z.enum(['legacyData', 'piLegacy', 'piTarget']).optional(),
            attribution: z.discriminatedUnion('owner', [
              z.object({ owner: z.literal('unknown') }).strict(),
              z.object({ owner: z.literal('pi'), evidenceId: id }).strict(),
            ]),
          })
          .strict(),
      )
      .max(1000),
    currentSettings: z
      .array(
        z
          .object({
            key: z.string().min(1).max(128),
            rawJson: z.string().max(8192),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();

export type PiUpgradeInventory = z.infer<typeof inventorySchema>;
type SourceSlot = 'legacyData' | 'piLegacy';
type SettingKey = 'settings:pi.model' | 'settings:pi.providerId' | 'settings:pi.baseUrl';
type Reason =
  | 'invalid-inventory'
  | 'recovery-required'
  | 'journal-mismatch'
  | 'database-invalid'
  | 'snapshot-unverified'
  | 'unsupported-schema'
  | 'multiple-sources'
  | 'source-target-conflict'
  | 'duplicate-entry'
  | 'unknown-setting'
  | 'unknown-owner'
  | 'secret-requires-separate-upgrade'
  | 'invalid-setting'
  | 'conflicting-settings'
  | 'settings-without-database';
export interface PiUpgradePlan {
  readonly migrationId: typeof PI_UPGRADE_ID;
  readonly decision: 'no-op' | 'migrate' | 'conflict' | 'quarantine';
  readonly reasons: readonly Reason[];
  /** 执行器须在持有升级锁时重检快照；计划本身不构成执行许可。 */
  readonly databasePreconditions?: PiUpgradeInventory['databases'];
  /** 非 migrate 结果不携带可派发操作。 */
  readonly databaseOperation?: {
    readonly kind: 'snapshot-and-switch';
    readonly source: SourceSlot;
    readonly target: 'piTarget';
    readonly expectedSourceFingerprint: string;
  };
  readonly settingsOperations: readonly {
    readonly entryId: string;
    readonly sourceKey: string;
    readonly targetKey: SettingKey;
    readonly expectedValueDigest: string;
    readonly targetMustBeAbsent: true;
  }[];
  /** 仅删除已确认归属的库内旧普通键；主库及凭据不在此范围。 */
  readonly settingsRemovals?: readonly { readonly sourceKey: string; readonly rawDigest: string }[];
  readonly entries: readonly {
    readonly entryId: string;
    readonly disposition:
      'copy-candidate' | 'preserve-existing' | 'duplicate-source' | 'quarantine';
  }[];
}

const keys = new Map<string, SettingKey>([
  ['settings:ai.model', 'settings:pi.model'],
  ['settings:pi.model', 'settings:pi.model'],
  ['settings:ai.providerId', 'settings:pi.providerId'],
  ['settings:pi.providerId', 'settings:pi.providerId'],
  ['settings:ai.baseUrl', 'settings:pi.baseUrl'],
  ['settings:pi.baseUrl', 'settings:pi.baseUrl'],
]);

function parseValue(key: SettingKey, rawJson: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(rawJson);
  } catch {
    return undefined;
  }
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  if (key === 'settings:pi.model' && !value.trim()) return undefined;
  if (key === 'settings:pi.baseUrl' && value !== '') {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        return undefined;
    } catch {
      return undefined;
    }
  }
  return value;
}

/** 输入只能来自受控检查器；模型、renderer 或键前缀不能证明历史归属。 */
export function planPiUpgrade(rawInventory: unknown): PiUpgradePlan {
  const checked = inventorySchema.safeParse(rawInventory);
  const empty = (decision: PiUpgradePlan['decision'], reasons: Reason[]): PiUpgradePlan => ({
    migrationId: PI_UPGRADE_ID,
    decision,
    reasons,
    settingsOperations: [],
    entries: [],
  });
  // 不回传 zod 的输入或错误详情，避免诊断中泄露原值。
  if (!checked.success) return empty('quarantine', ['invalid-inventory']);
  const input = checked.data;
  const { databases, journal } = input;
  if (journal.state === 'in-progress' || journal.state === 'failed') {
    return empty('conflict', ['recovery-required']);
  }
  for (const db of Object.values(databases)) {
    if (db.state === 'invalid') return empty('quarantine', ['database-invalid']);
    if (db.state === 'readable') {
      if (!db.consistentSnapshot) return empty('quarantine', ['snapshot-unverified']);
      if (db.schemaVersion !== 1) return empty('quarantine', ['unsupported-schema']);
    }
  }
  if (journal.state === 'completed') {
    if (
      journal.migrationId !== PI_UPGRADE_ID ||
      databases.piTarget.state !== 'readable' ||
      journal.targetInstanceId !== databases.piTarget.instanceId ||
      input.legacySettings.length
    ) {
      return empty('conflict', ['journal-mismatch']);
    }
    return empty('no-op', []);
  }
  const sources = (['legacyData', 'piLegacy'] as const).filter(
    (slot) => databases[slot].state !== 'absent',
  );
  if (sources.length > 1) return empty('conflict', ['multiple-sources']);
  if (sources.length && databases.piTarget.state !== 'absent')
    return empty('conflict', ['source-target-conflict']);
  if (
    new Set(input.legacySettings.map((entry) => entry.entryId)).size !==
      input.legacySettings.length ||
    new Set(input.currentSettings.map((entry) => entry.key)).size !== input.currentSettings.length
  ) {
    return empty('conflict', ['duplicate-entry']);
  }
  if (!sources.length && databases.piTarget.state === 'absent' && input.currentSettings.length) {
    return empty('quarantine', ['settings-without-database']);
  }
  const current = new Map(input.currentSettings.map((entry) => [entry.key, entry.rawJson]));
  for (const [key, value] of current) {
    if (
      (['settings:pi.model', 'settings:pi.providerId', 'settings:pi.baseUrl'] as string[]).includes(
        key,
      ) &&
      parseValue(key as SettingKey, value) === undefined
    )
      return empty('quarantine', ['invalid-setting']);
  }
  const reasons = new Set<Reason>();
  const entries: PiUpgradePlan['entries'][number][] = [];
  const candidates = new Map<SettingKey, { entryId: string; sourceKey: string; value: string }[]>();
  for (const entry of [...input.legacySettings].sort((a, b) =>
    a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0,
  )) {
    const quarantine = (reason: Reason) => {
      reasons.add(reason);
      entries.push({ entryId: entry.entryId, disposition: 'quarantine' });
    };
    if (
      entry.database &&
      (databases[entry.database].state !== 'readable' ||
        entry.database !== (sources[0] ?? 'piTarget'))
    ) {
      quarantine('invalid-inventory');
      continue;
    }
    if (['settings:ai.apiKey', 'settings:pi.apiKey'].includes(entry.key)) {
      quarantine('secret-requires-separate-upgrade');
      continue;
    }
    const targetKey = keys.get(entry.key);
    if (!targetKey) {
      quarantine('unknown-setting');
      continue;
    }
    if (entry.attribution.owner !== 'pi') {
      quarantine('unknown-owner');
      continue;
    }
    const value = parseValue(targetKey, entry.rawJson);
    if (value === undefined) {
      quarantine('invalid-setting');
      continue;
    }
    if (current.has(targetKey)) {
      // current 的白名单值已在循环前验证，不能用旧值覆盖现有有效配置。
      entries.push({ entryId: entry.entryId, disposition: 'preserve-existing' });
      continue;
    }
    const group = candidates.get(targetKey) ?? [];
    group.push({ entryId: entry.entryId, sourceKey: entry.key, value });
    candidates.set(targetKey, group);
  }
  const operations: PiUpgradePlan['settingsOperations'][number][] = [];
  const removals: NonNullable<PiUpgradePlan['settingsRemovals']>[number][] = [];
  for (const entry of input.legacySettings) {
    if (
      entry.database &&
      entry.key.startsWith('settings:ai.') &&
      keys.has(entry.key) &&
      entry.attribution.owner === 'pi'
    )
      removals.push({
        sourceKey: entry.key,
        rawDigest: createHash('sha256').update(entry.rawJson).digest('hex'),
      });
  }
  for (const [targetKey, group] of candidates) {
    const first = group[0]!;
    const conflict = group.some((entry) => entry.value !== first.value);
    if (conflict) reasons.add('conflicting-settings');
    group.forEach((entry, index) =>
      entries.push({
        entryId: entry.entryId,
        disposition: conflict ? 'quarantine' : index === 0 ? 'copy-candidate' : 'duplicate-source',
      }),
    );
    if (!conflict)
      operations.push({
        entryId: first.entryId,
        sourceKey: first.sourceKey,
        targetKey,
        targetMustBeAbsent: true,
        expectedValueDigest: createHash('sha256').update(JSON.stringify(first.value)).digest('hex'),
      });
  }
  const source = sources[0];
  const needsDatabase = !source && databases.piTarget.state === 'absent' && operations.length > 0;
  if (needsDatabase) reasons.add('settings-without-database');
  // 保守地整批阻断；隔离记录的复制和删除由后续执行器单独设计。
  if (reasons.size)
    return {
      ...empty(
        reasons.has('conflicting-settings') ? 'conflict' : 'quarantine',
        [...reasons].sort(),
      ),
      entries,
    };
  const db = source ? databases[source] : undefined;
  return {
    migrationId: PI_UPGRADE_ID,
    decision: source || operations.length || removals.length ? 'migrate' : 'no-op',
    reasons: [],
    entries,
    settingsOperations: operations,
    ...(removals.length
      ? { settingsRemovals: removals.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)) }
      : {}),
    ...(source || operations.length || removals.length ? { databasePreconditions: databases } : {}),
    ...(source && db?.state === 'readable'
      ? {
          databaseOperation: {
            kind: 'snapshot-and-switch' as const,
            source,
            target: 'piTarget' as const,
            expectedSourceFingerprint: db.fingerprint,
          },
        }
      : {}),
  };
}
