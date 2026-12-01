import {
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
  sessionLayoutSchema,
  type SessionLayout,
} from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';
import { z } from 'zod';
import type { AppContext } from '../bootstrap/app-context';
import { setFocusedPane, setLayoutState, setSplitLayout } from '../tabs/view-integration';
import { restoreSavedTabs, type SavedWorkspaceTab } from '../workspaces/restore-tabs';

const log = createLogger('window-session');
const SESSION_KEY = 'session.window';
const tabSchema = z.object({
  workspaceId: z.string().min(1),
  url: z.string().min(1),
  title: z.string().catch(''),
  active: z.boolean().catch(false),
  paneId: z.enum(['left', 'right']).optional(),
  // 固定/冷冻（2026-11-29 用户指令：重启不清零）。optional + catch(undefined)：
  // 旧记录无此字段时解析为 undefined（JSON 落盘自动省略），记录形状与旧版一致，
  // 非法值不致整条记录回退到 sessionRecoveryBackup。
  pinned: z.boolean().optional().catch(undefined),
  frozen: z.boolean().optional().catch(undefined),
});
const recordSchema = z.object({
  version: z.literal(1),
  layout: sessionLayoutSchema.nullable(),
  tabs: z.array(tabSchema),
});

function restorableUrl(url: string): boolean {
  return !['urchin://ai', 'urchin://workspaces', 'urchin://genoffice'].some((prefix) =>
    url.startsWith(prefix),
  );
}

function withoutIncognitoTabs(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.tabs)) return value;
  return {
    ...record,
    tabs: record.tabs.filter(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        (entry as Record<string, unknown>).workspaceId !== INCOGNITO_WORKSPACE_ID,
    ),
  };
}

function persistentLayout(layout: SessionLayout | null): SessionLayout | null {
  if (!layout) return null;
  const normalizePane = (current: SessionLayout['left']) => ({
    ...current,
    workspaceId:
      current.workspaceId === INCOGNITO_WORKSPACE_ID ? DEFAULT_WORKSPACE_ID : current.workspaceId,
  });
  return { ...layout, left: normalizePane(layout.left), right: normalizePane(layout.right) };
}

export function restoreWindowSession(ctx: AppContext, windowId: number): void {
  ctx.sessionWindowId = windowId;
  const raw = ctx.settingsManager.get(SESSION_KEY);
  const record = recordSchema.safeParse(raw);
  if (raw != null && !record.success) ctx.sessionRecoveryBackup = withoutIncognitoTabs(raw);
  const legacy = ctx.settingsManager.get('session.lastTabs');
  const recoverable = z.object({ tabs: z.array(z.unknown()) }).safeParse(raw);
  const entries = record.success
    ? record.data.tabs
    : recoverable.success
      ? recoverable.data.tabs
      : Array.isArray(legacy)
        ? (legacy as unknown[])
        : [];
  const restoreDefault = ctx.settingsManager.get('startup.restoreTabs') === true;
  const pending = ctx.pendingWorkspaceTabs;
  for (const entry of entries) {
    const parsed = tabSchema.safeParse(entry);
    if (!parsed.success) continue;
    const { workspaceId, ...tab } = parsed.data;
    if (
      workspaceId === INCOGNITO_WORKSPACE_ID ||
      !restorableUrl(tab.url) ||
      !ctx.workspaceRegistry.has(workspaceId)
    )
      continue;
    if (workspaceId === DEFAULT_WORKSPACE_ID && !restoreDefault) continue;
    const list = pending.get(workspaceId) ?? [];
    list.push(tab);
    pending.set(workspaceId, list);
  }

  const layout = record.success ? record.data.layout : null;
  if (layout) {
    for (const pane of [layout.left, layout.right]) {
      if (
        pane.workspaceId === INCOGNITO_WORKSPACE_ID ||
        !ctx.workspaceRegistry.has(pane.workspaceId)
      )
        pane.workspaceId = DEFAULT_WORKSPACE_ID;
    }
    if (!layout.enabled) layout.focusedPane = 'left';
    ctx.sessionLayout = layout;
    setSplitLayout({ enabled: layout.enabled, ratio: layout.ratio }, windowId);
    setFocusedPane(windowId, layout.focusedPane);
    for (const paneId of ['left', 'right'] as const) {
      const sidebar = layout[paneId].sidebar;
      setLayoutState({ rightWidth: sidebar.expanded ? sidebar.width : 44 }, paneId, windowId);
    }
  }

  const paneId = layout?.focusedPane ?? 'left';
  ctx.pendingWorkspaceTabs.delete(INCOGNITO_WORKSPACE_ID);
  const workspaceId = layout?.enabled ? layout[paneId].workspaceId : DEFAULT_WORKSPACE_ID;
  const saved = pending.get(workspaceId) ?? [];
  const otherPane = paneId === 'left' ? 'right' : 'left';
  const shared = layout?.enabled && workspaceId === layout[otherPane].workspaceId;
  const current = shared ? saved.filter((tab) => tab.paneId !== otherPane) : saved;
  // 只有同工作区的另一栏需要从当前队列剔除。其余工作区完整保留待恢复。
  try {
    const activeTabId = restoreSavedTabs(ctx.tabManager, current, windowId, workspaceId, paneId);
    if (activeTabId !== null || current.length > 0) {
      // activeTabId !== null：正常恢复（有活动页）。
      // activeTabId === null && current.length > 0：保存的全部标签均为冷冻态
      //   （2026-11-29 冷冻语义：恢复不加载页面、不参与活动页选择）——
      //   restoreSavedTabs 已创建全部标签，此处不得再新建 newtab 兜底：
      //   否则每轮启动都会多出一个新标签页，且 pending 条目残留与下一轮
      //   保存合并后导致同批标签重复恢复、逐次翻倍（2026-12-01 遗留问题）。
      const deferred = shared ? saved.filter((tab) => tab.paneId === otherPane) : [];
      if (deferred.length) pending.set(workspaceId, deferred);
      else pending.delete(workspaceId);
      return;
    }
  } catch (error) {
    log.warn('Failed to restore startup tabs', { error: String(error) });
    if (raw != null) ctx.sessionRecoveryBackup = withoutIncognitoTabs(raw);
    setSplitLayout({ enabled: false }, windowId);
    ctx.sessionLayout = null;
  }

  ctx.tabManager.create({
    windowId,
    workspaceId: ctx.sessionLayout?.enabled ? workspaceId : DEFAULT_WORKSPACE_ID,
    paneId: ctx.sessionLayout?.enabled ? paneId : 'left',
    url: 'urchin://newtab',
    active: true,
  });
}

