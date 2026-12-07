/**
 * Workspace（工作区）IPC Handler 注册
 *
 * 依据：契约 B §3.1 workspace.* / 契约 D TP7
 * 职责：
 * 注册 workspace.list / workspace.create / workspace.update /
 *      workspace.remove / workspace.clearData / workspace.reorder /
 *      workspace.partitions.inspect / quarantine / restore / delete IPC handler。
 *
 * 设计理由（AGENTS.md §七.2 + §六「Single Source of Truth」）：
 * - handler 只做协议适配，业务逻辑委托 WorkspaceRegistry / WorkspaceSessionManager
 * - 删除/清空工作区前必须确认该工作区无打开标签（防止清掉正在写入的会话）
 * - 变更后广播 'workspace:changed'，多窗口渲染层统一刷新
 */
import type { IpcMain } from 'electron';
import {
  registerHandler,
  IpcError,
  IpcErrorCode,
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
} from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';
import type { TabManager } from '../tabs/tab-manager';
import { restoreSavedTabs, type SavedWorkspaceTab } from './restore-tabs';
import type { WorkspaceRegistry } from './workspace-registry';
import type { WorkspaceSessionManager } from './workspace-session-manager';
import type { WorkspacePartitionRecovery } from './workspace-partition-recovery';
import type { WorkspaceMetricsSampler } from './workspace-metrics';

const log = createLogger('workspace-ipc');

/** workspace handler 依赖。 */
export interface WorkspaceHandlerDeps {
  readonly registry: WorkspaceRegistry;
  readonly pendingTabs?: Map<string, SavedWorkspaceTab[]>;
  readonly sessions: WorkspaceSessionManager;
  /** 用于「删除/清空前必须无打开标签」检查。 */
  readonly tabManager: TabManager;
  /** 工作区资源使用采样（仅总览页轮询时启用）。 */
  readonly metrics: WorkspaceMetricsSampler;
  /** 打开系统图片选择器并返回归一化 data URL；取消返回 null。 */
  readonly selectIcon: (sender: unknown) => Promise<string | null>;
  /** 孤儿分区只读检查、确认后隔离与恢复。 */
  readonly partitionRecovery?: WorkspacePartitionRecovery;
  /** 工作区变更广播（create/update/remove/clearData 后调用，通知所有窗口刷新）。 */
  readonly broadcastChanged: () => void;
}

/**
 * 注册 workspace 域 IPC handler。
 */
