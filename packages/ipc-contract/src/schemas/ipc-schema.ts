/**
 * @urchin/ipc-contract · zod schema 单一真源
 *
 * 依据：契约 B §3 ipcSchema
 * 命名规则：`<域>.<动作>`，例如 `tab.create` / `tab.close`。
 * 每个调用含 req（入参）与 res（出参）双向 zod 校验，
 * 防 AI 协作 schema 漂移（AGENTS.md §六 项目特化审查点）。
 */
import { z } from 'zod';
import { calendarChannels } from './calendar';

// ============================================================================
// 基础类型
// ============================================================================

/** TabId：单调递增正整数，主进程分配。 */
export const tabIdSchema = z.number().int().positive();
export type TabId = z.infer<typeof tabIdSchema>;

/** WindowId：主进程分配的窗口标识。 */
export const windowIdSchema = z.number().int().positive();
export type WindowId = z.infer<typeof windowIdSchema>;

/** URL 字符串：非空，长度上限 8192（防止异常输入）。 */
export const urlSchema = z.string().min(1).max(8192);
export type Url = z.infer<typeof urlSchema>;

/** 标题字符串：允许空字符串，长度上限 4096。 */
export const titleSchema = z.string().max(4096);
export type Title = z.infer<typeof titleSchema>;

// ============================================================================
// Workspace 域（工作区 = 持久化 session 分区，TP7）
// ============================================================================

/**
 * 工作区 ID：'default'（默认工作区，使用默认 session）或随机 uuid（自定义工作区）。
 * 只允许小写字母/数字/连字符，渲染层只传 id，partition 由主进程解析。
 */
export const workspaceIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/);
export type WorkspaceId = z.infer<typeof workspaceIdSchema>;

/** 默认工作区 ID：对应 session.defaultSession，名称固定且不可删除。 */
export const DEFAULT_WORKSPACE_ID = 'default';
export const DEFAULT_WORKSPACE_NAME = '默认工作区';

/** 无痕工作区 ID：独立内存 session，名称固定、不可删除、不恢复标签。 */
export const INCOGNITO_WORKSPACE_ID = 'incognito';
export const INCOGNITO_WORKSPACE_NAME = '无痕工作区';

/** 工作区主题色（首字头像/选项卡高亮用，渲染层映射为 Tailwind 色板）。 */
export const workspaceColorSchema = z.enum(['blue', 'green', 'amber', 'rose', 'violet', 'cyan']);
export type WorkspaceColor = z.infer<typeof workspaceColorSchema>;

export const WORKSPACE_ICON_MAX_LENGTH = 200_000;
export const workspaceIconSchema = z
  .string()
  .max(WORKSPACE_ICON_MAX_LENGTH)
  .refine(
    (value) => /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value),
    '工作区图标格式无效',
  );

/** 工作区元数据（非敏感，存 Settings；Cookie/存储由 Chromium 分区自动落盘）。 */
export const workspaceSchema = z.object({
  id: workspaceIdSchema,
  name: z.string().trim().min(1).max(32),
  color: workspaceColorSchema,
  icon: workspaceIconSchema.optional(),
  isDefault: z.boolean().default(false),
  createdAt: z.number().int().nonnegative(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

// ============================================================================
// Tab 域
// ============================================================================

/** Tab 快照：渲染层 store 镜像的最小完整状态。 */
export const tabSnapshotSchema = z.object({
  id: tabIdSchema,
  windowId: windowIdSchema,
  url: urlSchema,
  title: titleSchema.default(''),
  favicon: z.string().optional(),
  /** 所属工作区（TP7）：决定标签使用的 session 分区（默认 default = 默认 session）。 */
  workspaceId: workspaceIdSchema.default(DEFAULT_WORKSPACE_ID),
  active: z.boolean().default(false),
  loading: z.boolean().default(false),
  canGoBack: z.boolean().default(false),
  canGoForward: z.boolean().default(false),
  crashed: z.boolean().default(false),
  indexInWindow: z.number().int().nonnegative().default(0),
  /** 视图类型（阶段 2 GenOffice 融合）：browser = 网页 BrowserView；
   *  genoffice = GenOffice 编辑器 WebContentsView（地址栏隐藏、脏标记生效）。 */
  viewKind: z.enum(['browser', 'genoffice']).default('browser'),
  /** 编辑器未保存修改标记（仅 genoffice 标签有意义）。 */
  dirty: z.boolean().default(false),
  /** 所属栏（双栏布局；缺省视为 left，单栏等价） */
  paneId: z.enum(['left', 'right']).optional(),
  /**
   * 固定（2026-11-29 用户指令）：固定标签不可拖拽、不可关闭；
   * 与 frozen 互斥（主进程 setPinned/setFrozen 强制）。
   */
  pinned: z.boolean().default(false),
  /**
   * 冷冻：不可拖拽/关闭/激活，渲染进程已休眠以释放内存；
   * 解冻时重新加载并激活。与 pinned 互斥。
   */
  frozen: z.boolean().default(false),
  /**
   * 维护豁免（2026-12-05 用户指令）：左侧栏功能按钮区页面（内部页 / genoffice /
   * pi、dsh 等功能服务标签）豁免冷冻与内存释放。渲染层据此隐藏「冷冻」入口
   * 并把它排除在「全部冷冻」判定之外。
   */
  maintenanceExempt: z.boolean().optional(),
  /**
   * 冷冻前静态快照（2026-12-05）：解冻加载期间渲染层显示占位图，
   * 页面加载完成（did-finish-load / did-fail-load）后由主进程清空。
   */
  frozenSnapshot: z.string().optional(),
});
export type TabSnapshot = z.infer<typeof tabSnapshotSchema>;

export const tabCreateReqSchema = z.object({
  windowId: windowIdSchema,
  url: urlSchema.default('about:blank'),
  active: z.boolean().default(true),
  index: z.number().int().nonnegative().optional(),
  /** 目标工作区（可选；未传时主进程继承窗口活动标签的工作区，无活动则默认工作区）。 */
  workspaceId: workspaceIdSchema.optional(),
  /** 目标栏（双栏布局；缺省视为 left，单栏等价） */
  paneId: z.enum(['left', 'right']).optional(),
});
export type TabCreateReq = z.infer<typeof tabCreateReqSchema>;

export const tabCreateResSchema = z.object({
  tab: tabSnapshotSchema,
});
export type TabCreateRes = z.infer<typeof tabCreateResSchema>;

export const tabCloseReqSchema = z.object({
  tabId: tabIdSchema,
});
export type TabCloseReq = z.infer<typeof tabCloseReqSchema>;

export const tabCloseResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
  /** 阶段 2：关闭守卫取消时为 false（标签保留）；缺省 true 保持旧契约兼容。 */
  closed: z.boolean().default(true),
});
export type TabCloseRes = z.infer<typeof tabCloseResSchema>;

export const tabListReqSchema = z.object({
  windowId: windowIdSchema.optional(),
  focused: z.boolean().optional(),
});
export type TabListReq = z.infer<typeof tabListReqSchema>;

export const tabListResSchema = z.object({
  tabs: z.array(tabSnapshotSchema),
});
export type TabListRes = z.infer<typeof tabListResSchema>;

export const tabSetActiveReqSchema = z.object({
  paneId: z.enum(['left', 'right']).optional(),
  tabId: tabIdSchema,
});
export type TabSetActiveReq = z.infer<typeof tabSetActiveReqSchema>;

export const tabSetActiveResSchema = z.object({
  tab: tabSnapshotSchema,
});
export type TabSetActiveRes = z.infer<typeof tabSetActiveResSchema>;

// --- tab.setPinned / tab.setFrozen（2026-11-29 用户指令：固定/冷冻标签） ---
// 目标标签不存在时主进程抛 NOT_FOUND（与 tab.reload 一致）；
// 固定/冷冻互斥由 TabManager 强制（设一个自动清除另一个）。

export const tabSetPinnedReqSchema = z.object({
  tabId: tabIdSchema,
  pinned: z.boolean(),
});
export type TabSetPinnedReq = z.infer<typeof tabSetPinnedReqSchema>;

export const tabSetPinnedResSchema = z.object({
  ok: z.literal(true),
});
export type TabSetPinnedRes = z.infer<typeof tabSetPinnedResSchema>;

export const tabSetFrozenReqSchema = z.object({
  tabId: tabIdSchema,
  frozen: z.boolean(),
});
export type TabSetFrozenReq = z.infer<typeof tabSetFrozenReqSchema>;

export const tabSetFrozenResSchema = z.object({
  ok: z.literal(true),
});
export type TabSetFrozenRes = z.infer<typeof tabSetFrozenResSchema>;

export const tabReloadReqSchema = z.object({
  tabId: tabIdSchema,
  ignoreCache: z.boolean().default(false),
});
export type TabReloadReq = z.infer<typeof tabReloadReqSchema>;

export const tabReloadResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
});
export type TabReloadRes = z.infer<typeof tabReloadResSchema>;

export const tabGoBackReqSchema = z.object({
  tabId: tabIdSchema,
});
export type TabGoBackReq = z.infer<typeof tabGoBackReqSchema>;

export const tabGoBackResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
});
export type TabGoBackRes = z.infer<typeof tabGoBackResSchema>;

export const tabGoForwardReqSchema = z.object({
  tabId: tabIdSchema,
});
export type TabGoForwardReq = z.infer<typeof tabGoForwardReqSchema>;

export const tabGoForwardResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
});
export type TabGoForwardRes = z.infer<typeof tabGoForwardResSchema>;

export const tabLoadUrlReqSchema = z.object({
  tabId: tabIdSchema,
  url: urlSchema,
});
export type TabLoadUrlReq = z.infer<typeof tabLoadUrlReqSchema>;

export const tabLoadUrlResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
  url: urlSchema,
});
export type TabLoadUrlRes = z.infer<typeof tabLoadUrlResSchema>;

export const tabStopReqSchema = z.object({
  tabId: tabIdSchema,
});
export type TabStopReq = z.infer<typeof tabStopReqSchema>;

export const tabStopResSchema = z.object({
  ok: z.literal(true),
  tabId: tabIdSchema,
});
export type TabStopRes = z.infer<typeof tabStopResSchema>;

// 标签页网页快照（工作区总览页缩略图）。dataUrl 为 PNG data URL；抓取失败/空白时返回 null
//（渲染层降级显示 favicon+标题）。缩略图为“display-only hint”，失败不影响功能。
export const tabCaptureThumbnailReqSchema = z.object({
  tabId: tabIdSchema,
});
export type TabCaptureThumbnailReq = z.infer<typeof tabCaptureThumbnailReqSchema>;

export const tabCaptureThumbnailResSchema = z.object({
  tabId: tabIdSchema,
  dataUrl: z.string().nullable(),
});
export type TabCaptureThumbnailRes = z.infer<typeof tabCaptureThumbnailResSchema>;

// 标签拖出窗口拖拽看护（2026-11-13 拖出可拖回）。渲染层在指针越过窗口边界时
// 调用 start 一次，此后 detach 决策移交主进程光标轮询：
// - 光标回到源窗口内（REENTER_MARGIN 内侧）→ 回发 `tab.detachDrag.reentered`
//   事件（拖回成立，渲染层恢复常规拖拽，窗内松手即无动作）；
// - 光标在窗外静止超时（视为松手）→ 主进程提交：开新窗口并关闭原标签，
//   回发 `tab.detachDrag.committed` 事件。
// 仅 http/https 标签可拖（渲染层已过滤）。
export const tabDetachDragStartReqSchema = z.object({
  tabId: tabIdSchema,
  url: urlSchema,
  /** 拖出标签携带的来源工作区（新窗口沿用，未传则默认工作区）。 */
  workspaceId: workspaceIdSchema.optional(),
});
export type TabDetachDragStartReq = z.infer<typeof tabDetachDragStartReqSchema>;
export const tabDetachDragStartResSchema = z.object({ ok: z.literal(true) });
export type TabDetachDragStartRes = z.infer<typeof tabDetachDragStartResSchema>;

/** 渲染层窗内松手时的明确取消（幂等：未在拖拽期为 no-op）。 */
export const tabDetachDragCancelReqSchema = z.object({}).default({});
export type TabDetachDragCancelReq = z.infer<typeof tabDetachDragCancelReqSchema>;
export const tabDetachDragCancelResSchema = z.object({ ok: z.literal(true) });
export type TabDetachDragCancelRes = z.infer<typeof tabDetachDragCancelResSchema>;

/**
 * 标签内存维护（2026-12-04 用户指令；悬浮球右键菜单、总览页工作区卡片与设置页共用）。
 *
 * 窗口级动作作用于**请求窗口内的全部工作区**（不跨窗口，避免误伤其它窗口的浏览现场）：
 * - close-all：关闭全部标签，固定标签按既有「不可关闭」规则保留；
 * - freeze-all：冷冻全部可冷冻标签（跳过活动/固定/已冷冻/正在播放音频/genoffice/总览页）；
 * - unfreeze-all：解冻窗口内全部已冷冻标签（与 freeze-all 互为一对，菜单按状态二选一）；
 * - release-idle：只结束闲置标签的渲染进程回收内存——**不置冷冻标识、不改变标签外观**，
 *   再次点击该标签时自动重新加载（与 frozen 的区别：frozen 需显式解冻且显示雪花）。
 *
 * 工作区级动作限定 `workspaceId`（总览页卡片右键，语义同标签冷冻）：
 * - freeze-workspace：冷冻该工作区内全部标签（含当前激活标签，激活标签最后处理）；
 * - unfreeze-workspace：解冻该工作区内全部已冷冻标签。
 */
export const tabMaintenanceActionSchema = z.enum([
  'close-all',
  'freeze-all',
  'unfreeze-all',
  'release-idle',
  'freeze-workspace',
  'unfreeze-workspace',
]);
export type TabMaintenanceAction = z.infer<typeof tabMaintenanceActionSchema>;

export const tabMaintenanceReqSchema = z
  .object({
    windowId: windowIdSchema,
    action: tabMaintenanceActionSchema,
    /** 工作区级动作（freeze-workspace / unfreeze-workspace）的目标工作区；窗口级动作省略 */
    workspaceId: z.string().min(1).optional(),
  })
  .refine(
    (req) =>
      req.action === 'freeze-workspace' || req.action === 'unfreeze-workspace'
        ? req.workspaceId !== undefined
        : true,
    { message: '工作区级标签维护必须指定 workspaceId', path: ['workspaceId'] },
  );
export type TabMaintenanceReq = z.infer<typeof tabMaintenanceReqSchema>;

export const tabMaintenanceResSchema = z.object({
  ok: z.literal(true),
  windowId: windowIdSchema,
  action: tabMaintenanceActionSchema,
  /** 工作区级动作回显的目标工作区（窗口级动作省略） */
  workspaceId: z.string().optional(),
  /** 实际处理（关闭/冷冻/解冻/释放）的标签数 */
  affected: z.number().int().nonnegative(),
  /** 按规则跳过的标签数（固定/活动/已冷冻/正在播放音频等） */
  skipped: z.number().int().nonnegative(),
});
export type TabMaintenanceRes = z.infer<typeof tabMaintenanceResSchema>;

// ============================================================================
// Window 域
// ============================================================================

export const windowCreateReqSchema = z.object({
  url: urlSchema.optional(),
  incognito: z.boolean().default(false),
});
export type WindowCreateReq = z.infer<typeof windowCreateReqSchema>;

export const windowCreateResSchema = z.object({
  windowId: windowIdSchema,
});
export type WindowCreateRes = z.infer<typeof windowCreateResSchema>;

/** 新浏览器窗口打开 URL（侧边栏标签/书签拖出窗口触发）。URL 须为 http/https。
 *  x/y：拖出瞬间的屏幕坐标（窗口左上角定位用，跟随拖拽位置，避免重叠在原窗口）。 */
export const windowCreateWithUrlReqSchema = z.object({
  url: urlSchema,
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  /** 拖出窗口时携带来源标签的工作区（可选；未传则新窗口默认工作区）。 */
  workspaceId: workspaceIdSchema.optional(),
});
export type WindowCreateWithUrlReq = z.infer<typeof windowCreateWithUrlReqSchema>;

export const windowCreateWithUrlResSchema = z.object({
  windowId: windowIdSchema,
});
export type WindowCreateWithUrlRes = z.infer<typeof windowCreateWithUrlResSchema>;

// ============================================================================
// Workspace 域 IPC（工作区 CRUD / 清空数据）
// ============================================================================

export const workspaceListReqSchema = z.object({}).default({});
export type WorkspaceListReq = z.infer<typeof workspaceListReqSchema>;

export const workspaceListResSchema = z.object({
  workspaces: z.array(workspaceSchema),
  /** 所有窗口中各工作区打开的标签数，供删除/清空前展示跨窗占用。 */
  openTabCounts: z.record(workspaceIdSchema, z.number().int().nonnegative()),
});
export type WorkspaceListRes = z.infer<typeof workspaceListResSchema>;

export const workspaceMetricsReqSchema = z.object({}).default({});
export type WorkspaceMetricsReq = z.infer<typeof workspaceMetricsReqSchema>;

export const workspaceResourceMetricsSchema = z.object({
  memoryBytes: z.number().int().nonnegative().nullable(),
  downloadBytesPerSecond: z.number().finite().nonnegative().nullable(),
  uploadBytesPerSecond: z.number().finite().nonnegative().nullable(),
});
export type WorkspaceResourceMetrics = z.infer<typeof workspaceResourceMetricsSchema>;

export const workspaceMetricsResSchema = z.object({
  sampledAt: z.number().int().nonnegative(),
  metrics: z.record(workspaceIdSchema, workspaceResourceMetricsSchema),
});
export type WorkspaceMetricsRes = z.infer<typeof workspaceMetricsResSchema>;

export const workspaceIconSelectReqSchema = z.object({}).default({});
export type WorkspaceIconSelectReq = z.infer<typeof workspaceIconSelectReqSchema>;

export const workspaceIconSelectResSchema = z.object({
  icon: workspaceIconSchema.nullable(),
});
export type WorkspaceIconSelectRes = z.infer<typeof workspaceIconSelectResSchema>;

export const workspaceCreateReqSchema = z.object({
  name: workspaceSchema.shape.name,
  color: workspaceColorSchema,
  icon: workspaceIconSchema.optional(),
});
export type WorkspaceCreateReq = z.infer<typeof workspaceCreateReqSchema>;

export const workspaceCreateResSchema = z.object({
  workspace: workspaceSchema,
});
export type WorkspaceCreateRes = z.infer<typeof workspaceCreateResSchema>;

