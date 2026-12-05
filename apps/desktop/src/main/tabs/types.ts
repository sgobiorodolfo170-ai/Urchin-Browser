/**
 * M2 Tab Manager · 类型定义
 *
 * 依据：契约 D §2 / 02-架构设计 §1 进程模型 / 04-模块全景 M2
 *
 * 设计理由（AGENTS.md §七.2 + §六 项目特化审查点「可序列化」）：
 * - Tab 含不可序列化的 webContents/view，仅存在于主进程
 * - TabSnapshot 是可序列化快照，用于跨进程传输与渲染层 store 镜像
 * - BrowserViewLike / WebContentsLike 接口将 TabManager 与 Electron 解耦，使核心逻辑可单测
 */

/** window-open handler 详情（Electron HandlerDetails 的简化子集） */
export interface WindowOpenHandlerDetails {
  readonly url: string;
  readonly frameName: string;
  readonly disposition: string;
}

/** window-open handler 响应（Electron WindowOpenHandlerResponse 的简化子集） */
export type WindowOpenHandlerResponse = { action: 'deny' } | { action: 'allow' };

/**
 * capturePage 返回的图像最小依赖接口（Electron NativeImage 的结构化子集）。
 * P2-7：标签缩略图/窗口截图链路不再 as unknown as 回 Electron.WebContents。
 */
export interface NativeImageLike {
  /** 图像是否为空（页面不可见/加载中时为 true） */
  isEmpty(): boolean;
  /** 图像尺寸（缩放计算用） */
  getSize(): { width: number; height: number };
  /** 缩放（缩略图限宽用） */
  resize(options: { width: number; height: number }): NativeImageLike;
  /** 输出 data: URL（跨进程传给渲染层） */
  toDataURL(): string;
}

/**
 * WebContents 的最小依赖接口（便于测试 mock）。
 */
