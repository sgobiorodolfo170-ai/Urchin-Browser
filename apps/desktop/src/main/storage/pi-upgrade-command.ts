/** 显式维护命令只在单实例锁取得、写服务与窗口尚未构造时运行；无渲染层入口。 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { attestationSchema } from './pi-upgrade-provenance';
import {
  checkedUpgradePath,
  resolveUpgradePaths,
  upgradeHash,
  type UpgradeRoots,
} from './pi-upgrade-inspect';
import { runPiOfflineMaintenance, runPiUpgradeWorker } from './pi-upgrade-maintenance';
import { reviewPiSecretUpgrade, type PiUpgradeCrypto } from './pi-upgrade-secret-execute';

export function parsePiMaintenanceCommand(args: readonly string[]) {
  const selected = args.filter(
    (arg) => arg === '--pi-maintenance' || arg.startsWith('--pi-maintenance='),
  );
  if (!selected.length) return undefined;
  const modes = [
    'inventory',
    'review',
    'apply',
    'recovery-review',
    'recover',
    'rollback-review',
    'rollback',
  ] as const;
  const mode = selected[0]!.slice('--pi-maintenance='.length);
  const hashes = args.filter((arg) => arg.startsWith('--pi-maintenance-review='));
  const actions = args.filter((arg) => arg.startsWith('--pi-maintenance-action='));
  if (
    selected.length !== 1 ||
    hashes.length > 1 ||
    actions.length > 1 ||
    !modes.includes(mode as (typeof modes)[number])
  )
    return { mode: 'invalid' as const };
  return {
    mode: mode as (typeof modes)[number],
    expectedReviewHash: hashes[0]?.slice('--pi-maintenance-review='.length),
    recoveryAction: actions[0]?.slice('--pi-maintenance-action='.length),
  };
}
const inputSchema = z
  .object({
    version: z.literal(1),
    attestations: attestationSchema.array().max(2),
    secretAttestation: attestationSchema.nullable(),
  })
  .strict();
export async function runPiMaintenanceCommand(options: {
  roots: UpgradeRoots;
  workerFile: string;
  command: NonNullable<ReturnType<typeof parsePiMaintenanceCommand>>;
  crypto: PiUpgradeCrypto;
}) {
  const { command, roots, workerFile, crypto } = options;
  const blocked = (code: string) => ({ status: 'blocked' as const, code });
  try {
    if (command.mode === 'invalid') return blocked('invalid-maintenance-command');
    if (command.mode === 'recovery-review')
      return runPiUpgradeWorker(workerFile, { action: 'review-recovery', roots });
    if (command.mode === 'rollback-review')
      return runPiUpgradeWorker(workerFile, { action: 'review-rollback', roots });
    if (command.mode === 'recover')
      return runPiUpgradeWorker(workerFile, {
        action: 'recover',
        roots,
        expectedReviewHash: command.expectedReviewHash,
        recoveryAction: command.recoveryAction,
      });
    if (command.mode === 'rollback')
      return runPiUpgradeWorker(workerFile, {
        action: 'rollback',
        roots,
        expectedReviewHash: command.expectedReviewHash,
      });
    if (command.mode === 'inventory') {
      const database = await runPiUpgradeWorker(workerFile, {
        action: 'maintenance-inventory',
        roots,
      });
      if (database.status === 'blocked') return database;
      const secret = await reviewPiSecretUpgrade(roots, crypto, undefined);
      return secret.ok
        ? { ...database, credentialSources: secret.sources }
        : blocked('secret-review-unavailable');
    }
    const paths = resolveUpgradePaths(roots);
    const inputPath = checkedUpgradePath(
      paths.userData,
      join(paths.stateDir, 'reviewed-input.json'),
    );
    const stat = lstatSync(inputPath);
    if (!stat.isFile() || stat.size > 32768) return blocked('maintenance-input-invalid');
    const input = inputSchema.parse(JSON.parse(readFileSync(inputPath, 'utf8')));
    const database = await runPiUpgradeWorker(workerFile, {
      action: 'prepare-maintenance',
      roots,
      attestations: input.attestations,
    });
    if (database.status !== 'reviewed' || !database.maintenance) return database;
    const secret = await reviewPiSecretUpgrade(roots, crypto, input.secretAttestation);
    if (!secret.ok) return blocked('secret-review-unavailable');
    const reviewHash = upgradeHash(
      JSON.stringify([input, database.maintenance, secret.reviewHash]),
    );
    const ready =
      ['migrate', 'no-op'].includes(database.maintenance.decision) &&
      secret.decision !== 'quarantine';
    if (command.mode === 'review')
      return {
        status: 'reviewed' as const,
        code: ready ? 'maintenance-ready' : 'maintenance-blocked',
        reviewHash,
        decision: database.maintenance.decision,
        reasons: database.maintenance.reasons,
        credentialDecision: secret.decision,
      };
    if (!ready) return blocked('maintenance-plan-blocked');
    if (command.expectedReviewHash !== reviewHash) return blocked('maintenance-review-changed');
    const result = await runPiOfflineMaintenance({
      workerFile,
      request: {
        action: 'execute',
        roots,
        ownershipEvidence: database.maintenance.ownershipEvidence,
        expectedInspectionHash: database.maintenance.inspectionHash,
      },
      credentials: {
        crypto,
        attestation: input.secretAttestation,
        expectedReviewHash: secret.reviewHash,
      },
      lifecycle: { pauseWrites: () => Promise.resolve({ finish: () => Promise.resolve() }) },
    });
    if (result.status !== 'completed' && result.status !== 'no-op') return result;
    if (!database.maintenance.activationRequired)
      return { status: 'completed' as const, code: 'canonical-maintenance-ready' };
    return runPiUpgradeWorker(workerFile, { action: 'activate', roots });
  } catch {
    return blocked('maintenance-command-failed');
  }
}