export const workspaceUpdateReqSchema = z.object({
  id: workspaceIdSchema,
  name: workspaceSchema.shape.name.optional(),
  color: workspaceColorSchema.optional(),
  icon: workspaceIconSchema.optional(),
});
export type WorkspaceUpdateReq = z.infer<typeof workspaceUpdateReqSchema>;

export const workspaceUpdateResSchema = z.object({
  workspace: workspaceSchema,
});
export type WorkspaceUpdateRes = z.infer<typeof workspaceUpdateResSchema>;

export const workspaceRemoveReqSchema = z.object({
  id: workspaceIdSchema,
});
export type WorkspaceRemoveReq = z.infer<typeof workspaceRemoveReqSchema>;

export const workspaceRemoveResSchema = z.object({
  ok: z.literal(true),
});
export type WorkspaceRemoveRes = z.infer<typeof workspaceRemoveResSchema>;

export const workspaceClearDataReqSchema = z.object({
  id: workspaceIdSchema,
});
export type WorkspaceClearDataReq = z.infer<typeof workspaceClearDataReqSchema>;

export const workspaceClearDataResSchema = z.object({
  ok: z.literal(true),
});
export type WorkspaceClearDataRes = z.infer<typeof workspaceClearDataResSchema>;

/** 工作区重排：orderedIds = 非默认工作区的新顺序（默认工作区恒居首、不入此列，
 *  注册表会校验与既有非默认工作区集合完全一致，防漏/重/多）。 */
export const workspaceReorderReqSchema = z.object({
  orderedIds: z.array(workspaceIdSchema),
});
export type WorkspaceReorderReq = z.infer<typeof workspaceReorderReqSchema>;

export const workspaceReorderResSchema = z.object({
  ok: z.literal(true),
});
export type WorkspaceReorderRes = z.infer<typeof workspaceReorderResSchema>;

/** 孤儿分区检查：只读扫描，不移动或删除任何目录。 */
export const workspacePartitionsInspectReqSchema = z.object({}).default({});
export type WorkspacePartitionsInspectReq = z.infer<typeof workspacePartitionsInspectReqSchema>;

/** 分区摘要（候选/已隔离共用）：显示名与悬停用的站点域名列表。 */
const workspacePartitionSummarySchema = z.object({
  displayName: z.string(),
  modifiedAt: z.number().int().nonnegative(),
  cookieCount: z.number().int().nonnegative(),
  sites: z.array(z.string()),
});

export const workspacePartitionsInspectResSchema = z.object({
  trust: z.enum(['first-run', 'valid', 'invalid', 'unsupported']),
  canQuarantine: z.boolean(),
  candidates: z.array(
    z
      .object({ workspaceId: workspaceIdSchema, name: z.string() })
      .merge(workspacePartitionSummarySchema),
  ),
  skipped: z.array(
    z.object({
      name: z.string(),
      reason: z.enum(['protected', 'unsafe-entry', 'invalid-name']),
    }),
  ),
  quarantined: z.array(
    z
      .object({
        workspaceId: workspaceIdSchema,
        originalName: z.string(),
        quarantineName: z.string(),
        movedAt: z.number().int().nonnegative(),
        status: z.enum(['moving', 'quarantined']),
        conflict: z.boolean(),
      })
      .merge(workspacePartitionSummarySchema),
  ),
});
export type WorkspacePartitionsInspectRes = z.infer<typeof workspacePartitionsInspectResSchema>;

/** 确认后的同盘隔离；永久删除不在本接口范围。 */
export const workspacePartitionsQuarantineReqSchema = z.object({
  workspaceIds: z.array(workspaceIdSchema).min(1).max(100),
});
export type WorkspacePartitionsQuarantineReq = z.infer<
  typeof workspacePartitionsQuarantineReqSchema
>;

export const workspacePartitionsQuarantineResSchema = z.object({
  ok: z.literal(true),
  quarantined: z.number().int().nonnegative(),
});
export type WorkspacePartitionsQuarantineRes = z.infer<
  typeof workspacePartitionsQuarantineResSchema
>;

export const workspacePartitionsRestoreReqSchema = z.object({
  workspaceId: workspaceIdSchema,
});
export type WorkspacePartitionsRestoreReq = z.infer<typeof workspacePartitionsRestoreReqSchema>;

export const workspacePartitionsRestoreResSchema = z.object({
  ok: z.literal(true),
});
export type WorkspacePartitionsRestoreRes = z.infer<typeof workspacePartitionsRestoreResSchema>;

/** 永久删除分区目录（候选：candidate；隔离区：quarantined），不可恢复。 */
export const workspacePartitionsDeleteReqSchema = z.object({
  scope: z.enum(['candidate', 'quarantined']),
  workspaceId: workspaceIdSchema,
});
export type WorkspacePartitionsDeleteReq = z.infer<typeof workspacePartitionsDeleteReqSchema>;

export const workspacePartitionsDeleteResSchema = z.object({
  ok: z.literal(true),
});
export type WorkspacePartitionsDeleteRes = z.infer<typeof workspacePartitionsDeleteResSchema>;

/** 查询当前渲染进程所属窗口 id（多窗口下渲染层不再硬编码 windowId=1）。 */
export const windowGetCurrentReqSchema = z.object({}).default({});
export type WindowGetCurrentReq = z.infer<typeof windowGetCurrentReqSchema>;

export const windowGetCurrentResSchema = z.object({
  windowId: windowIdSchema,
});
export type WindowGetCurrentRes = z.infer<typeof windowGetCurrentResSchema>;

/** 抓取窗口渲染层（React UI：左右侧栏 + 底部地址栏）截图（PNG data URL）。
 *  工作区总览页把本截图与激活标签网页截图合成为「整个浏览器窗口」快照。
 *  抓取失败/空白时返回 null（调用方降级为占位图，不影响功能）。 */
export const windowCaptureUiReqSchema = z.object({
  windowId: windowIdSchema,
});
export type WindowCaptureUiReq = z.infer<typeof windowCaptureUiReqSchema>;

export const windowCaptureUiResSchema = z.object({
  dataUrl: z.string().nullable(),
});
export type WindowCaptureUiRes = z.infer<typeof windowCaptureUiResSchema>;

export const windowCloseReqSchema = z.object({
  windowId: windowIdSchema,
});
export type WindowCloseReq = z.infer<typeof windowCloseReqSchema>;

export const windowCloseResSchema = z.object({
  ok: z.literal(true),
});
export type WindowCloseRes = z.infer<typeof windowCloseResSchema>;

/** 自绘标题栏窗口控制（frameless 窗口）：最小化当前窗口。
 *  以 IPC sender 反查窗口，渲染层无需传 windowId。 */
export const windowMinimizeReqSchema = z.object({}).default({});
export type WindowMinimizeReq = z.infer<typeof windowMinimizeReqSchema>;

export const windowMinimizeResSchema = z.object({
  ok: z.literal(true),
});
export type WindowMinimizeRes = z.infer<typeof windowMinimizeResSchema>;

/** 切换当前窗口最大化/还原，返回切换后的最大化状态用于同步按钮图标。 */
export const windowToggleMaximizeReqSchema = z.object({}).default({});
export type WindowToggleMaximizeReq = z.infer<typeof windowToggleMaximizeReqSchema>;

export const windowToggleMaximizeResSchema = z.object({
  maximized: z.boolean(),
});
export type WindowToggleMaximizeRes = z.infer<typeof windowToggleMaximizeResSchema>;

/** 查询当前窗口最大化状态（标题栏挂载/resize 时同步图标）。 */
export const windowGetStateReqSchema = z.object({}).default({});
export type WindowGetStateReq = z.infer<typeof windowGetStateReqSchema>;

export const windowGetStateResSchema = z.object({
  maximized: z.boolean(),
});
export type WindowGetStateRes = z.infer<typeof windowGetStateResSchema>;

// ============================================================================
// M6 History
// ============================================================================

export const historyEntrySchema = z.object({
  id: z.number().int().positive(),
  url: urlSchema,
  title: titleSchema,
  /** 主进程缓存的网站图标（urchin://favicon/<hash>）。 */
  favicon: z.string().optional(),
  visitedAt: z.number().int().nonnegative(),
  visitCount: z.number().int().nonnegative(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const historyRecordReqSchema = z.object({
  url: urlSchema,
  title: titleSchema.optional(),
});
export type HistoryRecordReq = z.infer<typeof historyRecordReqSchema>;

export const historyRecordResSchema = z.object({
  ok: z.literal(true),
  entry: historyEntrySchema,
});
export type HistoryRecordRes = z.infer<typeof historyRecordResSchema>;

export const historySearchReqSchema = z.object({
  query: z.string().min(1).max(512),
  limit: z.number().int().positive().max(100).optional(),
});
export type HistorySearchReq = z.infer<typeof historySearchReqSchema>;

export const historySearchResSchema = z.object({
  entries: z.array(historyEntrySchema),
});
export type HistorySearchRes = z.infer<typeof historySearchResSchema>;

export const historyListReqSchema = z.object({
  limit: z.number().int().positive().max(500).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type HistoryListReq = z.infer<typeof historyListReqSchema>;

export const historyListResSchema = z.object({
  entries: z.array(historyEntrySchema),
  total: z.number().int().nonnegative(),
});
export type HistoryListRes = z.infer<typeof historyListResSchema>;

export const historyDeleteReqSchema = z.object({
  id: z.number().int().positive(),
});
export type HistoryDeleteReq = z.infer<typeof historyDeleteReqSchema>;

export const historyDeleteResSchema = z.object({
  ok: z.literal(true),
  id: z.number().int().positive(),
});
export type HistoryDeleteRes = z.infer<typeof historyDeleteResSchema>;

export const historyClearReqSchema = z.object({});
export type HistoryClearReq = z.infer<typeof historyClearReqSchema>;

export const historyClearResSchema = z.object({
  ok: z.literal(true),
  deleted: z.number().int().nonnegative(),
});
export type HistoryClearRes = z.infer<typeof historyClearResSchema>;

// ============================================================================
// M5 Bookmarks
// ============================================================================

export const bookmarkTypeSchema = z.enum(['bookmark', 'folder']);
export type BookmarkType = z.infer<typeof bookmarkTypeSchema>;

export const bookmarkSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().nullable(),
  url: urlSchema.optional(),
  title: titleSchema,
  /** 主进程缓存的网站图标（urchin://favicon/<hash>）。 */
  favicon: z.string().optional(),
  type: bookmarkTypeSchema,
  position: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type Bookmark = z.infer<typeof bookmarkSchema>;

export const bookmarkCreateReqSchema = z.object({
  url: urlSchema.optional(),
  title: titleSchema,
  parentId: z.string().nullable().optional(),
  type: bookmarkTypeSchema.optional(),
});
export type BookmarkCreateReq = z.infer<typeof bookmarkCreateReqSchema>;

export const bookmarkCreateResSchema = z.object({
  bookmark: bookmarkSchema,
});
export type BookmarkCreateRes = z.infer<typeof bookmarkCreateResSchema>;

export const bookmarkListReqSchema = z.object({
  parentId: z.string().nullable().optional(),
});
export type BookmarkListReq = z.infer<typeof bookmarkListReqSchema>;

export const bookmarkListResSchema = z.object({
  bookmarks: z.array(bookmarkSchema),
});
export type BookmarkListRes = z.infer<typeof bookmarkListResSchema>;

export const bookmarkSearchReqSchema = z.object({
  query: z.string().min(1).max(512),
  limit: z.number().int().positive().max(100).optional(),
});
export type BookmarkSearchReq = z.infer<typeof bookmarkSearchReqSchema>;

export const bookmarkSearchResSchema = z.object({
  bookmarks: z.array(bookmarkSchema),
});
export type BookmarkSearchRes = z.infer<typeof bookmarkSearchResSchema>;

export const bookmarkDeleteReqSchema = z.object({
  id: z.string().min(1),
});
export type BookmarkDeleteReq = z.infer<typeof bookmarkDeleteReqSchema>;

export const bookmarkDeleteResSchema = z.object({
  ok: z.literal(true),
  id: z.string().min(1),
});
export type BookmarkDeleteRes = z.infer<typeof bookmarkDeleteResSchema>;

// bookmark.update：重命名书签 / 文件夹（或修改书签 URL；文件夹不可携带 url）。
// title 与 url 至少提供一项（空 patch 无意义且易掩盖调用方 bug）。
export const bookmarkUpdateReqSchema = z
  .object({
    id: z.string().min(1),
    title: titleSchema.optional(),
    url: urlSchema.optional(),
  })
  .refine((req) => req.title !== undefined || req.url !== undefined, {
    message: 'title 与 url 至少提供一项',
  });
export type BookmarkUpdateReq = z.infer<typeof bookmarkUpdateReqSchema>;

export const bookmarkUpdateResSchema = z.object({
  bookmark: bookmarkSchema,
});
export type BookmarkUpdateRes = z.infer<typeof bookmarkUpdateResSchema>;

// bookmark.move：移动书签 / 文件夹到目标文件夹（parentId=null 移到根级，追加到末尾）。
// 不并入 bookmark.update：移动是树结构变更，需独立校验——目标必须是已存在的文件夹，
// 文件夹不可移入自身或其后代（环检测，主进程 BookmarkManager.move 抛错）。
export const bookmarkMoveReqSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().nullable(),
});
export type BookmarkMoveReq = z.infer<typeof bookmarkMoveReqSchema>;

export const bookmarkMoveResSchema = z.object({
  bookmark: bookmarkSchema,
});
export type BookmarkMoveRes = z.infer<typeof bookmarkMoveResSchema>;

// ============================================================================
// M7 Settings
// ============================================================================

export const settingKeySchema = z.string().min(1).max(256);
export type SettingKey = z.infer<typeof settingKeySchema>;

export const settingValueSchema = z.unknown();
export type SettingValue = z.infer<typeof settingValueSchema>;

export const settingEntrySchema = z.object({
  key: settingKeySchema,
  value: settingValueSchema,
});
export type SettingEntry = z.infer<typeof settingEntrySchema>;

export const settingsGetReqSchema = z.object({
  key: settingKeySchema,
});
export type SettingsGetReq = z.infer<typeof settingsGetReqSchema>;

export const settingsGetResSchema = z.object({
  value: settingValueSchema.nullable(),
  revision: z.string().length(64).optional(),
});
export type SettingsGetRes = z.infer<typeof settingsGetResSchema>;

export const settingsSetReqSchema = z.object({
  key: settingKeySchema,
  value: settingValueSchema,
  expectedRevision: z.string().length(64).optional(),
});
export type SettingsSetReq = z.infer<typeof settingsSetReqSchema>;

export const settingsSetResSchema = z.object({
  ok: z.literal(true),
  revision: z.string().length(64).optional(),
});
export type SettingsSetRes = z.infer<typeof settingsSetResSchema>;

export const settingsGetAllReqSchema = z.object({});
export type SettingsGetAllReq = z.infer<typeof settingsGetAllReqSchema>;

export const settingsGetAllResSchema = z.object({
  entries: z.array(settingEntrySchema),
});
export type SettingsGetAllRes = z.infer<typeof settingsGetAllResSchema>;

// ============================================================================
// UI Layout (SidePanels state)
// ============================================================================

export const uiLayoutSetStateReqSchema = z.object({
  bookmarksBarHeight: z.number().int().min(0).max(36).optional(),
  leftWidth: z.number().int().min(0).max(400).optional(),
  rightWidth: z.number().int().min(0).max(600).optional(),
  bottomHeight: z.number().int().min(0).max(200).optional(),
  /** 内容区 BrowserView 是否隐藏（AI 模式下为 true） */
  contentHidden: z.boolean().optional(),
  /** 临时隐藏 BrowserView（如收藏夹面板弹出时），避免 BrowserView 遮挡 React 渲染的弹出层。
   *  Electron BrowserView 始终渲染在主窗口 webContents 之上，不隐藏则弹出层被遮挡且不可点击。 */
  browserViewHidden: z.boolean().optional(),
  /** 目标栏（双栏布局；缺省视为 left，单栏等价） */
  paneId: z.enum(['left', 'right']).optional(),
});
export type UiLayoutSetStateReq = z.infer<typeof uiLayoutSetStateReqSchema>;

export const uiLayoutSetStateResSchema = z.object({
  leftWidth: z.number().int(),
  rightWidth: z.number().int(),
  bottomHeight: z.number().int(),
  contentHidden: z.boolean(),
  browserViewHidden: z.boolean(),
});
export type UiLayoutSetStateRes = z.infer<typeof uiLayoutSetStateResSchema>;

/** 分栏布局设置（双栏）：enabled/ratio/focusedPane（切回单栏时焦点栏接管用） */
export const uiSplitLayoutSetReqSchema = z.object({
  enabled: z.boolean().optional(),
  ratio: z.number().min(0.1).max(0.9).optional(),
  focusedPane: z.enum(['left', 'right']).optional(),
  windowId: windowIdSchema.optional(),
});
export type UiSplitLayoutSetReq = z.infer<typeof uiSplitLayoutSetReqSchema>;

export const uiSplitLayoutResSchema = z.object({
  enabled: z.boolean(),
  ratio: z.number(),
});
export type UiSplitLayoutRes = z.infer<typeof uiSplitLayoutResSchema>;

const sessionSidebarSchema = z.object({
  expanded: z.boolean(),
  width: z.number().int().min(120).max(600),
});
const sessionPaneSchema = z.object({
  workspaceId: z.string().min(1),
  sidebar: sessionSidebarSchema,
});
export const sessionLayoutPreferencesSchema = z.object({
  focusedPane: z.enum(['left', 'right']),
  left: sessionPaneSchema,
  right: sessionPaneSchema,
});
export const sessionLayoutSchema = sessionLayoutPreferencesSchema.extend({
  enabled: z.boolean(),
  ratio: z.number().min(0.1).max(0.9),
});
export type SessionLayout = z.infer<typeof sessionLayoutSchema>;
export type SessionSidebar = z.infer<typeof sessionSidebarSchema>;

/**
 * ui.theme.set：主题切换通知主进程。
 *
 * 渲染层 ThemeProvider 切换主题时调用，主进程据此设置 nativeTheme.themeSource：
 * - 窗口标题栏（Windows 标题栏/边框）跟随主题
 * - 支持 prefers-color-scheme 的网页（BrowserView）跟随主题（Chrome 深色模式行为）
 */
export const uiThemeSetReqSchema = z.object({
  theme: z.enum(['light', 'dark']),
});
export type UiThemeSetReq = z.infer<typeof uiThemeSetReqSchema>;

export const uiThemeSetResSchema = z.object({
  ok: z.literal(true),
});
export type UiThemeSetRes = z.infer<typeof uiThemeSetResSchema>;

/**
 * ui.window.dragBy：按住侧边栏空白处拖动窗口（相对位移）。
 *
 * 渲染层在拖拽过程中持续发送屏幕坐标增量，主进程移动窗口位置。
 * 手动实现（非 -webkit-app-region）以兼容双击展开/折叠与悬停自动展开（drag region
 * 会吞掉鼠标事件）。
 */
export const uiWindowDragByReqSchema = z.object({
  /** 屏幕坐标 X 增量（px） */
  dx: z.number().int(),
  /** 屏幕坐标 Y 增量（px） */
  dy: z.number().int(),
});
export type UiWindowDragByReq = z.infer<typeof uiWindowDragByReqSchema>;

export const uiWindowDragByResSchema = z.object({
  ok: z.literal(true),
});
export type UiWindowDragByRes = z.infer<typeof uiWindowDragByResSchema>;

/** ui.pointer.centerInSidebar：侧栏展开后把系统指针移到栏内水平中心。 */
export const uiPointerCenterInSidebarReqSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  sourceX: z.number().int(),
  sourceY: z.number().int(),
});
export type UiPointerCenterInSidebarReq = z.infer<typeof uiPointerCenterInSidebarReqSchema>;

export const uiPointerCenterInSidebarResSchema = z.object({
  ok: z.literal(true),
});
export type UiPointerCenterInSidebarRes = z.infer<typeof uiPointerCenterInSidebarResSchema>;

// ============================================================================
// 底部悬浮状态栏（独立透明子窗口，悬浮于网页 BrowserView 之上）
// ============================================================================

/**
 * ui.statusbar.*：状态栏悬浮层与主渲染进程之间的状态同步 / 动作转发。
 *
 * 设计：状态栏为独立透明 frameless 子 BrowserWindow（悬浮于网页之上），
 * 状态由主渲染进程持有，经主进程中转：
 * - 主渲染 → 主进程：ui.statusbar.sync 推送状态快照
 * - 悬浮层 → 主进程：ui.statusbar.getState 取缓存状态、ui.statusbar.setExpanded
 *   上报建议/提示展开高度、ui.statusbar.action 转发用户动作
 * - 主进程 → 主渲染：ui.statusbar.action 事件
 * - 主进程 → 悬浮层：ui.statusbar.state 事件
 */
export const statusBarSuggestionSchema = z.object({
  type: z.enum(['history', 'bookmark', 'search-engine']),
  title: z.string(),
  url: z.string(),
  favicon: z.string().optional(),
  matchType: z.enum(['url', 'title', 'exact']),
  score: z.number(),
});
export type StatusBarSuggestion = z.infer<typeof statusBarSuggestionSchema>;

export const statusBarToastSchema = z.object({
  text: z.string().max(2048),
  spinning: z.boolean().optional(),
});
export type StatusBarToast = z.infer<typeof statusBarToastSchema>;

export const statusBarStateSchema = z.object({
  visible: z.boolean(),
  url: z.string().max(16384),
  loading: z.boolean(),
  securityState: z.enum(['secure', 'insecure', 'mixed']),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  reloadDisabled: z.boolean(),
  bookmarkSaved: z.boolean(),
  bookmarkable: z.boolean(),
  screenshotDisabled: z.boolean(),
  /** 剪藏按钮是否禁用（无活动标签或非 http/https） */
  clipDisabled: z.boolean(),
  translateActive: z.boolean(),
  translateDisabled: z.boolean(),
  searchEngine: z.string(),
  suggestions: z.array(statusBarSuggestionSchema).max(20),
  toast: statusBarToastSchema.nullable(),
  theme: z.enum(['light', 'dark']),
});
export type StatusBarState = z.infer<typeof statusBarStateSchema>;

export const uiStatusBarSyncReqSchema = statusBarStateSchema;
export type UiStatusBarSyncReq = z.infer<typeof uiStatusBarSyncReqSchema>;
export const uiStatusBarSyncResSchema = z.object({ ok: z.literal(true) });
export type UiStatusBarSyncRes = z.infer<typeof uiStatusBarSyncResSchema>;

export const uiStatusBarGetStateReqSchema = z.object({}).default({});
export type UiStatusBarGetStateReq = z.infer<typeof uiStatusBarGetStateReqSchema>;
export const uiStatusBarGetStateResSchema = statusBarStateSchema;
export type UiStatusBarGetStateRes = z.infer<typeof uiStatusBarGetStateResSchema>;

export const uiStatusBarActionReqSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('navigate'), url: z.string().max(16384) }),
  z.object({ type: z.literal('back') }),
  z.object({ type: z.literal('forward') }),
  z.object({ type: z.literal('reload') }),
  z.object({ type: z.literal('go-home') }),
  z.object({ type: z.literal('bookmark-toggle') }),
  z.object({ type: z.literal('screenshot') }),
  z.object({ type: z.literal('clip') }),
  z.object({ type: z.literal('download') }),
  z.object({ type: z.literal('translate') }),
  z.object({ type: z.literal('suggestion-query'), query: z.string().max(2048) }),
  z.object({ type: z.literal('focus-page') }),
]);
export type UiStatusBarActionReq = z.infer<typeof uiStatusBarActionReqSchema>;
/** 悬浮层用户动作（便于导入的别名） */
export type StatusBarAction = UiStatusBarActionReq;
export const uiStatusBarActionResSchema = z.object({ ok: z.literal(true) });
export type UiStatusBarActionRes = z.infer<typeof uiStatusBarActionResSchema>;

