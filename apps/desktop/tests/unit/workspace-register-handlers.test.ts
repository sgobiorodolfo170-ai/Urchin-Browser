/**
 * Workspace IPC handler 注册单元测试。
 *
 * 验证：
 * 1. workspace.list / create / update 委托 registry 并广播变更
 * 2. workspace.remove：有打开标签时拒绝；无标签放行并广播
 * 3. workspace.clearData：有打开标签时拒绝；无标签调用 sessions.clearData
 * 4. workspace.reorder：委托 registry.reorder 并广播变更（2026-11-15 拖拽重排）
 */
import { describe, it, expect, vi } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { registerWorkspaceHandlers } from '../../src/main/workspaces/register-handlers';
import type { WorkspaceRegistry } from '../../src/main/workspaces/workspace-registry';
import type { WorkspaceSessionManager } from '../../src/main/workspaces/workspace-session-manager';
import type { TabManager } from '../../src/main/tabs/tab-manager';
import { DEFAULT_WORKSPACE_ID } from '@urchin/ipc-contract';
import type { Workspace, WorkspaceColor } from '@urchin/ipc-contract';

/** 轻量 mock ipcMain：只记录 handler 并暴露 invoke。 */
function createMockIpcMain() {
  const handlers = new Map<string, (req: unknown) => unknown>();
  const ipcMain = {
    handle: (channel: string, fn: (event: IpcMainInvokeEvent, req: unknown) => unknown) => {
      handlers.set(channel, (req) => fn({ sender: null } as never, req));
    },
    invoke: (channel: string, req: unknown) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`no handler for ${channel}`);
      return fn(req);
    },
  } as unknown as IpcMain;
  return { ipcMain, handlers };
}

/** 快速构造工作区对象（避免 vi.fn 返回字面量导致 color 宽化为 string）。 */
function wsOf(id: string, name: string, color: WorkspaceColor, isDefault = false): Workspace {
  return { id, name, color, isDefault, createdAt: 1 };
}

