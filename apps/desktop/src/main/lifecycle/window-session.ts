import {
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
  sessionLayoutSchema,
  type SessionLayout,
} from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';
import { z } from 'zod';
import type { AppContext } from '../bootstrap/app-context';
import type { CreateWindowOptions } from '../windows/types';
import { setFocusedPane, setLayoutState, setSplitLayout } from '../tabs/view-integration';
import { restoreSavedTabs, type SavedWorkspaceTab } from '../workspaces/restore-tabs';

const log = createLogger('window-session');
const SESSION_KEY = 'session.window';

/**
 * 恢复的窗口数上限（2026-12-03 多窗口还原）：防损坏 / 循环追加的快照
 * 在启动期创建大量窗口拖垮机器；超出部分的标签并入主窗口 pending 懒恢复。
 */
const MAX_RESTORE_WINDOWS = 8;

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

/** 次窗口几何（v2，仅快照内非主窗口记录；主窗口几何走 window.bounds 既有机制）。 */
const windowBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(200),
  height: z.number().int().min(120),
});

/**
 * v2 的单窗口条目。`windowId` 是**快照内序号**（1 = 主窗口），不是运行时
 * windowId——运行时 id 每轮自增，跨启动不可比；恢复时由序号映射到本轮窗口。
 */
const savedWindowSchema = z.object({
  windowId: z.number().int().min(1).catch(1),
  bounds: windowBoundsSchema.optional().catch(undefined),
  layout: sessionLayoutSchema.nullable().catch(null).optional(),
  /** 启动落点工作区（跨工作区 active 现场还原，2026-12-03）。 */
  focusedWorkspaceId: z.string().min(1).catch(DEFAULT_WORKSPACE_ID),
  // 逐条 safeParse（与 v1 恢复路径同口径），单条脏数据不拖垮整窗口。
  tabs: z.array(z.unknown()),
});

const recordV2Schema = z.object({
  version: z.literal(2),
  /** 保存时最后聚焦的窗口（快照序号）；恢复后聚焦对应窗口。 */
  lastFocusedWindow: z.number().int().min(1).nullable().catch(null),
  windows: z.array(savedWindowSchema).max(MAX_RESTORE_WINDOWS),
});

/** v1（单窗口）旧格式：降级读，形状见原实现（layout + 扁平 tabs）。 */
const recordSchema = z.object({
  version: z.literal(1),
  layout: sessionLayoutSchema.nullable(),
  tabs: z.array(tabSchema),
});

interface NormalizedWindowEntry {
  /** 快照内序号（1 = 主窗口）。 */
  readonly ordinal: number;
  readonly bounds?: { x: number; y: number; width: number; height: number };
  readonly layout: SessionLayout | null;
  readonly focusedWorkspaceId: string;
  readonly tabs: readonly unknown[];
}

interface NormalizedSessionRecord {
  readonly windows: readonly NormalizedWindowEntry[];
  readonly lastFocusedWindow: number | null;
}

function restorableUrl(url: string): boolean {
  return !['urchin://ai', 'urchin://workspaces', 'urchin://genoffice'].some((prefix) =>
    url.startsWith(prefix),
  );
}

/** v1 记录的落点推导：启用双栏时取焦点栏工作区，否则默认工作区（v2 之前的口径）。 */
function focusedFromLayout(layout: SessionLayout | null): string {
  return layout?.enabled ? layout[layout.focusedPane].workspaceId : DEFAULT_WORKSPACE_ID;
}

