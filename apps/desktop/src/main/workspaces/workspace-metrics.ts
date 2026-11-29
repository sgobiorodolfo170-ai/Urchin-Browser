import type { WorkspaceMetricsRes, WorkspaceResourceMetrics } from '@urchin/ipc-contract';

type CdpParams = Record<string, unknown>;
type MetricsWebContents = WorkspaceMetricsTarget['webContents'];
type DebuggerMessageListener = (event: unknown, method: string, params: CdpParams) => void;
type DebuggerDetachListener = (event: unknown) => void;

export interface WorkspaceDebuggerLike {
  isAttached(): boolean;
  attach(): void;
  detach(): void;
  sendCommand(method: string, params?: CdpParams): Promise<unknown>;
  on(event: 'message', listener: DebuggerMessageListener): void;
  on(event: 'detach', listener: DebuggerDetachListener): void;
  removeListener(event: 'message', listener: DebuggerMessageListener): void;
  removeListener(event: 'detach', listener: DebuggerDetachListener): void;
}

export interface WorkspaceMetricsTarget {
  readonly workspaceId: string;
  readonly webContents: {
    readonly isDestroyed?: () => boolean;
    readonly getOSProcessId?: () => number;
    readonly debugger?: WorkspaceDebuggerLike;
  };
}

export interface WorkspaceMetricsSampler {
  sample(): Promise<WorkspaceMetricsRes>;
}

interface ProcessMetricLike {
  readonly pid: number;
  readonly memory: { readonly workingSetSize: number };
}

interface WorkspaceMetricsOptions {
  readonly getWorkspaceIds: () => readonly string[];
  readonly getTargets: () => readonly WorkspaceMetricsTarget[];
  readonly getAppMetrics: () => readonly ProcessMetricLike[];
  readonly now?: () => number;
  readonly idleTimeoutMs?: number;
}

interface TargetState {
  readonly webContents: MetricsWebContents;
  readonly debugger: WorkspaceDebuggerLike;
  readonly onMessage: DebuggerMessageListener;
  readonly onDetach: DebuggerDetachListener;
  downloadedBytes: number;
  uploadedBytes: number;
  baselineDownloadedBytes: number;
  baselineUploadedBytes: number;
  sampledAt: number | null;
  active: boolean;
  attachedByUs: boolean;
}

const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
const CDP_COMMAND_TIMEOUT_MS = 2_000;
const MAX_POST_DATA_SIZE = 64 * 1024;

function hasRendererProcess(target: WorkspaceMetricsTarget): boolean {
  // React 内部页的占位 WebContents 没有渲染进程，Network.enable 会一直等不到响应。
  if (target.webContents.isDestroyed?.()) return false;
  try {
    const pid = target.webContents.getOSProcessId?.();
    return pid != null && Number.isInteger(pid) && pid > 0;
  } catch {
    return false;
  }
}

