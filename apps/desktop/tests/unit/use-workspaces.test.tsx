/**
 * T1.1 useWorkspaces pending 切换状态机单测
 *
 * 覆盖回归：切换工作区后「跟随活动标签」effect 在激活 IPC 完成前回拉，
 * 导致快速滚轮在相邻两个工作区间抖动、空工作区新建标签错归属。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  useWorkspaces,
  type UseWorkspacesOptions,
} from '../../src/renderer/workspaces/use-workspaces';
import type { Workspace } from '../../src/renderer/workspaces/types';
import type { TabSnapshot } from '../../src/renderer/tabs/types';
import { captureWindowSnapshot } from '../../src/renderer/workspaces/window-snapshot';

vi.mock('../../src/renderer/workspaces/window-snapshot', () => ({
  captureWindowSnapshot: vi.fn(),
}));

vi.mock('../../src/renderer/lib/current-window', () => ({
  getCurrentWindowId: vi.fn(() => Promise.resolve(1)),
}));

const WORKSPACES: Workspace[] = [
  { id: 'default', name: '默认', color: 'blue', isDefault: true, createdAt: 1 },
  { id: 'w1', name: '一', color: 'green', isDefault: false, createdAt: 2 },
  { id: 'w2', name: '二', color: 'amber', isDefault: false, createdAt: 3 },
  { id: 'w3', name: '三', color: 'rose', isDefault: false, createdAt: 4 },
  { id: 'w4', name: '四', color: 'violet', isDefault: false, createdAt: 5 },
];

function makeTab(id: number, workspaceId: string): TabSnapshot {
  return {
    id,
    windowId: 1,
    url: `https://example.com/${id}`,
    title: `tab-${id}`,
    active: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    indexInWindow: id,
    workspaceId,
  };
}

function makeOptions(tabs: TabSnapshot[], activeTabId: number | null): UseWorkspacesOptions {
  return {
    tabs,
    activeTabId,
    getSnapshotAreas: () => ({ focused: null, other: null, split: false }),
    isInternalPage: false,
    lastActiveByWorkspaceRef: { current: {} },
    // 主进程 tab.setActive 的成功返回值：激活后的快照（落位校验以它为准）
    doSelectTab: vi.fn((tabId: number) => {
      const tab = tabs.find((candidate) => candidate.id === tabId);
      return Promise.resolve(tab ? { ...tab, active: true } : null);
    }),
    doCloseTab: vi.fn(() => Promise.resolve()),
    handleCloseTab: vi.fn(),
  };
}

let invokeMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  invokeMock = vi.fn((channel: string, request?: { workspaceId?: string }) => {
    if (channel === 'workspace.list')
      return Promise.resolve({ workspaces: WORKSPACES, openTabCounts: { default: 1, w1: 2 } });
    if (channel === 'workspace.restoreTabs')
      return Promise.resolve({ restored: false, activeTabId: null });
    // 新建标签的成功返回值：主进程确认的激活快照
    if (channel === 'tab.create')
      return Promise.resolve({
        tab: { ...makeTab(99, request?.workspaceId ?? 'default'), active: true },
      });
    return Promise.resolve({});
  });
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: { invoke: invokeMock, on: () => () => undefined },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function renderLoaded(options: UseWorkspacesOptions) {
  const rendered = renderHook(() => useWorkspaces(options));
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('workspace.list', {}));
  await act(async () => {
    await Promise.resolve();
  });
  return rendered;
}

describe('useWorkspaces pending switch', () => {
  it('discards a screenshot that returns after focus changed to another workspace', async () => {
    const right = { ...makeTab(2, 'w1'), paneId: 'right' as const };
    const left = makeTab(1, 'default');
    const area = document.createElement('div');
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 0, 400, 400));
    const hidden = document.createElement('div');
    vi.spyOn(hidden, 'getBoundingClientRect').mockReturnValue(new DOMRect(48, 0, 400, 400));
    const options = {
      ...makeOptions([left, right], right.id),
      getSnapshotAreas: () => ({ focused: area, other: hidden, split: true }),
    };
    const { result, rerender } = renderHook((props) => useWorkspaces(props), {
      initialProps: options,
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('workspace.list', {}));
    let complete!: (value: string) => void;
    vi.mocked(captureWindowSnapshot).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    let capture!: Promise<void>;
    await act(async () => {
      capture = result.current.captureWorkspaceSnapshot('w1');
      await Promise.resolve();
    });
    expect(captureWindowSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        activeTabId: right.id,
        contentRect: { x: 500, y: 0, width: 400, height: 400 },
        obscuredRect: { x: 48, y: 0, width: 400, height: 400 },
      }),
    );
    rerender({ ...options, activeTabId: left.id });
    await act(async () => {
      complete('outdated-image');
      await capture;
    });
    expect(
      result.current.workspaceOverviewItems.find((item) => item.workspace.id === 'w1')?.snapshot,
    ).toBeUndefined();
  });

  it('switches to a freshly created workspace before React commits the refreshed list', async () => {
    const created = {
      id: 'fresh',
      name: '新工作区',
      color: 'green',
      isDefault: false,
      createdAt: 6,
    };
    const { result } = await renderLoaded(makeOptions([makeTab(1, 'default')], 1));
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.create') return Promise.resolve({ workspace: created });
      if (channel === 'workspace.list')
        return Promise.resolve({ workspaces: [...WORKSPACES, created] });
      if (channel === 'workspace.restoreTabs')
        return Promise.resolve({ restored: false, activeTabId: null });
      return Promise.resolve({ tab: { ...makeTab(99, created.id), active: true } });
    });

    await act(() => result.current.handleCreateAndSwitchWorkspace(created.name, 'green'));

    expect(result.current.currentWorkspaceId).toBe(created.id);
    expect(invokeMock).toHaveBeenCalledWith('tab.create', {
      windowId: 1,
      url: 'urchin://newtab',
      active: true,
      workspaceId: created.id,
    });
  });

  it('should not bounce back while activation IPC is still pending', async () => {
    const tabs = [makeTab(1, 'default'), makeTab(2, 'w1'), makeTab(3, 'w2')];
    const { result } = await renderLoaded(makeOptions(tabs, 1));

    act(() => result.current.handleSwitchWorkspace('w1'));
    expect(result.current.currentWorkspaceId).toBe('w1');

    // 活动标签仍属 default（激活事件未回），此前实现会在此刻回拉
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.currentWorkspaceId).toBe('w1');

    act(() => result.current.handleSwitchWorkspace('w2'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.currentWorkspaceId).toBe('w2');
  });

  it('should cycle through multiple workspaces with throttled rapid wheel', async () => {
    const tabs = [makeTab(1, 'default'), makeTab(2, 'w1'), makeTab(3, 'w2')];
    const { result } = await renderLoaded(makeOptions(tabs, 1));
    vi.useFakeTimers();

    const visited: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      act(() => {
        result.current.handleCycleWorkspace(1);
      });
      // act 返回后 state 已 flush，读取到的是本次切换后的目标工作区
      visited.push(result.current.currentWorkspaceId);
      act(() => {
        vi.advanceTimersByTime(130);
      });
    }
    expect(visited).toEqual(['w1', 'w2', 'w3', 'w4']);
  });

  it('should revert to the active workspace when pending switch times out', async () => {
    const tabs = [makeTab(1, 'default'), makeTab(2, 'w1')];
    const { result } = await renderLoaded(makeOptions(tabs, 1));
    vi.useFakeTimers();

    act(() => result.current.handleSwitchWorkspace('w1'));
    expect(result.current.currentWorkspaceId).toBe('w1');

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(result.current.currentWorkspaceId).toBe('default');
  });

  it('should create the newtab in the target workspace and revert on failure', async () => {
    const tabs = [makeTab(1, 'default')];
    const { result } = await renderLoaded(makeOptions(tabs, 1));

    act(() => result.current.handleSwitchWorkspace('w1'));
    expect(result.current.currentWorkspaceId).toBe('w1');
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'tab.create',
        expect.objectContaining({ workspaceId: 'w1', url: 'urchin://newtab', active: true }),
      ),
    );
    // 创建期间活动标签仍属 default，不应回拉
    expect(result.current.currentWorkspaceId).toBe('w1');
  });

  it('should revert when the newtab creation rejects', async () => {
    const tabs = [makeTab(1, 'default')];
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.list') return Promise.resolve({ workspaces: WORKSPACES });
      if (channel === 'tab.create') return Promise.reject(new Error('ipc down'));
      return Promise.resolve({});
    });
    const { result } = await renderLoaded(makeOptions(tabs, 1));

    act(() => result.current.handleSwitchWorkspace('w1'));
    expect(result.current.currentWorkspaceId).toBe('w1');
    await waitFor(() => expect(result.current.currentWorkspaceId).toBe('default'));
  });

  it('exposes cross-window open tab counts from the authoritative list', async () => {
    const { result } = await renderLoaded(makeOptions([makeTab(1, 'default')], 1));
    expect(result.current.openTabCounts).toEqual({ default: 1, w1: 2 });
  });

  it('polls workspace metrics only while an overview tab exists', async () => {
    vi.useFakeTimers();
    const measured = {
      memoryBytes: 1024,
      downloadBytesPerSecond: 2048,
      uploadBytesPerSecond: 0,
    };
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.list')
        return Promise.resolve({ workspaces: WORKSPACES, openTabCounts: {} });
      if (channel === 'workspace.metrics')
        return Promise.resolve({ sampledAt: 1, metrics: { default: measured } });
      return Promise.resolve({});
    });
    const overviewTab = { ...makeTab(1, 'default'), url: 'urchin://workspaces' };
    const options = makeOptions([overviewTab], overviewTab.id);
    const { result, rerender } = renderHook((props) => useWorkspaces(props), {
      initialProps: options,
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(invokeMock).toHaveBeenCalledWith('workspace.metrics', {});
    expect(
      result.current.workspaceOverviewItems.find((item) => item.workspace.id === 'default')
        ?.metrics,
    ).toEqual(measured);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(
      invokeMock.mock.calls.filter(([channel]) => channel === 'workspace.metrics'),
    ).toHaveLength(2);

    rerender({ ...options, tabs: [makeTab(1, 'default')] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(
      invokeMock.mock.calls.filter(([channel]) => channel === 'workspace.metrics'),
    ).toHaveLength(2);
  });

  it('shows a visible error and refreshes workspaces when the target was deleted', async () => {
    const showToast = vi.fn();
    const options = { ...makeOptions([makeTab(1, 'default')], 1), showToast };
    const { result } = await renderLoaded(options);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.list')
        return Promise.resolve({ workspaces: [WORKSPACES[0]!], openTabCounts: { default: 1 } });
      if (channel === 'tab.create') return Promise.reject(new Error('[NOT_FOUND] 工作区不存在'));
      return Promise.resolve({});
    });

    await act(async () => {
      await result.current.handleOpenInWorkspace('deleted', { url: 'https://example.com/' });
    });

    expect(showToast).toHaveBeenCalledWith('无法在工作区打开页面：工作区不存在');
    expect(result.current.workspaces.map((workspace) => workspace.id)).toEqual(['default']);
  });
});

/**
 * 总览页点卡打开工作区（2026-12-04 偶发失败回归）。
 *
 * 症状：当前在 C 工作区的总览页点 B 卡，B 没打开却跳到默认工作区，重试无效。
 * 根因组合：① 落位无声失败（冷冻标签被主进程静默拒绝激活 / 懒恢复没产出活动页）
 * 时渲染层不校验，② 随后无条件关闭总览页 → 主进程按「关闭激活标签」跨工作区
 * 挑接任者（常见为默认工作区）。用例锁死「未确认落位就不许关总览页」。
 */
