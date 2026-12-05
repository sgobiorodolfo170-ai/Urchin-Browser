/**
 * 左侧栏功能页唯一性单测（2026-12-05 用户指令）
 *
 * 覆盖“穿越”语义：功能页实例存在于其它工作区时，点击左侧栏按钮应把它移动到
 * 当前工作区并激活（保持运行状态），而不是切到它原来的工作区；无痕工作区
 * 与非无痕之间不移动（session 隔离），改为在目标工作区新建。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  useModuleOpeners,
  type UseModuleOpenersOptions,
} from '../../src/renderer/lib/use-module-openers';
import type { TabSnapshot } from '../../src/renderer/tabs/types';

vi.mock('../../src/renderer/lib/current-window', () => ({
  getCurrentWindowId: vi.fn(() => Promise.resolve(1)),
}));

function makeTab(id: number, workspaceId: string, url: string): TabSnapshot {
  return {
    id,
    windowId: 1,
    url,
    title: url,
    active: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    indexInWindow: id,
    workspaceId,
  };
}

function makeOptions(
  tabs: TabSnapshot[],
  overrides: Partial<UseModuleOpenersOptions> = {},
): UseModuleOpenersOptions {
  return {
    tabs,
    activeTabId: null,
    setActionToast: vi.fn(),
    setPiServiceState: vi.fn(),
    setDshStarting: vi.fn(),
    currentWorkspaceId: 'workspace-b',
    rightWorkspaceId: 'workspace-b',
    splitEnabled: false,
    ...overrides,
  };
}

let invokeMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  invokeMock = vi.fn((channel: string) => {
    if (channel === 'tab.moveToWorkspace') return Promise.resolve({ moved: true });
    if (channel === 'dsh.status')
      return Promise.resolve({ state: 'running', url: 'http://127.0.0.1:47001/' });
    return Promise.resolve({});
  });
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: { invoke: invokeMock, on: () => () => undefined },
  });
});

describe('useModuleOpeners 跨工作区唯一性', () => {
  it('设置页在其它工作区时：移动到当前工作区再激活，不切工作区、不新建', async () => {
    const settingsTab = makeTab(1, 'workspace-a', 'urchin://settings/');
    const { result } = renderHook(() =>
      useModuleOpeners(makeOptions([settingsTab], { currentWorkspaceId: 'workspace-b' })),
    );

    await act(async () => {
      await result.current.handleOpenSettings();
    });

    expect(invokeMock).toHaveBeenCalledWith('tab.moveToWorkspace', {
      tabId: 1,
      workspaceId: 'workspace-b',
    });
    expect(invokeMock).toHaveBeenCalledWith('tab.setActive', { tabId: 1 });
    expect(invokeMock).not.toHaveBeenCalledWith('tab.create', expect.anything());
  });

  it('设置页已在当前工作区时：仅激活，不重复移动', async () => {
    const settingsTab = makeTab(1, 'workspace-b', 'urchin://settings/');
    const { result } = renderHook(() => useModuleOpeners(makeOptions([settingsTab])));

    await act(async () => {
      await result.current.handleOpenSettings();
    });

    expect(invokeMock).not.toHaveBeenCalledWith('tab.moveToWorkspace', expect.anything());
    expect(invokeMock).toHaveBeenCalledWith('tab.setActive', { tabId: 1 });
  });

  it('没有设置页时：在当前工作区新建', async () => {
    const { result } = renderHook(() => useModuleOpeners(makeOptions([])));

    await act(async () => {
      await result.current.handleOpenSettings();
    });

    expect(invokeMock).toHaveBeenCalledWith(
      'tab.create',
      expect.objectContaining({
        url: 'urchin://settings',
        workspaceId: 'workspace-b',
        active: true,
      }),
    );
  });

  it('dsh 实例在其它工作区时：按服务 origin 命中并移动到当前工作区激活', async () => {
    const dshTab = makeTab(2, 'workspace-a', 'http://127.0.0.1:47001/chat');
    const { result } = renderHook(() =>
      useModuleOpeners(makeOptions([dshTab], { currentWorkspaceId: 'workspace-b' })),
    );

    await act(async () => {
      await result.current.handleOpenDeepSeekHarness('left');
    });

    expect(invokeMock).toHaveBeenCalledWith('tab.moveToWorkspace', {
      tabId: 2,
      workspaceId: 'workspace-b',
    });
    expect(invokeMock).toHaveBeenCalledWith('tab.setActive', { tabId: 2 });
    expect(invokeMock).not.toHaveBeenCalledWith('tab.create', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('tab.close', expect.anything());
  });

  it('目标为无痕工作区时：不移动普通工作区实例，改为在无痕工作区新建', async () => {
    const settingsTab = makeTab(1, 'default', 'urchin://settings/');
    const { result } = renderHook(() =>
      useModuleOpeners(makeOptions([settingsTab], { currentWorkspaceId: 'incognito' })),
    );

    await act(async () => {
      await result.current.handleOpenSettings();
    });

    expect(invokeMock).not.toHaveBeenCalledWith('tab.moveToWorkspace', expect.anything());
    expect(invokeMock).toHaveBeenCalledWith(
      'tab.create',
      expect.objectContaining({ url: 'urchin://settings', workspaceId: 'incognito' }),
    );
  });
});
