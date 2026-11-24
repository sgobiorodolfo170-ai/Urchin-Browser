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

async function run(): Promise<PiWorkerResult> {
  const parsed = piWorkerRequestSchema.safeParse(workerData);
  if (!parsed.success) return { status: 'blocked', code: 'invalid-worker-request' };
  const request = parsed.data;
  const factory = await loadPiUpgradeDatabaseFactory();
  if (request.action === 'execute')
    return executePiUpgrade(request.roots, factory, {
      maintenance: 'offline',
      ownershipEvidence: request.ownershipEvidence,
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
