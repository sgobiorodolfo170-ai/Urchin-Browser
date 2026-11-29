import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWorkspaceMetricsSampler,
  type WorkspaceDebuggerLike,
  type WorkspaceMetricsTarget,
} from '../../src/main/workspaces/workspace-metrics';

class FakeDebugger implements WorkspaceDebuggerLike {
  attached = false;
  attachCalls = 0;
  readonly sendCommand = vi.fn(() => Promise.resolve({}));
  private readonly messageListeners = new Set<DebuggerMessageListener>();
  private readonly detachListeners = new Set<DebuggerDetachListener>();

  isAttached(): boolean {
    return this.attached;
  }

  attach(): void {
    this.attachCalls += 1;
    this.attached = true;
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.emitDetach({});
  }

  on(event: 'message', listener: DebuggerMessageListener): void;
  on(event: 'detach', listener: DebuggerDetachListener): void;
  on(
    event: 'message' | 'detach',
    listener: DebuggerMessageListener | DebuggerDetachListener,
  ): void {
    if (event === 'message') this.messageListeners.add(listener);
    else this.detachListeners.add(listener as DebuggerDetachListener);
  }

  removeListener(event: 'message', listener: DebuggerMessageListener): void;
  removeListener(event: 'detach', listener: DebuggerDetachListener): void;
  removeListener(
    event: 'message' | 'detach',
    listener: DebuggerMessageListener | DebuggerDetachListener,
  ): void {
    if (event === 'message') this.messageListeners.delete(listener);
    else this.detachListeners.delete(listener as DebuggerDetachListener);
  }

  emit(method: string, params: Record<string, unknown>): void {
    for (const listener of this.messageListeners) listener({}, method, params);
  }

  private emitDetach(event: unknown): void {
    for (const listener of this.detachListeners) listener(event);
  }
}

type DebuggerMessageListener = (
  event: unknown,
  method: string,
  params: Record<string, unknown>,
) => void;
type DebuggerDetachListener = (event: unknown) => void;