export const uiStatusBarSetExpandedReqSchema = z.object({
  /** 悬浮层内容在卡片之下额外需要的高度（建议/提示），0 表示仅基础卡片区 */
  panelHeight: z.number().min(0).max(640),
  pagePanel: z.boolean().optional(),
});
export type UiStatusBarSetExpandedReq = z.infer<typeof uiStatusBarSetExpandedReqSchema>;
export const uiStatusBarSetExpandedResSchema = z.object({ ok: z.literal(true) });
export type UiStatusBarSetExpandedRes = z.infer<typeof uiStatusBarSetExpandedResSchema>;

/**
 * ui.statusbar.anchors：地址栏功能按钮的锚点矩形（悬浮层窗口内 CSS 像素）。
 *
 * 收藏夹 / 剪藏 / 下载三个弹窗由主进程以独立子窗口创建，位置需跟随地址栏上
 * 对应按钮的下方（地址栏已移入标题栏，原「贴状态栏上方」的固定几何失效）。
 * 悬浮层在布局变化时上报按钮矩形，主进程按悬浮层窗口 bounds 换算成屏幕坐标。
 */
export const statusBarAnchorRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type StatusBarAnchorRect = z.infer<typeof statusBarAnchorRectSchema>;

export const uiStatusBarAnchorsReqSchema = z.object({
  /** 收藏夹按钮（BookmarkIcon） */
  bookmarks: statusBarAnchorRectSchema.nullable().optional(),
  /** 星标按钮（未收藏时以 picker 模式打开收藏夹面板） */
  bookmarkPicker: statusBarAnchorRectSchema.nullable().optional(),
  /** 剪藏按钮 */
  clip: statusBarAnchorRectSchema.nullable().optional(),
  /** 下载按钮 */
  download: statusBarAnchorRectSchema.nullable().optional(),
});
export type UiStatusBarAnchorsReq = z.infer<typeof uiStatusBarAnchorsReqSchema>;
export const uiStatusBarAnchorsResSchema = z.object({ ok: z.literal(true) });
export type UiStatusBarAnchorsRes = z.infer<typeof uiStatusBarAnchorsResSchema>;

/**
 * ui.workspace.maintenanceMenu：右侧边栏工作区图标右键菜单（2026-12-08 用户指令）。
 *
 * 菜单由主进程用原生 Menu 弹出——菜单会向左覆盖网页区，渲染层浮层会被 BrowserView
 * 盖住。菜单项为标签维护四动作（一键关闭 / 一键冷冻 / 一键解冻 / 一键释放），动作直接
 * 在主进程内调用 TabManager，不回流渲染层。
 */
export const uiWorkspaceMaintenanceMenuReqSchema = z.object({}).default({});
export type UiWorkspaceMaintenanceMenuReq = z.infer<typeof uiWorkspaceMaintenanceMenuReqSchema>;
export const uiWorkspaceMaintenanceMenuResSchema = z.object({ ok: z.literal(true) });
export type UiWorkspaceMaintenanceMenuRes = z.infer<typeof uiWorkspaceMaintenanceMenuResSchema>;

/** ui.find.*：焦点栏原生网页页内查找，查找框由状态栏悬浮层呈现。 */
export const uiFindOpenReqSchema = z.object({}).default({});
export type UiFindOpenReq = z.infer<typeof uiFindOpenReqSchema>;
export const uiFindOpenResSchema = z.object({ ok: z.literal(true) });
export type UiFindOpenRes = z.infer<typeof uiFindOpenResSchema>;

export const uiFindQueryReqSchema = z.object({
  query: z.string().max(2048),
  forward: z.boolean().default(true),
});
export type UiFindQueryReq = z.infer<typeof uiFindQueryReqSchema>;
export const uiFindQueryResSchema = z.object({
  ok: z.literal(true),
  matches: z.number().int().nonnegative(),
});
export type UiFindQueryRes = z.infer<typeof uiFindQueryResSchema>;

export const uiFindCloseReqSchema = z.object({}).default({});
export type UiFindCloseReq = z.infer<typeof uiFindCloseReqSchema>;
export const uiFindCloseResSchema = z.object({ ok: z.literal(true) });
export type UiFindCloseRes = z.infer<typeof uiFindCloseResSchema>;

// ============================================================================
// 收藏夹悬浮面板（独立子窗口，悬浮于网页之上）
// ============================================================================

/**
 * ui.panel.toggle：开/关收藏夹悬浮面板。
 *
 * 2026-08-14 设计：收藏夹面板是 frameless 子窗口（悬浮层），由下往上弹出、
 * 悬浮在主窗口网页 BrowserView 之上，只覆盖右下角弹窗面积。
 * 子窗口天然层级置顶（BrowserWindow 始终在 BrowserView 之上），
 * 且复用主窗口 preload（urchin:// 协议下暴露 window.urchin.invoke）。
 */
export const uiPanelToggleReqSchema = z.object({}).default({});
export type UiPanelToggleReq = z.infer<typeof uiPanelToggleReqSchema>;

export const uiPanelToggleResSchema = z.object({
  /** 切换后的面板开合状态 */
  open: z.boolean(),
});
export type UiPanelToggleRes = z.infer<typeof uiPanelToggleResSchema>;

/**
 * ui.panel.saveBookmarkPicker：以「保存书签到所选文件夹」模式打开收藏夹面板。
 *
 * dev.120：星标按钮（未收藏时）不再直接 bookmark.create，改为打开面板让用户选文件夹。
 * 主进程解析活动标签 url/title 存为 pickerContext，面板加载 ?mode=picker 后经
 * ui.panel.getPickerContext 拉取上下文渲染选择器。
 */
export const uiPanelSaveBookmarkPickerReqSchema = z.object({}).default({});
export type UiPanelSaveBookmarkPickerReq = z.infer<typeof uiPanelSaveBookmarkPickerReqSchema>;

export const uiPanelSaveBookmarkPickerResSchema = z.object({
  ok: z.literal(true),
  /** 未在 http/https 页面调用时为 'not-bookmarkable'（星标本就禁用，防御式校验） */
  reason: z.enum(['not-bookmarkable']).optional(),
});
export type UiPanelSaveBookmarkPickerRes = z.infer<typeof uiPanelSaveBookmarkPickerResSchema>;

/** ui.panel.getPickerContext：面板 picker 模式加载时拉取待存页面 url/title。 */
export const uiPanelGetPickerContextReqSchema = z.object({}).default({});
export type UiPanelGetPickerContextReq = z.infer<typeof uiPanelGetPickerContextReqSchema>;

export const uiPanelGetPickerContextResSchema = z.object({
  /** 非 picker 模式或无活动网页时为 null */
  url: z.string().nullable(),
  title: z.string().nullable(),
});
export type UiPanelGetPickerContextRes = z.infer<typeof uiPanelGetPickerContextResSchema>;

/** ui.panel.close：picker 保存成功后面板主动关闭（面板窗口无法直接关 BrowserWindow）。 */
export const uiPanelCloseReqSchema = z.object({}).default({});
export type UiPanelCloseReq = z.infer<typeof uiPanelCloseReqSchema>;

export const uiPanelCloseResSchema = z.object({
  ok: z.literal(true),
});
export type UiPanelCloseRes = z.infer<typeof uiPanelCloseResSchema>;

// ============================================================================
// M23 Download Manager
// ============================================================================

/** 网页资源只允许网络 URL，主进程再次核对探测结果，渲染层不能指定保存路径。 */
export const resourceCategorySchema = z.enum([
  'video',
  'picture',
  'music',
  'app',
  'documents',
  'other',
]);
export const pageResourceSchema = z.object({
  id: z.string().min(1).max(100),
  url: z
    .string()
    .url()
    .max(16384)
    .refine((value) => /^(https?:\/\/|blob:https?:\/\/)/i.test(value)),
  name: z.string().max(500),
  category: resourceCategorySchema,
  thumbnail: z.string().max(16384).optional(),
  excludedReason: z.string().max(100).optional(),
  stream: z.boolean(),
});
export type PageResource = z.infer<typeof pageResourceSchema>;
export const resourceScanReqSchema = z.object({ tabId: tabIdSchema });
export const resourceScanResSchema = z.object({ resources: z.array(pageResourceSchema).max(2000) });
export type ResourceScanRes = z.infer<typeof resourceScanResSchema>;
export const resourcePreviewReqSchema = z.object({ tabId: tabIdSchema, id: z.string().max(100) });
export const resourcePreviewResSchema = z.object({
  dataUrl: z
    .string()
    .max(524288)
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
    .optional(),
});
export const resourceStartReqSchema = z.object({
  tabId: tabIdSchema,
  ids: z.array(z.string().max(100)).min(1).max(100),
});
export const resourceStartResSchema = z.object({ accepted: z.number(), skipped: z.number() });

export const mediaComponentStateSchema = z.object({
  state: z.enum(['missing', 'installing', 'ready', 'error', 'unsupported']),
  version: z.string(),
  receivedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  error: z.string().optional(),
});
export type MediaComponentState = z.infer<typeof mediaComponentStateSchema>;

export const downloadIdSchema = z.string().min(1);
export type DownloadId = z.infer<typeof downloadIdSchema>;

export const downloadStateSchema = z.enum([
  'queued',
  'progressing',
  'completed',
  'cancelled',
  'interrupted',
  'paused',
]);
export type DownloadState = z.infer<typeof downloadStateSchema>;

export const downloadItemSchema = z.object({
  id: downloadIdSchema,
  filename: z.string().min(1),
  url: urlSchema,
  state: downloadStateSchema,
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  savePath: z.string(),
  startTime: z.number().int().nonnegative(),
  endTime: z.number().int().nonnegative().optional(),
  mimeType: z.string().optional(),
  engine: z.enum(['native', 'blob', 'media']).optional(),
  resumable: z.boolean().optional(),
  error: z.string().max(1000).optional(),
});
export type DownloadItem = z.infer<typeof downloadItemSchema>;

export const downloadListReqSchema = z.object({});
export type DownloadListReq = z.infer<typeof downloadListReqSchema>;

export const downloadListResSchema = z.object({
  downloads: z.array(downloadItemSchema),
});
export type DownloadListRes = z.infer<typeof downloadListResSchema>;

export const downloadCancelReqSchema = z.object({
  id: downloadIdSchema,
});
export type DownloadCancelReq = z.infer<typeof downloadCancelReqSchema>;

export const downloadCancelResSchema = z.object({
  ok: z.literal(true),
  id: downloadIdSchema,
});
export type DownloadCancelRes = z.infer<typeof downloadCancelResSchema>;

export const downloadPauseReqSchema = z.object({
  id: downloadIdSchema,
});
export type DownloadPauseReq = z.infer<typeof downloadPauseReqSchema>;

export const downloadPauseResSchema = z.object({
  ok: z.literal(true),
  id: downloadIdSchema,
});
export type DownloadPauseRes = z.infer<typeof downloadPauseResSchema>;

export const downloadResumeReqSchema = z.object({
  id: downloadIdSchema,
});
export type DownloadResumeReq = z.infer<typeof downloadResumeReqSchema>;

export const downloadResumeResSchema = z.object({
  ok: z.literal(true),
  id: downloadIdSchema,
});
export type DownloadResumeRes = z.infer<typeof downloadResumeResSchema>;

export const downloadClearReqSchema = z.object({
  id: downloadIdSchema.optional(),
});
export type DownloadClearReq = z.infer<typeof downloadClearReqSchema>;

export const downloadClearResSchema = z.object({
  ok: z.literal(true),
  deleted: z.number().int().nonnegative(),
});
export type DownloadClearRes = z.infer<typeof downloadClearResSchema>;

/** download.showInFolder：在系统文件管理器中定位该下载文件（等效「在文件夹中显示」）。
 *  仅 completed 状态提供按钮（面板侧控制），主进程按 id 查 savePath 调用 shell。 */
export const downloadShowInFolderReqSchema = z.object({
  id: downloadIdSchema,
});
export type DownloadShowInFolderReq = z.infer<typeof downloadShowInFolderReqSchema>;

export const downloadShowInFolderResSchema = z.object({
  ok: z.literal(true),
  id: downloadIdSchema,
});
export type DownloadShowInFolderRes = z.infer<typeof downloadShowInFolderResSchema>;

// ============================================================================
// Dialog 域（原生对话框：目录选择器）
// ============================================================================

// ============================================================================
// Import 域（D：从其他浏览器导入收藏夹 / dev.119）
// ============================================================================

/** 可检测的浏览器种类（HTML 文件导入不走 ImportedBrowser，单独走 bookmarksFromFile）。 */
export const browserKindSchema = z.enum(['chrome', 'edge', 'firefox']);
export type BrowserKind = z.infer<typeof browserKindSchema>;

/** 已检测到的浏览器 profile（供设置页「检测本机浏览器」列表展示与按 id 导入）。 */
export const importedBrowserSchema = z.object({
  /** 稳定 id：`<kind>:<profileDir>`（profileDir 绝对路径唯一） */
  id: z.string().min(1),
  kind: browserKindSchema,
  /** 显示名（Google Chrome / Microsoft Edge / Mozilla Firefox） */
  displayName: z.string().min(1),
  /** profile 名（Default / Profile 1 / profiles.ini Name） */
  profileName: z.string().min(1),
  /** profile 绝对路径 */
  profileDir: z.string().min(1),
  /** 收藏夹数据来源格式（决定解析路径） */
  bookmarksSource: z.enum(['chromium-json', 'firefox-places']),
  /**
   * Cookie 导入能力（2026-11-10 用户需求）：
   * - full：可完整导入（Firefox 明文 / Chromium 无 App-Bound Encryption）；
   * - partial：仅部分可解（Chromium 启用 ABE 后仅旧版 v10/v11 可解）；
   * - none：不可用（Chrome 127+ ABE、Cookie 库缺失、主密钥不可解等）。
   */
  cookiesSupport: z.enum(['full', 'partial', 'none']).default('none'),
  /** Cookie 能力说明（UI 展示原因；不含 Cookie 内容） */
  cookiesNote: z.string().optional(),
});
export type ImportedBrowser = z.infer<typeof importedBrowserSchema>;

