/**
 * TP7 工作区状态与操作（App 域 hook）
 *
 * 为什么是 App 调用的 hook，而不是状态收进 <WorkspaceBar /> / <RightSidebar />：
 * - currentWorkspaceId 是标签生命周期的不变量锚点（活动标签永远属于当前工作区），
 *   被 tab:event 订阅（lastActive 维护）、handleNewTab、工作区总览页、侧栏列表多处
 *   消费，收进渲染树深处的组件会被迫层层上提、分裂真源；
 * - 整窗快照依赖焦点栏内容区与内部页判定，
 *   属 App 布局域。
 * hook 仅做代码组织：状态真源经 App 调用仍归 App 渲染域，侧栏/总览页只消费返回值。
 * lastActiveByWorkspaceRef 由 App 的 tab:event 订阅维护。
 * （refactor-plan-p2 §2.3 步骤 6，代码自 App.tsx 原样迁出）
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceMetricsRes, WorkspaceResourceMetrics } from '@urchin/ipc-contract';
import { captureWindowSnapshot, type WindowSnapshotContentRect } from './window-snapshot';
import type { WorkspaceOverviewItem } from './WorkspaceOverviewPage';
import {
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
  extractIpcMessage,
  type Workspace,
  type WorkspaceColor,
} from './types';
import type { TabSnapshot } from '../tabs/types';
import { getCurrentWindowId } from '../lib/current-window';

const SNAPSHOT_INTERVAL_MS = 2500;
const WORKSPACE_METRICS_INTERVAL_MS = 2000;

function elementRect(element: HTMLElement | null): WindowSnapshotContentRect | null {
  const rect = element?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

export interface UseWorkspacesOptions {
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  /** 返回焦点栏内容区，以及双栏下需遮盖的另一栏内容区。 */
  readonly getSnapshotAreas: () => {
    focused: HTMLElement | null;
    other: HTMLElement | null;
    split: boolean;
  };
  /** 活跃标签是否内部页（快照叠加判定：内部页由 React 渲染，不叠加网页截图） */
  readonly isInternalPage: boolean;
  /** 每工作区最近一次激活的标签（tab:event 订阅写入，App 持有） */
  readonly lastActiveByWorkspaceRef: React.MutableRefObject<Record<string, number>>;
  /** 激活标签；返回值（主进程确认的快照）仅双栏逻辑消费，此处忽略。 */
  readonly doSelectTab: (tabId: number, paneId?: 'left' | 'right') => Promise<unknown>;
  readonly doCloseTab: (tabId: number) => Promise<void>;
  readonly handleCloseTab: (tabId: number) => void;
  /** 右键打开失败等需要用户可见反馈的场景。 */
  readonly showToast?: (message: string) => void;
}