export function registerWorkspaceHandlers(ipcMain: IpcMain, deps: WorkspaceHandlerDeps): void {
  // workspace.list：返回全部工作区
  registerHandler(ipcMain, 'workspace.list', () => {
    log.info('workspace.list');
    const openTabCounts: Record<string, number> = {};
    for (const tab of deps.tabManager.query({})) {
      const workspaceId = tab.workspaceId ?? 'default';
      openTabCounts[workspaceId] = (openTabCounts[workspaceId] ?? 0) + 1;
    }
    return { workspaces: deps.registry.list(), openTabCounts };
  });

  registerHandler(ipcMain, 'workspace.metrics', () => deps.metrics.sample());

  registerHandler(ipcMain, 'workspace.icon.select', async (_req, ctx) => ({
    icon: await deps.selectIcon(ctx.event.sender),
  }));

  // workspace.create：创建工作区
  registerHandler(ipcMain, 'workspace.create', (req) => {
    log.info('workspace.create', { name: req.name, color: req.color });
    const workspace = deps.registry.create({ name: req.name, color: req.color, icon: req.icon });
    deps.broadcastChanged();
    return { workspace };
  });

  // workspace.update：重命名 / 换色
  registerHandler(ipcMain, 'workspace.update', (req) => {
    log.info('workspace.update', { id: req.id, name: req.name, color: req.color });
    const workspace = deps.registry.update(req.id, {
      name: req.name,
      color: req.color,
      icon: req.icon,
    });
    deps.broadcastChanged();
    return { workspace };
  });

  // workspace.restoreTabs：懒恢复某工作区在本窗口的存档标签。
  // 日志保留 windowId/workspaceId 与结果（含 activeTabId）：「总览页打开工作区
  // 偶发失败」类反馈需要据此判断是「没恢复」（restored=false → 调用方新建主页）
  // 还是「恢复了但没有活动页」（activeTabId=null，存档标签全为冷冻态）。
  registerHandler(ipcMain, 'workspace.restoreTabs', (req) => {
    log.info('workspace.restoreTabs', {
      windowId: req.windowId,
      workspaceId: req.workspaceId,
    });
    if (req.workspaceId === INCOGNITO_WORKSPACE_ID) {
      deps.pendingTabs?.delete(req.workspaceId);
      log.info('workspace.restoreTabs skipped', { reason: 'incognito' });
      return { restored: false, activeTabId: null };
    }
    // 多窗口归属（2026-12-03）：只消费属于本窗口（或未标注归属——保存时
    // 并入主窗口的 pending 条目）的标签；其他窗口的条目保留，待其自身触发。
    const all = deps.pendingTabs?.get(req.workspaceId);
    const saved = (all ?? []).filter(
      (tab) => tab.windowId === undefined || tab.windowId === req.windowId,
    );
    if (!saved.length || !deps.registry.has(req.workspaceId)) {
      log.info('workspace.restoreTabs skipped', {
        reason: saved.length ? 'workspace-missing' : 'no-saved-tabs',
      });
      return { restored: false, activeTabId: null };
    }

    const activeTabId = restoreSavedTabs(
      deps.tabManager,
      saved,
      req.windowId,
      req.workspaceId,
      req.paneId,
    );
    const remaining = (all ?? []).filter(
      (tab) => tab.windowId !== undefined && tab.windowId !== req.windowId,
    );
    if (remaining.length) deps.pendingTabs?.set(req.workspaceId, remaining);
    else deps.pendingTabs?.delete(req.workspaceId);
    log.info('workspace.restoreTabs done', { restored: true, activeTabId });
    return { restored: true, activeTabId };
  });

  // workspace.remove：删除自定义工作区；两个内置固定工作区在 handler 层直接拒绝。
  // 先清除分区数据（Cookie/存储/缓存），再删元数据——确保 UI 承诺的"清除"真正落地。
  // clearData 之后需二次守卫：await 清存储期间其它窗口可能又在该工作区新建标签，
  // 若不复查会把工作区连同新标签一起删成幽灵（侧栏不可见但 BrowserView 存活）；
  // 复查与 remove 之间无 await，handler 内原子，竞态窗口闭合。
  registerHandler(ipcMain, 'workspace.remove', async (req) => {
    log.info('workspace.remove', { id: req.id });
    if (req.id === DEFAULT_WORKSPACE_ID || req.id === INCOGNITO_WORKSPACE_ID) {
      throw new IpcError(
        IpcErrorCode.STATE,
        req.id === DEFAULT_WORKSPACE_ID ? '默认工作区不可删除' : '无痕工作区不可删除',
        { channel: 'workspace.remove' },
      );
    }
    assertNoOpenTabs(deps.tabManager, req.id, '删除');
    await deps.sessions.clearData(req.id);
    assertNoOpenTabs(deps.tabManager, req.id, '删除');
    deps.registry.remove(req.id);
    deps.pendingTabs?.delete(req.id);
    deps.broadcastChanged();
    return { ok: true as const };
  });

  // workspace.clearData：清空 Cookie/存储/缓存（请求确认由 UI 层负责）
  registerHandler(ipcMain, 'workspace.clearData', async (req) => {
    log.info('workspace.clearData', { id: req.id });
    // 校验存在（default 也存在）
    if (!deps.registry.get(req.id)) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `工作区不存在：${req.id}`, {
        channel: 'workspace.clearData',
      });
    }
    assertNoOpenTabs(deps.tabManager, req.id, '清空数据');
    await deps.sessions.clearData(req.id);
    deps.broadcastChanged();
    return { ok: true as const };
  });

  // workspace.reorder：重排非默认工作区（总览页卡片拖拽，2026-11-15 用户指令）
  registerHandler(ipcMain, 'workspace.reorder', (req) => {
    log.info('workspace.reorder', { order: req.orderedIds });
    deps.registry.reorder(req.orderedIds);
    deps.broadcastChanged();
    return { ok: true as const };
  });

  registerHandler(ipcMain, 'workspace.partitions.inspect', async () => {
    if (!deps.partitionRecovery) throw new Error('分区维护服务未初始化');
    return deps.partitionRecovery.inspect();
  });

  registerHandler(ipcMain, 'workspace.partitions.quarantine', async (req) => {
    if (!deps.partitionRecovery) throw new Error('分区维护服务未初始化');
    const result = await deps.partitionRecovery.quarantine(req.workspaceIds);
    log.info('workspace partitions quarantined', { count: result.quarantined });
    return { ok: true as const, quarantined: result.quarantined };
  });

  registerHandler(ipcMain, 'workspace.partitions.restore', async (req) => {
    if (!deps.partitionRecovery) throw new Error('分区维护服务未初始化');
    await deps.partitionRecovery.restore(req.workspaceId);
    log.info('workspace partition restored', { workspaceId: req.workspaceId });
    return { ok: true as const };
  });

  registerHandler(ipcMain, 'workspace.partitions.delete', async (req) => {
    if (!deps.partitionRecovery) throw new Error('分区维护服务未初始化');
    await deps.partitionRecovery.delete(req.workspaceId, req.scope);
    // 永久删除不可回滚，仅记录 id 与范围，不记录任何页面内容或 Cookie 值。
    log.warn('workspace partition permanently deleted via IPC', {
      workspaceId: req.workspaceId,
      scope: req.scope,
    });
    return { ok: true as const };
  });

  log.info('workspace ipc handlers registered');
}

/** 删除/清空前检查该工作区无打开标签。 */
function assertNoOpenTabs(tabManager: TabManager, workspaceId: string, action: string): void {
  const openTabs = tabManager.query({}).filter((t) => t.workspaceId === workspaceId);
  if (openTabs.length > 0) {
    throw new IpcError(
      IpcErrorCode.STATE,
      `请先关闭${action}工作区的全部标签（该工作区还有 ${openTabs.length} 个标签打开）`,
      { channel: 'workspace' },
    );
  }
}