/**
 * Cookie 导入摘要。
 *
 * 计数口径：imported = 成功写入；skipped = 解析期过滤（容器/分区/非法组合/已过期）；
 * failed = session.cookies.set 抛错；encryptedSkipped = 加密无法解密而跳过（如 ABE v20）。
 */
export const importCookiesSummarySchema = z.object({
  imported: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  encryptedSkipped: z.number().int().nonnegative(),
  /** 面向用户的说明（如「Chrome 已启用应用级加密，仅导入旧版 Cookie」） */
  note: z.string().optional(),
});
export type ImportCookiesSummary = z.infer<typeof importCookiesSummarySchema>;

/** 导入结果摘要（成功导入时返回；canceled=true 时 summary=null）。 */
export const importSummarySchema = z.object({
  /** 新建文件夹数（不含虚拟根；顶层目录直接挂收藏夹根目录） */
  folders: z.number().int().nonnegative(),
  /** 新建书签数 */
  bookmarks: z.number().int().nonnegative(),
  /** 跳过条目数（空标题/非法 url） */
  skipped: z.number().int().nonnegative(),
});
export type ImportSummary = z.infer<typeof importSummarySchema>;

// import.detectBrowsers：扫描本机 Chrome/Edge/Firefox 用户目录，返回可导入 profile 列表
export const importDetectBrowsersReqSchema = z.object({}).default({});
export type ImportDetectBrowsersReq = z.infer<typeof importDetectBrowsersReqSchema>;

export const importDetectBrowsersResSchema = z.object({
  browsers: z.array(importedBrowserSchema),
});
export type ImportDetectBrowsersRes = z.infer<typeof importDetectBrowsersResSchema>;

// import.bookmarksFromFile：弹出文件选择器（html/htm）→ 解析 → 导入
export const importBookmarksFromFileReqSchema = z.object({}).default({});
export type ImportBookmarksFromFileReq = z.infer<typeof importBookmarksFromFileReqSchema>;

export const importBookmarksFromFileResSchema = z.object({
  /** 用户在对话框取消时为 true */
  canceled: z.boolean().default(false),
  summary: importSummarySchema.nullable(),
});
export type ImportBookmarksFromFileRes = z.infer<typeof importBookmarksFromFileResSchema>;

// import.bookmarksFromBrowser：按 detect 返回的 id 导入指定浏览器 profile 的收藏夹
export const importBookmarksFromBrowserReqSchema = z.object({
  id: z.string().min(1),
  /** 是否同时导入该 profile 的 Cookie（默认 false；能力见 ImportedBrowser.cookiesSupport） */
  includeCookies: z.boolean().default(false),
});
export type ImportBookmarksFromBrowserReq = z.infer<typeof importBookmarksFromBrowserReqSchema>;

export const importBookmarksFromBrowserResSchema = z.object({
  canceled: z.boolean().default(false),
  summary: importSummarySchema.nullable(),
  /** Cookie 导入摘要（未请求 includeCookies 时为 null） */
  cookies: importCookiesSummarySchema.nullable().default(null),
});
export type ImportBookmarksFromBrowserRes = z.infer<typeof importBookmarksFromBrowserResSchema>;

// ============================================================================
// Backup 域（设置-数据 · 数据备份与恢复，H-存储层 ST7）：
// zip 备份档案 = manifest.json + 库快照（urchin.db / pi.db）+ 文档树（documents 等）。
// 安全边界（FR-SEC-04/05）：密钥库（secrets）与 API 密钥永不进入备份。
// ============================================================================

// backup.create：弹出保存对话框 → 在线快照两库 + 打包 → 落盘 zip
export const backupCreateReqSchema = z.object({}).default({});
export type BackupCreateReq = z.infer<typeof backupCreateReqSchema>;

export const backupCreateResSchema = z.object({
  canceled: z.boolean().default(false),
  /** 备份文件落盘路径（canceled 时为 null） */
  path: z.string().min(1).nullable(),
});
export type BackupCreateRes = z.infer<typeof backupCreateResSchema>;

/** 从备份档案 manifest.json 读出的摘要（恢复安排成功后回显给用户）。 */
export const backupRestoreInfoSchema = z.object({
  appVersion: z.string().min(1),
  createdAt: z.string().min(1),
  /** 备份是否包含 AI 对话（pi 库快照） */
  includesAiConversations: z.boolean(),
  /** AI 对话恢复是否已安排（pi 槽位机制处于维护状态时为 false，见 aiRestoreNote） */
  aiRestoreScheduled: z.boolean(),
  /** AI 恢复未安排 / 部分跳过时的说明 */
  aiRestoreNote: z.string().optional(),
});
export type BackupRestoreInfo = z.infer<typeof backupRestoreInfoSchema>;

// backup.restoreFromFile：弹出打开对话框 → 校验 + 安全解包到暂存区 → 写恢复标记（重启生效）
export const backupRestoreFromFileReqSchema = z.object({}).default({});
export type BackupRestoreFromFileReq = z.infer<typeof backupRestoreFromFileReqSchema>;

export const backupRestoreFromFileResSchema = z.object({
  canceled: z.boolean().default(false),
  /** 恢复安排成功时返回 manifest 摘要；取消或校验失败为 null（失败走 IpcError） */
  info: backupRestoreInfoSchema.nullable(),
});
export type BackupRestoreFromFileRes = z.infer<typeof backupRestoreFromFileResSchema>;

// backup.restart：恢复已安排后立即重启（relaunch + 正常 quit，让退出清理与恢复应用各归其位）
export const backupRestartReqSchema = z.object({}).default({});
export type BackupRestartReq = z.infer<typeof backupRestartReqSchema>;

export const backupRestartResSchema = z.object({
  ok: z.boolean(),
});
export type BackupRestartRes = z.infer<typeof backupRestartResSchema>;

// ============================================================================
// Dialog 域（原生对话框：目录选择器）—— 原位置
// ============================================================================

export const dialogSelectDirectoryReqSchema = z.object({
  title: z.string().max(256).optional(),
});
export type DialogSelectDirectoryReq = z.infer<typeof dialogSelectDirectoryReqSchema>;

export const dialogSelectDirectoryResSchema = z.object({
  /** 选中的目录路径，用户取消时为 null */
  path: z.string().nullable(),
});
export type DialogSelectDirectoryRes = z.infer<typeof dialogSelectDirectoryResSchema>;

// ============================================================================
// File 域（本地文件网页化打开）
// ============================================================================

/** 文件类型分类：决定打开方式（原生 Chromium 渲染 or 文本查看器渲染）。 */
export const fileKindSchema = z.enum([
  'audio',
  'video',
  'pdf',
  'image',
  'html',
  /** MHTML 单文件网页快照（只读查看器打开） */
  'mhtml',
  'markdown',
  'json',
  'text',
  'binary',
  /** 阶段 4：Word 文档（GenOffice docs 编辑器接管） */
  'docx',
  /** 阶段 5：PowerPoint 演示文档（GenOffice slides 编辑器接管） */
  'pptx',
  /** 阶段 5：Excel 表格（GenOffice sheets 编辑器接管） */
  'xlsx',
]);
export type FileKind = z.infer<typeof fileKindSchema>;

/** 本地文件绝对路径：非空，长度上限 4096（Windows 路径上限）。 */
export const filePathSchema = z.string().min(1).max(4096);

export const fileStatReqSchema = z.object({
  path: filePathSchema,
});
export type FileStatReq = z.infer<typeof fileStatReqSchema>;

export const fileStatResSchema = z.object({
  /** 文件名（含扩展名）。 */
  name: z.string(),
  /** 文件大小（字节）；目录为 0。 */
  size: z.number().nonnegative(),
  /** 小写扩展名（不含点），无扩展名为空字符串；目录为空字符串。 */
  ext: z.string(),
  /** MIME 类型（按扩展名推断，未知为 application/octet-stream）。 */
  mimeType: z.string(),
  /** 类型分类：决定打开方式。 */
  kind: fileKindSchema,
  /** 是否为目录（true → 渲染层打开目录浏览页，kind 为 binary 占位）。 */
  isDir: z.boolean().default(false),
});
export type FileStatRes = z.infer<typeof fileStatResSchema>;

export const fileReadReqSchema = z.object({
  path: filePathSchema,
  /** 读取上限（字节），默认 5MB；超过时只读前 maxBytes 字节并在 truncated 标记（不再抛 FILE_TOO_LARGE）。 */
  maxBytes: z
    .number()
    .int()
    .positive()
    .max(64 * 1024 * 1024)
    .optional(),
});
export type FileReadReq = z.infer<typeof fileReadReqSchema>;

export const fileReadResSchema = z.object({
  /** 文件文本内容（UTF-8；截断时为前 readBytes 字节解码的内容）。 */
  content: z.string(),
  /** 是否因超过 maxBytes 被截断（渲染层据此显示「已显示前 X / 共 Y」横幅）。 */
  truncated: z.boolean(),
  /** 文件完整大小（字节）。 */
  totalSize: z.number().int().nonnegative(),
  /** 实际读取的字节数（≤ min(maxBytes, totalSize)）。 */
  readBytes: z.number().int().nonnegative(),
});
export type FileReadRes = z.infer<typeof fileReadResSchema>;

export const fileOpenReqSchema = z.object({
  /** 文件选择器标题，可选。 */
  title: z.string().max(256).optional(),
});
export type FileOpenReq = z.infer<typeof fileOpenReqSchema>;

// ── 本地文件写入（编辑器保存）──

export const fileWriteReqSchema = z.object({
  /** 覆盖写入目标（编辑会话的原文件，或另存对话框已选定的路径）。 */
  path: filePathSchema,
  /** 写入内容（UTF-8 文本）。8M 字符上限：可编辑文件源 ≤5MB 字节，余量覆盖多字节展开。 */
  content: z.string().max(8 * 1024 * 1024),
});
export type FileWriteReq = z.infer<typeof fileWriteReqSchema>;

export const fileWriteResSchema = z.object({
  bytesWritten: z.number().int().nonnegative(),
});
export type FileWriteRes = z.infer<typeof fileWriteResSchema>;

export const fileSaveAsReqSchema = z.object({
  content: z.string().max(8 * 1024 * 1024),
  /** 另存对话框默认文件名（主进程做非法字符净化）。 */
  defaultName: z.string().min(1).max(256),
  /** 另存对话框默认目录（通常为原文件所在目录），可选。 */
  defaultDir: filePathSchema.optional(),
});
export type FileSaveAsReq = z.infer<typeof fileSaveAsReqSchema>;

export const fileSaveAsResSchema = z.object({
  /** 用户选定并写入成功的绝对路径；取消为 null。 */
  path: z.string().min(1).nullable(),
});
export type FileSaveAsRes = z.infer<typeof fileSaveAsResSchema>;

// ── 编辑器草稿（会话内自动临时保存）──

export const draftKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,80}$/, 'draft key 只允许字母/数字/连字符');

export const editorSaveDraftReqSchema = z.object({
  /** 草稿键：渲染层由原文件绝对路径哈希生成——原路径不出本机，主进程写入
   * editor-drafts 目录时以 key 拼接、无路径入参，天然杜绝目录遍历。 */
  key: draftKeySchema,
  content: z.string().max(8 * 1024 * 1024),
});
export type EditorSaveDraftReq = z.infer<typeof editorSaveDraftReqSchema>;

export const editorSaveDraftResSchema = z.object({
  draftPath: z.string().min(1),
});
export type EditorSaveDraftRes = z.infer<typeof editorSaveDraftResSchema>;

export const editorCleanupDraftReqSchema = z.object({
  key: draftKeySchema,
});
export type EditorCleanupDraftReq = z.infer<typeof editorCleanupDraftReqSchema>;

export const editorCleanupDraftResSchema = z.object({
  removed: z.boolean(),
});
export type EditorCleanupDraftRes = z.infer<typeof editorCleanupDraftResSchema>;

export const fileOpenResSchema = z.object({
  /** 选中的文件路径，用户取消时为 null。 */
  path: z.string().nullable(),
});
export type FileOpenRes = z.infer<typeof fileOpenResSchema>;

/**
 * 统一打开本地路径（目录 → 浏览页；文件 → 外部入口路由）。
 *
 * 供渲染层 Ctrl+O / 侧栏「打开文件」/ 拖放入口使用：渲染层不再自己判类型、
 * 不拼标签 URL，路由只在主进程实现一份（ADR-021 FA5）。
 */
export const fileOpenPathReqSchema = z.object({
  path: filePathSchema,
  /** 目标窗口（渲染层经 getCurrentWindowId 取得）。 */
  windowId: z.number().int().positive(),
  /**
   * 打开来源：external = 外部入口（浏览器通道，Office 例外）；
   * genoffice = GenOffice 主页入口（能力表驱动，打不开的转交浏览器）。
   * 省略按 external（兼容旧调用）。
   */
  origin: z.enum(['external', 'genoffice']).optional(),
});
export type FileOpenPathReq = z.infer<typeof fileOpenPathReqSchema>;

export const fileOpenPathResSchema = z.object({
  /** false = 路径不存在或路由异常（主进程已记日志）。 */
  ok: z.boolean(),
});
export type FileOpenPathRes = z.infer<typeof fileOpenPathResSchema>;

/** 目录条目：目录恒为 kind='binary'（占位，UI 以 isDir 分支渲染文件夹）。 */
export const fileDirEntrySchema = z.object({
  name: z.string(),
  path: filePathSchema,
  kind: fileKindSchema,
  isDir: z.boolean(),
  size: z.number().nonnegative(),
});
export type FileDirEntry = z.infer<typeof fileDirEntrySchema>;

export const fileDirReqSchema = z.object({
  path: filePathSchema,
});
export type FileDirReq = z.infer<typeof fileDirReqSchema>;

export const fileDirResSchema = z.object({
  /** 目录条目：子目录在前（字母序），其后文件按名排序（字母序）。 */
  entries: z.array(fileDirEntrySchema),
});
export type FileDirRes = z.infer<typeof fileDirResSchema>;

// ============================================================================
// File Association 域（Windows 默认应用 · 文件关联注册）
// ============================================================================

/** 文件关联分组标识（设置页「默认应用」三组）。 */
export const associationGroupIdSchema = z.enum(['media', 'documents', 'images']);
export type AssociationGroupId = z.infer<typeof associationGroupIdSchema>;

/** 单组关联状态（已注册扩展名数 / 总数 / 扩展名清单）。 */
export const associationGroupStatusSchema = z.object({
  registered: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  extensions: z.array(z.string()),
});
export type AssociationGroupStatus = z.infer<typeof associationGroupStatusSchema>;

export const fileAssociationRegisterReqSchema = z.object({
  group: associationGroupIdSchema,
  /** 仅注册选中的扩展名；省略 = 注册整组（向后兼容）。 */
  extensions: z.array(z.string().min(1).max(32)).max(200).optional(),
});
export type FileAssociationRegisterReq = z.infer<typeof fileAssociationRegisterReqSchema>;

export const fileAssociationSetDefaultBrowserReqSchema = z.object({});
export type FileAssociationSetDefaultBrowserReq = z.infer<
  typeof fileAssociationSetDefaultBrowserReqSchema
>;

export const fileAssociationSetDefaultBrowserResSchema = z.object({
  ok: z.literal(true),
  openedSettings: z.boolean(),
});
export type FileAssociationSetDefaultBrowserRes = z.infer<
  typeof fileAssociationSetDefaultBrowserResSchema
>;

export const fileAssociationRegisterResSchema = z.object({
  ok: z.literal(true),
  count: z.number().int().nonnegative(),
});
export type FileAssociationRegisterRes = z.infer<typeof fileAssociationRegisterResSchema>;

export const fileAssociationGetStatusReqSchema = z.object({});
export type FileAssociationGetStatusReq = z.infer<typeof fileAssociationGetStatusReqSchema>;

export const fileAssociationGetStatusResSchema = z.object({
  /** key = 分组 id（media / documents / images）。 */
  groups: z.record(associationGroupIdSchema, associationGroupStatusSchema),
  /** 本次登记使用的可执行文件（开发模式为 node_modules 里的 electron 副本）。 */
  exePath: z.string(),
  /** 是否开发模式（登记项指向开发可执行文件，仅供测试）。 */
  devMode: z.boolean(),
  /** 应用级登记（Applications\<exe>）是否存在。 */
  appRegistered: z.boolean(),
  /** 应用级登记是否指向当前 exe（false = 指向旧位置，需要重新登记）。 */
  exeMatches: z.boolean(),
});
export type FileAssociationGetStatusRes = z.infer<typeof fileAssociationGetStatusResSchema>;

/**
 * 清除本应用登记（幂等）。
 *
 * - scope=extensions：清扩展名相关项（默认）；group 指定分组，否则清全部
 * - scope=app：清应用级项（Applications\<exe> / 默认浏览器能力）
 * - scope=all：两者都清
 */
export const fileAssociationUnregisterReqSchema = z.object({
  scope: z.enum(['extensions', 'app', 'all']).optional(),
  group: associationGroupIdSchema.optional(),
  extensions: z.array(z.string().min(1).max(32)).max(200).optional(),
});
export type FileAssociationUnregisterReq = z.infer<typeof fileAssociationUnregisterReqSchema>;

export const fileAssociationUnregisterResSchema = z.object({
  ok: z.literal(true),
  /** reg.exe 成功删除的目标数。 */
  removed: z.number().int().nonnegative(),
  /** 发起删除的目标数（含本就不存在的键/值）。 */
  attempted: z.number().int().nonnegative(),
});
export type FileAssociationUnregisterRes = z.infer<typeof fileAssociationUnregisterResSchema>;

/** 仅打开系统「默认应用」设置页（不写入注册表）。 */
export const fileAssociationOpenSettingsReqSchema = z.object({});
export type FileAssociationOpenSettingsReq = z.infer<typeof fileAssociationOpenSettingsReqSchema>;

export const fileAssociationOpenSettingsResSchema = z.object({
  /** 是否成功唤起系统设置页。 */
  ok: z.boolean(),
});
export type FileAssociationOpenSettingsRes = z.infer<typeof fileAssociationOpenSettingsResSchema>;