function createDeps() {
  const sample: Workspace = {
    id: 'w1',
    name: 'x',
    color: 'blue',
    isDefault: false,
    createdAt: 1,
  };
  const registry = {
    list: vi.fn(() => []),
    get: vi.fn(() => undefined),
    create: vi.fn((input: { name: string; color: WorkspaceColor; icon?: string }) => ({
      id: 'new-id',
      ...input,
      isDefault: false,
      createdAt: 1,
    })),
    update: vi.fn(() => ({ ...sample })),
    remove: vi.fn(),
    reorder: vi.fn(),
  } as unknown as WorkspaceRegistry;

  const sessions = {
    clearData: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorkspaceSessionManager;

  const tabManager = {
    query: vi.fn(() => []),
    // 维护豁免判定（2026-12-05 restoreSavedTabs 依赖）：缺省非豁免（saved 均为 https 标签）
    isMaintenanceExempt: vi.fn(() => false),
  } as unknown as TabManager;

  const metrics = {
    sample: vi.fn(() => Promise.resolve({ sampledAt: 1, metrics: {} })),
  };

  const selectIcon = vi.fn(() => Promise.resolve<string | null>(null));

  const broadcastChanged = vi.fn();

  return {
    registry,
    sessions,
    tabManager,
    metrics,
    selectIcon,
    broadcastChanged,
    deps: {
      registry,
      sessions,
      tabManager,
      metrics,
      selectIcon,
      broadcastChanged,
    } as Parameters<typeof registerWorkspaceHandlers>[1],
  };
}

describe('registerWorkspaceHandlers', () => {
  it('rolls back partial recovery and consumes the snapshot only after a successful retry', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, tabManager } = createDeps();
    const pendingTabs = new Map([
      [
        'w1',
        [
          { url: 'https://first.example/', title: '', active: false },
          { url: 'https://second.example/', title: '', active: false },
        ],
      ],
    ]);
    registry.has = vi.fn(() => true);
    tabManager.create = vi
      .fn()
      .mockReturnValueOnce({ id: 1 })
      .mockImplementationOnce(() => {
        throw new Error('view creation failed');
      })
      .mockReturnValueOnce({ id: 2 })
      .mockReturnValueOnce({ id: 3 });
    tabManager.remove = vi.fn();
    tabManager.setActive = vi.fn();
    registerWorkspaceHandlers(ipcMain, { ...deps, pendingTabs });
    const invoke = handlers.get('workspace.restoreTabs')!;
    const request = { windowId: 1, workspaceId: 'w1' };
    await expect(invoke(request)).resolves.toMatchObject({ code: 'INTERNAL' });
    expect(tabManager.remove).toHaveBeenCalledWith(1);
    expect(pendingTabs.get('w1')).toHaveLength(2);
    await expect(invoke(request)).resolves.toEqual({ restored: true, activeTabId: 2 });
    expect(tabManager.setActive).toHaveBeenCalledWith(2);
    expect(pendingTabs.has('w1')).toBe(false);
  });

  it('restores only the requesting window pending entries and keeps the others (multi-window)', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, tabManager } = createDeps();
    const pendingTabs = new Map([
      [
        'w1',
        [
          { url: 'https://win1.example/', title: '', active: false, windowId: 1 },
          { url: 'https://win2.example/', title: '', active: false, windowId: 2 },
          // 未标注归属（保存时并入主窗口的 pending）：任何窗口可消费
          { url: 'https://shared.example/', title: '', active: false },
        ],
      ],
    ]);
    registry.has = vi.fn(() => true);
    tabManager.create = vi.fn().mockReturnValue({ id: 1 });
    tabManager.setActive = vi.fn();
    registerWorkspaceHandlers(ipcMain, { ...deps, pendingTabs });

    // 窗口 1 请求：消费自己的 + 未标注归属的两条；窗口 2 的保留
    await expect(
      handlers.get('workspace.restoreTabs')?.({ windowId: 1, workspaceId: 'w1' }),
    ).resolves.toEqual({ restored: true, activeTabId: 1 });
    expect(tabManager.create).toHaveBeenCalledTimes(2);
    const remaining = pendingTabs.get('w1') ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.windowId).toBe(2);

    // 窗口 2 请求：消费最后一条，pending 清空
    tabManager.create = vi.fn().mockReturnValue({ id: 5 });
    await expect(
      handlers.get('workspace.restoreTabs')?.({ windowId: 2, workspaceId: 'w1' }),
    ).resolves.toEqual({ restored: true, activeTabId: 5 });
    expect(pendingTabs.has('w1')).toBe(false);
  });

  it('should list workspaces', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry } = createDeps();
    registry.list = vi.fn(() => [wsOf('default', '默认', 'blue', true)]);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.list')?.({})) as { workspaces: unknown[] };
    expect(res?.workspaces).toHaveLength(1);
  });

  it('should return workspace resource metrics from the sampler', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, metrics } = createDeps();
    const result = {
      sampledAt: 2,
      metrics: {
        default: { memoryBytes: 1024, downloadBytesPerSecond: 0, uploadBytesPerSecond: 0 },
      },
    };
    metrics.sample.mockResolvedValueOnce(result);
    registerWorkspaceHandlers(ipcMain, deps);

    await expect(handlers.get('workspace.metrics')?.({})).resolves.toEqual(result);
    expect(metrics.sample).toHaveBeenCalledTimes(1);
  });

  it('should count open tabs across windows for each workspace', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, tabManager } = createDeps();
    registry.list = vi.fn(() => [wsOf('default', '默认', 'blue', true)]);
    (tabManager.query as ReturnType<typeof vi.fn>).mockReturnValue([
      { id: 1, windowId: 1, workspaceId: 'default' },
      { id: 2, windowId: 2, workspaceId: 'default' },
      { id: 3, windowId: 2, workspaceId: 'w1' },
    ]);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.list')?.({})) as {
      openTabCounts: Record<string, number>;
    };
    expect(res.openTabCounts).toEqual({ default: 2, w1: 1 });
  });

  it('should reject removing the incognito workspace before clearing data', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, sessions, broadcastChanged } = createDeps();
    registerWorkspaceHandlers(ipcMain, deps);

    const result = await handlers.get('workspace.remove')?.({ id: 'incognito' });
    expect(result).toMatchObject({ code: 'STATE', message: '无痕工作区不可删除' });
    expect(sessions.clearData).not.toHaveBeenCalled();
    expect(registry.remove).not.toHaveBeenCalled();
    expect(broadcastChanged).not.toHaveBeenCalled();
  });

  it('should never restore pending incognito tabs', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, tabManager } = createDeps();
    registry.has = vi.fn(() => true);
    tabManager.create = vi.fn();
    const pendingTabs = new Map([
      ['incognito', [{ url: 'https://private.example/', title: '', active: false }]],
    ]);
    registerWorkspaceHandlers(ipcMain, { ...deps, pendingTabs });

    await expect(
      handlers.get('workspace.restoreTabs')?.({ windowId: 1, workspaceId: 'incognito' }),
    ).resolves.toEqual({ restored: false, activeTabId: null });
    expect(tabManager.create).not.toHaveBeenCalled();
    expect(pendingTabs.has('incognito')).toBe(false);
  });

  it('returns the selected workspace icon and passes it through on create', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, selectIcon } = createDeps();
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    selectIcon.mockResolvedValueOnce(icon);
    registerWorkspaceHandlers(ipcMain, deps);

    await expect(handlers.get('workspace.icon.select')?.({})).resolves.toEqual({ icon });
    expect(selectIcon).toHaveBeenCalledWith(null);
    await handlers.get('workspace.create')?.({ name: '图标', color: 'cyan', icon });
    expect(registry.create).toHaveBeenCalledWith({ name: '图标', color: 'cyan', icon });
  });

  it('should create workspace and broadcast change', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, broadcastChanged } = createDeps();
    registerWorkspaceHandlers(ipcMain, deps);

    await handlers.get('workspace.create')?.({ name: '工作', color: 'green' });
    expect(broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it('should update workspace metadata including its icon and broadcast change', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, broadcastChanged } = createDeps();
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    registerWorkspaceHandlers(ipcMain, deps);

    await handlers.get('workspace.update')?.({
      id: 'default',
      name: '默认工作区',
      color: 'amber',
      icon,
    });
    expect(registry.update).toHaveBeenCalledWith('default', {
      name: '默认工作区',
      color: 'amber',
      icon,
    });
    expect(broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it('should reject remove while tabs are open in that workspace', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, tabManager, broadcastChanged, registry } = createDeps();
    (tabManager.query as ReturnType<typeof vi.fn>).mockReturnValue([
      { id: 1, windowId: 1, workspaceId: 'w1' },
    ]);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.remove')?.({ id: 'w1' })) as {
      code: string;
      message: string;
    };
    expect(res.code).toBe('STATE');
    expect(res.message).toContain('请先关闭');
    expect(registry.remove).not.toHaveBeenCalled();
    expect(broadcastChanged).not.toHaveBeenCalled();
  });

  it('should remove workspace when no tabs open', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, tabManager, registry, broadcastChanged } = createDeps();
    (tabManager.query as ReturnType<typeof vi.fn>).mockReturnValue([]);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = await handlers.get('workspace.remove')?.({ id: 'w1' });
    expect(res).toEqual({ ok: true });
    expect(registry.remove).toHaveBeenCalledWith('w1');
    expect(broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it('should clear data when no tabs open', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, sessions, broadcastChanged, registry } = createDeps();
    registry.get = vi.fn(() => wsOf('w1', 'x', 'blue'));
    registerWorkspaceHandlers(ipcMain, deps);

    const res = await handlers.get('workspace.clearData')?.({ id: 'w1' });
    expect(res).toEqual({ ok: true });
    expect(sessions.clearData).toHaveBeenCalledWith('w1');
    expect(broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it('should reject clearData while tabs are open', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, tabManager, sessions, registry } = createDeps();
    registry.get = vi.fn(() => wsOf('w1', 'x', 'blue'));
    (tabManager.query as ReturnType<typeof vi.fn>).mockReturnValue([{ id: 1, workspaceId: 'w1' }]);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.clearData')?.({ id: 'w1' })) as {
      code: string;
      message: string;
    };
    expect(res.code).toBe('STATE');
    expect(res.message).toContain('请先关闭');
    expect(sessions.clearData).not.toHaveBeenCalled();
  });

  it('should reject clearData for unknown workspace', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry } = createDeps();
    registry.get = vi.fn(() => undefined);
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.clearData')?.({ id: 'ghost' })) as { code: string };
    expect(res.code).toBe('NOT_FOUND');
  });

  it('should resolve default workspace id as existing (never rejects on clear)', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry } = createDeps();
    registry.get = vi.fn(() => wsOf(DEFAULT_WORKSPACE_ID, '默认', 'blue', true));
    registerWorkspaceHandlers(ipcMain, deps);

    await expect(
      handlers.get('workspace.clearData')?.({ id: DEFAULT_WORKSPACE_ID }),
    ).resolves.toEqual({
      ok: true,
    });
  });

  it('should re-check open tabs after clearData and reject before removing (race guard)', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, broadcastChanged, tabManager } = createDeps();
    // 第一次守卫（clearData 前）无标签放行；第二次（clearData 后）发现新标签——
    // 模拟清存储耗时期间其它窗口又在被删工作区新建标签的竞态。
    let call = 0;
    (tabManager.query as ReturnType<typeof vi.fn>).mockImplementation(() =>
      call++ === 0 ? [] : [{ id: 1, windowId: 1, workspaceId: 'w1' }],
    );
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.remove')?.({ id: 'w1' })) as { code: string };
    expect(res.code).toBe('STATE');
    expect(registry.remove).not.toHaveBeenCalled();
    expect(broadcastChanged).not.toHaveBeenCalled();
  });

  it('should reorder workspaces and broadcast change', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, broadcastChanged } = createDeps();
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.reorder')?.({
      orderedIds: ['w2', 'w1'],
    })) as { ok: boolean };
    expect(res).toEqual({ ok: true });
    expect(registry.reorder).toHaveBeenCalledWith(['w2', 'w1']);
    expect(broadcastChanged).toHaveBeenCalledTimes(1);
  });

  it('should propagate reorder rejection without broadcast', async () => {
    const { ipcMain, handlers } = createMockIpcMain();
    const { deps, registry, broadcastChanged } = createDeps();
    registry.reorder = vi.fn(() => {
      throw new Error('工作区不存在：ghost');
    });
    registerWorkspaceHandlers(ipcMain, deps);

    const res = (await handlers.get('workspace.reorder')?.({
      orderedIds: ['ghost'],
    })) as { code: string };
    // registry 抛普通 Error → registerHandler 装箱为 INTERNAL（非 IpcError）
    expect(res.code).toBe('INTERNAL');
    expect(broadcastChanged).not.toHaveBeenCalled();
  });
});