export function useWorkspaces({
  tabs,
  activeTabId,
  getSnapshotAreas,
  isInternalPage,
  lastActiveByWorkspaceRef,
  doSelectTab,
  doCloseTab,
  handleCloseTab,
  showToast,
}: UseWorkspacesOptions) {
  const [workspaces, setWorkspaces] = useState<readonly Workspace[]>([]);
  const [openTabCounts, setOpenTabCounts] = useState<Readonly<Record<string, number>>>({});
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string>(DEFAULT_WORKSPACE_ID);

  const pendingWorkspaceSwitchRef = useRef<string | null>(null);
  const pendingSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCycleAtRef = useRef(0);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  const clearPendingSwitchTimer = useCallback(() => {
    if (pendingSwitchTimerRef.current !== null) {
      clearTimeout(pendingSwitchTimerRef.current);
      pendingSwitchTimerRef.current = null;
    }
  }, []);

  const revertToActiveWorkspace = useCallback(() => {
    const active = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    setCurrentWorkspaceId(active?.workspaceId ?? DEFAULT_WORKSPACE_ID);
  }, []);

  const beginPendingSwitch = useCallback(
    (workspaceId: string) => {
      pendingWorkspaceSwitchRef.current = workspaceId;
      clearPendingSwitchTimer();
      pendingSwitchTimerRef.current = setTimeout(() => {
        pendingSwitchTimerRef.current = null;
        if (pendingWorkspaceSwitchRef.current !== workspaceId) return;
        pendingWorkspaceSwitchRef.current = null;
        revertToActiveWorkspace();
      }, 1500);
    },
    [clearPendingSwitchTimer, revertToActiveWorkspace],
  );

  const cancelPendingSwitch = useCallback(
    (revert: boolean) => {
      pendingWorkspaceSwitchRef.current = null;
      clearPendingSwitchTimer();
      if (revert) revertToActiveWorkspace();
    },
    [clearPendingSwitchTimer, revertToActiveWorkspace],
  );

  useEffect(() => () => clearPendingSwitchTimer(), [clearPendingSwitchTimer]);
  /** 工作区整窗快照（总览页卡片；仅内存，不持久化）。key = workspaceId。 */
  const [workspaceSnapshots, setWorkspaceSnapshots] = useState<Record<string, string>>({});
  /** 快照采集中标记：避免切换/打开总览并发抓图。 */
  const workspaceSnapshotInFlightRef = useRef(false);
  /** 各工作区上次快照时间（滚轮快速切换时限流，避免每步都抓图卡顿）。 */
  const lastWorkspaceSnapshotAtRef = useRef<Record<string, number>>({});

  // TP7：加载工作区列表（元数据；会话分区由主进程管理）。
  const refreshWorkspaces = useCallback(async () => {
    try {
      const result = (await window.urchin.invoke('workspace.list', {})) as {
        workspaces?: readonly Workspace[];
        openTabCounts?: Readonly<Record<string, number>>;
      };
      // 防御：mock/异常返回缺字段时按空列表处理
      setWorkspaces(Array.isArray(result.workspaces) ? result.workspaces : []);
      setOpenTabCounts(result.openTabCounts ?? {});
    } catch (e) {
      console.error('Failed to load workspaces:', e);
      setWorkspaces([]);
    }
  }, []);

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);

  // TP7：工作区变更广播（其他窗口创建/删除/改名/清空后本窗口同步刷新）。
  useEffect(() => {
    const unsubscribe = window.urchin.on('workspace:changed', () => {
      void refreshWorkspaces();
    });
    return () => {
      unsubscribe();
    };
  }, [refreshWorkspaces]);

  // TP7：当前工作区跟随活动标签（不变量：活动标签永远属于当前工作区）。
  // pending 切换期间不回拉：目标未激活完成前活动标签仍属旧工作区，若此时回拉
  // 会让快速滚轮在相邻两个工作区间抖动、新建标签错归属旧工作区。
  useEffect(() => {
    if (activeTabId == null) return;
    const active = tabs.find((t) => t.id === activeTabId);
    if (!active?.workspaceId) return;
    // 双栏：活动标签属于右栏时不同步左栏工作区（右栏工作区独立，见 useSplitPanes）
    if ((active.paneId ?? 'left') === 'right') return;
    const pending = pendingWorkspaceSwitchRef.current;
    if (pending) {
      if (active.workspaceId === pending) {
        pendingWorkspaceSwitchRef.current = null;
        clearPendingSwitchTimer();
        if (currentWorkspaceId !== active.workspaceId) setCurrentWorkspaceId(active.workspaceId);
      }
      return;
    }
    if (active.workspaceId !== currentWorkspaceId) {
      setCurrentWorkspaceId(active.workspaceId);
    }
  }, [activeTabId, tabs, currentWorkspaceId, clearPendingSwitchTimer]);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const isWorkspacesTab = !!activeTab?.url?.startsWith('urchin://workspaces');
  const hasWorkspacesPage = tabs.some((tab) => tab.url.startsWith('urchin://workspaces'));

  const [workspaceMetrics, setWorkspaceMetrics] = useState<
    Readonly<Record<string, WorkspaceResourceMetrics>>
  >({});

  useEffect(() => {
    if (!hasWorkspacesPage) {
      setWorkspaceMetrics({});
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async (): Promise<void> => {
      try {
        const result = (await window.urchin.invoke('workspace.metrics', {})) as WorkspaceMetricsRes;
        if (!cancelled) setWorkspaceMetrics(result.metrics ?? {});
      } catch (error) {
        if (!cancelled) {
          setWorkspaceMetrics({});
          console.error('Failed to load workspace metrics:', error);
        }
      } finally {
        if (!cancelled) timer = setTimeout(() => void poll(), WORKSPACE_METRICS_INTERVAL_MS);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [hasWorkspacesPage]);

  const activeTabUrl = activeTab?.url ?? '';
  const activeTabLoading = activeTab?.loading ?? false;
  const activeWorkspaceId = activeTab?.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const internalPageRef = useRef(isInternalPage);
  const captureRevisionRef = useRef(0);
  useLayoutEffect(() => {
    internalPageRef.current = isInternalPage;
    captureRevisionRef.current++;
  }, [activeTabId, activeTabUrl, activeWorkspaceId, isInternalPage]);

  const readCaptureFrame = useCallback(
    (workspaceId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === activeTabIdRef.current);
      if (
        !tab ||
        (tab.workspaceId ?? DEFAULT_WORKSPACE_ID) !== workspaceId ||
        tab.url.startsWith('urchin://workspaces')
      )
        return null;
      const { focused, other, split } = getSnapshotAreas();
      const rect = elementRect(focused);
      const obscuredRect = elementRect(other);
      if (!rect || (split && !obscuredRect)) return null;
      return {
        revision: captureRevisionRef.current,
        activeTabId: internalPageRef.current ? null : tab.id,
        contentRect: rect,
        obscuredRect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    },
    [getSnapshotAreas],
  );

  const captureWorkspaceSnapshot = useCallback(
    async (workspaceId: string, throttleMs = 0): Promise<void> => {
      if (workspaceSnapshotInFlightRef.current) return;
      const last = lastWorkspaceSnapshotAtRef.current[workspaceId] ?? 0;
      if (Date.now() - last < throttleMs) return;
      const frame = readCaptureFrame(workspaceId);
      if (!frame) return;

      workspaceSnapshotInFlightRef.current = true;
      try {
        const windowId = await getCurrentWindowId();
        const signature = JSON.stringify(frame);
        if (signature !== JSON.stringify(readCaptureFrame(workspaceId))) return;
        const snapshot = await captureWindowSnapshot({ windowId, ...frame });
        if (snapshot && signature === JSON.stringify(readCaptureFrame(workspaceId))) {
          lastWorkspaceSnapshotAtRef.current[workspaceId] = Date.now();
          setWorkspaceSnapshots((prev) => ({ ...prev, [workspaceId]: snapshot }));
        }
      } catch (error) {
        console.error('Failed to capture workspace snapshot:', error);
      } finally {
        workspaceSnapshotInFlightRef.current = false;
      }
    },
    [readCaptureFrame],
  );

  // 等网页加载完毕再采集。打开总览和切换工作区均不等待截图。
  useEffect(() => {
    if (isWorkspacesTab || activeTabId === null || activeTabLoading) return;
    const elapsed = Date.now() - (lastWorkspaceSnapshotAtRef.current[activeWorkspaceId] ?? 0);
    const timer = window.setTimeout(
      () => {
        void captureWorkspaceSnapshot(activeWorkspaceId, SNAPSHOT_INTERVAL_MS);
      },
      Math.max(350, SNAPSHOT_INTERVAL_MS - elapsed),
    );
    return () => window.clearTimeout(timer);
  }, [
    activeTabId,
    activeTabUrl,
    activeTabLoading,
    activeWorkspaceId,
    isWorkspacesTab,
    captureWorkspaceSnapshot,
  ]);

  // 窗口缩放、分隔条和任一侧栏宽度变化都会改变截图边界；内容区尺寸稳定后补采。
  // ResizeObserver 不存在时仍保留 window resize 兜底（单测/jsdom 环境）。
  useEffect(() => {
    if (isWorkspacesTab || activeTabLoading) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void captureWorkspaceSnapshot(activeWorkspaceId);
      }, 300);
    };
    const areas = getSnapshotAreas();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            schedule();
          });
    if (areas.focused) observer?.observe(areas.focused);
    if (areas.other) observer?.observe(areas.other);
    window.addEventListener('resize', schedule);
    return () => {
      if (timer) clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [
    activeTabLoading,
    activeWorkspaceId,
    captureWorkspaceSnapshot,
    getSnapshotAreas,
    isWorkspacesTab,
  ]);

  /**
   * 在目标工作区落位一个标签（切工作区 / 总览页点卡的唯一落位实现）。
   *
   * @param candidates 该工作区可激活的候选标签（调用方已剔除冷冻态；总览页按需剔除自身）
   * @returns true = 该工作区此刻确有活动标签；false = 未落位，调用方必须回退
   *
   * 为什么必须核对主进程返回的快照（2026-12-04「总览页偶发打开工作区失败」）：
   * - `TabManager.setActive` 对**冷冻标签静默返回**：不抛错、不发 activated 事件。
   *   渲染层若只以「IPC 没 reject」判定成功，就会把这次无声失败当成已切走，
   *   继续执行后续的「关闭总览页」，反而把用户带到别的（默认）工作区。
   * - 判据用主进程快照的 active + workspaceId，不靠事件时序猜测。
   * 候选也必须排除冷冻标签（与 use-split-panes 的候选约定一致），否则每次都会
   * 选中一个永远激活不了的目标。
   */
  const activateWorkspace = useCallback(
    async (workspaceId: string, candidates: readonly TabSnapshot[]): Promise<boolean> => {
      const last = lastActiveByWorkspaceRef.current[workspaceId];
      const target = candidates.find((t) => t.id === last) ?? candidates[0];
      if (target) {
        const confirmed = (await doSelectTab(
          target.id,
          target.paneId === 'right' ? 'left' : undefined,
        )) as TabSnapshot | null | undefined;
        if (confirmed?.active === true) {
          return (confirmed.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId;
        }
        console.warn('Workspace tab activation was not confirmed by main process', {
          tabId: target.id,
          workspaceId,
        });
        return false;
      }
      try {
        const windowId = await getCurrentWindowId();
        const restored = (await window.urchin.invoke('workspace.restoreTabs', {
          windowId,
          workspaceId,
        })) as { restored?: boolean; activeTabId?: number | null };
        // 「恢复了标签但没有活动页」（如存档标签全为冷冻态）不算落位成功：
        // 否则调用方关掉总览页后该工作区仍无活动页，主进程只能跨工作区接任。
        if (restored?.restored && restored.activeTabId != null) return true;
        const created = (await window.urchin.invoke('tab.create', {
          windowId,
          url: 'urchin://newtab',
          active: true,
          workspaceId,
        })) as { tab?: TabSnapshot };
        return created?.tab?.active === true;
      } catch (e) {
        console.error('Failed to activate workspace tab:', e);
        return false;
      }
    },
    [doSelectTab, lastActiveByWorkspaceRef],
  );

  /** 切换工作区：有标签则激活该工作区最近激活/首个标签；空则自动新建主页标签。 */
  const switchWorkspace = useCallback(
    (workspaceId: string) => {
      if (workspaceId === currentWorkspaceId) return;
      beginPendingSwitch(workspaceId);
      setCurrentWorkspaceId(workspaceId);
      // 冷冻标签不可激活（主进程静默拒绝），不进候选；全部冷冻时按空工作区新建主页，
      // 否则切过去会停在旧页并在 1500ms 后被 pending 超时拉回。
      const candidates = tabs.filter(
        (t) =>
          (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId &&
          t.frozen !== true &&
          (t.paneId !== 'right' || !t.active),
      );
      void (async () => {
        const landed = await activateWorkspace(workspaceId, candidates);
        if (!landed) cancelPendingSwitch(true);
      })();
    },
    [tabs, currentWorkspaceId, beginPendingSwitch, cancelPendingSwitch, activateWorkspace],
  );

  const handleSwitchWorkspace = useCallback(
    (workspaceId: string) => {
      if (
        workspaceId !== DEFAULT_WORKSPACE_ID &&
        workspaces.length > 0 &&
        !workspaces.some((workspace) => workspace.id === workspaceId)
      ) {
        console.warn('Switch workspace skipped: workspace no longer exists', workspaceId);
        return;
      }
      switchWorkspace(workspaceId);
    },
    [workspaces, switchWorkspace],
  );

  // TP7：工作区被删除/清空后，当前工作区失效 → 回退默认工作区。
  // 走 handleSwitchWorkspace 而非仅 setCurrentWorkspaceId：本窗口删除自己的当前
  // 工作区路径（handleRemoveWorkspace）会激活/新建默认工作区标签，而「其它窗口
  // 删除了本窗口的当前工作区」只会走到这里——若只改 id 不动标签，活动标签悬在
  // 已删工作区上，落入 activeTabId 为 null、中区无内容渲染的降级状态（与
  // handleRemoveWorkspace 注释警告的同一坑）。effect 与 handleSwitchWorkspace
  // 来自同一渲染，闭包一致；effect 内 return 守卫防重复回退（已回退到默认后
  // 首行即返回，无循环）。
  useEffect(() => {
    if (currentWorkspaceId === DEFAULT_WORKSPACE_ID) return;
    if (workspaces.length > 0 && !workspaces.some((w) => w.id === currentWorkspaceId)) {
      cancelPendingSwitch(false);
      handleSwitchWorkspace(DEFAULT_WORKSPACE_ID);
    }
  }, [workspaces, currentWorkspaceId, handleSwitchWorkspace, cancelPendingSwitch]);

  /** 滚轮切换（折叠态）：dir=1 下一个 / -1 上一个。120ms 节流为全项目唯一入口。 */
  const handleCycleWorkspace = useCallback(
    (dir: 1 | -1) => {
      const now = Date.now();
      if (now - lastCycleAtRef.current < 120) return;
      lastCycleAtRef.current = now;
      if (workspaces.length === 0) return;
      // pending 期间以目标工作区为基准推进，避免快速滚轮被回拉卡在相邻两项
      const baseId = pendingWorkspaceSwitchRef.current ?? currentWorkspaceId;
      const idx = workspaces.findIndex((w) => w.id === baseId);
      if (idx < 0) return;
      const nextIdx = idx + dir;
      // 不循环：到第一个/最后一个后继续滚动不再切换
      if (nextIdx < 0 || nextIdx >= workspaces.length) return;
      const next = workspaces[nextIdx];
      if (next) handleSwitchWorkspace(next.id);
    },
    [workspaces, currentWorkspaceId, handleSwitchWorkspace],
  );

  const handleCreateWorkspace = useCallback(
    async (name: string, color: WorkspaceColor, icon?: string): Promise<Workspace | undefined> => {
      try {
        const res = (await window.urchin.invoke('workspace.create', {
          name,
          color,
          ...(icon ? { icon } : {}),
        })) as {
          workspace: Workspace;
        };
        await refreshWorkspaces();
        return res.workspace;
      } catch (e) {
        console.error('Failed to create workspace:', e);
        return undefined;
      }
    },
    [refreshWorkspaces],
  );

  /** 创建后切换到新工作区（入口保留原行为：创建 → 切过去）。 */
  const handleCreateAndSwitchWorkspace = useCallback(
    async (name: string, color: WorkspaceColor) => {
      const ws = await handleCreateWorkspace(name, color);
      // 创建响应已确认工作区存在，当前闭包的列表可能尚未包含它。
      if (ws) switchWorkspace(ws.id);
    },
    [handleCreateWorkspace, switchWorkspace],
  );

  // 工作区总览页（urchin://workspaces）点卡切换：激活该工作区的最近激活标签（或第一个），
  // 再关闭总览页；空工作区则新建主页标签。原为 WorkspaceOverviewPage JSX 内联闭包，
  // 随 ContentArea 抽取提升为具名回调（逻辑原样，闭包依赖不变）。
  const handleOverviewSwitch = useCallback(
    (workspaceId: string) => {
      void (async () => {
        // 排除总览页自身：总览 tab 归属当前工作区，若将其作为「最近激活标签」
        // 激活后再关闭，会导致主进程移除 active tab 时自动激活到任意剩余 tab
        const candidates = tabsRef.current.filter(
          (t) =>
            (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId &&
            t.frozen !== true &&
            (t.paneId !== 'right' || !t.active) &&
            !t.url.startsWith('urchin://workspaces'),
        );
        beginPendingSwitch(workspaceId);
        setCurrentWorkspaceId(workspaceId);
        const landed = await activateWorkspace(workspaceId, candidates);
        if (!landed) {
          // 落位失败时绝不能关总览页（2026-12-04 偶发打开失败）：
          // 总览页此刻仍是激活标签，关掉它等于让主进程按「关闭激活标签」挑选
          // 接任者（同工作区无标签时跨工作区兜底），表现为「打开 B 却跳到默认
          // 工作区」；若目标是冷冻标签，重试还会稳定复现。留在总览页 + 明确
          // 提示，用户可直接再点一次。
          cancelPendingSwitch(true);
          showToast?.('打开工作区失败，请重试');
          return;
        }
        // 此刻总览页已非 active，安全关闭
        if (activeTabId != null) handleCloseTab(activeTabId);
      })();
    },
    [
      activeTabId,
      handleCloseTab,
      beginPendingSwitch,
      cancelPendingSwitch,
      activateWorkspace,
      showToast,
    ],
  );

  // 工作区总览页新建工作区（2026-11-15 用户指令：创建后留在总览页，不切换不关页）：
  // 只创建 + 刷新（workspace:changed 广播亦会刷新），新卡片以「新建」卡前的末位
  // 出现；新工作区为空且在 registry 中持久化保留，点其卡片时按既有逻辑新建主页
  // 标签并切换（handleOverviewSwitch）。创建失败向上抛错，由新建卡面板显示。
  const handleOverviewCreate = useCallback(
    async (name: string, color: WorkspaceColor, icon?: string) => {
      const ws = await handleCreateWorkspace(name, color, icon);
      if (!ws) {
        throw new Error('创建工作区失败，请重试');
      }
    },
    [handleCreateWorkspace],
  );

  const handleUpdateWorkspace = useCallback(
    async (id: string, patch: { name?: string; color?: WorkspaceColor; icon?: string }) => {
      await window.urchin.invoke('workspace.update', { id, ...patch });
      await refreshWorkspaces();
    },
    [refreshWorkspaces],
  );

  const handleRemoveWorkspace = useCallback(
    async (id: string) => {
      await window.urchin.invoke('workspace.remove', { id });
      // 清理该工作区的会话残留：lastActive 指针 / TP4 保存标签 / 总览页快照与限流戳。
      // savedTabs 残留最实质——被删工作区的懒恢复标签会成会话内死数据（仅退出时
      // 全量覆写自愈）；其余为小泄漏，一并清理。
      delete lastActiveByWorkspaceRef.current[id];
      delete lastWorkspaceSnapshotAtRef.current[id];
      setWorkspaceSnapshots((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await refreshWorkspaces();
      // 删除当前工作区后：切到默认工作区并激活/新建标签（仅 setCurrentWorkspaceId
      // 会导致 activeTabId 为 null、中区无内容渲染的降级状态）。其它窗口的同类
      // 场景由上方 fallback effect 兜底（走同一 handleSwitchWorkspace）。
      if (currentWorkspaceId === id) handleSwitchWorkspace(DEFAULT_WORKSPACE_ID);
    },
    [
      refreshWorkspaces,
      currentWorkspaceId,
      handleSwitchWorkspace,
      lastActiveByWorkspaceRef,
      lastWorkspaceSnapshotAtRef,
    ],
  );

  const handleClearWorkspaceData = useCallback(
    async (id: string) => {
      await window.urchin.invoke('workspace.clearData', { id });
      await refreshWorkspaces();
    },
    [refreshWorkspaces],
  );

  /**
   * 重排非默认工作区（总览页卡片拖拽，2026-11-15 用户指令）。
   *
   * 先乐观更新本地列表（拖拽落位即时生效，不等 IPC 往返），再持久化；
   * 失败时以主进程权威列表回滚（workspace:changed 广播也会触发权威刷新）。
   * 默认与无痕工作区固定前两位——orderedIds 由调用方（总览页）从展示序剔除
   * 两个固定工作区与「新建」卡后生成。
   */
  const handleReorderWorkspaces = useCallback(
    (orderedIds: readonly string[]) => {
      setWorkspaces((prev) => {
        const byId = new Map(prev.map((ws) => [ws.id, ws]));
        const reordered = orderedIds
          .map((id) => byId.get(id))
          .filter((ws): ws is Workspace => ws !== undefined);
        const missing = prev.filter(
          (ws) => !ws.isDefault && ws.id !== INCOGNITO_WORKSPACE_ID && !orderedIds.includes(ws.id),
        );
        const def = prev.find((ws) => ws.isDefault);
        const incognito = prev.find((ws) => ws.id === INCOGNITO_WORKSPACE_ID);
        return [...(def ? [def] : []), ...(incognito ? [incognito] : []), ...reordered, ...missing];
      });
      void window.urchin.invoke('workspace.reorder', { orderedIds }).catch((e) => {
        console.error('Failed to reorder workspaces:', e);
        // 以主进程权威顺序回滚（乐观更新与持久化真源保持一致）
        void refreshWorkspaces();
      });
    },
    [refreshWorkspaces],
  );

  /**
   * 冷冻一个工作区下的全部标签（总览页卡片右键菜单，2026-12-04 用户指令）。
   *
   * 语义与「标签右键 → 冷冻」完全一致：主进程结束渲染进程、保留侧栏条目，
   * 解冻时重新加载。走 tab.maintenance(freeze-workspace) 由主进程一次性批量执行
   *（2026-12-04 二次修订）：逐标签 IPC 会被主进程按「单标签冷冻」处理、每冻一个
   * 就重挑接任标签；批量入口把激活标签排在最后统一处理，跳过的规则也收在主进程：
   * - 只处理本窗口内的标签（IPC 侧按调用方窗口收口）；
   * - 跳过总览页自身（瞬态页，此刻正是用户站着的页面）。
   */
  const handleFreezeWorkspaceTabs = useCallback(
    async (workspaceId: string): Promise<void> => {
      try {
        const windowId = await getCurrentWindowId();
        const res = (await window.urchin.invoke('tab.maintenance', {
          windowId,
          action: 'freeze-workspace',
          workspaceId,
        })) as { affected: number };
        showToast?.(
          res.affected > 0 ? `已冷冻 ${res.affected} 个标签` : '该工作区没有可冷冻的标签',
        );
      } catch (e) {
        console.error('Failed to freeze workspace tabs:', e);
        showToast?.('冷冻失败，请重试');
      }
    },
    [showToast],
  );

  /**
   * 解冻一个工作区下的全部已冷冻标签（总览页卡片右键「解冻工作区」）。
   *
   * 批量解冻不改变激活标签：标签在后台重新加载，侧栏显示加载态，
   * 用户当前所在的页面不被打断（与单标签解冻「立刻跳过去」不同）。
   */
  const handleUnfreezeWorkspaceTabs = useCallback(
    async (workspaceId: string): Promise<void> => {
      try {
        const windowId = await getCurrentWindowId();
        const res = (await window.urchin.invoke('tab.maintenance', {
          windowId,
          action: 'unfreeze-workspace',
          workspaceId,
        })) as { affected: number };
        showToast?.(
          res.affected > 0 ? `已解冻 ${res.affected} 个标签` : '该工作区没有已冷冻的标签',
        );
      } catch (e) {
        console.error('Failed to unfreeze workspace tabs:', e);
        showToast?.('解冻失败，请重试');
      }
    },
    [showToast],
  );

  /** 在另一工作区打开当前页（标签右键菜单）。 */
  const handleOpenInWorkspace = useCallback(
    async (workspaceId: string, tab: { url: string }) => {
      try {
        const windowId = await getCurrentWindowId();
        await window.urchin.invoke('tab.create', {
          windowId,
          url: tab.url,
          active: true,
          workspaceId,
        });
      } catch (e) {
        console.error('Failed to open in workspace:', e);
        showToast?.(`无法在工作区打开页面：${extractIpcMessage(e)}`);
        // 目标可能刚在其它窗口被删除；以主进程权威列表刷新右键菜单。
        await refreshWorkspaces();
      }
    },
    [refreshWorkspaces, showToast],
  );

  /** 新建工作区并打开当前页（标签右键菜单兜底）。 */
  const handleOpenInNewWorkspace = useCallback(
    async (tab: { url: string }) => {
      try {
        const res = (await window.urchin.invoke('workspace.create', {
          name: '新工作区',
          color: 'violet',
        })) as { workspace: Workspace };
        await refreshWorkspaces();
        await handleOpenInWorkspace(res.workspace.id, tab);
      } catch (e) {
        console.error('Failed to create workspace and open:', e);
        showToast?.(`新建工作区并打开失败：${extractIpcMessage(e)}`);
      }
    },
    [refreshWorkspaces, handleOpenInWorkspace, showToast],
  );

  /**
   * 折叠态 cards 模式：点击工作区图标 = 切换总览页（toggle）。
   * - 总览页正激活 → 关闭它（再次点击关闭）
   * - 总览页已存在但非激活 → 激活它（不另开新标签）
   * - 不存在 → 新建总览页标签
   */
  const handleOpenWorkspacesPage = useCallback(() => {
    // 1. 总览页正激活 → 关闭（toggle off）
    if (isWorkspacesTab && activeTabId != null) {
      void doCloseTab(activeTabId);
      return;
    }
    // 2. 总览页已存在但非激活 → 激活（不另开新标签）；仅搜索当前工作区的总览标签，
    //    避免跨工作区激活旧总览导致用户被切回另一工作区
    const existingOverview = tabs.find(
      (t) =>
        t.url?.startsWith('urchin://workspaces') &&
        (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === currentWorkspaceId,
    );
    if (existingOverview) {
      void doSelectTab(existingOverview.id);
      return;
    }
    // 3. 不存在 → 新建
    void (async () => {
      void captureWorkspaceSnapshot(currentWorkspaceId);
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url: 'urchin://workspaces',
          active: true,
          workspaceId: currentWorkspaceId,
        });
      } catch (e) {
        console.error('Failed to open workspaces page:', e);
      }
    })();
  }, [
    isWorkspacesTab,
    activeTabId,
    tabs,
    doCloseTab,
    doSelectTab,
    currentWorkspaceId,
    captureWorkspaceSnapshot,
  ]);

  /** 总览页数据：每工作区一张卡片 + 已采集的整窗快照（无快照时组件渲染占位）。 */
  const workspaceOverviewItems: readonly WorkspaceOverviewItem[] = useMemo(
    () =>
      workspaces.map((ws) => {
        // 该工作区当前页：当前工作区取激活标签，其余取最近激活指针（tab:event 维护）。
        const activeId =
          ws.id === activeWorkspaceId
            ? activeTabId
            : (lastActiveByWorkspaceRef.current[ws.id] ?? null);
        const tab =
          activeId === null ? undefined : tabs.find((candidate) => candidate.id === activeId);
        // 该工作区「可冷冻」标签是否已全部冷冻（总览页卡片菜单在冷冻/解冻之间切换，
        // 2026-12-04 用户指令）：排除维护豁免标签（2026-12-05 用户指令：内部页含
        // 总览页自身 / genoffice / pi、dsh 功能服务标签，主进程冷冻动作同口径跳过），
        // 避免功能页让状态永远停在「未全冷冻」。urchin:// 前缀做兜底判定，
        // 保证旧快照无 maintenanceExempt 字段时行为不回退。
        const wsTabs = tabs.filter(
          (candidate) =>
            (candidate.workspaceId ?? DEFAULT_WORKSPACE_ID) === ws.id &&
            !candidate.maintenanceExempt &&
            !candidate.url.startsWith('urchin://'),
        );
        return {
          workspace: ws,
          snapshot: workspaceSnapshots[ws.id],
          metrics: workspaceMetrics[ws.id],
          // 主页（urchin://newtab）没有可预览内容：卡片改为工作区图标铺满整卡
          //（用户指令 2026-12-04），优先于已有截图。
          homepageActive: !!tab?.url?.startsWith('urchin://newtab'),
          allTabsFrozen:
            wsTabs.length > 0 && wsTabs.every((candidate) => candidate.frozen === true),
        };
      }),
    [
      workspaces,
      workspaceSnapshots,
      workspaceMetrics,
      tabs,
      activeTabId,
      activeWorkspaceId,
      lastActiveByWorkspaceRef,
    ],
  );

  // 当前工作区的标签（展开/折叠列表都按工作区过滤，TP7）
  // 工作区总览页（urchin://workspaces）视为瞬态：点击查看不驻留为侧边栏图标，
  // 与既有「不持久化 / 不计入最近激活」待遇对齐（main/index.ts 退出过滤、855 行 lastActive 排除）
  const visibleTabs = tabs.filter(
    (t) =>
      (t.workspaceId ?? DEFAULT_WORKSPACE_ID) === currentWorkspaceId &&
      !t.url.startsWith('urchin://workspaces'),
  );

  return {
    workspaces,
    openTabCounts,
    refreshWorkspaces,
    currentWorkspaceId,
    setCurrentWorkspaceId,
    workspaceOverviewItems,
    visibleTabs,
    handleSwitchWorkspace,
    handleCycleWorkspace,
    handleCreateWorkspace,
    handleCreateAndSwitchWorkspace,
    handleOverviewSwitch,
    handleOverviewCreate,
    handleUpdateWorkspace,
    handleRemoveWorkspace,
    handleClearWorkspaceData,
    handleReorderWorkspaces,
    handleFreezeWorkspaceTabs,
    handleUnfreezeWorkspaceTabs,
    handleOpenInWorkspace,
    handleOpenInNewWorkspace,
    handleOpenWorkspacesPage,
    captureWorkspaceSnapshot,
  } as const;
}