/** 用系统默认程序打开本地文件（查看器「此格式不支持」兜底出口）。 */
export const fileOpenExternalReqSchema = z.object({
  path: filePathSchema,
});
export type FileOpenExternalReq = z.infer<typeof fileOpenExternalReqSchema>;

export const fileOpenExternalResSchema = z.object({
  ok: z.boolean(),
  /** 打开失败时的系统错误信息（ok=false 时有值）。 */
  error: z.string().optional(),
});
export type FileOpenExternalRes = z.infer<typeof fileOpenExternalResSchema>;

/**
 * 取 urchin://file-resource 访问令牌（渲染层构造本地资源 URL 必需）。
 *
 * 令牌是主进程进程级随机串，只下发给 preload 暴露 urchin API 的受信来源
 * （urchin: / file: / localhost）；BrowserView 无 preload，远程网页取不到，
 * 因而无法伪造 file-resource 请求读取本地文件。
 */
export const fileResourceTokenReqSchema = z.object({});
export type FileResourceTokenReq = z.infer<typeof fileResourceTokenReqSchema>;

export const fileResourceTokenResSchema = z.object({
  token: z.string().min(1),
});
export type FileResourceTokenRes = z.infer<typeof fileResourceTokenResSchema>;

// ── 本地图片编辑（查看器内编辑：二进制读写）──

/**
 * 图片字节上限：64MB。
 * 超限直接报 FILE_TOO_LARGE，**不截断**——截断的图片字节等于坏图，
 * 渲染层无法解码，用户只会看到「文件损坏」。
 */
export const IMAGE_MAX_BYTES = 64 * 1024 * 1024;

/** base64 传输上限：64MB 字节 → 约 85.4M 字符，留 6M 余量。 */
const IMAGE_BASE64_MAX_CHARS = 92 * 1024 * 1024;

/** 可导出的图片格式（另存对话框过滤器与缺扩展名补全用）。 */
export const imageExportFormatSchema = z.enum(['png', 'jpeg', 'webp']);
export type ImageExportFormat = z.infer<typeof imageExportFormatSchema>;

/**
 * 读图片原始字节（base64）。
 *
 * 为什么不用 urchin://file-resource：file-resource 与主窗口不同源，
 * 渲染层 canvas 直接画它会被污染（getImageData/toBlob 抛 SecurityError），
 * 导出不了。base64 → Blob → createImageBitmap 不产生跨源 URL，canvas 干净。
 */
export const fileImageReadReqSchema = z.object({
  path: filePathSchema,
});
export type FileImageReadReq = z.infer<typeof fileImageReadReqSchema>;

export const fileImageReadResSchema = z.object({
  /** 图片字节的 base64。 */
  base64: z.string().max(IMAGE_BASE64_MAX_CHARS),
  /** 按扩展名推断的 MIME（image/png 等）。 */
  mimeType: z.string(),
  /** 原始字节数。 */
  size: z.number().int().positive(),
});
export type FileImageReadRes = z.infer<typeof fileImageReadResSchema>;

/** 覆盖写回原图（渲染层已做二次确认）。 */
export const fileImageWriteReqSchema = z.object({
  path: filePathSchema,
  base64: z.string().max(IMAGE_BASE64_MAX_CHARS),
});
export type FileImageWriteReq = z.infer<typeof fileImageWriteReqSchema>;

export const fileImageWriteResSchema = z.object({
  bytesWritten: z.number().int().nonnegative(),
});
export type FileImageWriteRes = z.infer<typeof fileImageWriteResSchema>;

/** 另存为：系统对话框 + 写盘一通道完成（取消返回 null）。 */
export const fileImageSaveAsReqSchema = z.object({
  base64: z.string().max(IMAGE_BASE64_MAX_CHARS),
  /** 另存对话框默认文件名（主进程做非法字符净化）。 */
  defaultName: z.string().min(1).max(256),
  /** 另存对话框默认目录（通常为原文件所在目录），可选。 */
  defaultDir: filePathSchema.optional(),
  /** 导出格式：决定对话框过滤器与选定路径缺扩展名时的补全。 */
  format: imageExportFormatSchema,
});
export type FileImageSaveAsReq = z.infer<typeof fileImageSaveAsReqSchema>;

export const fileImageSaveAsResSchema = z.object({
  /** 用户选定并写入成功的绝对路径；取消为 null。 */
  path: z.string().min(1).nullable(),
});
export type FileImageSaveAsRes = z.infer<typeof fileImageSaveAsResSchema>;

// ============================================================================
// pihost.* —— pi 阶段 2 自研托管服务（utilityProcess 内运行 @urchin/pi-web-host）
// ============================================================================

/**
 * pihost.launch：启动（或复用）自研 pi 托管服务并返回带 token 的入口 URL。
 *
 * 阶段 2（docs/pi-web-评估.md 阶段 2）：pi 服务以 Electron utilityProcess 运行自研
 * @urchin/pi-web-host（HTTP 静态 + WebSocket + 随机 token 鉴权），与浏览器主体隔离；
 * 就绪 URL 携带 token（capability URL），渲染层直接 tab.open。
 */
export const pihostLaunchReqSchema = z.object({}).default({});
export type PihostLaunchReq = z.infer<typeof pihostLaunchReqSchema>;

export const pihostLaunchResSchema = z.object({
  ok: z.literal(true),
  /** 带 token 的入口 URL（http://127.0.0.1:<port>/?token=...） */
  url: z.string().url(),
  /** 本次服务监听端口 */
  port: z.number().int().min(1).max(65_535),
});
export type PihostLaunchRes = z.infer<typeof pihostLaunchResSchema>;

/** pihost.status：查询托管服务状态（不产生副作用） */
export const pihostStatusReqSchema = z.object({}).default({});
export type PihostStatusReq = z.infer<typeof pihostStatusReqSchema>;

/** 托管服务运行状态（幂等状态机：stopped → starting → running / error） */
export const pihostStateSchema = z.enum(['stopped', 'starting', 'running', 'error']);
export type PihostState = z.infer<typeof pihostStateSchema>;

export const pihostStatusResSchema = z.object({
  state: pihostStateSchema,
  /** running 时返回入口 URL */
  url: z.string().url().optional(),
  /** 本次服务监听端口（starting/running 时返回） */
  port: z.number().int().min(1).max(65_535).optional(),
  /** utility 子进程 PID（starting/running 时返回） */
  pid: z.number().int().optional(),
  /** error 状态时的最后错误信息 */
  lastError: z.string().optional(),
});
export type PihostStatusRes = z.infer<typeof pihostStatusResSchema>;

/** pihost.stop：停止托管服务（终止 utility 子进程；已停时幂等成功） */
export const pihostStopReqSchema = z.object({}).default({});
export type PihostStopReq = z.infer<typeof pihostStopReqSchema>;

export const pihostStopResSchema = z.object({
  ok: z.literal(true),
});
export type PihostStopRes = z.infer<typeof pihostStopResSchema>;

// ============================================================================
// dsh.* —— DeepSeek Harness 启动器（vendor 子进程运行 dsh web）
// ============================================================================

/**
 * dsh.launch：启动（或复用已运行的）DeepSeek Harness Web 服务并返回入口 URL。
 *
 * 架构：dsh web 全部运行在独立的系统 Node 子进程中（vendor/deepseek-harness，
 * tsx ESM loader 直启 apps/cli/src/bin.ts），仅绑定 127.0.0.1 随机端口；
 * Electron 主进程零 dsh 依赖。标签关闭后自动停止后端（与 piWeb 不同）。
 */
export const dshLaunchReqSchema = z.object({}).default({});
export type DshLaunchReq = z.infer<typeof dshLaunchReqSchema>;

export const dshLaunchResSchema = z.object({
  ok: z.literal(true),
  /** 入口 URL（http://127.0.0.1:<port>），渲染层新开标签页加载 */
  url: z.string().url(),
  /** 本次服务监听端口 */
  port: z.number().int().min(1).max(65_535),
});
export type DshLaunchRes = z.infer<typeof dshLaunchResSchema>;

/** dsh.status：查询服务状态（不产生副作用） */
export const dshStatusReqSchema = z.object({}).default({});
export type DshStatusReq = z.infer<typeof dshStatusReqSchema>;

/** dsh 服务运行状态（有限状态机：stopped → starting → running / error） */
export const dshStateSchema = z.enum(['stopped', 'starting', 'running', 'error']);
export type DshState = z.infer<typeof dshStateSchema>;

export const dshStatusResSchema = z.object({
  state: dshStateSchema,
  /** running 时返回入口 URL */
  url: z.string().url().optional(),
  /** 本次服务监听端口（starting/running 时返回） */
  port: z.number().int().min(1).max(65_535).optional(),
  /** 子进程 PID（starting/running 时返回） */
  pid: z.number().int().optional(),
  /** error 状态时的最后错误信息 */
  lastError: z.string().optional(),
});
export type DshStatusRes = z.infer<typeof dshStatusResSchema>;

/** dsh.stop：停止服务（终止子进程树；已停时幂等成功） */
export const dshStopReqSchema = z.object({}).default({});
export type DshStopReq = z.infer<typeof dshStopReqSchema>;

export const dshStopResSchema = z.object({
  ok: z.literal(true),
});
export type DshStopRes = z.infer<typeof dshStopResSchema>;

// ============================================================================
// screenshot.* —— 地址栏截图按钮（整屏框选截图，存用户数据目录）
// ============================================================================

/** 截图请求：无参数，主进程弹出全屏框选覆盖窗口 */
export const screenshotCaptureReqSchema = z
  .object({ attachment: z.boolean().optional() })
  .default({});
export type ScreenshotCaptureReq = z.infer<typeof screenshotCaptureReqSchema>;

/** 截图响应：是否成功弹出框选窗口 */
export const screenshotCaptureResSchema = z.object({
  /** 是否已打开覆盖窗口（true = 本次弹出；false = 已有一个在进行中） */
  started: z.boolean(),
  dataUri: z.string().optional(),
});
export type ScreenshotCaptureRes = z.infer<typeof screenshotCaptureResSchema>;

/** 背景截图请求：覆盖窗口拉取整屏截图 data URI */
export const screenshotGetImageDataReqSchema = z.object({}).default({});
export type ScreenshotGetImageDataReq = z.infer<typeof screenshotGetImageDataReqSchema>;

/** 背景截图响应 */
export const screenshotGetImageDataResSchema = z.object({
  /** data URI 格式：data:image/png;base64,xxxx（物理像素整屏） */
  dataUri: z.string().min(1),
  windows: z
    .array(z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }))
    .optional(),
});
export type ScreenshotGetImageDataRes = z.infer<typeof screenshotGetImageDataResSchema>;

/** 确认框选请求：选区物理像素矩形（覆盖窗口已按 devicePixelRatio 换算） */
export const screenshotConfirmReqSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
});
export type ScreenshotConfirmReq = z.infer<typeof screenshotConfirmReqSchema>;

/** 确认框选响应 */
export const screenshotConfirmResSchema = z.object({
  /** 裁剪后的 PNG 文件绝对路径（<数据目录>/screenshots/<时间戳>.png） */
  path: z.string().min(1),
});
export type ScreenshotConfirmRes = z.infer<typeof screenshotConfirmResSchema>;

/** 拖拽框选请求：选区物理像素矩形（与 confirm 相同），触发 OS 级文件拖拽到中转区 */
export const screenshotDragStartReqSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
});
export type ScreenshotDragStartReq = z.infer<typeof screenshotDragStartReqSchema>;

/** 拖拽框选响应：裁剪后的 PNG 文件绝对路径（已通过 startDrag 发起 OS 级拖拽） */
export const screenshotDragStartResSchema = z.object({
  path: z.string().min(1),
});
export type ScreenshotDragStartRes = z.infer<typeof screenshotDragStartResSchema>;

/** 取消框选请求：无参数，关闭覆盖窗口 */
export const screenshotCancelReqSchema = z.object({}).default({});
export type ScreenshotCancelReq = z.infer<typeof screenshotCancelReqSchema>;

/** 取消框选响应：空 */
export const screenshotCancelResSchema = z.object({}).default({});
export type ScreenshotCancelRes = z.infer<typeof screenshotCancelResSchema>;

// ============================================================================
// clipper.* —— 地址栏剪藏按钮（Markdown / MHTML / PDF / 截图）
// ============================================================================

/** 剪藏保存格式（ocr 为预留禁用项） */
export const clipperFormatSchema = z.enum(['markdown', 'mhtml', 'pdf', 'screenshot', 'ocr']);
export type ClipperFormat = z.infer<typeof clipperFormatSchema>;

/** 快照方式：clean = 正文清洗后导出；original = 当前页面原样导出 */
export const clipperSnapshotModeSchema = z.enum(['clean', 'original']);
export type ClipperSnapshotMode = z.infer<typeof clipperSnapshotModeSchema>;

/** 页面快照中的保护信号（仅用于 UI 提示，不作为安全判定） */
export const clipperPageSignalsSchema = z.object({
  /** 页面注册了 copy/selectstart/contextmenu 拦截 */
  copyBlocked: z.boolean().default(false),
  /** 页面使用 user-select:none */
  userSelectNone: z.boolean().default(false),
  /** 页面存在 canvas（可能只有像素没有 DOM 文本） */
  hasCanvas: z.boolean().default(false),
  /** 页面存在开放 Shadow DOM */
  hasOpenShadow: z.boolean().default(false),
  /** 页面存在可能无法直接遍历的闭 Shadow DOM（由页面自报） */
  hasClosedShadow: z.boolean().default(false),
  /** 子 frame 数量（跨域 iframe 会在主进程补抽） */
  frameCount: z.number().int().min(0).default(0),
  /** 图片数量（判断是否偏图文页面） */
  imageCount: z.number().int().min(0).default(0),
  /** 页面 body.innerText 长度（粗判正文量） */
  textLength: z.number().int().min(0).default(0),
});
export type ClipperPageSignals = z.infer<typeof clipperPageSignalsSchema>;

/** 打开剪藏面板 */
export const clipperOpenReqSchema = z.object({
  tabId: z.number().int().positive(),
});
export type ClipperOpenReq = z.infer<typeof clipperOpenReqSchema>;
export const clipperOpenResSchema = z.object({ ok: z.literal(true) });
export type ClipperOpenRes = z.infer<typeof clipperOpenResSchema>;

/**
 * 拉取当前页面快照。
 *
 * html 为清理 script/style 后的完整 HTML（Defuddle 在渲染层面板解析）；
 * selectionHtml 用于“选中优先”剪藏。字符串上限 16MB，防止异常页面耗尽内存。
 */
export const clipperPageReqSchema = z.object({
  tabId: z.number().int().positive(),
});
export type ClipperPageReq = z.infer<typeof clipperPageReqSchema>;

export const clipperPageResSchema = z.object({
  url: z.string().max(16384),
  title: z.string().max(4096),
  favicon: z.string().max(16384).optional(),
  html: z.string().max(16 * 1024 * 1024),
  selectionHtml: z
    .string()
    .max(4 * 1024 * 1024)
    .default(''),
  selectionText: z
    .string()
    .max(2 * 1024 * 1024)
    .default(''),
  signals: clipperPageSignalsSchema,
});
export type ClipperPageRes = z.infer<typeof clipperPageResSchema>;

/** 剪藏配置（主进程解析设置默认值后返回） */
export const clipperConfigReqSchema = z.object({}).default({});
export type ClipperConfigReq = z.infer<typeof clipperConfigReqSchema>;

export const clipperConfigResSchema = z.object({
  theme: z.enum(['light', 'dark']),
  defaultFormat: clipperFormatSchema,
  cleanSnapshot: z.boolean(),
  selectionPriority: z.boolean(),
  loadLazyContent: z.boolean(),
  /** CL12：是否剪除正文末尾的中文信息栏短行（来源：/作者：/评论：等，默认 true） */
  trimBoilerplate: z.boolean(),
  /** CL11：剪藏 Markdown 时是否下载远程图片到本地 assets/ 目录（默认 true） */
  localizeImages: z.boolean(),
  noteNameFormat: z.string().max(512),
  properties: z.string().max(32 * 1024),
  content: z.string().max(64 * 1024),
  saveDirLabel: z.string().max(512),
});
export type ClipperConfigRes = z.infer<typeof clipperConfigResSchema>;

/**
 * 保存 Markdown（由面板生成完整文件内容，主进程只负责路径与落盘）。
 *
 * CL11：pageUrl 可选，用于图片本地化时的 Referer 防盗链；localizeImages
 * 开启时主进程下载远程图片到 assets/ 并重写 md 中的图片路径。
 * subDir 可选，指定 clipper 下的子目录（空=根目录）。
 */
export const clipperSaveMarkdownReqSchema = z.object({
  noteName: z.string().min(1).max(512),
  markdown: z.string().max(20 * 1024 * 1024),
  /** 源页面 URL（图片本地化时用于 Referer；不传则不设 Referer） */
  pageUrl: z.string().max(4096).optional(),
  /** 保存子目录（空=clipper 根目录；主进程净化后拼接） */
  subDir: z.string().max(256).optional(),
});
export type ClipperSaveMarkdownReq = z.infer<typeof clipperSaveMarkdownReqSchema>;

export const clipperSaveMarkdownResSchema = z.object({
  path: z.string().min(1),
  /** 非致命警告（如图片下载失败保留原链接） */
  warnings: z.array(z.string().max(1024)).default([]),
});
export type ClipperSaveMarkdownRes = z.infer<typeof clipperSaveMarkdownResSchema>;

/**
 * 保存快照。
 *
 * mode=clean 时必须携带 cleanedHtml（面板用 Defuddle 正文重组）；
 * mode=original 时主进程直接使用 tab.webContents 导出当前页面。
 */
export const clipperSaveSnapshotReqSchema = z.object({
  /** original 模式必填；clean 模式已由面板生成 HTML，可不依赖 tab 存活 */
  tabId: z.number().int().positive().optional(),
  format: z.enum(['mhtml', 'pdf', 'screenshot']),
  mode: clipperSnapshotModeSchema,
  noteName: z.string().min(1).max(512),
  cleanedHtml: z
    .string()
    .max(20 * 1024 * 1024)
    .optional(),
  /** 保存子目录（空=clipper 根目录；主进程净化后拼接） */
  subDir: z.string().max(256).optional(),
});
export type ClipperSaveSnapshotReq = z.infer<typeof clipperSaveSnapshotReqSchema>;

export const clipperSaveSnapshotResSchema = z.object({
  /** 保存的文件路径；截图超过单张上限时为多段路径 */
  paths: z.array(z.string().min(1)).min(1),
  /** 非致命提示（如分段截图、回退视口截图） */
  warnings: z.array(z.string().max(1024)).default([]),
});
export type ClipperSaveSnapshotRes = z.infer<typeof clipperSaveSnapshotResSchema>;