describe('useWorkspaces overview switch', () => {
  /** 总览页标签（归属 default，作为当前激活标签）。 */
  function overviewTab(): TabSnapshot {
    return { ...makeTab(90, 'default'), url: 'urchin://workspaces', active: true };
  }

  function activeSnapshot(tab: TabSnapshot, workspaceId: string): TabSnapshot {
    return { ...tab, active: true, workspaceId };
  }

  it('closes the overview page only after the target tab is confirmed active', async () => {
    const overview = overviewTab();
    const target = makeTab(2, 'w1');
    const doSelectTab = vi.fn(() => Promise.resolve(activeSnapshot(target, 'w1')));
    const handleCloseTab = vi.fn();
    const options = {
      ...makeOptions([overview, target], overview.id),
      doSelectTab,
      handleCloseTab,
    };
    const { result } = await renderLoaded(options);

    await act(async () => {
      result.current.handleOverviewSwitch('w1');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(doSelectTab).toHaveBeenCalledWith(2, undefined);
    expect(handleCloseTab).toHaveBeenCalledWith(overview.id);
    expect(result.current.currentWorkspaceId).toBe('w1');
  });

  it('keeps the overview page and warns when activation is silently rejected', async () => {
    const overview = overviewTab();
    const target = makeTab(2, 'w1');
    // 主进程未真正激活（静默拒绝 / 标签刚被销毁）：快照 active 仍为 false
    const doSelectTab = vi.fn(() => Promise.resolve({ ...target, active: false }));
    const handleCloseTab = vi.fn();
    const showToast = vi.fn();
    const options = {
      ...makeOptions([overview, target], overview.id),
      doSelectTab,
      handleCloseTab,
      showToast,
    };
    const { result } = await renderLoaded(options);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await act(async () => {
      result.current.handleOverviewSwitch('w1');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(handleCloseTab).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('打开工作区失败，请重试');
    // 回退到真实活动标签所属工作区（总览页仍属 default）
    expect(result.current.currentWorkspaceId).toBe('default');
  });

  it('skips frozen tabs and creates a new home tab instead', async () => {
    const overview = overviewTab();
    const frozen = { ...makeTab(2, 'w1'), frozen: true };
    const handleCloseTab = vi.fn();
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.list')
        return Promise.resolve({ workspaces: WORKSPACES, openTabCounts: {} });
      if (channel === 'workspace.restoreTabs')
        return Promise.resolve({ restored: false, activeTabId: null });
      if (channel === 'tab.create')
        return Promise.resolve({ tab: { ...makeTab(99, 'w1'), active: true } });
      return Promise.resolve({});
    });
    const doSelectTab = vi.fn();
    const options = {
      ...makeOptions([overview, frozen], overview.id),
      doSelectTab,
      handleCloseTab,
    };
    const { result } = await renderLoaded(options);

    await act(async () => {
      result.current.handleOverviewSwitch('w1');
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    // 冷冻标签不进候选，直接走新建主页
    expect(doSelectTab).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith('tab.create', {
      windowId: 1,
      url: 'urchin://newtab',
      active: true,
      workspaceId: 'w1',
    });
    expect(handleCloseTab).toHaveBeenCalledWith(overview.id);
  });

  it('creates a home tab when lazy restore reports no active tab', async () => {
    const overview = overviewTab();
    const handleCloseTab = vi.fn();
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'workspace.list')
        return Promise.resolve({ workspaces: WORKSPACES, openTabCounts: {} });
      // 「恢复了标签但没有活动页」（存档标签全为冷冻态）
      if (channel === 'workspace.restoreTabs')
        return Promise.resolve({ restored: true, activeTabId: null });
      if (channel === 'tab.create')
        return Promise.resolve({ tab: { ...makeTab(99, 'w1'), active: true } });
      return Promise.resolve({});
    });
    const options = { ...makeOptions([overview], overview.id), handleCloseTab };
    const { result } = await renderLoaded(options);

    await act(async () => {
      result.current.handleOverviewSwitch('w1');
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith(
      'tab.create',
      expect.objectContaining({ workspaceId: 'w1', active: true }),
    );
    expect(handleCloseTab).toHaveBeenCalledWith(overview.id);
  });
});