function withoutIncognitoTabs(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const strip = (tabs: readonly unknown[]): readonly unknown[] =>
    tabs.filter(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        (entry as Record<string, unknown>).workspaceId !== INCOGNITO_WORKSPACE_ID,
    );
  if (Array.isArray(record.windows)) {
    // v2：逐窗口剥离无痕标签，剥空的窗口整条丢弃（空窗口无恢复价值）。
    const windows = (record.windows as unknown[])
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
      .map((entry) => (Array.isArray(entry.tabs) ? { ...entry, tabs: strip(entry.tabs) } : entry))
      .filter((entry) => Array.isArray(entry.tabs) && entry.tabs.length > 0);
    return { ...record, windows };
  }
  if (!Array.isArray(record.tabs)) return value;
  return { ...record, tabs: strip(record.tabs) };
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

/**
 * 解析 session.window：v2（多窗口）→ v1（单窗口，包装成单窗口 v2 形状）→
 * recoverable {tabs} → legacy session.lastTabs 数组。任何形状都归一为
 * NormalizedSessionRecord，恢复逻辑只面对一种结构。
 */
function parseSessionRecord(raw: unknown, legacy: unknown): NormalizedSessionRecord {
  const v2 = recordV2Schema.safeParse(raw);
  if (v2.success) {
    return {
      windows: v2.data.windows.map((win, index) => ({
        ordinal: win.windowId || index + 1,
        ...(win.bounds ? { bounds: win.bounds } : {}),
        layout: win.layout ?? null,
        focusedWorkspaceId: win.focusedWorkspaceId,
        tabs: win.tabs,
      })),
      lastFocusedWindow: v2.data.lastFocusedWindow ?? null,
    };
  }
  const v1 = recordSchema.safeParse(raw);
  if (v1.success) {
    return {
      windows: [
        {
          ordinal: 1,
          layout: v1.data.layout,
          focusedWorkspaceId: focusedFromLayout(v1.data.layout),
          tabs: v1.data.tabs,
        },
      ],
      lastFocusedWindow: 1,
    };
  }
  const recoverable = z.object({ tabs: z.array(z.unknown()) }).safeParse(raw);
  const tabs = recoverable.success
    ? recoverable.data.tabs
    : Array.isArray(legacy)
      ? (legacy as unknown[])
      : [];
  return {
    windows: [{ ordinal: 1, layout: null, focusedWorkspaceId: DEFAULT_WORKSPACE_ID, tabs }],
    lastFocusedWindow: 1,
  };
}

/**
 * 恢复单个窗口的标签现场（主窗口与重建的次窗口共用）。
 *
 * @param ctx AppContext
 * @param entry 快照内该窗口的条目
 * @param runtimeWindowId 本轮运行时窗口 id（entry.ordinal 的映射目标）
 * @param isPrimary 是否主窗口（layout 持久化 / setSplitLayout 只作用于主窗口）
 * @param restoreDefault startup.restoreTabs 开关（默认工作区门控）
 * @param raw 原始快照（恢复失败时写 sessionRecoveryBackup）
 */
function restoreWindowEntry(
  ctx: AppContext,
  entry: NormalizedWindowEntry,
  runtimeWindowId: number,
  isPrimary: boolean,
  restoreDefault: boolean,
  raw: unknown,
): void {
  const pending = ctx.pendingWorkspaceTabs;
  for (const item of entry.tabs) {
    const parsed = tabSchema.safeParse(item);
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
    // 归属窗口（2026-12-03 多窗口还原）：恢复期统一改写为本轮运行时 windowId，
    // workspace.restoreTabs 只在本窗口请求时消费（workspaces/register-handlers），
    // 保存时合并进主窗口的 pending 不带归属（旧口径：任何窗口可触发）。
    list.push({ ...tab, windowId: runtimeWindowId });
    pending.set(workspaceId, list);
  }

  let layout: SessionLayout | null = null;
  if (isPrimary && entry.layout) {
    layout = entry.layout;
    for (const pane of [layout.left, layout.right]) {
      if (
        pane.workspaceId === INCOGNITO_WORKSPACE_ID ||
        !ctx.workspaceRegistry.has(pane.workspaceId)
      )
        pane.workspaceId = DEFAULT_WORKSPACE_ID;
    }
    if (!layout.enabled) layout.focusedPane = 'left';
    ctx.sessionLayout = layout;
    setSplitLayout({ enabled: layout.enabled, ratio: layout.ratio }, runtimeWindowId);
    setFocusedPane(runtimeWindowId, layout.focusedPane);
    for (const paneId of ['left', 'right'] as const) {
      const sidebar = layout[paneId].sidebar;
      setLayoutState(
        { rightWidth: sidebar.expanded ? sidebar.width : 44 },
        paneId,
        runtimeWindowId,
      );
    }
  }

  ctx.pendingWorkspaceTabs.delete(INCOGNITO_WORKSPACE_ID);
  const paneId = isPrimary && layout?.enabled ? layout.focusedPane : 'left';
  // 落点工作区（跨工作区 active 现场还原）：v2 用保存时的 focusedWorkspaceId，
  // v1 / legacy 归一化时已按原口径推导，行为不变。非法值回退默认工作区。
  let workspaceId = entry.focusedWorkspaceId;
  if (workspaceId === INCOGNITO_WORKSPACE_ID || !ctx.workspaceRegistry.has(workspaceId)) {
    workspaceId = DEFAULT_WORKSPACE_ID;
  }
  const all = pending.get(workspaceId) ?? [];
  const saved = all.filter((tab) => tab.windowId === undefined || tab.windowId === runtimeWindowId);
  const otherPane = paneId === 'left' ? 'right' : 'left';
  const shared =
    isPrimary && layout?.enabled === true && workspaceId === layout[otherPane].workspaceId;
  const current = shared ? saved.filter((tab) => tab.paneId !== otherPane) : saved;
  // 只有同工作区的另一栏需要从当前队列剔除。其余工作区完整保留待恢复。
  try {
    const activeTabId = restoreSavedTabs(
      ctx.tabManager,
      current,
      runtimeWindowId,
      workspaceId,
      paneId,
    );
    if (activeTabId !== null || current.length > 0) {
      // activeTabId !== null：正常恢复（有活动页）。
      // activeTabId === null && current.length > 0：保存的全部标签均为冷冻态
      //   （2026-11-29 冷冻语义：恢复不加载页面、不参与活动页选择）——
      //   restoreSavedTabs 已创建全部标签，此处不得再新建 newtab 兜底：
      //   否则每轮启动都会多出一个新标签页，且 pending 条目残留与下一轮
      //   保存合并后导致同批标签重复恢复、逐次翻倍（2026-12-01 遗留问题）。
      // 消费只针对本窗口的条目；其他窗口的条目与其（共享工作区时）本窗口
      // 另一栏的 deferred 条目保留，待各自触发（2026-12-03 多窗口口径）。
      const keep = all.filter((tab) => {
        if (tab.windowId !== undefined && tab.windowId !== runtimeWindowId) return true;
        return Boolean(shared && tab.paneId === otherPane);
      });
      if (keep.length) pending.set(workspaceId, keep);
      else pending.delete(workspaceId);
      return;
    }
  } catch (error) {
    log.warn('Failed to restore startup tabs', {
      error: String(error),
      windowId: runtimeWindowId,
      workspaceId,
    });
    if (raw != null) ctx.sessionRecoveryBackup = withoutIncognitoTabs(raw);
    if (isPrimary) {
      setSplitLayout({ enabled: false }, runtimeWindowId);
      ctx.sessionLayout = null;
    }
  }

  ctx.tabManager.create({
    windowId: runtimeWindowId,
    workspaceId,
    paneId,
    url: 'urchin://newtab',
    active: true,
  });
}

export function restoreWindowSession(ctx: AppContext, windowId: number): void {
  ctx.sessionWindowId = windowId;
  const raw = ctx.settingsManager.get(SESSION_KEY);
  const legacy = ctx.settingsManager.get('session.lastTabs');
  const v2 = recordV2Schema.safeParse(raw);
  const v1 = recordSchema.safeParse(raw);
  // 与 v1 行为一致：原始记录形状不可解析（v2 / v1 均失败）时留档 recovery，
  // 即使 recoverable / legacy 降级路径仍能恢复出标签。
  if (raw != null && !v2.success && !v1.success)
    ctx.sessionRecoveryBackup = withoutIncognitoTabs(raw);
  const normalized = parseSessionRecord(raw, legacy);
  const restoreDefault = ctx.settingsManager.get('startup.restoreTabs') === true;

  const primary = normalized.windows[0];
  if (primary) restoreWindowEntry(ctx, primary, windowId, true, restoreDefault, raw);

  // 次窗口重建（2026-12-03 多窗口还原）：主窗口现场就绪后，按快照序号逐一
  // 重建窗口并恢复其标签。窗口创建走与主窗口同一 WindowManager 工厂，几何
  // 用保存时的 normalBounds；主窗口几何不在此处恢复（走 window.bounds 机制，
  // 避免两套记忆互相覆盖）。上限 MAX_RESTORE_WINDOWS，创建失败即止（后续
  // 窗口无从映射，继续只会错配归属）。
  const runtimeWindowIds: number[] = [windowId];
  for (
    let index = 1;
    index < normalized.windows.length && index < MAX_RESTORE_WINDOWS;
    index += 1
  ) {
    const entry = normalized.windows[index]!;
    const opts: CreateWindowOptions = entry.bounds ? { ...entry.bounds } : {};
    let runtimeId: number;
    try {
      const created = ctx.windowManager?.createWindow?.(opts);
      if (!created) break;
      runtimeId = created.id;
    } catch (error) {
      log.warn('failed to recreate saved window', {
        error: String(error),
        ordinal: entry.ordinal,
      });
      break;
    }
    runtimeWindowIds[index] = runtimeId;
    restoreWindowEntry(ctx, entry, runtimeId, false, restoreDefault, raw);
  }

  // 聚焦保存时最后活动的窗口（快照序号 → 本轮运行时窗口）。
  const lastFocused = normalized.lastFocusedWindow;
  if (lastFocused != null) {
    const runtimeId = runtimeWindowIds[lastFocused - 1];
    if (runtimeId !== undefined && runtimeId !== windowId) {
      const win = ctx.windowManager?.getWindow?.(runtimeId)?.browserWindow;
      win?.focus?.();
    }
  }
}

/** 保存时最后聚焦窗口（AppContext.sessionFocusedWindowId，index.ts 焦点监听维护）。 */
function lastFocusedOrdinal(orderedIds: readonly number[], focused: number | null): number | null {
  if (focused == null) return null;
  const ordinal = orderedIds.indexOf(focused) + 1;
  return ordinal >= 1 ? ordinal : null;
}

/** 窗口落点工作区：焦点栏（主窗口有 layout 时）活动标签 → 任意活动标签 → 默认。 */
function focusedWorkspaceIdOf(
  ctx: AppContext,
  tabs: readonly { active: boolean; paneId: string; workspaceId?: string }[],
  isPrimary: boolean,
): string {
  const layout = isPrimary ? ctx.sessionLayout : null;
  if (layout?.enabled) {
    const pane = layout.focusedPane;
    const active =
      tabs.find((tab) => tab.active && tab.paneId === pane) ?? tabs.find((tab) => tab.active);
    return active?.workspaceId ?? layout[pane].workspaceId;
  }
  const active = tabs.find((tab) => tab.active);
  return active?.workspaceId ?? DEFAULT_WORKSPACE_ID;
}

/** 次窗口几何（normalBounds；最小化/最大化时 Electron 返回还原尺寸）。 */
function normalBoundsOf(
  ctx: AppContext,
  windowId: number,
): { x: number; y: number; width: number; height: number } | null {
  try {
    const bounds = ctx.windowManager?.getWindow?.(windowId)?.browserWindow?.getNormalBounds?.();
    if (!bounds) return null;
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return null;
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
  } catch {
    return null;
  }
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
  // 按窗口分组（2026-12-03 多窗口还原）：每窗口各自记录活动页（v1 只记
  // sessionWindowId 一个窗口的 active，第二个窗口的活动现场在保存侧即丢失）。
  // 快照缺 windowId 的条目（旧 mock / 异常路径）归并到主窗口键，防 undefined 键。
  const byWindow = new Map<number, typeof live>();
  const declared = ctx.sessionWindowId ?? null;
  for (const tab of live) {
    const key = tab.windowId ?? declared ?? 0;
    const list = byWindow.get(key) ?? [];
    list.push(tab);
    byWindow.set(key, list);
  }
  // 排序：主窗口（ctx.sessionWindowId）在前，其余按运行时 windowId 升序，
  // 保证快照序号稳定（1 = 主窗口）。sessionWindowId 无效 / 未设时按最小
  // windowId 兜底（与恢复侧「快照 windows[0] = 主窗口」语义一致）。
  const ids = [...byWindow.keys()];
  const primaryId =
    declared != null && ids.includes(declared) ? declared : (ids.sort((a, b) => a - b)[0] ?? null);
  const orderedIds = ids.sort((a, b) => (a === primaryId ? -1 : b === primaryId ? 1 : a - b));
  const windows = orderedIds.map((windowId, index) => {
    const isPrimary = windowId === primaryId;
    const tabs = (byWindow.get(windowId) ?? []).map((tab) => ({
      workspaceId: tab.workspaceId ?? DEFAULT_WORKSPACE_ID,
      url: tab.url,
      title: tab.title,
      active: tab.active,
      paneId: tab.paneId,
      // 固定/冷冻仅在为真时写入（false 缺省，保持旧记录形状不变）
      ...(tab.pinned ? { pinned: true } : {}),
      ...(tab.frozen ? { frozen: true } : {}),
    }));
    const entry: Record<string, unknown> = {
      windowId: index + 1,
      focusedWorkspaceId: focusedWorkspaceIdOf(ctx, byWindow.get(windowId) ?? [], isPrimary),
      ...(isPrimary
        ? { layout: persistentLayout(ctx.sessionLayout) }
        : normalBoundsOf(ctx, windowId)
          ? { bounds: normalBoundsOf(ctx, windowId) }
          : {}),
      tabs,
    };
    return entry;
  });
  // pending 合并：未恢复的懒恢复条目并入主窗口（序号 1）且**不带窗口归属**，
  // 与旧口径一致——任何窗口触发该工作区的懒恢复都可以消费。
  const pendingMerged: (SavedWorkspaceTab & { workspaceId: string })[] = [];
  for (const [workspaceId, pending] of ctx.pendingWorkspaceTabs ?? []) {
    if (workspaceId === INCOGNITO_WORKSPACE_ID) continue;
    for (const tab of pending) {
      const rest: SavedWorkspaceTab & { windowId?: number } = { ...tab };
      delete rest.windowId;
      pendingMerged.push({ ...rest, workspaceId });
    }
  }
  if (pendingMerged.length > 0) {
    const primary = windows[0] as { tabs: unknown[] } | undefined;
    if (primary) primary.tabs.push(...pendingMerged);
    else
      windows.push({
        windowId: 1,
        focusedWorkspaceId: DEFAULT_WORKSPACE_ID,
        layout: persistentLayout(ctx.sessionLayout),
        tabs: pendingMerged,
      });
  }
  if (ctx.sessionRecoveryBackup != null) {
    ctx.settingsManager.set(
      'session.windowRecovery',
      withoutIncognitoTabs(ctx.sessionRecoveryBackup),
    );
  }
  ctx.settingsManager.set('session.window', {
    version: 2,
    lastFocusedWindow: lastFocusedOrdinal(orderedIds, ctx.sessionFocusedWindowId ?? null),
    windows,
  });
}

/**
 * 窗口销毁路径的会话保存（2026-12-01；多窗口语义 2026-12-03 修订）。
 *
 * 点 ✕ 关闭窗口的退出路径中，窗口销毁（closed → window-closed）先于
 * before-quit 清空 TabManager 全部标签——本函数由 view-integration 的
 * onBeforeWindowTabsRelease 回调在 removeWindowTabs 之前调用，此刻 Tab
 * 记录仍在内存，可保存完整标签；随后置 ctx.sessionSavedOnWindowClose，
 * performCleanup 据此跳过二次保存（彼时 query({}) 已为空，再保存会把
 * session.window 覆盖为空集合，重启后右侧边栏标签丢失）。
 *
 * 多窗口修订：**只有最后一个窗口关闭才置标志**。先关掉一个窗口时其余窗口
 * 的标签仍在变化，此时置标志会让托盘退出路径的兜底保存被跳过（状态丢失）。
 * 本回调执行时 WindowManager 已摘除正关闭的窗口，getAllWindows().length
 * 为 0 即最后一个；windowManager 缺失（单测替身）按最后一个处理。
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
    const remaining = ctx.windowManager?.getAllWindows?.().length;
    if (remaining === undefined || remaining === 0) ctx.sessionSavedOnWindowClose = true;
  } catch (error) {
    log.warn('save session on window close failed', { error: String(error) });
  }
}