/** 列出 clipper 目录下的子文件夹（供面板保存路径选择器） */
export const clipperListSubDirsReqSchema = z.object({}).default({});
export type ClipperListSubDirsReq = z.infer<typeof clipperListSubDirsReqSchema>;
export const clipperListSubDirsResSchema = z.object({
  dirs: z.array(z.string().max(256)).default([]),
});
export type ClipperListSubDirsRes = z.infer<typeof clipperListSubDirsResSchema>;

/** 复制 Markdown 到系统剪贴板 */
export const clipperCopyReqSchema = z.object({
  text: z.string().max(20 * 1024 * 1024),
});
export type ClipperCopyReq = z.infer<typeof clipperCopyReqSchema>;
export const clipperCopyResSchema = z.object({ ok: z.literal(true) });
export type ClipperCopyRes = z.infer<typeof clipperCopyResSchema>;

/** 关闭剪藏面板 */
export const clipperCloseReqSchema = z.object({}).default({});
export type ClipperCloseReq = z.infer<typeof clipperCloseReqSchema>;
export const clipperCloseResSchema = z.object({ ok: z.literal(true) });
export type ClipperCloseRes = z.infer<typeof clipperCloseResSchema>;

/**
 * 通过宿主只读查看器打开本地 MHTML。
 *
 * 渲染层的文件选择器/拖放入口不能直接 tab.create(file://...)：普通 BrowserView
 * 会启用页面脚本，绕过 MHTML 查看器的 `javascript:false` 安全边界。本通道让
 * 所有入口统一走主进程 routeLocalFile 的只读查看器分支。
 */
export const clipperOpenMhtmlFileReqSchema = z.object({
  path: z.string().min(1).max(4096),
});
export type ClipperOpenMhtmlFileReq = z.infer<typeof clipperOpenMhtmlFileReqSchema>;
export const clipperOpenMhtmlFileResSchema = z.object({ ok: z.literal(true) });
export type ClipperOpenMhtmlFileRes = z.infer<typeof clipperOpenMhtmlFileResSchema>;

// ============================================================================
// M14 Page Context Extractor（W4-D4 demo）
// ============================================================================

/** 抽取方法 */
export const extractionMethodSchema = z.enum(['readability', 'dom-simplified', 'raw-text']);
export type ExtractionMethod = z.infer<typeof extractionMethodSchema>;

/** 抽取出的页面上下文（契约 F §3 ExtractedPageContext） */
export const extractedPageContextSchema = z.object({
  url: urlSchema,
  title: titleSchema,
  extractedAt: z.string().min(1),
  byline: z.string().optional(),
  excerpt: z.string().optional(),
  textContent: z.string(),
  markdown: z.string(),
  length: z.number().int().nonnegative(),
  language: z.string().optional(),
  siteName: z.string().optional(),
  extraction_method: extractionMethodSchema,
  warnings: z.array(z.string()).default([]),
});
export type ExtractedPageContext = z.infer<typeof extractedPageContextSchema>;

/** page.extract：抽取当前激活 tab 的页面正文 */
export const pageExtractReqSchema = z.object({
  tabId: tabIdSchema,
  /** 最大字符数（PC3 默认 50_000） */
  maxLength: z.number().int().positive().max(200_000).optional(),
});
export type PageExtractReq = z.infer<typeof pageExtractReqSchema>;

export const pageExtractResSchema = z.object({
  context: extractedPageContextSchema,
});
export type PageExtractRes = z.infer<typeof pageExtractResSchema>;

// ============================================================================
// Translate 域（M24 网页翻译 · 免费接口引擎，与 AI Provider / pi 模块完全隔离）
// ============================================================================

/**
 * v1 支持的目标语言（2026-08-30 评审确认：zh-CN 必含且为默认）。
 * 各引擎内部做自身代码映射（微软 zh-Hans/zh-Hant，谷歌原样），对外统一用本表代码。
 */
export const TRANSLATE_TARGET_LANGS = [
  'zh-CN',
  'zh-TW',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'ru',
  'es',
] as const;
export type TranslateTargetLang = (typeof TRANSLATE_TARGET_LANGS)[number];
export const translateTargetLangSchema = z.enum(TRANSLATE_TARGET_LANGS);

/**
 * 引擎选择：auto = 按网络环境自动（直连微软优先 / 走系统代理谷歌优先，双引擎互为兜底，
 * 判定规则见 main/translate/translate-manager.ts §7.5 设计），或手动锁定某一引擎。
 */
export const translateEngineSettingSchema = z.enum(['auto', 'microsoft', 'google', 'mymemory']);
export type TranslateEngineSetting = z.infer<typeof translateEngineSettingSchema>;

/** translate.start：对指定 tab 启动整页翻译（已激活时先恢复原文再重新采集）；返回后经 translate:progress 事件推送进度 */
export const translateStartReqSchema = z.object({
  tabId: tabIdSchema,
  targetLang: translateTargetLangSchema.optional(),
  engine: translateEngineSettingSchema.optional(),
});
export type TranslateStartReq = z.infer<typeof translateStartReqSchema>;

export const translateStartResSchema = z.object({
  status: z.enum(['started', 'skipped']),
  /** 源语言（页面 lang 属性或引擎检测） */
  detectedLang: z.string().optional(),
  segmentCount: z.number().int().nonnegative().optional(),
  message: z.string().optional(),
});
export type TranslateStartRes = z.infer<typeof translateStartResSchema>;

/** translate.stop：停止翻译并恢复原文 */
export const translateStopReqSchema = z.object({ tabId: tabIdSchema });
export type TranslateStopReq = z.infer<typeof translateStopReqSchema>;

export const translateStopResSchema = z.object({
  /** restored = 曾激活且已恢复；idle = 本就未在翻译 */
  status: z.enum(['restored', 'idle']),
});
export type TranslateStopRes = z.infer<typeof translateStopResSchema>;

/** translate.getStatus：地址栏翻译按钮态查询 */
export const translateGetStatusReqSchema = z.object({ tabId: tabIdSchema });
export type TranslateGetStatusReq = z.infer<typeof translateGetStatusReqSchema>;

export const translateGetStatusResSchema = z.object({
  active: z.boolean(),
  /** 设置中的引擎选择（auto/microsoft/google） */
  engine: translateEngineSettingSchema.optional(),
  /** auto 解析 / 手动锁定后实际生效的引擎（failover 切换后随之更新） */
  resolvedEngine: z.enum(['microsoft', 'google', 'mymemory']).optional(),
  targetLang: z.string().optional(),
  segmentCount: z.number().int().nonnegative().optional(),
});
export type TranslateGetStatusRes = z.infer<typeof translateGetStatusResSchema>;

/** translate.translateSelection：划词翻译（右键菜单 selectionText，不走页面注入） */
export const translateSelectionReqSchema = z.object({
  tabId: tabIdSchema,
  text: z.string().min(1).max(5000),
  targetLang: translateTargetLangSchema.optional(),
});
export type TranslateSelectionReq = z.infer<typeof translateSelectionReqSchema>;

export const translateSelectionResSchema = z.object({
  result: z.string(),
  detectedLang: z.string().optional(),
});
export type TranslateSelectionRes = z.infer<typeof translateSelectionResSchema>;

/**
 * translate:selection-result 事件 payload：划词翻译结果卡（独立透明子窗口消费）。
 * 选区锚点坐标（x/y）由主进程用于定位子窗口，不下发给渲染层；
 * theme 需显式下发——悬浮子窗口不经过主窗口渲染层的 ThemeProvider。
 * seq：主进程递增序号，渲染层实测文本尺寸经 translate.cardResize 回报时原样带回，
 * 供主进程丢弃旧结果的过期测量（结果卡尺寸自适应，2026-11-10）。
 */
export const translateSelectionResultEventSchema = z.object({
  tabId: tabIdSchema,
  source: z.string().max(5000),
  result: z.string().optional(),
  error: z.string().optional(),
  theme: z.enum(['light', 'dark']),
  seq: z.number().int().nonnegative().optional(),
});
export type TranslateSelectionResultEvent = z.infer<typeof translateSelectionResultEventSchema>;

/** translate.cardResize：结果卡渲染层实测文本尺寸回报，主进程据此重设窗口 bounds */
export const translateCardResizeReqSchema = z.object({
  /** 关联的结果序号（translate:selection-result 的 seq 原样带回） */
  seq: z.number().int().nonnegative(),
  /** 文本自然宽度（px，渲染层已按测量上限截断） */
  width: z.number().int().nonnegative(),
  /** 文本在 width 定宽下的实际高度（px） */
  height: z.number().int().nonnegative(),
});
export type TranslateCardResizeReq = z.infer<typeof translateCardResizeReqSchema>;

export const translateCardResizeResSchema = z.object({});
export type TranslateCardResizeRes = z.infer<typeof translateCardResizeResSchema>;

// ============================================================================
// Mail 域（M25 邮箱模块 · imapflow + nodemailer + postal-mime）
// ============================================================================

/** 邮箱账户 ID：UUID v4 */
export const mailAccountIdSchema = z.string().uuid();
export type MailAccountId = z.infer<typeof mailAccountIdSchema>;

/** IMAP UID：正整数，服务器分配的唯一标识 */
export const mailUidSchema = z.number().int().positive();
export type MailUid = z.infer<typeof mailUidSchema>;

/** 邮箱账户（返回渲染层时不含密码——密码仅存 safeStorage） */
export const mailAccountSchema = z.object({
  authProvider: z.enum(['gmail', 'outlook']).optional(),
  id: mailAccountIdSchema,
  name: z.string(),
  email: z.string().email(),
  imapHost: z.string(),
  imapPort: z.number().int().positive().default(993),
  imapSecure: z.boolean().default(true),
  smtpHost: z.string().optional(),
  smtpPort: z.number().int().positive().optional(),
  smtpSecure: z.boolean().optional(),
  createdAt: z.number().int(),
  /** 密码密文是否在库（2026-11-10）：false = 需 UI 重授权（卸载重装/迁移可致丢失） */
  hasPassword: z.boolean(),
});
export type MailAccount = z.infer<typeof mailAccountSchema>;

// OAuth 仅传递应用配置与授权动作，令牌永不返回渲染层。
export const mailOAuthConfigGetReqSchema = z.object({ provider: z.enum(['gmail', 'outlook']) });
export const mailOAuthConfigGetResSchema = z.object({
  clientId: z.string(),
  hasClientSecret: z.boolean(),
});
export const mailOAuthConfigSetReqSchema = mailOAuthConfigGetReqSchema.extend({
  clientId: z.string().trim().min(1).max(512),
  clientSecret: z.string().max(2048).optional(),
});
export const mailOAuthOkSchema = z.object({ ok: z.literal(true) });
export const mailOAuthLoginReqSchema = mailOAuthConfigGetReqSchema.extend({
  email: z.string().email(),
  name: z.string().min(1).max(256),
  accountId: mailAccountIdSchema.optional(),
});

// --- mail.account.list ---

export const mailAccountListReqSchema = z.object({});
export type MailAccountListReq = z.infer<typeof mailAccountListReqSchema>;

export const mailAccountListResSchema = z.object({
  accounts: z.array(mailAccountSchema),
});
export type MailAccountListRes = z.infer<typeof mailAccountListResSchema>;

// --- mail.account.add ---

export const mailAccountAddReqSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  imapHost: z.string(),
  imapPort: z.number().int().positive().default(993),
  imapSecure: z.boolean().default(true),
  password: z.string().min(1),
  smtpHost: z.string().optional(),
  smtpPort: z.number().int().positive().optional(),
  smtpSecure: z.boolean().optional(),
});
export type MailAccountAddReq = z.infer<typeof mailAccountAddReqSchema>;

export const mailAccountAddResSchema = z.object({
  account: mailAccountSchema,
});
export type MailAccountAddRes = z.infer<typeof mailAccountAddResSchema>;

// --- mail.account.setPassword ---

export const mailAccountSetPasswordReqSchema = z.object({
  accountId: mailAccountIdSchema,
  password: z.string().min(1),
});
export type MailAccountSetPasswordReq = z.infer<typeof mailAccountSetPasswordReqSchema>;

export const mailAccountSetPasswordResSchema = z.object({
  ok: z.literal(true),
});
export type MailAccountSetPasswordRes = z.infer<typeof mailAccountSetPasswordResSchema>;

// --- mail.account.delete ---

export const mailAccountDeleteReqSchema = z.object({
  accountId: mailAccountIdSchema,
});
export type MailAccountDeleteReq = z.infer<typeof mailAccountDeleteReqSchema>;

export const mailAccountDeleteResSchema = z.object({
  ok: z.literal(true),
});
export type MailAccountDeleteRes = z.infer<typeof mailAccountDeleteResSchema>;

// --- mail.account.test ---

export const mailAccountTestReqSchema = z.object({
  imapHost: z.string(),
  imapPort: z.number().int().positive().default(993),
  imapSecure: z.boolean().default(true),
  email: z.string().email(),
  password: z.string().min(1),
});
export type MailAccountTestReq = z.infer<typeof mailAccountTestReqSchema>;

export const mailAccountTestResSchema = z.object({
  ok: z.literal(true),
  folders: z.array(z.string()).optional(),
});
export type MailAccountTestRes = z.infer<typeof mailAccountTestResSchema>;

// --- 文件夹 ---

export const mailFolderSchema = z.object({
  path: z.string(),
  name: z.string(),
  delimiter: z.string().default('/'),
  flags: z.array(z.string()).default([]),
  exists: z.number().int(),
  unseen: z.number().int(),
});
export type MailFolder = z.infer<typeof mailFolderSchema>;

export const mailFolderListReqSchema = z.object({
  accountId: mailAccountIdSchema,
});
export type MailFolderListReq = z.infer<typeof mailFolderListReqSchema>;

export const mailFolderListResSchema = z.object({
  folders: z.array(mailFolderSchema),
  /** Phase 1 缓存：true = 从 SQLite 即时返回（后台 IMAP 刷新中） */
  fromCache: z.boolean().default(false),
});
export type MailFolderListRes = z.infer<typeof mailFolderListResSchema>;

// --- 邮件信封与摘要 ---

export const mailMessageEnvelopeSchema = z.object({
  subject: z.string(),
  from: z.string(),
  to: z.array(z.string()),
  date: z.string(),
  size: z.number().int(),
});
export type MailMessageEnvelope = z.infer<typeof mailMessageEnvelopeSchema>;

export const mailMessageSummarySchema = z.object({
  uid: mailUidSchema,
  envelope: mailMessageEnvelopeSchema,
  flags: z.array(z.string()).default([]),
  folder: z.string(),
});
export type MailMessageSummary = z.infer<typeof mailMessageSummarySchema>;

// --- mail.message.list ---

export const mailMessageListReqSchema = z.object({
  accountId: mailAccountIdSchema,
  folder: z.string().default('INBOX'),
  limit: z.number().int().positive().max(200).default(50),
  offset: z.number().int().nonnegative().default(0),
});
export type MailMessageListReq = z.infer<typeof mailMessageListReqSchema>;

export const mailMessageListResSchema = z.object({
  messages: z.array(mailMessageSummarySchema),
  total: z.number().int(),
  /** Phase 1 缓存：true = 从 SQLite 即时返回（后台 IMAP 增量同步中） */
  fromCache: z.boolean().default(false),
});
export type MailMessageListRes = z.infer<typeof mailMessageListResSchema>;

// --- mail.message.fetch ---

export const mailMessageFetchReqSchema = z.object({
  accountId: mailAccountIdSchema,
  folder: z.string(),
  uid: mailUidSchema,
});
export type MailMessageFetchReq = z.infer<typeof mailMessageFetchReqSchema>;

export const mailMessageFetchResSchema = z.object({
  uid: mailUidSchema,
  html: z.string().optional(),
  text: z.string().optional(),
  /** 邮件正文渲染 URL（urchin://mail-content/<token>）——HTML 经 sanitize + cid 重写
   *  后存入主进程内容库，经协议路由以独立 CSP 下发（图片/样式不受主窗口 CSP 限制） */
  contentUrl: z.string().optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        contentType: z.string(),
        size: z.number().int(),
      }),
    )
    .default([]),
});
export type MailMessageFetchRes = z.infer<typeof mailMessageFetchResSchema>;

// --- mail.message.markRead ---

export const mailMessageMarkReadReqSchema = z.object({
  accountId: mailAccountIdSchema,
  folder: z.string(),
  uid: mailUidSchema,
  seen: z.boolean(),
});
export type MailMessageMarkReadReq = z.infer<typeof mailMessageMarkReadReqSchema>;

export const mailMessageMarkReadResSchema = z.object({
  ok: z.literal(true),
});
export type MailMessageMarkReadRes = z.infer<typeof mailMessageMarkReadResSchema>;

// --- mail.message.translate（M25 邮件翻译，复用 M24 引擎层） ---

export const mailMessageTranslateReqSchema = z.object({
  accountId: mailAccountIdSchema,
  folder: z.string(),
  uid: mailUidSchema,
  /** 目标语言显式指定（缺省走中英自动判定：含 CJK → en，否则 zh-CN） */
  targetLang: z.enum(['zh-CN', 'en']).optional(),
});
export type MailMessageTranslateReq = z.infer<typeof mailMessageTranslateReqSchema>;

export const mailMessageTranslateResSchema = z.object({
  /** 译文渲染 URL（urchin://mail-content/<token>，原邮件有 HTML 时返回） */
  contentUrl: z.string().optional(),
  /** 译文纯文本（原邮件仅纯文本时返回） */
  text: z.string().optional(),
  /** 引擎检测的源语言 */
  detectedLang: z.string().optional(),
  /** 实际生效引擎（failover 后为备用引擎） */
  engine: z.enum(['microsoft', 'google', 'mymemory']),
  /** 实际目标语言 */
  targetLang: z.string(),
});
export type MailMessageTranslateRes = z.infer<typeof mailMessageTranslateResSchema>;

// --- mail.message.send（W2 SMTP 发信） ---

export const mailMessageSendReqSchema = z.object({
  accountId: mailAccountIdSchema,
  to: z.array(z.string().min(1)).min(1),
  cc: z.array(z.string().min(1)).optional(),
  bcc: z.array(z.string().min(1)).optional(),
  subject: z.string(),
  text: z.string(),
  html: z.string().optional(),
  /** 回复的原始邮件 UID（可选：回复时自动引用原文） */
  inReplyToUid: mailUidSchema.optional(),
  /** 附件列表（base64 编码内容，经 IPC 传输） */
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        contentType: z.string().optional(),
        /** base64 编码的文件内容 */
        contentBase64: z.string(),
        size: z.number().int(),
      }),
    )
    .optional(),
});
export type MailMessageSendReq = z.infer<typeof mailMessageSendReqSchema>;

