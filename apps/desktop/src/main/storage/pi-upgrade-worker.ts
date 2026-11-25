/** 独立Node worker入口；Electron safeStorage始终留在可信主进程。 */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  piWorkerRequestSchema,
  piWorkerResultSchema,
  type PiWorkerResult,
} from './pi-upgrade-worker-protocol';
import { loadPiUpgradeDatabaseFactory } from './pi-upgrade-inspect';
import { executePiUpgrade } from './pi-upgrade-execute';
import { reviewPiUpgradeRecovery, recoverPiUpgrade } from './pi-upgrade-recovery';
import { reviewPiInPlaceRollback, restorePiInPlaceUpgrade } from './pi-upgrade-in-place';
import { inspectPiStartup, activatePiUpgrade } from './pi-upgrade-startup';
import { preparePiUpgradeReview, legacyPiAncillariesReady } from './pi-upgrade-review';
import { resolveUpgradePaths } from './pi-upgrade-inspect';
import { inspectPiUpgrade } from './pi-upgrade-inspect';
import { upgradeScope } from './pi-upgrade-files';

async function run(): Promise<PiWorkerResult> {
  const parsed = piWorkerRequestSchema.safeParse(workerData);
  if (!parsed.success) return { status: 'blocked', code: 'invalid-worker-request' };
  const request = parsed.data;
  const factory = await loadPiUpgradeDatabaseFactory();
  if (request.action === 'select-startup') {
    const result = inspectPiStartup(request.roots, factory);
    return result.status === 'ready'
      ? { status: 'reviewed', code: result.code, startupSlot: result.slot }
      : result;
  }
  if (request.action === 'activate') return activatePiUpgrade(request.roots, factory);
  if (request.action === 'maintenance-inventory') {
    const inspected = inspectPiUpgrade(request.roots, factory);
    if (
      !inspected.ok ||
      Object.values(inspected.snapshots).some((snapshot) => snapshot.state.state === 'invalid')
    )
      return { status: 'blocked', code: 'maintenance-inspection-failed' };
    const fingerprint = (slot: keyof typeof inspected.snapshots) => {
      const state = inspected.snapshots[slot].state;
      return state.state === 'readable' ? state.fingerprint : null;
    };
    return {
      status: 'reviewed',
      code: 'maintenance-inventory-reviewed',
      inventory: {
        scopeDigest: upgradeScope(inspected.paths),
        mainFingerprint: inspected.mainFingerprint,
        databases: {
          legacyData: fingerprint('legacyData'),
          piLegacy: fingerprint('piLegacy'),
          piTarget: fingerprint('piTarget'),
        },
      },
    };
  }
  if (request.action === 'prepare-maintenance') {
    const result = preparePiUpgradeReview(request.roots, factory, request.attestations);
    return result.ok
      ? {
          status: 'reviewed',
          code: 'maintenance-database-reviewed',
          maintenance: {
            inspectionHash: result.inspectionHash,
            ownershipEvidence: result.ownershipEvidence,
            decision: result.decision,
            activationRequired: result.activationRequired,
            reasons: result.reasons,
          },
        }
      : { status: 'blocked', code: result.code };
  }
  if (
    request.action === 'execute' &&
    request.expectedInspectionHash &&
    !legacyPiAncillariesReady(resolveUpgradePaths(request.roots))
  )
    return { status: 'blocked', code: 'legacy-provider-artifacts-require-adapter' };
  if (request.action === 'execute')
    return executePiUpgrade(request.roots, factory, {
      maintenance: 'offline',
      ownershipEvidence: request.ownershipEvidence,
      expectedInspectionHash: request.expectedInspectionHash,
    });
  if (request.action === 'rollback')
    return restorePiInPlaceUpgrade(request.roots, factory, {
      maintenance: 'offline',
      expectedReviewHash: request.expectedReviewHash,
    });
  if (request.action === 'recover') {
    const result = recoverPiUpgrade(request.roots, factory, {
      maintenance: 'offline',
      action: request.recoveryAction,
      expectedReviewHash: request.expectedReviewHash,
    });
    return {
      status: result.ok ? 'completed' : 'blocked',
      code: result.ok ? 'reviewed-recovery-completed' : result.code,
    };
  }
  if (request.action === 'review-rollback') {
    const result = reviewPiInPlaceRollback(request.roots, factory);
    return result.ok
      ? { status: 'reviewed', code: 'rollback-reviewed', reviewHash: result.reviewHash }
      : { status: 'blocked', code: result.code };
  }
  const result = reviewPiUpgradeRecovery(request.roots, factory);
  return result.ok
    ? {
        status: 'reviewed',
        code: 'recovery-reviewed',
        reviewHash: result.reviewHash,
        actions: result.actions,
      }
    : { status: 'blocked', code: result.code };
}
if (!isMainThread && parentPort) {
  const port = parentPort;
  void run()
    .then((result) => port.postMessage(piWorkerResultSchema.parse(result)))
    .catch(() => port.postMessage({ status: 'blocked', code: 'worker-operation-failed' }))
    .finally(() => port.close());
}