export interface WebContentsLike {
  /** 加载 URL（Electron 实际返回 Promise<void>） */
  loadURL(url: string): Promise<void>;
  /** 重新加载 */
  reload(): void;
  /** 忽略缓存重新加载 */
  reloadIgnoringCache(): void;
  /** 停止加载 */
  stop(): void;
  /** 返回 */
  goBack(): void;
  /** 前进 */
  goForward(): void;
  /** 是否可返回 */
  canGoBack(): boolean;
  /** 是否可前进 */
  canGoForward(): boolean;
  /**
   * 导航历史（Electron 27+，替代弃用的 canGoBack/canGoForward）。
   * 弃用的 webContents.canGoBack 在导航高峰期需跨进程查询渲染进程，
   * 会阻塞主进程事件循环（卡顿根因）；navigationHistory 为本地同步查询。
   */
  navigationHistory?: {
    canGoBack(): boolean;
    canGoForward(): boolean;
  };
  /** 销毁（可选：Electron d.ts 未声明、运行时存在；真实 Electron BrowserView
   *  销毁链路调用，测试 mock 恒提供。P2-7 改可选以解除 BrowserView 直接赋值的类型阻塞） */
  destroy?(): void;
  /** 强制结束渲染进程（休眠标签释放内存；webContents 与事件监听保留，解冻后 reload） */
  forcefullyCrashRenderer?(): void;
  /**
   * 当前是否正在输出音频（可选，Electron webContents 才有）。
   * 自动/批量释放内存前用它跳过正在播放音频/视频的标签，避免「后台音乐突然消失」。
   */
  isCurrentlyAudible?(): boolean;
  /** 是否已销毁（可选，Electron webContents 才有） */
  isDestroyed?(): boolean;
  /** 聚焦页面（可选，Electron webContents 才有；focusActivePage 用，P2-7） */
  focus?(): void;
  /** 截取页面为图像（可选，Electron webContents 才有；缩略图/窗口截图用，P2-7） */
  capturePage?(): Promise<NativeImageLike>;
  /** 注册事件监听 */
  on(event: string, handler: (...args: unknown[]) => void): void;
  once(event: string, handler: (...args: unknown[]) => void): void;
  /** 移除事件监听（可选，Electron webContents 才有；翻译导航钩子卸载用） */
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
  /** 主进程 → 渲染进程事件（可选，Electron webContents 才有；翻译进度推送用） */
  send?(channel: string, data: unknown): void;
  /** 页内查找（可选：真实 Electron webContents 提供，测试 mock 可不实现）。 */
  findInPage?(
    text: string,
    options: { forward?: boolean; findNext?: boolean; matchCase?: boolean },
  ): number;
  /** 结束页内查找并控制选区保留方式。 */
  stopFindInPage?(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void;
  /** 在页面上下文执行脚本并返回结果（M14 PageContextExtractor 用） */
  executeJavaScript<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
  /** 向页面注入 CSS（广告浮窗屏蔽用；可选，Electron webContents 才有） */
  insertCSS?(css: string): Promise<string>;
  /** 获取当前 URL（M14 用） */
  getURL(): string;
  /** 拦截 window.open / target=_blank（可选，Electron webContents 才有） */
  setWindowOpenHandler?(
    handler: (details: WindowOpenHandlerDetails) => WindowOpenHandlerResponse,
  ): void;
}

/**
 * BrowserView 的最小依赖接口（便于测试 mock）。
 *
 * P2-7：setBounds/getBounds/setBackgroundColor 改用 Electron.BrowserView 的
 * 索引访问类型（等价于 Pick<Electron.BrowserView, ...> 的逐成员写法）——
 * 真实 Electron.BrowserView / WebContentsView 结构化满足本接口，
 * create-browser-view.ts 不再需要 as unknown as 双重逃逸；
 * getBounds/setBackgroundColor 保持可选（测试 mock 可省略）。
 */
export interface BrowserViewLike {
  /** 关联的 webContents */
  readonly webContents: WebContentsLike;
  /** 设置边界（Electron.BrowserView['setBounds']，参数为 Partial<Rectangle>） */
  setBounds: Electron.BrowserView['setBounds'];
  /**
   * 获取边界（可选，真实 Electron BrowserView 有；测试 mock 可省略）。
   * 右键菜单弹出坐标补偿用：BrowserView 在窗口内的偏移（水平起点 = 左侧栏宽度）。
   */
  getBounds?: Electron.BrowserView['getBounds'];
  /** 设置背景色（可选，真实 Electron 有；主题切换防白闪用，P2-7） */
  setBackgroundColor?: Electron.BrowserView['setBackgroundColor'];
}

/**
 * BrowserView 工厂函数类型（依赖注入）。
 * TabManager 通过它创建真实 BrowserView，测试时注入 mock。
 * 参数 = 标签所属工作区 id（TP7）：主进程据此解析 session 分区。
 */
export type BrowserViewFactory = (workspaceId: string) => BrowserViewLike;

/**
 * 标签承载的视图类型（阶段 2 GenOffice 融合）：
 * - browser：普通网页 BrowserView（win.setBrowserView 挂载）
 * - genoffice：GenOffice 编辑器 WebContentsView（win.contentView.addChildView 挂载，
 *   URL 为 urchin://genoffice 伪地址，不加载网页）
 */
export type TabViewKind = 'browser' | 'genoffice';

/**
 * 栏（pane）标识（双栏布局）。
 * 单栏 = 只有 left 栏的特例：所有未显式指定 paneId 的调用一律落到 left，
 * 行为与引入栏模型前完全等价。
 */
export type PaneId = 'left' | 'right';

/** 默认栏（单栏 / 未指定 paneId 时使用） */
export const DEFAULT_PANE_ID: PaneId = 'left';

/** 栏激活键（windowId + paneId）：TabManager 按此键维护每栏活动标签 */
export function paneKey(windowId: number, paneId: PaneId): string {
  return `${windowId}:${paneId}`;
}

/**
 * 标签生命周期事件轨迹条目（仅主进程持有，不进快照；2026-12-03 诊断增强）。
 *
 * 用途：webContents 非预期销毁（`destroyed` 监听判定为无意图销毁）时，随 WARN
 * 一并输出该标签销毁前的关键事件序列，让一条日志即可定位上游触发源
 * （docs/右侧栏标签无法关闭-根因调查报告-2026-12-01.md §5 / §11 的后续）。
 *
 * 约束：`d` 只放短枚举/数字码（崩溃 reason、错误码、销毁意图来源），
 * **绝不放完整 URL 或页面内容**——无痕标签的轨迹与普通标签不可区分。
 */
export interface TabEventTrailEntry {
  /** 相对标签 createdAt 的毫秒偏移（与 WARN 的 aliveMs 同口径） */
  readonly atMs: number;
  /** 事件名（render-process-gone / navigate / finish-load / freeze / intent / destroyed …） */
  readonly ev: string;
  /** 短载荷：崩溃 reason / 加载错误码 / 销毁意图来源；可缺省 */
  readonly d?: string | number;
}

/**
 * Tab 内部状态（主进程持有，含不可序列化的 webContents/view）。
 */
export interface Tab {
  /** Tab ID（单调递增正整数） */
  readonly id: number;
  /** 所属窗口 ID */
  readonly windowId: number;
  /** 当前 URL */
  url: string;
  /** 页面标题 */
  title: string;
  /** 网站图标 URL */
  favicon?: string;
  /**
   * 图标是否被钉定（dev.48）：pi 模块内打开的网页钉定为 π 品牌图标——
   * page-favicon-updated 不再覆盖（仅主进程持有，不进 TabSnapshot）。
   */
  piIconPinned?: boolean;
  /** 本次主框架导航的入口地址，重定向后仍用于回填原收藏的图标。 */
  navigationSourceUrl?: string;
  /** 是否激活（每窗口仅一个 active tab） */
  active: boolean;
  /** 是否加载中 */
  loading: boolean;
  /** 是否可返回 */
  canGoBack: boolean;
  /** 是否可前进 */
  canGoForward: boolean;
  /** 是否崩溃 */
  crashed: boolean;
  /** 在窗口中的位置索引 */
  indexInWindow: number;
  /**
   * 所属工作区（TP7）：决定新标签使用的 session 分区（default = 默认 session）。
   *
   * 可由 TabManager.moveTabToWorkspace 改写（左侧栏功能页跨工作区“穿越”）：
   * 只改逻辑归属、不重建 webContents，因此已建标签继续沿用创建时的工作区分区。
   */
  workspaceId: string;
  /** 所属栏（双栏布局；默认 left，单栏时全部标签均为 left；切回单栏时可被焦点栏接管改写） */
  paneId: PaneId;
  /**
   * 页面是否处于 HTML5 全屏（如内嵌视频点击全屏）。
   * 仅主进程持有（不进 TabSnapshot）：全屏时 view-integration 将 BrowserView
   * 撑满整个窗口，覆盖浏览器 UI 栏（左/右侧边栏、地址栏）。
   */
  htmlFullscreen: boolean;
  /** 视图类型（阶段 2）：决定 view-integration 的挂载方式 */
  readonly viewKind: TabViewKind;
  /** GenOffice 编辑器类型（仅 viewKind === 'genoffice'） */
  readonly genofficeKind?: string;
  /** 编辑器未保存修改标记（仅 genoffice；进入快照供侧栏脏点渲染） */
  dirty: boolean;
  /**
   * 是否固定（2026-11-29 用户指令）：固定标签不可拖拽、不可关闭；可与激活并存。
   * 与 frozen 互斥（setPinned/setFrozen 强制）；会话恢复时重建（window-session 持久化）。
   */
  pinned: boolean;
  /**
   * 是否冷冻（2026-11-29 用户指令）：冷冻标签不可拖拽、不可关闭、不可激活，
   * 并结束渲染进程释放内存；解冻时重新加载并激活。与 pinned 互斥。
   */
  frozen: boolean;
  /**
   * 是否已释放内存（2026-12-04 用户指令）：与 frozen 的差别只在「语义与外观」——
   * 渲染进程同样已结束，但**不进快照、不显示冷冻标识、不改变任何交互限制**；
   * 再次激活（点击标签）时自动重新加载。仅主进程持有，重启后不复原（下次照常加载）。
   * 批量解冻（2026-12-05）也置此标记：清 frozen 但不加载，点击标签才 reload。
   */
  released: boolean;
  /**
   * 冷冻前捕获的静态页面快照（2026-12-05 用户指令，仅主进程内存持有）：
   * 冷冻时抓取、解冻后保留到页面加载完成，渲染层据此在等待期显示占位图。
   * 不持久化到会话；抓图失败/内部页为 undefined，降级为无占位。
   */
  frozenSnapshot?: string;
  /**
   * 最后一次成为活动标签的时刻（ms，Date.now()；仅主进程持有）。
   *
   * 自动内存回收（`tabs.autoReleaseMinutes`）据此判定闲置时长；创建时即置为
   * 当前时刻，使「后台打开后从未激活」的标签也有可用基准。
   */
  lastActiveAt: number;
  /** 底层 webContents（仅主进程持有） */
  readonly webContents: WebContentsLike;
  /**
   * 恢复标签是否仍在等待首个真实页面输入（仅主进程持有，不进快照）。
   * Chromium 的 muted autoplay 豁免使原生 autoplayPolicy 不足以禁播，恢复路径
   * 为此类标签安装页面媒体守卫；用户输入后永久解除。
   */
  autoplayGuardPending?: boolean;
  /**
   * webContents 销毁归因（仅主进程持有，不进快照；2026-12-01 诊断增强）。
   *
   * 记录「最后一次预期销毁该标签的调用方」，供 destroyed 监听在判定为
   * 非预期销毁时输出可追查的来源。缺省表示从未有任何代码声明要销毁它。
   * 见 docs/右侧栏标签无法关闭-根因调查报告-2026-12-01.md §5。
   */
  destroyIntent?: string;
  /**
   * 生命周期事件轨迹（仅主进程持有，不进快照；2026-12-03 诊断增强）。
   *
   * 环形有界（TabManager 内部维护上限），非预期销毁的 WARN 会整体输出。
   * 定义见 {@link TabEventTrailEntry}。
   */
  eventTrail?: TabEventTrailEntry[];
  /**
   * 创建时刻（ms，Date.now()；仅主进程持有，不进快照）。
   *
   * 2026-12-01 诊断增强：destroyed 事件里输出 aliveMs（已存活时长），
   * 用于区分「启动竞态导致的早夭」与「长期存活后被回收」。微秒级精度无意义。
   */
  readonly createdAt: number;
  /** 底层 BrowserView / GenOffice WebContentsView（仅主进程持有） */
  readonly view: BrowserViewLike;
}

/**
 * 批量标签维护结果（2026-12-04 一键关闭/冷冻/释放的内存回收统计）。
 *
 * affected = 实际处理数；skipped = 按规则跳过的标签数（固定/活动/已冷冻/发声中等）。
 */
export interface BulkTabResult {
  readonly affected: number;
  readonly skipped: number;
}

/**
 * Tab 快照（可序列化，跨进程传输用）。
 * 剔除不可序列化的 webContents / view 字段。
 */
export interface TabSnapshot {
  readonly id: number;
  readonly windowId: number;
  readonly url: string;
  readonly title: string;
  readonly favicon?: string;
  readonly active: boolean;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly crashed: boolean;
  readonly indexInWindow: number;
  /** 所属工作区（TP7）：决定使用的 session 分区（default = 默认 session）。 */
  readonly workspaceId: string;
  /** 所属栏（双栏布局；默认 left） */
  readonly paneId: PaneId;
  /** 视图类型（阶段 2）：渲染层据此隐藏地址栏 / 渲染脏点（契约 schema 同步） */
  readonly viewKind: TabViewKind;
  /** 编辑器未保存修改标记 */
  readonly dirty: boolean;
  /** 是否固定（不可拖拽/不可关闭；与 frozen 互斥） */
  readonly pinned: boolean;
  /** 是否冷冻（不可拖拽/不可关闭/不可激活；与 pinned 互斥） */
  readonly frozen: boolean;
  /**
   * 维护豁免（2026-12-05 用户指令）：左侧栏功能按钮区页面（内部页 / genoffice /
   * 功能服务标签）豁免冷冻与内存释放。渲染层据此隐藏「冷冻」入口并把它排除在
   * 「全部冷冻」判定（allTabsFrozen）之外。快照恒由主进程写入；类型可选仅为
   * 兼容测试手写对象与旧记录。
   */
  readonly maintenanceExempt?: boolean;
  /**
   * 冷冻前静态快照（2026-12-05）：加载期间由渲染层作占位图，加载完成即清空。
   */
  readonly frozenSnapshot?: string;
}

/**
 * favicon 解析输入。
 *
 * 由 TabManager 在 page-favicon-updated 时构造；resolver 负责按标签所属
 * 工作区 session 下载并缓存，返回可持久化的 urchin://favicon/<hash>。
 */
export interface FaviconResolveInput {
  /** 页面 URL（用于补全相对图标地址）。 */
  readonly pageUrl: string;
  /** Chromium 上报的候选图标地址。 */
  readonly candidates: readonly string[];
  /** 标签所属工作区（决定网络 session）。 */
  readonly workspaceId: string;
}

/** favicon 解析器（主进程注入；未注入时保留旧的直接透传行为）。 */
export type FaviconResolver = (input: FaviconResolveInput) => Promise<string | undefined>;

/**
 * 创建 Tab 的选项。
 */
export interface CreateTabOptions {
  /** 所属窗口 ID */
  windowId: number;
  /** 初始 URL（可选，默认主页占位 urchin://newtab） */
  url?: string;
  /** Internal caller owns the initial navigation and checks its completion. */
  deferInitialLoad?: boolean;
  /** 是否激活（默认 true） */
  active?: boolean;
  /**
   * 恢复标签专用：在页面首次真实用户输入前阻止媒体自动播放。
   * 普通 tab.create 不传此选项，保留 Chromium/Electron 原有播放策略。
   */
  blockAutoplayUntilUserGesture?: boolean;
  /** 在窗口中的位置索引（可选，追加到末尾） */
  index?: number;
  /**
   * 所属工作区（TP7，可选）：未传时继承窗口活动标签的工作区，无活动则默认工作区。
   * 决定该标签使用的 session 分区（主进程 factory 解析）。
   */
  workspaceId?: string;
  /** 所属栏（可选，默认 left）：决定该标签归属的栏与激活互斥范围 */
  paneId?: PaneId;
  /**
   * 预构建视图（阶段 2）：GenOffice 编辑器标签由调用方（tab.create handler）
   * 创建 WebContentsView 后传入，TabManager 不再经 factory 创建 BrowserView。
   * 缺省时按原路径由 BrowserViewFactory 创建。
   */
  view?: BrowserViewLike;
  /** 视图类型（默认 browser；传 view 时必须为 genoffice） */
  viewKind?: TabViewKind;
  /** GenOffice 编辑器类型（viewKind === 'genoffice' 时携带） */
  genofficeKind?: string;
}

/**
 * Tab 事件类型。
 */
export type TabEvent = 'created' | 'updated' | 'removed' | 'activated' | 'crashed' | 'focused';

/**
 * Tab 事件监听器。
 */
export type TabEventListener = (tab: TabSnapshot) => void;