export const mailMessageSendResSchema = z.object({
  ok: z.literal(true),
  /** 已发送的 messageId（SMTP 返回） */
  messageId: z.string().optional(),
});
export type MailMessageSendRes = z.infer<typeof mailMessageSendResSchema>;

// --- mail.attachment.select（附件文件选择器） ---

export const mailAttachmentSelectReqSchema = z.object({});
export type MailAttachmentSelectReq = z.infer<typeof mailAttachmentSelectReqSchema>;

export const mailAttachmentSelectResSchema = z.object({
  attachments: z.array(
    z.object({
      filename: z.string(),
      contentType: z.string(),
      /** base64 编码的文件内容 */
      contentBase64: z.string(),
      size: z.number().int(),
    }),
  ),
});
export type MailAttachmentSelectRes = z.infer<typeof mailAttachmentSelectResSchema>;

// --- mail.attachment.fromPath（从路径读取附件，中转区拖入邮箱用） ---

export const mailAttachmentFromPathReqSchema = z.object({
  filePath: z.string().min(1),
});
export type MailAttachmentFromPathReq = z.infer<typeof mailAttachmentFromPathReqSchema>;

export const mailAttachmentFromPathResSchema = z.object({
  attachment: z.object({
    filename: z.string(),
    contentType: z.string(),
    contentBase64: z.string(),
    size: z.number().int(),
  }),
});
export type MailAttachmentFromPathRes = z.infer<typeof mailAttachmentFromPathResSchema>;

// --- 新邮件事件（单向推送，mail.event.newMessage） ---

export const mailEventNewMessageSchema = z.object({
  accountId: mailAccountIdSchema,
  folder: z.string(),
  uid: mailUidSchema,
  envelope: mailMessageEnvelopeSchema,
});
export type MailEventNewMessage = z.infer<typeof mailEventNewMessageSchema>;

// ============================================================================
// update.* —— 应用自动更新（dev.114 提前落地 · GitHub Releases dev 预发布通道）
// ============================================================================

/**
 * 更新状态机（跨进程唯一真源在主进程 update-service）：
 * disabled=开发态/未启用（!app.isPackaged）；idle=就绪未检查；checking=检查中；
 * up-to-date=已最新；available=发现新版本（可下载）；downloading=下载中（带进度）；
 * downloaded=已下载（可安装；退出应用时自动安装）；installing=正在退出安装；
 * error=失败（error 字段给原因）。
 */
export const updateStatusSchema = z.enum([
  'disabled',
  'idle',
  'checking',
  'up-to-date',
  'available',
  'downloading',
  'downloaded',
  'installing',
  'error',
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

/** 下载进度快照（来源 electron-updater download-progress 事件）。 */
export const updateProgressSchema = z.object({
  /** 0-100 */
  percent: z.number().min(0).max(100),
  /** 已传输字节数 */
  transferred: z.number().nonnegative(),
  /** 总字节数（服务端未给 Content-Length 时为 0） */
  total: z.number().nonnegative(),
  /** 实时速率（字节/秒） */
  bytesPerSecond: z.number().nonnegative(),
});
export type UpdateProgress = z.infer<typeof updateProgressSchema>;

/**
 * 更新状态快照：update.getState / check / download 的返回值与
 * `update:event` 推送（主进程状态变化时广播）共用同一结构。
 */
export const updateStateSchema = z.object({
  status: updateStatusSchema,
  /** 当前安装版本（app.getVersion()，如 0.1.0-dev.113） */
  currentVersion: z.string().min(1),
  /** 新版本号（available / downloading / downloaded 时存在） */
  latestVersion: z.string().min(1).optional(),
  /** release 标题（electron-updater releaseName；通常为 GitHub release 名） */
  releaseName: z.string().optional(),
  /** 更新说明（release notes 纯文本；非字符串格式时不返回） */
  releaseNotes: z.string().optional(),
  /** 下载进度（downloading 时存在） */
  progress: updateProgressSchema.optional(),
  /** 失败原因（error 时存在，人类可读） */
  error: z.string().optional(),
  /** 最近一次检查完成时间（ISO 8601；从未检查时缺失） */
  checkedAt: z.string().optional(),
});
export type UpdateState = z.infer<typeof updateStateSchema>;

// --- update.getState（读取当前状态快照，打开设置页时调用） ---

export const updateGetStateReqSchema = z.object({}).default({});
export type UpdateGetStateReq = z.infer<typeof updateGetStateReqSchema>;
export const updateGetStateResSchema = updateStateSchema;

// --- update.check（手动检查更新；GitHub 抓取慢，handler 侧放宽 IPC 超时） ---

export const updateCheckReqSchema = z.object({}).default({});
export type UpdateCheckReq = z.infer<typeof updateCheckReqSchema>;
export const updateCheckResSchema = updateStateSchema;

// --- update.download（开始下载；立即返回，进度经 update:event 推送） ---

export const updateDownloadReqSchema = z.object({}).default({});
export type UpdateDownloadReq = z.infer<typeof updateDownloadReqSchema>;
export const updateDownloadResSchema = updateStateSchema;

// --- update.install（退出应用并安装已下载的新版本） ---

export const updateInstallReqSchema = z.object({}).default({});
export type UpdateInstallReq = z.infer<typeof updateInstallReqSchema>;
export const updateInstallResSchema = z.object({ ok: z.literal(true) });
export type UpdateInstallRes = z.infer<typeof updateInstallResSchema>;

// ============================================================================
// Runtime 域（设置-关于 · 运行时信息）：便携 Node 运行时探测。
// 便携 Node（scripts/fetch-node.mjs 产物，X4）是 dsh 在打包态的独立运行时——
// Electron 内置 Node 会被 dsh 的 node-addon-require-builtin 指纹校验拒绝。
// 用户需在「设置 → 关于 → 运行时信息」自助确认其是否随安装包装上且可运行。
// ============================================================================

// --- runtime.portableNode（探测便携 Node：路径/是否存在/可运行/版本） ---

export const runtimePortableNodeReqSchema = z.object({}).default({});
export type RuntimePortableNodeReq = z.infer<typeof runtimePortableNodeReqSchema>;

export const runtimePortableNodeResSchema = z.object({
  /** 便携 node.exe 期望路径（无论是否实际存在，用于支持诊断） */
  path: z.string().min(1),
  /** 文件存在 */
  installed: z.boolean(),
  /** `node.exe --version` 探测成功（installed=false 时恒为 false） */
  runnable: z.boolean(),
  /** 探测到的版本（如 v24.22.0；runnable=false 时缺失） */
  version: z.string().min(1).optional(),
  /** 探测失败原因（runnable=false 时存在，人类可读） */
  error: z.string().optional(),
});
export type RuntimePortableNodeRes = z.infer<typeof runtimePortableNodeResSchema>;

// ============================================================================
// Logs 域（设置 · 运行日志）：展示项目全部运行/报错日志
// ============================================================================
// 2026-11-07 用户指令：设置页「关于」分类下新增「运行日志」选项卡；日志保存位置
// 跟随数据目录，不提供单独设置项。日志由 @urchin/logger 的文件落点写入
// `<数据目录>/logs/app-YYYY-MM-DD.log`（JSONL，一行一条 LogEntry），此处仅读取。

/** 日志级别（与 @urchin/logger 的 LogLevel 对齐） */
export const logLevelNameSchema = z.enum(['ERROR', 'WARN', 'INFO', 'DEBUG']);
export type LogLevelName = z.infer<typeof logLevelNameSchema>;

/** 单条日志（跨进程传输形状；meta 为脱敏后的结构化字段） */
export const logEntryDtoSchema = z.object({
  timestamp: z.string().min(1),
  level: logLevelNameSchema,
  module: z.string(),
  message: z.string(),
  meta: z.record(z.unknown()).optional(),
  processId: z.number().int(),
  sessionId: z.string(),
});
export type LogEntryDto = z.infer<typeof logEntryDtoSchema>;

// --- logs.read（按级别/关键词读取最近日志，新 → 旧） ---

export const logsReadReqSchema = z
  .object({
    /** 返回条数上限（默认 500，最大 2000） */
    limit: z.number().int().min(1).max(2000).optional().default(500),
    /** 仅返回指定级别 */
    level: logLevelNameSchema.optional(),
    /** 关键词（匹配 module / message / meta，不区分大小写） */
    query: z.string().max(200).optional(),
  })
  .default({});
export type LogsReadReq = z.infer<typeof logsReadReqSchema>;

export const logsReadResSchema = z.object({
  entries: z.array(logEntryDtoSchema),
  /** 扫描范围内命中的总条数（可能大于 entries.length，受 limit 截断） */
  total: z.number().int().nonnegative(),
  /** 日志目录绝对路径（展示用） */
  dir: z.string(),
  /** 当前写入的文件名 */
  currentFile: z.string(),
});
export type LogsReadRes = z.infer<typeof logsReadResSchema>;

// --- logs.info（日志保存位置 + 文件列表） ---

export const logsInfoReqSchema = z.object({}).default({});
export type LogsInfoReq = z.infer<typeof logsInfoReqSchema>;

export const logsInfoResSchema = z.object({
  dir: z.string(),
  currentFile: z.string(),
  files: z.array(
    z.object({
      name: z.string(),
      size: z.number().int().nonnegative(),
      modifiedAt: z.string(),
    }),
  ),
});
export type LogsInfoRes = z.infer<typeof logsInfoResSchema>;

// --- logs.clientError（渲染进程报错上报：JS 异常 / 未处理 rejection） ---

export const logsClientErrorReqSchema = z.object({
  /** 错误消息（截断到 2000 字符） */
  message: z.string().min(1).max(2000),
  /** 堆栈（可缺省，截断到 8000 字符） */
  stack: z.string().max(8000).optional(),
  /** 来源（文件:行:列，截断到 500 字符） */
  source: z.string().max(500).optional(),
});
export type LogsClientErrorReq = z.infer<typeof logsClientErrorReqSchema>;

export const logsClientErrorResSchema = z.object({ ok: z.boolean() });
export type LogsClientErrorRes = z.infer<typeof logsClientErrorResSchema>;

// --- logs.forward（渲染层 createLogger 的 error/warn 转发到主进程结构化日志） ---

export const logsForwardReqSchema = z.object({
  level: z.enum(['ERROR', 'WARN']),
  /** 模块名白名单：只做定位，不接收任意路径或 URL。 */
  module: z.string().regex(/^[a-zA-Z0-9._/-]{1,64}$/),
  /** 日志消息（截断到 2000 字符） */
  message: z.string().min(1).max(2000),
  /** 归一化的错误文本（截断到 2000 字符） */
  error: z.string().max(2000).optional(),
});
export type LogsForwardReq = z.infer<typeof logsForwardReqSchema>;

export const logsForwardResSchema = z.object({ ok: z.boolean() });
export type LogsForwardRes = z.infer<typeof logsForwardResSchema>;

// ============================================================================
// Phone Link 域（手机扫码互传，2026-12-10 用户指令）
// ============================================================================

/**
 * 互传文件条目：
 * - direction=received：手机发到电脑并已落盘，id 用于打开 / 定位 / 移除；
 * - direction=offered：电脑待发给手机，手机端经同一 WebSocket 拉取。
 * 不携带磁盘路径（渲染层只按 id 操作，路径由主进程持有）。
 */
export const phoneLinkFileSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  /** 收到时间（received 条目；offered 无此字段） */
  receivedAt: z.number().int().nonnegative().optional(),
});
export type PhoneLinkFile = z.infer<typeof phoneLinkFileSchema>;

/** 手机互传会话快照：running=false 时其余字段为空缺省。 */
export const phoneLinkSessionSchema = z.object({
  running: z.boolean(),
  /** 手机可访问的局域网地址（含一次性配对令牌，仅本窗口渲染层持有）。 */
  url: z.string().max(8192).optional(),
  /** 二维码 PNG data URL（主进程生成，仅 start 返回）。 */
  qrDataUrl: z.string().max(2_000_000).optional(),
  /** 当前是否有手机已连接。 */
  connected: z.boolean(),
  /** 已连接手机的名称（由 UA 推断，可能缺省）。 */
  deviceName: z.string().max(200).optional(),
  received: z.array(phoneLinkFileSchema).max(500),
  offered: z.array(phoneLinkFileSchema).max(500),
});
export type PhoneLinkSession = z.infer<typeof phoneLinkSessionSchema>;

export const phoneLinkStartReqSchema = z.object({}).default({});
export const phoneLinkStartResSchema = phoneLinkSessionSchema;
export const phoneLinkStopReqSchema = z.object({}).default({});
export const phoneLinkStopResSchema = z.object({ ok: z.literal(true) });
export const phoneLinkStatusReqSchema = z.object({}).default({});
export const phoneLinkStatusResSchema = phoneLinkSessionSchema;
/** 选择待发送文件：paths 缺省时弹系统文件选择器；拖拽入口直接传本地路径。 */
export const phoneLinkPickFilesReqSchema = z
  .object({
    paths: z.array(z.string().min(1).max(4096)).max(100).optional(),
  })
  .default({});
export const phoneLinkPickFilesResSchema = z.object({
  offered: z.array(phoneLinkFileSchema).max(500),
});
/** 文件动作：打开 / 在文件夹中显示 / 移除（received 会同时删除磁盘副本）。 */
export const phoneLinkFileActionReqSchema = z.object({
  direction: z.enum(['received', 'offered']),
  id: z.string().min(1).max(64),
  action: z.enum(['open', 'reveal', 'remove']),
});
export const phoneLinkFileActionResSchema = phoneLinkSessionSchema;

// ============================================================================
// IPC Schema 总表
// ============================================================================

/**
 * ipcSchema：所有 RPC 通道的单一真源。
 * key = channel 名（`<域>.<动作>`），value = { req, res } zod schema。
 * 扩展新通道时在此追加，自动通过 TypeScript 推导获得类型化 invoke。
 */
