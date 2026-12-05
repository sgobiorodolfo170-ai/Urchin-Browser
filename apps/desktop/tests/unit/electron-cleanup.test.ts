import { finishProcessExit } from '../../src/main/lifecycle/exit-process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeManagedApplication } from '../e2e/helpers/close-electron';
import { installLaunchHealth } from '../../src/main/bootstrap/launch-health';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

afterEach(() => vi.useRealTimers());
describe('外部应用回收', () => {
  it('forces only the recorded PID when close never returns', async () => {
    vi.useFakeTimers();
    const terminate = vi.fn().mockResolvedValue(undefined);
    // 三级关闭会先确认 PID 是否真的还在：用当前测试进程模拟「close 卡住但进程存活」
    const pid = process.pid;
    const app = {
      close: () => new Promise<void>(() => undefined),
      process: () => ({ pid, exitCode: null, signalCode: null }),
    };
    // 无 requestQuit → 跳过 quit；close 预算 50ms 超时 → PID 50ms 内未退出 → 外部强杀
    const cleanup = closeManagedApplication(app, terminate, 50, 50);
    // 强杀后还会等 PID 真正消失（5000ms 预算），一并推进
    await vi.advanceTimersByTimeAsync(6000);
    await cleanup;
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledWith(pid);
  });

  it('prefers a real quit before falling back to Playwright close', async () => {
    const close = vi.fn();
    const terminate = vi.fn();
    let exited = false;
    const requestQuit = vi.fn(() => {
      exited = true;
      return Promise.resolve();
    });
    await closeManagedApplication(
      {
        close,
        requestQuit,
        process: () => ({ pid: 456, exitCode: exited ? 0 : null, signalCode: null }),
      },
      terminate,
      50,
      50,
    );
    expect(requestQuit).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
  });
  it('does not kill an already exited process or a reused PID', async () => {
    const close = vi.fn();
    const terminate = vi.fn();
    await closeManagedApplication(
      { close, process: () => ({ pid: 123, exitCode: 0, signalCode: null }) },
      terminate,
    );
    expect(close).not.toHaveBeenCalled();
    expect(terminate).not.toHaveBeenCalled();
  });
  it('does not force kill after a normal close', async () => {
    const terminate = vi.fn();
    await closeManagedApplication(
      {
        close: () => Promise.resolve(),
        process: () => ({ pid: 123, exitCode: null, signalCode: null }),
      },
      terminate,
    );
    expect(terminate).not.toHaveBeenCalled();
  });
  it('reclaims a failed close', async () => {
    vi.useFakeTimers();
    const terminate = vi.fn().mockResolvedValue(undefined);
    const pid = process.pid;
    const cleanup = closeManagedApplication(
      {
        close: () => Promise.reject(new Error('native hang')),
        process: () => ({ pid, exitCode: null, signalCode: null }),
      },
      terminate,
      50,
      50,
    );
    await vi.advanceTimersByTimeAsync(6000);
    await cleanup;
    expect(terminate).toHaveBeenCalledWith(pid);
  });
});
describe('启动就绪心跳', () => {
  it('writes a PID receipt only when installed and updates it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'urchin-health-test-'));
    const file = join(dir, 'ready.json');
    const dispose = installLaunchHealth(file);
    try {
      await vi.waitFor(async () => {
        const record = JSON.parse(await readFile(file, 'utf8')) as {
          pid: number;
          updatedAt: number;
        };
        expect(record.pid).toBe(process.pid);
        expect(record.updatedAt).toBeGreaterThan(0);
      });
    } finally {
      dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('隔离退出兼容模式', () => {
  it('bypasses DLL detach only for an explicitly isolated Windows process', () => {
    const terminate = vi.fn();
    const normalExit = vi.fn();
    const env = {
      URCHIN_NATIVE_EXIT_GUARD: '1',
      URCHIN_TEST_USER_DATA: 'test-user',
      URCHIN_TEST_DATA_DIR: 'test-data',
    };
    finishProcessExit(0, normalExit, { platform: 'win32', env, terminate });
    expect(terminate).toHaveBeenCalledOnce();
    expect(normalExit).not.toHaveBeenCalled();
  });
  it('keeps the installed and non-Windows exit paths unchanged', () => {
    const terminate = vi.fn();
    const normalExit = vi.fn();
    finishProcessExit(0, normalExit, {
      platform: 'win32',
      env: { URCHIN_NATIVE_EXIT_GUARD: '1' },
      terminate,
    });
    finishProcessExit(0, normalExit, { platform: 'linux', env: {}, terminate });
    expect(normalExit).toHaveBeenCalledTimes(2);
    expect(terminate).not.toHaveBeenCalled();
  });
});
