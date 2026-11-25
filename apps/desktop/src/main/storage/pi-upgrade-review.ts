/** 维护复核在worker中构建绑定证据；不回传旧设置值。 */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { attestationSchema, buildPiOwnershipEvidence } from './pi-upgrade-provenance';
import {
  checkedUpgradePath,
  inspectPiDatabase,
  inspectPiUpgrade,
  upgradeInspectionHash,
  databaseUpgradeEntries,
  type UpgradeRoots,
  type UpgradeDatabaseFactory,
  type UpgradePaths,
  type OwnershipEvidence,
} from './pi-upgrade-inspect';
import { planPiUpgrade } from './pi-upgrade-plan';

/** 旧data目录的提供商命名空间与非全局秘密尚无逐对象适配，不允许仅切DB。 */
export function legacyPiAncillariesReady(paths: UpgradePaths): boolean {
  for (const [parent, allowed] of [
    [join(paths.userData, 'data', 'providers'), new Set<string>()],
    [join(paths.userData, 'data', 'secrets'), new Set(['settings'])],
    [
      join(paths.userData, 'data', 'secrets', 'settings'),
      new Set(['ai_apiKey.enc', 'pi_apiKey.enc']),
    ],
  ] as const) {
    checkedUpgradePath(paths.userData, parent);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory()) return false;
    const entries = readdirSync(parent);
    if (entries.length > 1000 || entries.some((entry) => !allowed.has(entry))) return false;
    for (const entry of entries) checkedUpgradePath(paths.userData, join(parent, entry));
  }
  return true;
}
export function preparePiUpgradeReview(
  roots: UpgradeRoots,
  factory: UpgradeDatabaseFactory,
  raw: unknown[],
) {
  const inspected = inspectPiUpgrade(roots, factory);
  if (!inspected.ok) return { ok: false as const, code: 'maintenance-inspection-failed' };
  const parsed = attestationSchema.array().max(2).safeParse(raw);
  if (
    !parsed.success ||
    new Set(parsed.data.map((item) => item.location)).size !== parsed.data.length
  )
    return { ok: false as const, code: 'maintenance-provenance-invalid' };
  const source =
    inspected.session?.source ??
    (inspected.snapshots.piTarget.state.state === 'readable'
      ? 'piTarget'
      : inspected.snapshots.piLegacy.state.state === 'readable'
        ? 'piLegacy'
        : inspected.snapshots.legacyData.state.state === 'readable'
          ? 'legacyData'
          : undefined);
  if (source === 'legacyData' && !legacyPiAncillariesReady(inspected.paths))
    return { ok: false as const, code: 'legacy-provider-artifacts-require-adapter' };
  let proofInspection = inspected;
  if (source && inspected.session) {
    const snapshot =
      source === 'piTarget' && inspected.session.phase !== 'prepared'
        ? inspectPiDatabase(inspected.paths.stage, inspected.paths.userData, factory)
        : inspected.snapshots[source];
    if (
      snapshot.state.state !== 'readable' ||
      snapshot.state.fingerprint !== inspected.session.sourceFingerprint
    )
      return { ok: false as const, code: 'maintenance-original-source-changed' };
    proofInspection = {
      ...inspected,
      snapshots: {
        ...inspected.snapshots,
        [source]: snapshot,
        ...(source !== 'piTarget'
          ? { piTarget: { ...inspected.snapshots.piTarget, state: { state: 'absent' as const } } }
          : {}),
      },
    };
  }
  const evidence: OwnershipEvidence[] = [];
  for (const origin of parsed.data) {
    if (!['main-settings', 'pi-database-settings'].includes(origin.location))
      return { ok: false as const, code: 'maintenance-provenance-invalid' };
    const resolved = buildPiOwnershipEvidence(proofInspection, origin);
    if (!resolved.ok) return { ok: false as const, code: resolved.code };
    evidence.push(...resolved.evidence);
  }
  if (source && !parsed.data.some((origin) => origin.location === 'pi-database-settings'))
    return { ok: false as const, code: 'database-provenance-required' };
  const inventory = inspectPiUpgrade(roots, factory, evidence);
  if (!inventory.ok || upgradeInspectionHash(inventory) !== upgradeInspectionHash(inspected))
    return { ok: false as const, code: 'maintenance-review-changed' };
  const planned = { ...inventory.inventory };
  if (inspected.session && inspected.session.phase !== 'completed') {
    if (['restoring', 'rolled-back'].includes(inspected.session.phase))
      return { ok: false as const, code: 'rollback-review-required' };
    const original = proofInspection.snapshots[source!];
    planned.journal = { state: 'absent' };
    planned.databases = {
      ...planned.databases,
      piTarget: source === 'piTarget' ? original.state : { state: 'absent' },
    };
    planned.currentSettings = original.settings.filter((row) => row.key.startsWith('settings:pi.'));
    planned.legacySettings = planned.legacySettings
      .filter((row) => !row.database)
      .concat(databaseUpgradeEntries(original, source!, evidence));
  }
  const plan = planPiUpgrade(planned);
  return {
    ok: true as const,
    inspectionHash: upgradeInspectionHash(inventory),
    ownershipEvidence: evidence,
    decision: plan.decision,
    reasons: [...plan.reasons],
    activationRequired: plan.decision === 'migrate' || inspected.session?.phase === 'completed',
  };
}
