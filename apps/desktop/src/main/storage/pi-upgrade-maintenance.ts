/** 内部离线维护编排：先停写，worker退出后再处理OS凭据和结束租约；不自动启用新路径。 */
import { isAbsolute } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  piWorkerRequestSchema,
  piWorkerResultSchema,
  type PiWorkerRequest,
  type PiWorkerResult,
} from './pi-upgrade-worker-protocol';
import {
  executePiSecretUpgrade,
  reviewPiSecretUpgrade,
  type PiUpgradeCrypto,
} from './pi-upgrade-secret-execute';

/** entryFile由可信构建调用方固定为pi-upgrade-worker.js，禁止对外暴露任意脚本入口。 */
export function runPiUpgradeWorker(
  entryFile: string,
  rawRequest: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<PiWorkerResult> {
  const parsed = piWorkerRequestSchema.safeParse(rawRequest);
  const timeout = options.timeoutMs ?? 120000;
  if (
    !parsed.success ||
    !isAbsolute(entryFile) ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 120000
  )
    return Promise.resolve({ status: 'blocked', code: 'invalid-worker-request' });
  if (options.signal?.aborted)
    return Promise.resolve({ status: 'blocked', code: 'worker-cancelled' });
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(entryFile, { workerData: parsed.data, stdout: true, stderr: true });
    } catch {
      resolve({ status: 'blocked', code: 'worker-start-failed' });
      return;
    }
    // 不转发原生驱动/异常输出到应用日志，也不让缓冲区无限增长。
    worker.stdout.resume();
    worker.stderr.resume();
    let received: PiWorkerResult | undefined;
    let failure: string | undefined;
    const stop = (code: string) => {
      if (!failure) {
        failure = code;
        void worker.terminate().catch(() => {
          /* 仍等待exit，不能提前放开写服务。 */
        });
      }
    };
    const abort = () => stop('worker-cancelled');
    const timer = setTimeout(() => stop('worker-timeout'), timeout);
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    worker.on('message', (raw: unknown) => {
      const result = piWorkerResultSchema.safeParse(raw);
      if (received || !result.success) stop('invalid-worker-result');
      else received = result.data;
    });
    worker.on('error', () => {
      failure ??= 'worker-failed';
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      resolve(
        failure
          ? { status: 'blocked', code: failure }
          : code === 0 && received
            ? received
            : { status: 'blocked', code: 'worker-exit-unconfirmed' },
      );
    });
  });
}

export interface PiMaintenanceLifecycle {
  /** 可信宿主须真正停止并等待所有相关写服务；不能仅停一个UI按钮。 */
  pauseWrites(): Promise<{ finish(result: PiWorkerResult): Promise<void> }>;
}
/** 不删除来源，不切启动指针；blocked结果交由宿主维持维护态或恢复经核实的旧服务。 */
export async function runPiOfflineMaintenance(options: {
  workerFile: string;
  request: Extract<PiWorkerRequest, { action: 'execute' }>;
  lifecycle: PiMaintenanceLifecycle;
  credentials: { crypto: PiUpgradeCrypto; attestation: unknown; expectedReviewHash: string };
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PiWorkerResult> {
  const checked = piWorkerRequestSchema.safeParse(options.request);
  if (!checked.success || checked.data.action !== 'execute')
    return { status: 'blocked', code: 'invalid-worker-request' };
  let lease: Awaited<ReturnType<PiMaintenanceLifecycle['pauseWrites']>>;
  try {
    lease = await options.lifecycle.pauseWrites();
  } catch {
    return { status: 'blocked', code: 'pause-writes-failed' };
  }
  let result: PiWorkerResult = { status: 'blocked', code: 'maintenance-interrupted' };
  try {
    const review = await reviewPiSecretUpgrade(
      checked.data.roots,
      options.credentials.crypto,
      options.credentials.attestation,
    );
    if (
      !review.ok ||
      review.reviewHash !== options.credentials.expectedReviewHash ||
      review.decision === 'quarantine'
    )
      result = { status: 'blocked', code: 'credential-preflight-blocked' };
    else {
      result = await runPiUpgradeWorker(options.workerFile, checked.data, options);
      if (result.status === 'completed' || result.status === 'no-op') {
        if (options.signal?.aborted) result = { status: 'blocked', code: 'maintenance-cancelled' };
        else {
          const secrets = await executePiSecretUpgrade(
            checked.data.roots,
            options.credentials.crypto,
            {
              maintenance: 'offline',
              attestation: options.credentials.attestation,
              expectedReviewHash: review.reviewHash,
            },
          );
          result =
            secrets.status === 'blocked'
              ? secrets
              : { status: 'completed', code: 'offline-database-and-credentials-ready' };
        }
      }
    }
  } catch {
    result = { status: 'blocked', code: 'maintenance-interrupted' };
  }
  try {
    await lease.finish(result);
  } catch {
    return { status: 'blocked', code: 'maintenance-finish-failed' };
  }
  return result;
}