function target(
  workspaceId: string,
  pid: number,
  debuggerApi?: FakeDebugger,
): WorkspaceMetricsTarget {
  return {
    workspaceId,
    webContents: {
      getOSProcessId: () => pid,
      debugger: debuggerApi,
      isDestroyed: () => false,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createWorkspaceMetricsSampler', () => {
  it('deduplicates renderer processes and reports empty workspaces as zero', async () => {
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default', 'work', 'empty'],
      getTargets: () => [target('default', 10), target('default', 10), target('work', 20)],
      getAppMetrics: () => [
        { pid: 10, memory: { workingSetSize: 1024 } },
        { pid: 20, memory: { workingSetSize: 2048 } },
      ],
      now: () => 1000,
    });

    const result = await sampler.sample();
    expect(result.metrics.default).toEqual({
      memoryBytes: 1024 * 1024,
      downloadBytesPerSecond: null,
      uploadBytesPerSecond: null,
    });
    expect(result.metrics.work?.memoryBytes).toBe(2 * 1024 * 1024);
    expect(result.metrics.empty).toEqual({
      memoryBytes: 0,
      downloadBytesPerSecond: 0,
      uploadBytesPerSecond: 0,
    });
  });

  it('splits a renderer process shared across workspaces instead of double counting', async () => {
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default', 'work'],
      getTargets: () => [target('default', 10), target('work', 10)],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
    });

    const result = await sampler.sample();
    expect(result.metrics.default?.memoryBytes).toBe(512 * 1024);
    expect(result.metrics.work?.memoryBytes).toBe(512 * 1024);
  });

  it('returns null memory when a live renderer has no process metric', async () => {
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default', 'empty'],
      getTargets: () => [target('default', 10)],
      getAppMetrics: () => [],
    });

    const result = await sampler.sample();
    expect(result.metrics.default?.memoryBytes).toBeNull();
    expect(result.metrics.empty?.memoryBytes).toBe(0);
  });

  it('skips placeholder web contents without a renderer process', async () => {
    const debuggerApi = new FakeDebugger();
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default', 'work'],
      getTargets: () => [target('default', 0, debuggerApi), target('work', 10)],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
    });

    const result = await sampler.sample();
    expect(result.metrics.default).toEqual({
      memoryBytes: 0,
      downloadBytesPerSecond: 0,
      uploadBytesPerSecond: 0,
    });
    expect(result.metrics.work?.memoryBytes).toBe(1024 * 1024);
    expect(debuggerApi.attachCalls).toBe(0);
  });

  it('bounds CDP setup so an unresponsive target cannot block memory samples', async () => {
    vi.useFakeTimers();
    const debuggerApi = new FakeDebugger();
    debuggerApi.sendCommand.mockImplementation(() => new Promise<never>(() => undefined));
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default'],
      getTargets: () => [target('default', 10, debuggerApi)],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
    });

    const pending = sampler.sample();
    await vi.advanceTimersByTimeAsync(2000);
    const result = await pending;
    expect(result.metrics.default).toEqual({
      memoryBytes: 1024 * 1024,
      downloadBytesPerSecond: null,
      uploadBytesPerSecond: null,
    });
    expect(debuggerApi.isAttached()).toBe(false);
  });

  it('calculates network rates from byte deltas after the first baseline', async () => {
    let time = 1000;
    const debuggerApi = new FakeDebugger();
    const metricsTarget = target('default', 10, debuggerApi);
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default'],
      getTargets: () => [metricsTarget],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
      now: () => time,
    });

    const first = await sampler.sample();
    expect(first.metrics.default?.downloadBytesPerSecond).toBeNull();
    expect(debuggerApi.sendCommand).toHaveBeenCalledWith(
      'Network.enable',
      expect.objectContaining({ maxPostDataSize: 64 * 1024 }),
    );

    debuggerApi.emit('Network.dataReceived', { encodedDataLength: 2048 });
    debuggerApi.emit('Network.requestWillBeSent', { request: { postData: 'hello' } });
    time = 3000;
    const second = await sampler.sample();
    expect(second.metrics.default?.downloadBytesPerSecond).toBe(1024);
    expect(second.metrics.default?.uploadBytesPerSecond).toBe(2.5);
  });

  it('rebuilds a baseline after an external debugger detach', async () => {
    let time = 1000;
    const debuggerApi = new FakeDebugger();
    const metricsTarget = target('default', 10, debuggerApi);
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default'],
      getTargets: () => [metricsTarget],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
      now: () => time,
    });

    await sampler.sample();
    debuggerApi.detach();
    time = 2000;
    const afterDetach = await sampler.sample();
    expect(debuggerApi.attachCalls).toBe(2);
    expect(afterDetach.metrics.default?.downloadBytesPerSecond).toBeNull();
  });

  it('does not take over an already attached debugger', async () => {
    const debuggerApi = new FakeDebugger();
    debuggerApi.attach();
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default'],
      getTargets: () => [target('default', 10, debuggerApi)],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
    });

    const result = await sampler.sample();
    expect(result.metrics.default?.memoryBytes).toBe(1024 * 1024);
    expect(result.metrics.default?.downloadBytesPerSecond).toBeNull();
    expect(debuggerApi.sendCommand).not.toHaveBeenCalled();
  });

  it('detaches after polling becomes idle', async () => {
    vi.useFakeTimers();
    const debuggerApi = new FakeDebugger();
    const sampler = createWorkspaceMetricsSampler({
      getWorkspaceIds: () => ['default'],
      getTargets: () => [target('default', 10, debuggerApi)],
      getAppMetrics: () => [{ pid: 10, memory: { workingSetSize: 1024 } }],
      idleTimeoutMs: 100,
    });

    await sampler.sample();
    expect(debuggerApi.isAttached()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(debuggerApi.isAttached()).toBe(false);
  });
});