export function saveWindowSession(ctx: AppContext): void {
  const live = ctx.tabManager.query({}).filter((tab) => {
    if (tab.workspaceId === INCOGNITO_WORKSPACE_ID) return false;
    if (!restorableUrl(tab.url)) return false;
    // 网页进程已销毁的僵尸记录不入档（2026-12-01「标签关不掉」修复配套）：
    // 这类标签已无可展示内容，若写进 session.window，下次启动会把它原样恢复，
    // 等于把「关不掉的标签」永久固化到会话里。正常关闭路径已不会再产生这种
    // 记录（remove() 容错 + destroyed 自愈摘除），此处兜住「自愈尚未触发时
    // 恰好退出」的窗口期。冷冻标签句柄仍可用，照常持久化（既有行为不变）。
    return ctx.tabManager.isTabAlive(tab.id);
  });
  const tabs: (SavedWorkspaceTab & { workspaceId: string })[] = live.map((tab) => {
    const primary = ctx.sessionWindowId == null || tab.windowId === ctx.sessionWindowId;
    return {
      workspaceId: tab.workspaceId ?? DEFAULT_WORKSPACE_ID,
      url: tab.url,
      title: tab.title,
      active: primary && tab.active,
      paneId: primary ? tab.paneId : undefined,
      // 固定/冷冻仅在为真时写入（false 缺省，保持旧记录形状不变）
      ...(tab.pinned ? { pinned: true } : {}),
      ...(tab.frozen ? { frozen: true } : {}),
    };
  });
  for (const [workspaceId, pending] of ctx.pendingWorkspaceTabs ?? []) {
    if (workspaceId === INCOGNITO_WORKSPACE_ID) continue;
    tabs.push(...pending.map((tab) => ({ ...tab, workspaceId })));
  }
  if (ctx.sessionRecoveryBackup != null) {
    ctx.settingsManager.set(
      'session.windowRecovery',
      withoutIncognitoTabs(ctx.sessionRecoveryBackup),
    );
  }
  ctx.settingsManager.set('session.window', {
    version: 1,
    layout: persistentLayout(ctx.sessionLayout),
    tabs,
  });
}

/**
 * 窗口销毁路径的会话保存（2026-12-01）。
 *
 * 点 ✕ 关闭窗口的退出路径中，窗口销毁（closed → window-closed）先于
 * before-quit 清空 TabManager 全部标签——本函数由 view-integration 的
 * onBeforeWindowTabsRelease 回调在 removeWindowTabs 之前调用，此刻 Tab
 * 记录仍在内存，可保存完整标签；随后置 ctx.sessionSavedOnWindowClose，
 * performCleanup 据此跳过二次保存（彼时 query({}) 已为空，再保存会把
 * session.window 覆盖为空集合，重启后右侧边栏标签丢失）。
 *
 * 保存失败不得抛出：window-closed 回调异常会沿 Electron closed 监听传播，
 * 并阻断紧随其后的 removeWindowTabs——窗口已销毁而标签 Map 残留会形成
 * 僵尸态（分区保护误判、无窗口可展示）。失败时仅告警、不置标志，
 * performCleanup 的兜底保存仍会执行。
 */
export function saveWindowSessionOnWindowClose(ctx: AppContext): void {
  if (ctx.isCleaningUp) return;
  try {
    saveWindowSession(ctx);
    ctx.sessionSavedOnWindowClose = true;
  } catch (error) {
    log.warn('save session on window close failed', { error: String(error) });
  }
}