export const ipcSchema = {
  ...calendarChannels,
  'tab.create': { req: tabCreateReqSchema, res: tabCreateResSchema },
  'tab.reorder': {
    req: z.object({
      tabId: tabIdSchema,
      targetTabId: tabIdSchema,
      /**
       * 插入方位（相对 targetTabId 在渲染顺序中的位置）：before = 目标之前
       * （默认，向后兼容旧语义）；after = 目标之后——末尾追加（拖到末卡下方
       * 空白）的唯一表达方式（2026-11-15 侧栏拖拽死区修复）。
       */
      position: z.enum(['before', 'after']).default('before'),
    }),
    res: z.object({ ok: z.literal(true) }),
  },
  'tab.close': { req: tabCloseReqSchema, res: tabCloseResSchema },
  'tab.getPageBackground': {
    req: z.object({ tabId: z.number().int().positive() }),
    res: z.object({
      color: z
        .string()
        .regex(/^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/)
        .nullable(),
    }),
  },
  'tab.list': { req: tabListReqSchema, res: tabListResSchema },
  'tab.setActive': { req: tabSetActiveReqSchema, res: tabSetActiveResSchema },
  'tab.setPinned': { req: tabSetPinnedReqSchema, res: tabSetPinnedResSchema },
  'tab.setFrozen': { req: tabSetFrozenReqSchema, res: tabSetFrozenResSchema },
  'tab.moveToPane': {
    req: tabSetActiveReqSchema.extend({ paneId: z.enum(['left', 'right']) }),
    res: z.object({ moved: z.boolean() }),
  },
  /**
   * 移动标签到另一工作区（2026-12-05 用户指令：左侧栏功能页唯一性）。
   * 主进程只改写逻辑归属，不重建 webContents，页面运行状态保持不变；
   * 涉及无痕工作区的跨区移动返回 moved=false（session 隔离不可互通）。
   */
  'tab.moveToWorkspace': {
    req: z.object({
      tabId: tabIdSchema,
      workspaceId: workspaceIdSchema,
    }),
    res: z.object({ moved: z.boolean() }),
  },
  'tab.transferToPane': {
    req: z.object({
      tabId: tabIdSchema,
      paneId: z.enum(['left', 'right']),
      workspaceId: z.string().min(1).max(64),
    }),
    res: z.object({
      status: z.enum([
        'moved',
        'cancelled',
        'unavailable',
        'busy',
        'changed',
        'conflict',
        'failed',
        'partial',
        'rollback-incomplete',
      ]),
      copied: z.number().int().nonnegative(),
      remaining: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
    }),
  },
  'tab.reload': { req: tabReloadReqSchema, res: tabReloadResSchema },
  'tab.goBack': { req: tabGoBackReqSchema, res: tabGoBackResSchema },
  'tab.goForward': { req: tabGoForwardReqSchema, res: tabGoForwardResSchema },
  'tab.loadUrl': { req: tabLoadUrlReqSchema, res: tabLoadUrlResSchema },
  'tab.stop': { req: tabStopReqSchema, res: tabStopResSchema },
  'tab.captureThumbnail': {
    req: tabCaptureThumbnailReqSchema,
    res: tabCaptureThumbnailResSchema,
  },
  'tab.detachDrag.start': {
    req: tabDetachDragStartReqSchema,
    res: tabDetachDragStartResSchema,
  },
  'tab.maintenance': { req: tabMaintenanceReqSchema, res: tabMaintenanceResSchema },
  'tab.detachDrag.cancel': {
    req: tabDetachDragCancelReqSchema,
    res: tabDetachDragCancelResSchema,
  },
  'window.create': { req: windowCreateReqSchema, res: windowCreateResSchema },
  'window.close': { req: windowCloseReqSchema, res: windowCloseResSchema },
  'window.minimize': { req: windowMinimizeReqSchema, res: windowMinimizeResSchema },
  'window.toggleMaximize': {
    req: windowToggleMaximizeReqSchema,
    res: windowToggleMaximizeResSchema,
  },
  'window.getState': { req: windowGetStateReqSchema, res: windowGetStateResSchema },
  'window.createWithUrl': {
    req: windowCreateWithUrlReqSchema,
    res: windowCreateWithUrlResSchema,
  },
  'window.getCurrent': { req: windowGetCurrentReqSchema, res: windowGetCurrentResSchema },
  'window.captureUi': { req: windowCaptureUiReqSchema, res: windowCaptureUiResSchema },
  // Workspace 域（TP7 工作区）：CRUD + 清空数据；变更经 'workspace:changed' 事件广播。
  'workspace.list': { req: workspaceListReqSchema, res: workspaceListResSchema },
  'workspace.metrics': { req: workspaceMetricsReqSchema, res: workspaceMetricsResSchema },
  'workspace.icon.select': { req: workspaceIconSelectReqSchema, res: workspaceIconSelectResSchema },
  'workspace.create': { req: workspaceCreateReqSchema, res: workspaceCreateResSchema },
  'workspace.update': { req: workspaceUpdateReqSchema, res: workspaceUpdateResSchema },
  'workspace.restoreTabs': {
    req: z.object({
      windowId: z.number().int().positive(),
      workspaceId: z.string().min(1),
      paneId: z.enum(['left', 'right']).optional(),
    }),
    res: z.object({ restored: z.boolean(), activeTabId: z.number().int().positive().nullable() }),
  },
  'workspace.remove': { req: workspaceRemoveReqSchema, res: workspaceRemoveResSchema },
  'workspace.clearData': { req: workspaceClearDataReqSchema, res: workspaceClearDataResSchema },
  'workspace.reorder': { req: workspaceReorderReqSchema, res: workspaceReorderResSchema },
  'workspace.partitions.inspect': {
    req: workspacePartitionsInspectReqSchema,
    res: workspacePartitionsInspectResSchema,
  },
  'workspace.partitions.quarantine': {
    req: workspacePartitionsQuarantineReqSchema,
    res: workspacePartitionsQuarantineResSchema,
  },
  'workspace.partitions.restore': {
    req: workspacePartitionsRestoreReqSchema,
    res: workspacePartitionsRestoreResSchema,
  },
  'workspace.partitions.delete': {
    req: workspacePartitionsDeleteReqSchema,
    res: workspacePartitionsDeleteResSchema,
  },
  'history.record': { req: historyRecordReqSchema, res: historyRecordResSchema },
  'history.search': { req: historySearchReqSchema, res: historySearchResSchema },
  'history.list': { req: historyListReqSchema, res: historyListResSchema },
  'history.delete': { req: historyDeleteReqSchema, res: historyDeleteResSchema },
  'history.clear': { req: historyClearReqSchema, res: historyClearResSchema },
  'bookmark.create': { req: bookmarkCreateReqSchema, res: bookmarkCreateResSchema },
  /** 收藏栏文件夹菜单子窗口：锚点为主窗口内容区坐标（DIP），主进程换算屏幕定位。 */
  'bookmark.openFolderMenuWindow': {
    req: z.object({
      folderId: z.string().min(1),
      anchorX: z.number().int().min(0),
      anchorY: z.number().int().min(0),
    }),
    res: z.object({ ok: z.literal(true) }),
  },
  'bookmark.list': { req: bookmarkListReqSchema, res: bookmarkListResSchema },
  'bookmark.search': { req: bookmarkSearchReqSchema, res: bookmarkSearchResSchema },
  'bookmark.update': { req: bookmarkUpdateReqSchema, res: bookmarkUpdateResSchema },
  'bookmark.move': { req: bookmarkMoveReqSchema, res: bookmarkMoveResSchema },
  'bookmark.delete': { req: bookmarkDeleteReqSchema, res: bookmarkDeleteResSchema },
  'settings.get': { req: settingsGetReqSchema, res: settingsGetResSchema },
  'settings.set': { req: settingsSetReqSchema, res: settingsSetResSchema },
  'settings.getAll': { req: settingsGetAllReqSchema, res: settingsGetAllResSchema },
  'ui.layout.setState': { req: uiLayoutSetStateReqSchema, res: uiLayoutSetStateResSchema },
  'ui.splitLayout.set': { req: uiSplitLayoutSetReqSchema, res: uiSplitLayoutResSchema },
  'ui.splitLayout.get': { req: z.object({}), res: uiSplitLayoutResSchema },
  'ui.sessionLayout.get': { req: z.object({}), res: sessionLayoutSchema.nullable() },
  'ui.sessionLayout.set': {
    req: sessionLayoutPreferencesSchema,
    res: z.object({ ok: z.boolean() }),
  },
  'ui.panel.toggle': { req: uiPanelToggleReqSchema, res: uiPanelToggleResSchema },
  'ui.panel.saveBookmarkPicker': {
    req: uiPanelSaveBookmarkPickerReqSchema,
    res: uiPanelSaveBookmarkPickerResSchema,
  },
  'ui.panel.getPickerContext': {
    req: uiPanelGetPickerContextReqSchema,
    res: uiPanelGetPickerContextResSchema,
  },
  'ui.panel.close': { req: uiPanelCloseReqSchema, res: uiPanelCloseResSchema },
  'ui.theme.set': { req: uiThemeSetReqSchema, res: uiThemeSetResSchema },
  'ui.window.dragBy': { req: uiWindowDragByReqSchema, res: uiWindowDragByResSchema },
  'ui.pointer.centerInSidebar': {
    req: uiPointerCenterInSidebarReqSchema,
    res: uiPointerCenterInSidebarResSchema,
  },
  'ui.statusbar.sync': { req: uiStatusBarSyncReqSchema, res: uiStatusBarSyncResSchema },
  'ui.statusbar.getState': {
    req: uiStatusBarGetStateReqSchema,
    res: uiStatusBarGetStateResSchema,
  },
  'ui.statusbar.action': { req: uiStatusBarActionReqSchema, res: uiStatusBarActionResSchema },
  'ui.statusbar.setExpanded': {
    req: uiStatusBarSetExpandedReqSchema,
    res: uiStatusBarSetExpandedResSchema,
  },
  'ui.statusbar.anchors': { req: uiStatusBarAnchorsReqSchema, res: uiStatusBarAnchorsResSchema },
  'ui.workspace.maintenanceMenu': {
    req: uiWorkspaceMaintenanceMenuReqSchema,
    res: uiWorkspaceMaintenanceMenuResSchema,
  },
  'ui.find.open': { req: uiFindOpenReqSchema, res: uiFindOpenResSchema },
  'ui.find.query': { req: uiFindQueryReqSchema, res: uiFindQueryResSchema },
  'ui.find.close': { req: uiFindCloseReqSchema, res: uiFindCloseResSchema },
  'download.mediaState': { req: z.object({}), res: mediaComponentStateSchema },
  'download.installMedia': { req: z.object({}), res: mediaComponentStateSchema },
  'download.close': { req: z.object({}), res: z.object({ ok: z.literal(true) }) },
  'download.open': { req: resourceScanReqSchema, res: z.object({ ok: z.literal(true) }) },
  'download.scan': { req: resourceScanReqSchema, res: resourceScanResSchema },
  'download.preview': { req: resourcePreviewReqSchema, res: resourcePreviewResSchema },
  'download.start': { req: resourceStartReqSchema, res: resourceStartResSchema },
  'download.list': { req: downloadListReqSchema, res: downloadListResSchema },
  'download.cancel': { req: downloadCancelReqSchema, res: downloadCancelResSchema },
  'download.pause': { req: downloadPauseReqSchema, res: downloadPauseResSchema },
  'download.resume': { req: downloadResumeReqSchema, res: downloadResumeResSchema },
  'download.clear': { req: downloadClearReqSchema, res: downloadClearResSchema },
  'download.showInFolder': {
    req: downloadShowInFolderReqSchema,
    res: downloadShowInFolderResSchema,
  },
  // Import 域（dev.119）：从其他浏览器导入收藏夹
  'import.detectBrowsers': {
    req: importDetectBrowsersReqSchema,
    res: importDetectBrowsersResSchema,
  },
  'import.bookmarksFromFile': {
    req: importBookmarksFromFileReqSchema,
    res: importBookmarksFromFileResSchema,
  },
  'import.bookmarksFromBrowser': {
    req: importBookmarksFromBrowserReqSchema,
    res: importBookmarksFromBrowserResSchema,
  },
  // Backup 域（设置-数据 · 数据备份与恢复，ST7）：超时放宽——备份打包 / 解包
  // 携带文档树，可能远超 30s 默认值（IP7 per-channel 覆盖）。
  'backup.create': {
    req: backupCreateReqSchema,
    res: backupCreateResSchema,
  },
  'backup.restoreFromFile': {
    req: backupRestoreFromFileReqSchema,
    res: backupRestoreFromFileResSchema,
  },
  'backup.restart': {
    req: backupRestartReqSchema,
    res: backupRestartResSchema,
  },
  'dialog.selectDirectory': {
    req: dialogSelectDirectoryReqSchema,
    res: dialogSelectDirectoryResSchema,
  },
  'file.stat': { req: fileStatReqSchema, res: fileStatResSchema },
  'file.read': { req: fileReadReqSchema, res: fileReadResSchema },
  'file.write': { req: fileWriteReqSchema, res: fileWriteResSchema },
  'file.saveAs': { req: fileSaveAsReqSchema, res: fileSaveAsResSchema },
  'file.open': { req: fileOpenReqSchema, res: fileOpenResSchema },
  'file.openPath': { req: fileOpenPathReqSchema, res: fileOpenPathResSchema },
  'file.openExternal': { req: fileOpenExternalReqSchema, res: fileOpenExternalResSchema },
  'file.resourceToken': { req: fileResourceTokenReqSchema, res: fileResourceTokenResSchema },
  'file.image.read': { req: fileImageReadReqSchema, res: fileImageReadResSchema },
  'file.image.write': { req: fileImageWriteReqSchema, res: fileImageWriteResSchema },
  'file.image.saveAs': { req: fileImageSaveAsReqSchema, res: fileImageSaveAsResSchema },
  'file.dir': { req: fileDirReqSchema, res: fileDirResSchema },
  'editor.saveDraft': { req: editorSaveDraftReqSchema, res: editorSaveDraftResSchema },
  'editor.cleanupDraft': { req: editorCleanupDraftReqSchema, res: editorCleanupDraftResSchema },
  'file-association.register': {
    req: fileAssociationRegisterReqSchema,
    res: fileAssociationRegisterResSchema,
  },
  'file-association.getStatus': {
    req: fileAssociationGetStatusReqSchema,
    res: fileAssociationGetStatusResSchema,
  },
  'file-association.unregister': {
    req: fileAssociationUnregisterReqSchema,
    res: fileAssociationUnregisterResSchema,
  },
  'file-association.openSettings': {
    req: fileAssociationOpenSettingsReqSchema,
    res: fileAssociationOpenSettingsResSchema,
  },
  'file-association.setDefaultBrowser': {
    req: fileAssociationSetDefaultBrowserReqSchema,
    res: fileAssociationSetDefaultBrowserResSchema,
  },
  // pi 阶段 2 自研托管服务（utilityProcess）：launch / status / stop
  'pihost.launch': { req: pihostLaunchReqSchema, res: pihostLaunchResSchema },
  'pihost.status': { req: pihostStatusReqSchema, res: pihostStatusResSchema },
  'pihost.stop': { req: pihostStopReqSchema, res: pihostStopResSchema },
  // DeepSeek Harness 启动器：launch / status / stop（标签关闭后自动停止）
  'dsh.launch': {
    req: dshLaunchReqSchema,
    res: dshLaunchResSchema,
  },
  'dsh.status': {
    req: dshStatusReqSchema,
    res: dshStatusResSchema,
  },
  'dsh.stop': { req: dshStopReqSchema, res: dshStopResSchema },
  // 整屏框选截图（地址栏按钮）：框选裁剪存数据目录
  'screenshot.capture': { req: screenshotCaptureReqSchema, res: screenshotCaptureResSchema },
  'screenshot.getImageData': {
    req: screenshotGetImageDataReqSchema,
    res: screenshotGetImageDataResSchema,
  },
  'screenshot.confirm': { req: screenshotConfirmReqSchema, res: screenshotConfirmResSchema },
  'screenshot.dragStart': {
    req: screenshotDragStartReqSchema,
    res: screenshotDragStartResSchema,
  },
  'screenshot.cancel': { req: screenshotCancelReqSchema, res: screenshotCancelResSchema },
  // Clipper 域（地址栏剪藏按钮）：面板 + 页面快照 + Markdown/快照保存
  'clipper.open': { req: clipperOpenReqSchema, res: clipperOpenResSchema },
  'clipper.page': { req: clipperPageReqSchema, res: clipperPageResSchema },
  'clipper.config': { req: clipperConfigReqSchema, res: clipperConfigResSchema },
  'clipper.saveMarkdown': {
    req: clipperSaveMarkdownReqSchema,
    res: clipperSaveMarkdownResSchema,
  },
  'clipper.saveSnapshot': {
    req: clipperSaveSnapshotReqSchema,
    res: clipperSaveSnapshotResSchema,
  },
  'clipper.copy': { req: clipperCopyReqSchema, res: clipperCopyResSchema },
  'clipper.close': { req: clipperCloseReqSchema, res: clipperCloseResSchema },
  'clipper.listSubDirs': { req: clipperListSubDirsReqSchema, res: clipperListSubDirsResSchema },
  'clipper.openMhtmlFile': {
    req: clipperOpenMhtmlFileReqSchema,
    res: clipperOpenMhtmlFileResSchema,
  },
  'page.extract': { req: pageExtractReqSchema, res: pageExtractResSchema },
  // Translate 域（M24 网页翻译 · 免费双引擎，进度经 translate:progress 事件推送）
  'translate.start': { req: translateStartReqSchema, res: translateStartResSchema },
  'translate.stop': { req: translateStopReqSchema, res: translateStopResSchema },
  'translate.getStatus': { req: translateGetStatusReqSchema, res: translateGetStatusResSchema },
  'translate.translateSelection': {
    req: translateSelectionReqSchema,
    res: translateSelectionResSchema,
  },
  // 划词结果卡尺寸自适应：渲染层实测文本尺寸回报（seq 关联结果，过期测量忽略）
  'translate.cardResize': { req: translateCardResizeReqSchema, res: translateCardResizeResSchema },
  // Mail 域（M25 邮箱模块）
  'mail.oauth.config.get': { req: mailOAuthConfigGetReqSchema, res: mailOAuthConfigGetResSchema },
  'mail.oauth.config.set': { req: mailOAuthConfigSetReqSchema, res: mailOAuthOkSchema },
  'mail.oauth.login': { req: mailOAuthLoginReqSchema, res: mailOAuthOkSchema },
  'mail.source.read': {
    req: z
      .object({ sourceId: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) })
      .strict(),
    res: z
      .object({
        sourceId: z.string(),
        valid: z.boolean(),
        subject: z.string().max(512).optional(),
        from: z.string().max(512).optional(),
        text: z.string().max(16000).optional(),
        verifiedAt: z.number().optional(),
      })
      .strict(),
  },
  'mail.account.list': { req: mailAccountListReqSchema, res: mailAccountListResSchema },
  'mail.account.add': { req: mailAccountAddReqSchema, res: mailAccountAddResSchema },
  'mail.account.setPassword': {
    req: mailAccountSetPasswordReqSchema,
    res: mailAccountSetPasswordResSchema,
  },
  'mail.account.delete': { req: mailAccountDeleteReqSchema, res: mailAccountDeleteResSchema },
  'mail.account.test': { req: mailAccountTestReqSchema, res: mailAccountTestResSchema },
  'mail.folder.list': { req: mailFolderListReqSchema, res: mailFolderListResSchema },
  'mail.message.list': { req: mailMessageListReqSchema, res: mailMessageListResSchema },
  'mail.message.fetch': { req: mailMessageFetchReqSchema, res: mailMessageFetchResSchema },
  'mail.message.markRead': { req: mailMessageMarkReadReqSchema, res: mailMessageMarkReadResSchema },
  'mail.message.translate': {
    req: mailMessageTranslateReqSchema,
    res: mailMessageTranslateResSchema,
  },
  'mail.message.send': { req: mailMessageSendReqSchema, res: mailMessageSendResSchema },
  'mail.attachment.select': {
    req: mailAttachmentSelectReqSchema,
    res: mailAttachmentSelectResSchema,
  },
  'mail.attachment.fromPath': {
    req: mailAttachmentFromPathReqSchema,
    res: mailAttachmentFromPathResSchema,
  },
  // Update 域（M20 提前落地，dev.114）：设置页更新按钮 → GitHub Releases 自动更新。
  // 进度经 `update:event` 推送（同 translate:progress 模式），4 个 RPC 返回状态快照。
  'update.getState': { req: updateGetStateReqSchema, res: updateGetStateResSchema },
  'update.check': { req: updateCheckReqSchema, res: updateCheckResSchema },
  'update.download': { req: updateDownloadReqSchema, res: updateDownloadResSchema },
  'update.install': { req: updateInstallReqSchema, res: updateInstallResSchema },
  // Runtime 域（设置-关于 · 运行时信息）：便携 Node 探测——打包态
  // resources/node/node.exe，开发态 apps/desktop/build/node/node.exe。
  'runtime.portableNode': {
    req: runtimePortableNodeReqSchema,
    res: runtimePortableNodeResSchema,
  },
  // Logs 域（设置 · 运行日志）：日志目录跟随数据目录（DD1），展示全部运行/报错日志。
  'logs.read': { req: logsReadReqSchema, res: logsReadResSchema },
  'logs.info': { req: logsInfoReqSchema, res: logsInfoResSchema },
  'logs.clientError': { req: logsClientErrorReqSchema, res: logsClientErrorResSchema },
  'logs.forward': { req: logsForwardReqSchema, res: logsForwardResSchema },
  // Phone Link 域（手机扫码互传，2026-12-10 用户指令）：左侧栏手机按钮 →
  // 主进程在局域网起 HTTP+WebSocket 服务 → 手机扫码打开互传页。
  // 会话变化经 `phone-link:changed` 事件推送（不进契约，同 tab:maintenance）。
  'phone-link.start': { req: phoneLinkStartReqSchema, res: phoneLinkStartResSchema },
  'phone-link.stop': { req: phoneLinkStopReqSchema, res: phoneLinkStopResSchema },
  'phone-link.status': { req: phoneLinkStatusReqSchema, res: phoneLinkStatusResSchema },
  'phone-link.pickFiles': { req: phoneLinkPickFilesReqSchema, res: phoneLinkPickFilesResSchema },
  'phone-link.fileAction': {
    req: phoneLinkFileActionReqSchema,
    res: phoneLinkFileActionResSchema,
  },
} as const;

/** IPC schema 的类型推导工具：取 channel 名联合。 */
export type IpcChannel = keyof typeof ipcSchema;

/**
 * IPC schema 的类型推导工具：取某 channel 的入参类型（output type）。
 *
 * 用于 Main 端 handler 接收的已 parse 结果——带 default 的字段已被填充为必填。
 */
export type IpcReq<C extends IpcChannel> = z.infer<(typeof ipcSchema)[C]['req']>;

/**
 * IPC schema 的类型推导工具：取某 channel 的入参类型（input type）。
 *
 * 用于客户端 typedInvoke 调用方传参——带 default 的字段可选，
 * 与 zod schema 的运行时 parse 行为一致。
 */
export type IpcReqInput<C extends IpcChannel> = z.input<(typeof ipcSchema)[C]['req']>;

/** IPC schema 的类型推导工具：取某 channel 的出参类型。 */
export type IpcRes<C extends IpcChannel> = z.infer<(typeof ipcSchema)[C]['res']>;