async function enableNetwork(debuggerApi: WorkspaceDebuggerLike): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      debuggerApi.sendCommand('Network.enable', {
        maxTotalBufferSize: 1024,
        maxResourceBufferSize: 1024,
        maxPostDataSize: MAX_POST_DATA_SIZE,
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Network.enable timed out')),
          CDP_COMMAND_TIMEOUT_MS,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function byteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function requestBodyBytes(request: CdpParams): number {
  const entries = request.postDataEntries;
  if (Array.isArray(entries)) {
    let total = 0;
    let found = false;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const encoded = (entry as CdpParams).bytes;
      if (typeof encoded !== 'string') continue;
      found = true;
      total += Buffer.from(encoded, 'base64').byteLength;
    }
    if (found) return total;
  }
  return typeof request.postData === 'string' ? Buffer.byteLength(request.postData, 'utf8') : 0;
}

export function createWorkspaceMetricsSampler({
  getWorkspaceIds,
  getTargets,
  getAppMetrics,
  now = Date.now,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
}: WorkspaceMetricsOptions): WorkspaceMetricsSampler {
  const states = new Map<MetricsWebContents, TargetState>();
  let inFlight: Promise<WorkspaceMetricsRes> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const releaseState = (state: TargetState): void => {
    if (!state.active) return;
    state.active = false;
    state.attachedByUs = false;
    states.delete(state.webContents);
    state.debugger.removeListener('message', state.onMessage);
    state.debugger.removeListener('detach', state.onDetach);
  };

  const detachTarget = (state: TargetState): void => {
    if (!state.active) return;
    const shouldDetach = state.attachedByUs;
    releaseState(state);
    try {
      if (shouldDetach && state.debugger.isAttached()) state.debugger.detach();
    } catch {
      // WebContents 可能在轮询间隙已销毁。
    }
  };

  const detachAll = (): void => {
    for (const state of [...states.values()]) detachTarget(state);
  };

  const scheduleIdleDetach = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (states.size === 0) return;
    idleTimer = setTimeout(detachAll, idleTimeoutMs);
    idleTimer.unref?.();
  };

  const attachTarget = async (target: WorkspaceMetricsTarget): Promise<void> => {
    const debuggerApi = target.webContents.debugger;
    if (!debuggerApi || target.webContents.isDestroyed?.() || debuggerApi.isAttached()) return;

    const state: TargetState = {
      webContents: target.webContents,
      debugger: debuggerApi,
      onMessage: (_event, method, params) => {
        if (!state.active) return;
        if (method === 'Network.dataReceived') {
          state.downloadedBytes += byteCount(params.encodedDataLength);
        } else if (method === 'Network.requestWillBeSent') {
          const request = params.request;
          if (request && typeof request === 'object') {
            state.uploadedBytes += requestBodyBytes(request as CdpParams);
          }
        }
      },
      onDetach: () => releaseState(state),
      downloadedBytes: 0,
      uploadedBytes: 0,
      baselineDownloadedBytes: 0,
      baselineUploadedBytes: 0,
      sampledAt: null,
      active: true,
      attachedByUs: false,
    };
    states.set(state.webContents, state);
    debuggerApi.on('message', state.onMessage);
    debuggerApi.on('detach', state.onDetach);

    try {
      debuggerApi.attach();
      if (!state.active) return;
      state.attachedByUs = true;
      await enableNetwork(debuggerApi);
      if (!state.active) return;
      state.baselineDownloadedBytes = state.downloadedBytes;
      state.baselineUploadedBytes = state.uploadedBytes;
    } catch {
      detachTarget(state);
    }
  };

  const syncTargets = async (
    workspaceIds: ReadonlySet<string>,
  ): Promise<Map<string, WorkspaceMetricsTarget[]>> => {
    const targetsByWorkspace = new Map<string, WorkspaceMetricsTarget[]>();
    const uniqueTargets = new Map<MetricsWebContents, WorkspaceMetricsTarget>();
    for (const workspaceId of workspaceIds) targetsByWorkspace.set(workspaceId, []);

    for (const target of getTargets()) {
      if (!workspaceIds.has(target.workspaceId) || !hasRendererProcess(target)) continue;
      if (uniqueTargets.has(target.webContents)) continue;
      uniqueTargets.set(target.webContents, target);
      targetsByWorkspace.get(target.workspaceId)?.push(target);
    }

    const liveContents = new Set(uniqueTargets.keys());
    for (const state of [...states.values()]) {
      if (!liveContents.has(state.webContents)) detachTarget(state);
    }

    await Promise.all([...uniqueTargets.values()].map((target) => attachTarget(target)));
    return targetsByWorkspace;
  };

  const readMemory = (
    targetsByWorkspace: ReadonlyMap<string, readonly WorkspaceMetricsTarget[]>,
  ): Map<string, number | null> => {
    const totals = new Map<string, number>();
    const incomplete = new Set<string>();
    const workspacesByPid = new Map<number, Set<string>>();

    for (const [workspaceId, targets] of targetsByWorkspace) {
      totals.set(workspaceId, 0);
      for (const target of targets) {
        let pid: number | undefined;
        try {
          pid = target.webContents.getOSProcessId?.();
        } catch {
          incomplete.add(workspaceId);
          continue;
        }
        if (pid == null || !Number.isInteger(pid) || pid <= 0) {
          incomplete.add(workspaceId);
          continue;
        }
        const workspaceIds = workspacesByPid.get(pid) ?? new Set<string>();
        workspaceIds.add(workspaceId);
        workspacesByPid.set(pid, workspaceIds);
      }
    }

    let processMetrics: readonly ProcessMetricLike[] = [];
    try {
      processMetrics = getAppMetrics();
    } catch {
      for (const [workspaceId, targets] of targetsByWorkspace) {
        if (targets.length > 0) incomplete.add(workspaceId);
      }
    }
    const metricsByPid = new Map(processMetrics.map((metric) => [metric.pid, metric]));

    for (const [pid, workspaceIds] of workspacesByPid) {
      const workingSetSize = metricsByPid.get(pid)?.memory.workingSetSize;
      if (workingSetSize == null || !Number.isFinite(workingSetSize) || workingSetSize < 0) {
        for (const workspaceId of workspaceIds) incomplete.add(workspaceId);
        continue;
      }
      // Chromium 可能跨工作区复用渲染进程；均摊可避免同一块内存被重复累加。
      const sharedBytes = (workingSetSize * 1024) / workspaceIds.size;
      for (const workspaceId of workspaceIds) {
        totals.set(workspaceId, (totals.get(workspaceId) ?? 0) + sharedBytes);
      }
    }

    return new Map(
      [...targetsByWorkspace.keys()].map((workspaceId) => [
        workspaceId,
        incomplete.has(workspaceId) ? null : Math.round(totals.get(workspaceId) ?? 0),
      ]),
    );
  };

  const readNetwork = (
    targetsByWorkspace: ReadonlyMap<string, readonly WorkspaceMetricsTarget[]>,
    sampledAt: number,
  ): Map<string, { download: number | null; upload: number | null }> => {
    const rates = new Map<string, { download: number | null; upload: number | null }>();
    for (const [workspaceId, targets] of targetsByWorkspace) {
      if (targets.length === 0) {
        rates.set(workspaceId, { download: 0, upload: 0 });
        continue;
      }

      let download = 0;
      let upload = 0;
      let ready = true;
      for (const target of targets) {
        const state = states.get(target.webContents);
        if (!state) {
          ready = false;
          continue;
        }
        if (state.sampledAt == null) {
          state.baselineDownloadedBytes = state.downloadedBytes;
          state.baselineUploadedBytes = state.uploadedBytes;
          state.sampledAt = sampledAt;
          ready = false;
          continue;
        }
        const elapsed = Math.max(1, sampledAt - state.sampledAt);
        download +=
          (Math.max(0, state.downloadedBytes - state.baselineDownloadedBytes) / elapsed) * 1000;
        upload += (Math.max(0, state.uploadedBytes - state.baselineUploadedBytes) / elapsed) * 1000;
        state.baselineDownloadedBytes = state.downloadedBytes;
        state.baselineUploadedBytes = state.uploadedBytes;
        state.sampledAt = sampledAt;
      }
      rates.set(workspaceId, ready ? { download, upload } : { download: null, upload: null });
    }
    return rates;
  };

  const sampleInternal = async (): Promise<WorkspaceMetricsRes> => {
    const workspaceIds = new Set(getWorkspaceIds());
    const targetsByWorkspace = await syncTargets(workspaceIds);
    const sampledAt = now();
    const memory = readMemory(targetsByWorkspace);
    const network = readNetwork(targetsByWorkspace, sampledAt);
    const metrics: Record<string, WorkspaceResourceMetrics> = {};
    for (const workspaceId of workspaceIds) {
      const rate = network.get(workspaceId);
      metrics[workspaceId] = {
        memoryBytes: memory.get(workspaceId) ?? null,
        downloadBytesPerSecond: rate?.download ?? null,
        uploadBytesPerSecond: rate?.upload ?? null,
      };
    }
    return { sampledAt, metrics };
  };

  return {
    sample(): Promise<WorkspaceMetricsRes> {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (inFlight) return inFlight;
      inFlight = sampleInternal().finally(() => {
        inFlight = null;
        scheduleIdleDetach();
      });
      return inFlight;
    },
  };
}
