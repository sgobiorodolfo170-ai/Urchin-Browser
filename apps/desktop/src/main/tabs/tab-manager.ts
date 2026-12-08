/**
 * M2 Tab Manager · 核心类
 *
 * 依据：契约 D §2 / 02-架构设计 §1 进程模型 / 04-模块全景 M2
 * 职责：
 * 1. 管理 Tab 集合（Map<TabId, Tab>）
 * 2. 按窗口分组（Map<WindowId, Set<TabId>>）
 * 3. 每窗口激活态管理（Map<WindowId, TabId>）
 * 4. create / remove / setActive / query / getSnapshot 方法
 * 5. 事件分发（created / updated / removed / activated / crashed）
 * 6. webContents 生命周期事件绑定（§3）
 *
 * 设计理由（AGENTS.md §七.2 + §六 项目特化审查点「Single Source of Truth」）：
 * - 主进程是 tab 状态的唯一权威源，渲染进程 store 只是镜像
 * - webContents/view 永远不离开主进程，渲染层通过 tabId + IPC 操作
 * - 通过 BrowserViewFactory 依赖注入，使核心逻辑可在单测中用 mock 验证
 * - TabSnapshot 剔除不可序列化字段，保证跨进程传输安全
 */
import type {
  BrowserViewFactory,
  BulkTabResult,
  CreateTabOptions,
  FaviconResolver,
  Tab,
  TabEvent,
  TabEventListener,
  TabEventTrailEntry,
  TabSnapshot,
  WebContentsLike,
  WindowOpenHandlerDetails,
  WindowOpenHandlerResponse,
} from './types';
import { buildAdBlockCss } from './ad-block-css';
import { DEFAULT_PANE_ID, paneKey, type PaneId } from './types';
import {
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
  IpcError,
  IpcErrorCode,
} from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';
import {
  buildRestoreAutoplayGuardReleaseScript,
  buildRestoreAutoplayGuardScript,
} from './restore-autoplay-guard';

const log = createLogger('tab-manager');

/** Electron WebFrameMain 的最小运行态投影；保留 tabs 层对 Electron 运行时的解耦。 */
interface AutoplayGuardFrame {
  readonly detached?: boolean;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}

/** 默认 URL */
// 默认占位页：主页（urchin://newtab）。
// 主页占位设计（2026-08-15）：新建标签默认打开主页占位，打开网站时就地转为网站标签；
// 替代 about:blank 空白页，避免出现无内容空标签。
const DEFAULT_URL = 'urchin://newtab';

/** 默认标题
 *
 * 主页占位（urchin://newtab）由主窗口 React 覆盖层渲染，BrowserView 不加载该 URL
 *（见 create() 的 `if (url !== DEFAULT_URL)`），因此不会有 page-title-updated——
 * 留空会让标签侧栏回退显示原始 URL「urchin://newtab」（用户可见缺陷）。
 * 这里直接给新标签一个用户可读标题；一旦导航到真实页面，page-title-updated 会覆盖。 */
const DEFAULT_TITLE = '新标签页';

/** 链接打开行为 */
export type LinkOpenBehavior = 'new-tab' | 'current';

/**
 * 事件轨迹环形上限（2026-12-03 诊断增强）。
 *
 * 取 16 的依据：正常浏览的主框架导航（navigate + finish-load 各一条）约 2 条/页，
 * 16 条覆盖最近 6-8 个页面的里程碑，同时给崩溃/冷冻/无响应/DevTools/销毁意图
 * 这些关键事件留足余量；再大会稀释关键信息并增大 WARN 体积。
 */
const TAB_EVENT_TRAIL_LIMIT = 16;

/**
 * 冷冻前占位快照的采集超时（2026-12-07）。
 *
 * Electron 43 起，后台/隐藏 WebContentsView 的 capturePage 可能长时间不返回
 * （实测「一键冷冻」「冷冻工作区」的 tab.maintenance 因此 30s IPC 超时，
 * 冷冻动作整个失效）。快照只是可选占位图（失败静默降级），绝不能阻塞冷冻
 * 这条内存维护主链路——超时即按无快照继续。
 */
const FREEZE_SNAPSHOT_TIMEOUT_MS = 1_500;

/** 超时哨兵：到点 resolve null，不取消底层调用，只让调用方继续。 */
function resolveNullAfter(ms: number): Promise<null> {
  return new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

/**
 * 判定导航错误是否为"导航被中断"（ERR_ABORTED）。
 *
 * Electron 在页面自身发起重定向/跳转时会以 ERR_ABORTED (-3) 拒绝上一次
 * loadURL 的 Promise，属预期行为，不应作为错误记录（与 did-fail-load 分支一致）。
 */
function isAbortedError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'code' in err) {
    return (err as { code?: unknown }).code === 'ERR_ABORTED';
  }
  return false;
}

/**
 * 读取 webContents 的导航状态（canGoBack / canGoForward）。
 *
 * 优先使用 navigationHistory（Electron 27+ 本地同步查询）；无则回退到
 * 弃用的 webContents.canGoBack/canGoForward。
 *
 * 性能根因（2026-08-14 修复）：Electron 32 中弃用的 webContents.canGoBack
 * 在导航高峰期需跨进程查询渲染进程导航历史，会阻塞主进程事件循环——
 * 表现为"打开网页时明显卡顿"。navigationHistory 为本地同步查询，无跨进程开销。
 */
function readNavigationState(wc: WebContentsLike): { canGoBack: boolean; canGoForward: boolean } {
  if (wc.navigationHistory) {
    return {
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    };
  }
  // 回退：测试 mock 或旧 Electron 未提供 navigationHistory
  return { canGoBack: wc.canGoBack(), canGoForward: wc.canGoForward() };
}

export class TabManager {
  /** Tab 集合：tabId → Tab */
  private readonly tabs = new Map<number, Tab>();

  /** 窗口分片：windowId → Set<tabId> */
  private readonly windowTabs = new Map<number, Set<number>>();

  /** 每栏激活的 tabId（key = paneKey(windowId, paneId)；单栏即 left 一栏，等价原每窗口模型） */
  private readonly activeTabPerPane = new Map<string, number>();

  /** 事件监听器：event → listeners[] */
  private readonly listeners = new Map<TabEvent, TabEventListener[]>();

  /** 下一个分配的 tabId（单调递增，从 1 开始） */
  private nextId = 1;

  /**
   * 链接打开行为解析器（由外部注入，读取设置决定新标签/当前标签打开）。
   * 未注入时默认 'current'（当前标签页打开）。
   */
  private linkBehaviorResolver?: (url: string) => LinkOpenBehavior;

  /**
   * 图标钉定解析器（dev.48，由外部注入）：window.open 新开标签时以来源 tab
   * 的 URL 调用，返回图标 URL 则钉定该标签图标（如 pi 页来源 → π 品牌图标）。
   */
  private piIconPinner?: (sourceUrl: string) => string | undefined;

  /**
   * 功能服务标签判定器（2026-12-05 用户指令，由 bootstrap 注入）：
   * 左侧栏功能按钮打开的本地服务标签（pi / dsh）按运行中服务的 origin 匹配。
   * 命中的标签豁免冷冻与内存释放（isMaintenanceExempt）；未来新增本地服务
   * 功能在此登记一处即可（bootstrap/handlers.ts）。
   */
  private functionServiceMatcher?: (url: string) => boolean;

  /**
   * favicon 解析器（由外部注入）：使用标签所属工作区 session 下载并缓存，
   * 返回 urchin://favicon/<hash>。未注入时退化为直接使用页面首个图标地址。
   */
  private faviconResolver?: FaviconResolver;

  /**
   * 每个 tab 的图标解析序号：导航或新 favicon 事件递增，
   * 异步下载完成后丢弃过期结果，防止旧页面图标覆盖新页面。
   */
  private readonly faviconSequences = new Map<number, number>();

  /** 每个 tab 上次推送的 updated 快照指纹（内容未变时不重复 IPC）。 */
  private readonly lastUpdatedKeys = new Map<number, string>();

  /** 导航耗时打点（did-start-loading / dom-ready / did-stop-loading）。 */
  private readonly navigationStartedAt = new Map<number, number>();
  private readonly navigationDomReadyAt = new Map<number, number>();

  /** 广告浮窗屏蔽开关（DB1 决策：默认开启，由设置 blockAds 控制） */
  private adBlockEnabled = true;

  constructor(private readonly factory: BrowserViewFactory) {}

  /**
   * 注入链接打开行为解析器。
   *
   * 当用户点击网页内链接（window.open / target=_blank）时调用，
   * 返回 'new-tab' 在新标签页打开，返回 'current' 在当前标签页打开。
   *
   * @param resolver 解析器函数
   */
  setLinkBehaviorResolver(resolver: (url: string) => LinkOpenBehavior): void {
    this.linkBehaviorResolver = resolver;
  }

  /**
   * 注入图标钉定解析器（dev.48）。
   *
   * @param resolver 以来源 tab URL 调用，返回图标 URL 则钉定，undefined 不钉定
   */
  setPiIconPinner(resolver: (sourceUrl: string) => string | undefined): void {
    this.piIconPinner = resolver;
  }

  /**
   * 注入功能服务标签判定器（2026-12-05 用户指令）。
   *
   * @param matcher 以标签 URL 调用，true = 功能服务标签（pi / dsh 等），
   *   豁免冷冻与内存释放
   */
  setFunctionServiceMatcher(matcher: (url: string) => boolean): void {
    this.functionServiceMatcher = matcher;
  }

  /**
   * 注入 favicon 解析器（主进程缓存）。
   *
   * @param resolver 按页面候选地址下载/缓存，返回协议 URL；失败返回 undefined
   */
  setFaviconResolver(resolver: FaviconResolver): void {
    this.faviconResolver = resolver;
  }

  /**
   * 设置广告浮窗屏蔽开关（DB1 决策）。
   *
   * 开启后新加载完成的页面自动注入屏蔽 CSS；对已加载的 tab 补注入（
   * reapplyAdBlock 由调用方遍历 query 触发）。
   */
  setAdBlockEnabled(enabled: boolean): void {
    this.adBlockEnabled = enabled;
  }

  /**
   * 对指定 tab 重新注入广告屏蔽 CSS（设置变更后由 index.ts 遍历现有 tab 调用）。
   * 忽略不可注入的页面（urchin:// 内部页无网页广告）。
   */
  applyAdBlock(tabId: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab || !this.adBlockEnabled) return;
    if (tab.url.startsWith('urchin://')) return;
    try {
      // P2-7：insertCSS 已入 WebContentsLike（可选成员），不再逃逸回 Electron 类型
      void tab.webContents.insertCSS?.(buildAdBlockCss())?.catch(() => {
        /* 忽略：页面可能已销毁 */
      });
    } catch {
      /* 忽略：注入失败不影响浏览 */
    }
  }

  /**
   * 创建新 Tab。
   *
   * @param opts 创建选项
   * @returns 新建的 Tab 实例
   */
  create(opts: CreateTabOptions): Tab {
    const id = this.nextId++;
    // 阶段 2：GenOffice 编辑器标签携带预构建 WebContentsView（调用方创建），
    // 其余走 BrowserView 工厂（保持原路径与单测注入语义）。
    const viewKind = opts.viewKind ?? 'browser';
    // TP7：解析工作区（未传则继承窗口活动标签的工作区，无活动标签 → 默认工作区）
    const paneId = opts.paneId ?? DEFAULT_PANE_ID;
    const workspaceId = opts.workspaceId ?? this.resolveWorkspaceForWindow(opts.windowId, paneId);
    const view = opts.view ?? this.factory(workspaceId);
    const webContents = view.webContents;

    const url = opts.url ?? DEFAULT_URL;

    // 计算窗口内的位置索引
    const windowSet = this.windowTabs.get(opts.windowId);
    const indexInWindow =
      opts.index ??
      Math.max(-1, ...Array.from(windowSet ?? [], (id) => this.tabs.get(id)?.indexInWindow ?? -1)) +
        1;

    // 是否激活：默认 true（如果该栏还没有 tab 则必须激活）
    const hasActive = this.activeTabPerPane.has(paneKey(opts.windowId, paneId));
    const active = opts.active ?? !hasActive;

    const tab: Tab = {
      id,
      windowId: opts.windowId,
      url,
      navigationSourceUrl: url,
      title: DEFAULT_TITLE,
      active,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: false,
      indexInWindow,
      workspaceId,
      paneId,
      htmlFullscreen: false,
      viewKind,
      genofficeKind: opts.genofficeKind,
      dirty: false,
      pinned: false,
      frozen: false,
      released: false,
      lastActiveAt: Date.now(),
      autoplayGuardPending: opts.blockAutoplayUntilUserGesture === true,
      createdAt: Date.now(),
      webContents,
      view,
    };

    // dev.122：pi-web-host / dsh 主标签创建时即钉定品牌图标——
    // piIconPinner 以 origin 匹配当前运行的服务端口，命中则设 favicon + piIconPinned，
    // 此后 did-start-navigation 不清空、page-favicon-updated 不覆盖。
    // 此前仅 window.open 新标签走此路径，主标签依赖 webRequest + favicon resolver
    // 链路（哈希路径 / session 隔离导致不稳定）。
    const pinnedIcon = this.piIconPinner?.(url);
    if (pinnedIcon) {
      tab.favicon = pinnedIcon;
      tab.piIconPinned = true;
    }

    // 绑定 webContents 事件
    this.bindWebContentsEvents(tab);

    // 加入集合
    this.tabs.set(id, tab);
    const set = this.windowTabs.get(opts.windowId) ?? new Set();
    set.add(id);
    this.windowTabs.set(opts.windowId, set);

    // 激活逻辑（互斥范围限本栏，另一栏活动标签不受影响）
    if (active) {
      this.deactivateOthersInPane(opts.windowId, paneId, id);
      this.activeTabPerPane.set(paneKey(opts.windowId, paneId), id);
    }

    // 加载 URL：genoffice 标签的视图已在工厂内加载编辑器页面，伪地址不可导航
    if (!opts.deferInitialLoad && url !== DEFAULT_URL && viewKind === 'browser') {
      webContents.loadURL(url).catch((err: unknown) => {
        console.error(`[tab ${id}] initial loadURL failed:`, err);
      });
    }

    this.emit('created', this.toSnapshot(tab));

    return tab;
  }

  /**
   * 更新编辑器脏状态（阶段 2 GenOffice）：由编辑器 dirty 通道旁路监听调用，
   * 更新后广播 updated，透出到渲染层侧栏脏点。
   */
  setDirty(tabId: number, dirty: boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (tab.viewKind !== 'genoffice') return;
    if (tab.dirty === dirty) return;
    tab.dirty = dirty;
    this.emitUpdated(tab);
  }

  /**
   * 设置标签固定态（2026-11-29 用户指令）：固定 = 不可拖拽、不可关闭。
   * 与冷冻互斥：固定时清除冷冻。无变化的调用不重复推送。
   * 关闭/激活/拖拽的行为拦截分布在 tab.close / setActive / reorder /
   * moveTabToPane / detachDrag 各执行入口，本方法只管状态本身。
   */
  setPinned(tabId: number, pinned: boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (pinned && tab.frozen) this.setFrozen(tabId, false);
    if (tab.pinned === pinned) return;
    tab.pinned = pinned;
    if (pinned) tab.frozen = false;
    this.emitUpdated(tab);
  }

  /**
   * 设置标签冷冻态：冻结时结束渲染进程释放内存，保留侧栏条目；
   * 解冻时重新加载并直接激活。与固定互斥。
   *
   * 2026-12-05 用户指令：左侧栏功能按钮区页面（内部页 / genoffice / 功能服务
   * 标签，见 {@link isMaintenanceExempt}）豁免冷冻——冻结方向静默拒绝，
   * 解冻方向不受限（兼容历史会话里遗留的 frozen 记录）。
   */
  setFrozen(tabId: number, frozen: boolean): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.frozen === frozen) return;
    if (frozen && this.isMaintenanceExempt(tab)) {
      log.info('skip freezing maintenance-exempt tab', { tabId: tab.id, url: tab.url });
      return;
    }
    this.pushTrail(tab, frozen ? 'freeze' : 'unfreeze');

    if (frozen) {
      tab.frozen = true;
      tab.pinned = false;
      // 冷冻取代「已释放」状态：两者都结束渲染进程，但冷冻是显式且带标识的，
      // 不解开 released 会让解冻时的 reload 语义被误判为「点击自动恢复」。
      tab.released = false;
      tab.loading = false;
      tab.crashed = false;
      tab.canGoBack = false;
      tab.canGoForward = false;
      tab.htmlFullscreen = false;
      this.activateFallbackAfterFreeze(tab);
      try {
        tab.webContents.forcefullyCrashRenderer?.();
      } catch (error) {
        log.warn('failed to suspend tab renderer', { tabId, error: String(error) });
      }
      this.emitUpdated(tab);
      return;
    }

    this.resumeFrozenTab(tab, true);
  }

  /**
   * 解冻单个标签：清冷冻标记 + 立即激活并重新加载（标签右键 / CLI 路径）。
   *
   * 快照（frozenSnapshot）保留到页面加载完成事件（did-finish-load /
   * did-fail-load）才清空——渲染层在 loading 期间用它做占位图，消除视觉空白。
   */
  private resumeFrozenTab(tab: Tab, activate: boolean): void {
    tab.frozen = false;
    tab.crashed = false;
    tab.loading = true;
    tab.canGoBack = false;
    tab.canGoForward = false;
    this.emitUpdated(tab);
    if (activate) this.setActive(tab.id);
    try {
      tab.webContents.reload();
    } catch (error) {
      tab.loading = false;
      this.emitUpdated(tab);
      log.warn('failed to resume tab renderer', { tabId: tab.id, error: String(error) });
    }
  }

  /**
   * 捕获标签静态快照（2026-12-05 用户指令）：冻结前调用，供解冻加载期间占位显示。
   *
   * 限宽 720px PNG（比 480px 总览缩略图清晰，又控制内存与加载期 IPC 体积）。
   * 仅普通网页标签有意义；抓图失败/空白静默降级（无快照 = 无占位）。
   */
  async captureFrozenSnapshot(tabId: number): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.frozen || tab.released || tab.viewKind !== 'browser') return;
    try {
      // 超时兜底见 FREEZE_SNAPSHOT_TIMEOUT_MS：后台视图可能永不返回，不能拖住冷冻。
      const image = await Promise.race([
        tab.webContents.capturePage?.(),
        resolveNullAfter(FREEZE_SNAPSHOT_TIMEOUT_MS),
      ]);
      if (!image || image.isEmpty()) return;
      const size = image.getSize();
      const maxWidth = 720;
      const scale = size.width > maxWidth ? maxWidth / size.width : 1;
      tab.frozenSnapshot = image
        .resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        })
        .toDataURL();
    } catch (error) {
      log.warn('failed to capture frozen snapshot', { tabId, error: String(error) });
    }
  }

  /** 批量冻结前预抓快照（一键冷冻 / 冷冻工作区），并发执行，失败静默降级。 */
  async captureSnapshotsForFreeze(windowId: number, workspaceId?: string): Promise<void> {
    const targets = this.query({ windowId }).filter(
      (tab) =>
        !tab.frozen &&
        this.tabs.get(tab.id)?.released !== true &&
        (workspaceId === undefined || tab.workspaceId === workspaceId),
    );
    await Promise.all(targets.map((tab) => this.captureFrozenSnapshot(tab.id)));
  }

  /**
   * 批量解冻（2026-12-05 用户指令）：只清冷冻标记，**不激活、不加载、无运行**。
   * 置 released 标记复用既有「点击即加载」路径（setActive → resumeReleasedTab），
   * 用户点击标签时才真正 reload 并激活；快照保留到加载完成。
   */
  private thawTab(tab: Tab): void {
    if (!tab.frozen) return;
    this.pushTrail(tab, 'unfreeze');
    tab.frozen = false;
    tab.released = true;
    tab.crashed = false;
    tab.loading = false;
    tab.canGoBack = false;
    tab.canGoForward = false;
    this.emitUpdated(tab);
  }

  /**
   * 释放单个标签的内存（2026-12-04 用户指令：一键释放 / 自动回收）。
   *
   * 与 setFrozen 的差别：不置 frozen、不进快照、不减透明度、不禁止拖拽/关闭，
   * 也不要求「解冻」——再次激活时由 setActive 自动重载（resumeReleasedTab）。
   * 跳过规则见 {@link isReleasable}。
   *
   * @returns 是否真的释放（不满足条件时为 false，调用方据此统计）
   */
  releaseTab(tabId: number): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab || !this.isReleasable(tab)) return false;
    tab.released = true;
    tab.loading = false;
    tab.crashed = false;
    tab.canGoBack = false;
    tab.canGoForward = false;
    this.pushTrail(tab, 'release');
    try {
      tab.webContents.forcefullyCrashRenderer?.();
    } catch (error) {
      log.warn('failed to release tab renderer', { tabId, error: String(error) });
    }
    this.emitUpdated(tab);
    return true;
  }

  /**
   * 维护豁免判定（2026-12-05 用户指令）：左侧栏功能按钮区打开的页面不参与
   * 冷冻与内存释放（含自动回收），命中其一即豁免：
   * - genoffice 编辑器（viewKind !== 'browser'）：有未保存内容语义；
   * - 内部页（urchin://*）：设置 / 邮箱 / 速记 / GenOffice 主页 / 主页占位等，
   *   由渲染层 React 直接渲染或无独立网页内存收益；
   * - 功能服务标签：pi / dsh 等本地服务页，由注入的 functionServiceMatcher
   *   按运行中服务 origin 匹配（未来新增本地服务功能在 bootstrap 登记）。
   */
  isMaintenanceExempt(tab: { viewKind?: string; url: string }): boolean {
    if (tab.viewKind !== 'browser') return true;
    if (tab.url.startsWith('urchin://')) return true;
    return this.functionServiceMatcher?.(tab.url) === true;
  }

  /**
   * 释放判定（批量释放与自动回收共用）：
   * - 活动标签（含双栏两栏各自的）正在看，不能释放；
   * - 固定标签是用户明确的偏好，不动它；
   * - 已冷冻 / 已释放没有可回收的渲染进程；
   * - 维护豁免标签（genoffice / 内部页 / 功能服务标签，见 {@link isMaintenanceExempt}）；
   * - 正在播放音频/视频的标签释放会中断用户可感知的声音。
   */
  private isReleasable(tab: Tab): boolean {
    if (tab.active || tab.pinned || tab.frozen || tab.released) return false;
    if (this.isMaintenanceExempt(tab)) return false;
    if (tab.webContents.isCurrentlyAudible?.() === true) return false;
    return true;
  }

  /**
   * 恢复已释放内存的标签：清标记 + 重新加载。
   *
   * 只从 setActive 调用（点击标签 / 关闭邻位接任 / IPC 激活），因此恢复后仍走
   * 常规激活流程；先发起 reload 让激活瞬间看到进度而不是空白页。
   */
  private resumeReleasedTab(tab: Tab): void {
    tab.released = false;
    tab.crashed = false;
    tab.canGoBack = false;
    tab.canGoForward = false;
    tab.loading = true;
    // 自动回收的冷却起点刷新：恢复后立即视为「刚用过」，不会下一轮立刻被回收
    tab.lastActiveAt = Date.now();
    this.pushTrail(tab, 'resume');
    this.emitUpdated(tab);
    try {
      tab.webContents.reload();
    } catch (error) {
      tab.loading = false;
      this.emitUpdated(tab);
      log.warn('failed to resume released tab', { tabId: tab.id, error: String(error) });
    }
  }

  /**
   * 批量关闭窗口内全部标签（工作区图标右键「一键关闭」，2026-12-04 用户指令）。
   *
   * 跳过两类：固定标签（固定 = 不可关闭，2026-11-29 用户指令）与 genoffice
   * 编辑器标签（有未保存内容，单标签关闭走原生保存/放弃/取消守卫；批量关闭
   * 逐个弹窗用户会连点多次且可能误选「放弃」，故保守保留，由用户单独关闭）。
   * 其余标签（含冷冻/已释放/内部页）一律移除。为避免逐个 remove 活动标签时反复
   * 「相邻接任激活 → view 重挂载」造成闪烁，循环内先摘除 active 标记，
   * 收尾时统一激活一个幸存标签；窗口清空则按冷冻兜底同款建一个主页标签。
   */
  closeAllTabs(windowId: number): BulkTabResult {
    const ids = [...(this.windowTabs.get(windowId) ?? [])];
    const wasActive = ids.filter((id) => this.tabs.get(id)?.active === true);
    let affected = 0;
    let skipped = 0;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (tab.pinned || tab.viewKind !== 'browser') {
        skipped += 1;
        continue;
      }
      tab.active = false;
      try {
        this.remove(id);
        affected += 1;
      } catch (error) {
        skipped += 1;
        log.warn('bulk close failed for tab', { tabId: id, error: String(error) });
      }
    }
    // remove() 只在被移除标签 active 时清映射；上面已提前摘除 active，这里统一清理。
    this.activeTabPerPane.delete(paneKey(windowId, 'left'));
    this.activeTabPerPane.delete(paneKey(windowId, 'right'));
    const remaining = [...(this.windowTabs.get(windowId) ?? [])];
    if (remaining.length === 0) {
      this.create({ windowId, url: DEFAULT_URL, active: true });
    } else {
      // 优先把「原本是活动页的幸存标签」重新激活（固定 / 编辑器），否则取最后一个
      const preferred = wasActive.find((id) => {
        const survivor = this.tabs.get(id);
        return survivor?.pinned === true || survivor?.viewKind === 'genoffice';
      });
      const fallbackId = preferred ?? remaining[remaining.length - 1];
      if (fallbackId !== undefined) this.setActive(fallbackId);
    }
    return { affected, skipped };
  }

  /**
   * 批量冷冻窗口内全部可冷冻标签（工作区图标右键「一键冷冻」，2026-12-04 用户指令）。
   *
   * 跳过规则：活动标签（双栏两栏各自的）、固定、已冷冻、已释放、genoffice、
   * 内部页、正在播放音频/视频的标签——与「标签右键 → 冷冻」的单标签语义一致，
   * 只是把范围扩到全部工作区。
   */
  freezeAllTabs(windowId: number): BulkTabResult {
    const ids = [...(this.windowTabs.get(windowId) ?? [])];
    let affected = 0;
    let skipped = 0;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (!this.isFreezable(tab)) {
        skipped += 1;
        continue;
      }
      this.setFrozen(id, true);
      affected += 1;
    }
    return { affected, skipped };
  }

  /**
   * 冷冻判定（「一键冷冻」「冷冻工作区」与菜单状态共用）：
   * 与 {@link isReleasable} 同源的资源视角；维护豁免标签（genoffice / 内部页 /
   * 功能服务标签，见 {@link isMaintenanceExempt}）不冻——冷冻内部页没有内存
   * 收益，还会让用户在总览页/设置页上看到雪花；功能服务标签（pi / dsh）
   * 杀掉渲染进程会丢服务前端状态。
   */
  private isFreezable(tab: Tab): boolean {
    // released 标签（内存释放 / 批量解冻待点击加载）渲染进程已结束，仍可冷冻：
    // 菜单解冻后 freezable 必须回升，否则用户再点「一键冷冻」会 affected=0。
    if (tab.active || tab.pinned || tab.frozen) return false;
    if (this.isMaintenanceExempt(tab)) return false;
    if (tab.webContents.isCurrentlyAudible?.() === true) return false;
    return true;
  }

  /**
   * 解冻窗口内全部已冷冻标签（工作区图标右键「一键解冻」，2026-12-04 用户指令）。
   *
   * 与「一键冷冻」互为一对：冷冻后菜单切换为解冻，解冻后回到冷冻。
   * 2026-12-05 用户指令：批量解冻**不激活、不加载、无运行**——只清标记置
   * released，用户点击标签时才 reload（见 {@link thawTab}）。
   */
  unfreezeAllTabs(windowId: number): BulkTabResult {
    const ids = [...(this.windowTabs.get(windowId) ?? [])];
    let affected = 0;
    let skipped = 0;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (!tab.frozen) {
        skipped += 1;
        continue;
      }
      this.thawTab(tab);
      affected += 1;
    }
    return { affected, skipped };
  }

  /**
   * 冷冻指定工作区的全部标签（总览页卡片右键，2026-12-04 用户指令）。
   *
   * 与「一键冷冻」的差别：工作区级包含该工作区的**激活标签**——用户在总览页
   * 收起一个工作区时，期望它整体进入冷冻态，而不是留一个正在加载的标签。
   * 激活标签排在最后冷冻，避免中途反复触发「关闭/冷冻激活页后接任」的挑选。
   * 跳过：已冷冻标签、维护豁免标签（2026-12-05 用户指令：内部页含总览页
   * 自身 / genoffice / 功能服务标签，见 {@link isMaintenanceExempt}）。
   */
  freezeWorkspaceTabs(windowId: number, workspaceId: string): BulkTabResult {
    const ids = [...(this.windowTabs.get(windowId) ?? [])];
    const targets: Tab[] = [];
    let skipped = 0;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (tab.workspaceId !== workspaceId || tab.frozen || this.isMaintenanceExempt(tab)) {
        skipped += 1;
        continue;
      }
      targets.push(tab);
    }
    targets.sort((a, b) => Number(a.active) - Number(b.active));
    let affected = 0;
    for (const tab of targets) {
      this.setFrozen(tab.id, true);
      affected += 1;
    }
    return { affected, skipped };
  }

  /**
   * 解冻指定工作区的全部已冷冻标签（总览页卡片「解冻工作区」）。
   * 与一键解冻同语义（2026-12-05）：不激活、不加载，点击标签才加载。
   */
  unfreezeWorkspaceTabs(windowId: number, workspaceId: string): BulkTabResult {
    const ids = [...(this.windowTabs.get(windowId) ?? [])];
    let affected = 0;
    let skipped = 0;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (tab.workspaceId !== workspaceId || !tab.frozen) {
        skipped += 1;
        continue;
      }
      this.thawTab(tab);
      affected += 1;
    }
    return { affected, skipped };
  }

  /**
   * 工作区图标右键菜单的冷冻/解冻状态（2026-12-04 用户指令）。
   *
   * - freezable：还能冷冻的标签数（规则同 {@link isFreezable}）；
   * - frozen：已冷冻标签数。
   *
   * 菜单判定：`frozen > 0 && freezable === 0`（该冷都冷了）显示「一键解冻」，
   * 否则显示「一键冷冻」——与用户「冷冻后变为解冻、解冻后再变回冷冻」的预期一致。
   */
  getFreezeMenuState(windowId: number): { freezable: number; frozen: number } {
    let freezable = 0;
    let frozen = 0;
    for (const id of this.windowTabs.get(windowId) ?? []) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      if (tab.frozen) {
        frozen += 1;
        continue;
      }
      if (this.isFreezable(tab)) freezable += 1;
    }
    return { freezable, frozen };
  }

  /**
   * 释放窗口内闲置标签的内存（工作区图标右键「一键释放」= idleMs 0；设置页自动回收 = N 分钟）。
   *
   * @param idleMs 闲置阈值（自 lastActiveAt 起算；0 表示不限闲置时长）
   */
  releaseIdleTabs(windowId: number, idleMs: number): BulkTabResult {
    const now = Date.now();
    let affected = 0;
    let skipped = 0;
    for (const [id, tab] of this.tabs) {
      if (tab.windowId !== windowId) continue;
      if (!this.isReleasable(tab) || now - tab.lastActiveAt < idleMs) {
        skipped += 1;
        continue;
      }
      if (this.releaseTab(id)) affected += 1;
      else skipped += 1;
    }
    return { affected, skipped };
  }

  /**
   * 移除 Tab。
   *
   * @param tabId 要移除的 tab ID
   * @throws 若 tab 不存在
   */
  remove(tabId: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      throw new Error(`Tab not found: ${tabId}`);
    }

    const snapshot = this.toSnapshot(tab);

    // 先摘除集合、再销毁 webContents（顺序不可调换，2026-12-01）。
    //
    // 顺序理由：destroy() 可能同步派发 'destroyed'（不同 Electron 版本/平台行为不同），
    // 自愈监听据此回查 `this.tabs.get(tab.id) === tab` 判断是否需要接管。若先销毁，
    // 标签此刻仍在集合中，监听会重入 remove() 并二次 emit('removed')——同一标签被
    // 摘两次、激活接任算两轮。先删后销毁让该幂等守卫天然成立。
    //
    // 从集合移除
    this.tabs.delete(tabId);
    this.faviconSequences.delete(tabId);
    this.lastUpdatedKeys.delete(tabId);
    this.navigationStartedAt.delete(tabId);
    this.navigationDomReadyAt.delete(tabId);
    this.windowTabs.get(tab.windowId)?.delete(tabId);

    // 销毁 webContents（防御已销毁对象，2026-12-01「标签关不掉」根因修复）。
    //
    // 历史缺陷：此处直接调 destroy() 且无 try/catch。标签的 webContents 一旦已被
    // 销毁（渲染进程被平台回收 / 视图被其它路径卸载），Electron 抛
    // `TypeError: Object has been destroyed`，异常打断其后的集合清理与 emit('removed')，
    // 标签对象永久留在 this.tabs 里 —— tab.close 每次 reject、渲染层收不到 removed
    // 事件，表现为「右侧栏标签卡死、点 ✕ 毫无反应」，且僵尸记录会被 saveWindowSession
    // 写进会话、重启后复活（2026-12-01 实测日志：同一 tabId 40 秒内请求关闭 18 次全失效）。
    //
    // 约定：销毁只是资源回收的尽力而为，**清理与事件推送是无条件必须完成的**——
    // 与同文件 removeWindowTabs() / disposeAll() 的防御写法对齐（此前唯独此处遗漏），
    // 失败仅告警不阻断，否则用户将失去「关掉这个标签」的唯一手段。
    if (!tab.webContents.isDestroyed?.()) {
      // 登记销毁意图：供 destroyed 监听区分「预期销毁」与「非预期销毁」（诊断归因）
      tab.destroyIntent = 'TabManager.remove';
      this.pushTrail(tab, 'intent', 'remove');
      try {
        tab.webContents.destroy?.();
      } catch (error) {
        log.warn('failed to destroy tab webContents on remove', {
          tabId,
          error: String(error),
        });
      }
    }

    // 先发 removed 再发 activated（2026-08-14 修复）：
    // 此前先 activated（view-integration 挂载下一个 tab 的 BrowserView + 设 bounds），
    // 后 removed（view-integration 的 onRemoved 会 setBrowserView(null) 卸载当前 view）——
    // 导致关闭标签后激活回来的网页 BrowserView 被卸载，网页不显示（白屏/被覆盖）。
    // 先 removed（卸载旧 view）→ 再 activated（挂载下一个）顺序正确。
    this.emit('removed', snapshot);

    // 清理空窗口集合
    if (this.windowTabs.get(tab.windowId)?.size === 0) {
      this.windowTabs.delete(tab.windowId);
      this.activeTabPerPane.delete(paneKey(tab.windowId, 'left'));
      this.activeTabPerPane.delete(paneKey(tab.windowId, 'right'));
    } else if (tab.active) {
      // 如果移除的是激活 tab，自动激活相邻标签（2026-11-10 用户指令）：
      // 右侧边栏按 id 倒序展示（新建置顶、最旧沉底），此前取 Set 首个
      // （插入序 = 创建序 = 最旧）导致关闭后总是跳到列表最底部的标签；
      // 现改为激活侧边栏位次的相邻项——优先正下方（id 更小的相邻项），
      // 无则正上方（id 更大的相邻项）；同工作区已空时按同规则回退窗口全量。
      this.activeTabPerPane.delete(paneKey(tab.windowId, tab.paneId));
      const remaining = this.windowTabs.get(tab.windowId);
      if (remaining && remaining.size > 0) {
        const nextActive = this.pickAdjacentActiveId(remaining, tab);
        if (nextActive !== undefined) {
          const nextTab = this.tabs.get(nextActive);
          if (nextTab) {
            nextTab.paneId = tab.paneId;
            nextTab.active = true;
            this.activeTabPerPane.set(
              paneKey(tab.windowId, tab.paneId ?? DEFAULT_PANE_ID),
              nextActive,
            );
            this.emit('activated', this.toSnapshot(nextTab));
          }
        }
      }
    }
  }

  /**
   * 关闭激活标签后挑选接任标签：取侧边栏展示位次的相邻项。
   *
   * 侧边栏列表按 id 降序（新建置顶），因此在同工作区剩余标签内：
   * 优先取 id 更小的相邻项（视觉正下方），不存在则取 id 更大的相邻项
   * （视觉正上方）。同工作区无剩余标签时按同规则回退到窗口全量
   * （跨工作区接管，沿用旧行为）。
   */
  private pickAdjacentActiveId(remaining: Set<number>, closed: Tab): number | undefined {
    // 冷冻标签不可激活（2026-11-29 用户指令）：接任挑选同样跳过，
    // 否则关闭激活标签会把冷冻标签顶成活动页，绕过 setActive 的拦截。
    const inactive = [...remaining].filter(
      (id) => !this.tabs.get(id)?.active && !this.tabs.get(id)?.frozen,
    );
    const sameWorkspace = inactive.filter(
      (id) => this.tabs.get(id)?.workspaceId === closed.workspaceId,
    );
    const samePane = inactive.filter((id) => this.tabs.get(id)?.paneId === closed.paneId);
    const pool = sameWorkspace.length > 0 ? sameWorkspace : samePane;
    const below = pool.filter((id) => id < closed.id);
    if (below.length > 0) return Math.max(...below);
    const above = pool.filter((id) => id > closed.id);
    if (above.length > 0) return Math.min(...above);
    return undefined;
  }

  /** 销毁指定窗口的全部标签，不触发关闭窗口时的相邻标签激活。 */
  removeWindowTabs(windowId: number): void {
    const tabIds = [...(this.windowTabs.get(windowId) ?? [])];
    for (const tabId of tabIds) {
      const tab = this.tabs.get(tabId);
      if (!tab) continue;
      const snapshot = this.toSnapshot(tab);
      // 登记销毁意图（诊断归因）：本方法先销毁后摘除集合，若 destroy() 同步派发
      // 'destroyed'，监听仍会看到标签在集合中；有 intent 即判定为预期销毁、不发 WARN。
      tab.destroyIntent = 'TabManager.removeWindowTabs';
      this.pushTrail(tab, 'intent', 'removeWindowTabs');
      try {
        tab.webContents.destroy?.();
      } catch {
        // 窗口关闭时 webContents 可能已随宿主销毁。
      }
      this.tabs.delete(tabId);
      this.faviconSequences.delete(tabId);
      this.lastUpdatedKeys.delete(tabId);
      this.navigationStartedAt.delete(tabId);
      this.navigationDomReadyAt.delete(tabId);
      this.emit('removed', snapshot);
    }
    this.windowTabs.delete(windowId);
    this.activeTabPerPane.delete(paneKey(windowId, 'left'));
    this.activeTabPerPane.delete(paneKey(windowId, 'right'));
  }

  private activateFallbackAfterFreeze(tab: Tab): void {
    if (!tab.active) return;
    const remaining = this.windowTabs.get(tab.windowId);
    const nextId = remaining ? this.pickAdjacentActiveId(remaining, tab) : undefined;
    const next = nextId === undefined ? undefined : this.tabs.get(nextId);
    if (next) {
      next.paneId = tab.paneId;
      this.setActive(next.id);
      return;
    }
    this.create({
      windowId: tab.windowId,
      workspaceId: tab.workspaceId,
      paneId: tab.paneId,
      url: DEFAULT_URL,
      active: true,
    });
  }

  /**
   * 设置激活 Tab。
   *
   * @param tabId 要激活的 tab ID
   * @throws 若 tab 不存在
   */
  setActive(tabId: number, paneId?: PaneId): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      throw new Error(`Tab not found: ${tabId}`);
    }

    // 冷冻标签不可激活（2026-11-29 用户指令）：静默拒绝（含跨栏聚焦请求），
    // 渲染层已拦点击，此处兜底 IPC 直调与事件弹回路径。
    if (tab.frozen) return;

    // 已释放内存的标签（2026-12-04 用户指令）：点击即可用——先重建渲染进程再激活。
    // 与冷冻的区别是没有任何交互限制：这里不拒绝、不要求先「解冻」。
    if (tab.released) this.resumeReleasedTab(tab);

    if (tab.active) {
      // 共享列表跨栏选择已显示的标签时，只把原生焦点交给宿主视图——不迁移
      // paneId（约定见 tab-manager-pane.test.ts「activates a shared inactive tab
      // in the requesting pane without moving a visible tab」）。
      // 因此调用方不得假设「请求某栏后该标签就归该栏」：渲染层须以标签真实
      // paneId 为准选择导航目标（App.tsx handlePaneNavigate 已按此校验）。
      if (paneId !== undefined && paneId !== tab.paneId) tab.webContents.focus?.();
      tab.lastActiveAt = Date.now();
      this.applyRestoreAutoplayGuard(tab);
      return;
    }

    if (paneId !== undefined) tab.paneId = paneId;

    // 取消同栏其他 tab 的激活态（另一栏活动标签保留）
    this.deactivateOthersInPane(tab.windowId, tab.paneId ?? DEFAULT_PANE_ID, tabId);

    // 激活当前 tab
    tab.active = true;
    tab.lastActiveAt = Date.now();
    this.activeTabPerPane.set(paneKey(tab.windowId, tab.paneId ?? DEFAULT_PANE_ID), tabId);

    this.emit('activated', this.toSnapshot(tab));
    this.applyRestoreAutoplayGuard(tab);
  }

  /**
   * 将标签移动到另一工作区（2026-12-05 用户指令：左侧栏功能页跨工作区“穿越”）。
   *
   * 只改写逻辑归属，不重建 webContents / view，也不切换 session 分区：
   * 页面保持原工作区的登录态与运行内存（dsh/pi 服务连接、邮件会话等），
   * 满足「移动后保持原运行状态不变」。session 隔离仅对新开标签成立。
   *
   * @returns false = 未移动（标签不存在，或涉及无痕工作区的跨区移动——
   *          无痕会话不得与非无痕互通）；同工作区视为已就位（幂等 true）。
   */
  moveTabToWorkspace(tabId: number, workspaceId: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    if (tab.workspaceId === workspaceId) return true;
    if (tab.workspaceId === INCOGNITO_WORKSPACE_ID || workspaceId === INCOGNITO_WORKSPACE_ID) {
      return false;
    }
    tab.workspaceId = workspaceId;
    // 快照去重键包含 workspaceId，emitUpdated 会照常推送归属变化。
    this.emitUpdated(tab);
    return true;
  }

  /** 同工作区内移动视图。拖动活动标签时交换两栏的活动视图。 */
  moveTabToPane(tabId: number, destination: PaneId): boolean {
    const tab = this.tabs.get(tabId);
    // 固定/冷冻标签不可拖拽（2026-11-29 用户指令），跨栏移动一并拦截
    if (tab?.pinned || tab?.frozen) return false;
    if (tab?.viewKind !== 'browser') return false;
    const source = tab.paneId;
    const destinationKey = paneKey(tab.windowId, destination);
    const other = this.getActiveTabInPane(tab.windowId, destination);
    if (!other?.active || other.workspaceId !== tab.workspaceId || other.viewKind !== 'browser') {
      return false;
    }
    if (!tab.active || source === destination) {
      this.setActive(tabId, destination);
      return true;
    }
    tab.paneId = destination;
    other.paneId = source;
    this.activeTabPerPane.set(destinationKey, tab.id);
    this.activeTabPerPane.set(paneKey(tab.windowId, source), other.id);
    this.emit('activated', this.toSnapshot(other));
    this.emit('activated', this.toSnapshot(tab));
    return true;
  }

  /** 按 id 获取 Tab。 */
  getTab(tabId: number): Tab | undefined {
    return this.tabs.get(tabId);
  }

  getActiveTabInPane(windowId: number, paneId: PaneId): Tab | undefined {
    const id = this.activeTabPerPane.get(paneKey(windowId, paneId));
    return id === undefined ? undefined : this.tabs.get(id);
  }

  /**
   * 切回单栏时的焦点栏接管（双栏布局）：
   * - 焦点栏活动标签 paneId 改写为 left 并保持激活（成为单栏显示内容）；
   * - 非焦点栏活动标签取消激活（标签本身保留，不关闭，符合 FR1 防误关条款）。
   * 调用方负责随后 refreshAllViewBounds（view-integration 会卸载遗留子视图）。
   */
  focusPaneForSinglePane(windowId: number, focusedPaneId: PaneId): void {
    const changed: Tab[] = [];
    this.activeTabPerPane.delete(paneKey(windowId, 'left'));
    this.activeTabPerPane.delete(paneKey(windowId, 'right'));
    for (const tab of this.tabs.values()) {
      if (tab.windowId !== windowId) continue;
      const active = tab.active && tab.paneId === focusedPaneId;
      if (active) this.activeTabPerPane.set(paneKey(windowId, 'left'), tab.id);
      if (tab.paneId === 'left' && tab.active === active) continue;
      tab.paneId = 'left';
      tab.active = active;
      changed.push(tab);
    }
    for (const tab of changed) this.emitUpdated(tab);
  }

  /**
   * 按 webContents 查找所属 Tab（右键菜单等 webContents 事件回调场景用）。
   *
   * context-menu 等 Electron 事件携带的是 webContents 实例而非 tabId，
   * 经此方法反查 tab 归属，获取 url / title 等用于菜单动作（如保存网页默认文件名）。
   * 遍历 Map（tab 数量级小，无需额外索引）。
   */
  getTabByWebContents(wc: unknown): Tab | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.webContents === wc) return tab;
    }
    return undefined;
  }

  /** 获取 Tab 数量。 */
  getCount(): number {
    return this.tabs.size;
  }

  /**
   * 导航到指定 URL（M3 Navigation Stack）。
   *
   * 包装 webContents.loadURL，更新 tab 状态。
   * 实际的 navigation history 由 Electron webContents 内部管理。
   *
   * 固化教训：loadURL 失败时必须重置 loading 状态，否则 tab 永久卡在 loading。
   * did-fail-load 事件会处理大部分情况，但 Promise 拒绝也需要兜底。
   *
   * @param tabId 目标 tab ID
   * @param url 要加载的 URL
   * @throws 若 tab 不存在
   */
  loadUrl(tabId: number, url: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `Tab not found: ${tabId}`, { channel: 'tab' });
    }
    if (tab.frozen) return;

    // 主进程侧协议白名单兜底（renderer 已校验，此处防御 IPC 被绕过）
    if (!/^(https?|file|urchin|about):/i.test(url)) {
      throw new Error(`Blocked protocol in URL: ${url.substring(0, 50)}`);
    }

    // 立即更新 URL（did-navigate 事件会确认最终 URL，含重定向）
    tab.url = url;
    tab.navigationSourceUrl = url;
    tab.loading = true;
    this.emitUpdated(tab);

    // 处理 loadURL 的 Promise 拒绝（防止 unhandled rejection）
    // 固化：失败时重置 loading 状态，避免 tab 永久卡在 loading
    tab.webContents.loadURL(url).catch((err: unknown) => {
      console.error(`[tab ${tabId}] loadURL failed:`, err);
      tab.loading = false;
      this.emitUpdated(tab);
    });
  }

  /**
   * 停止加载当前页面（M3 Navigation Stack）。
   *
   * @param tabId 目标 tab ID
   * @throws 若 tab 不存在
   */
  stopLoading(tabId: number): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      throw new Error(`Tab not found: ${tabId}`);
    }
    if (tab.frozen) return;

    tab.webContents.stop();
    tab.loading = false;
    this.emitUpdated(tab);
  }

  /**
   * 查询 Tab 快照列表。
   *
   * @param info 查询条件（windowId 可选）
   * @returns TabSnapshot 数组
   */
  query(info: { windowId?: number; paneId?: PaneId }): TabSnapshot[] {
    let result = Array.from(this.tabs.values());
    if (info.windowId !== undefined) {
      result = result.filter((t) => t.windowId === info.windowId);
    }
    if (info.paneId !== undefined) {
      result = result.filter((t) => t.paneId === info.paneId);
    }
    // 按可调整的位置倒序排列；新建标签分配最大位置，仍置顶。
    return result
      .sort((a, b) => b.indexInWindow - a.indexInWindow || b.id - a.id)
      .map((t) => this.toSnapshot(t));
  }

  getResourceTargets(): readonly { workspaceId: string; webContents: WebContentsLike }[] {
    return (
      Array.from(this.tabs.values())
        // 冷冻 / 已释放内存的标签渲染进程已结束，采集侧不能再访问其 webContents
        .filter((tab) => !tab.frozen && !tab.released)
        .map((tab) => ({
          workspaceId: tab.workspaceId,
          webContents: tab.webContents,
        }))
    );
  }

  /**
   * 在同一工作区内将标签移至目标标签的位置，不改变当前激活页。
   *
   * @param tabId 目标 tab ID
   * @param targetTabId 参照标签 ID
   * @param position 插入方位（相对参照标签在渲染顺序中的位置）：
   *   before = 参照之前（默认，向后兼容）；after = 参照之后——末尾追加
   *   （拖到末卡下方空白）的唯一表达方式（2026-11-15 侧栏拖拽死区修复）。
   */
  reorder(tabId: number, targetTabId: number, position: 'before' | 'after' = 'before'): void {
    const tab = this.tabs.get(tabId);
    const target = this.tabs.get(targetTabId);
    if (!tab || !target) return;
    // 固定/冷冻标签不可拖拽（2026-11-29 用户指令）：被拖标签拦截；
    // 目标标签不拦——其它标签仍可插入其前后（固定/冷冻只锁自身位置）。
    if (tab.pinned || tab.frozen) return;
    if (
      tab.windowId !== target.windowId ||
      tab.workspaceId !== target.workspaceId ||
      tabId === targetTabId
    )
      return;
    const ordered = this.query({ windowId: tab.windowId });
    const from = ordered.findIndex((item) => item.id === tabId);
    const to = ordered.findIndex((item) => item.id === targetTabId);
    if (from < 0 || to < 0) return;
    ordered.splice(from, 1);
    // 摘除自身后参照位平移（自身在参照之上时参照前移一位），再按方位落位
    const toAfterRemoval = to > from ? to - 1 : to;
    const insertAt = position === 'after' ? toAfterRemoval + 1 : toAfterRemoval;
    ordered.splice(insertAt, 0, this.toSnapshot(tab));
    ordered.forEach((item, i) => {
      this.tabs.get(item.id)!.indexInWindow = ordered.length - i;
    });
    ordered.forEach((item) => this.emitUpdated(this.tabs.get(item.id)!));
  }

  /** 获取 Tab 快照。 */
  getSnapshot(tabId: number): TabSnapshot | undefined {
    const tab = this.tabs.get(tabId);
    return tab ? this.toSnapshot(tab) : undefined;
  }

  /**
   * 标签是否仍持有可用的网页句柄（2026-12-01「标签关不掉」修复配套）。
   *
   * 用于会话保存时过滤僵尸记录：webContents 已销毁的标签已无可展示内容，
   * 写进 session.window 会在下次启动时被原样恢复，等于把「关不掉的标签」
   * 固化进会话。标签不存在时返回 false（同样不该入档）。
   *
   * 注意与冷冻态区分：冷冻只结束渲染进程、webContents 句柄仍可用（解冻靠
   * reload 复用），因此这里返回 true，冷冻标签照常持久化（既有行为不变）。
   */
  isTabAlive(tabId: number): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    return !tab.webContents.isDestroyed?.();
  }

  /**
   * 追加生命周期事件轨迹（2026-12-03 诊断增强，非预期销毁定位用）。
   *
   * 环形有界：只保留最近 {@link TAB_EVENT_TRAIL_LIMIT} 条，防止高频导航把关键
   * 事件挤出轨迹。轨迹随 Tab 记录存活，标签摘除后随之 GC，无跨标签泄漏。
   * `d` 只放短枚举/数字码，无痕标签与普通标签的轨迹内容不可区分（不放 URL）。
   */
  private pushTrail(tab: Tab, ev: string, d?: string | number): void {
    const trail = (tab.eventTrail ??= []);
    const entry: TabEventTrailEntry =
      d === undefined
        ? { atMs: Date.now() - tab.createdAt, ev }
        : { atMs: Date.now() - tab.createdAt, ev, d };
    trail.push(entry);
    if (trail.length > TAB_EVENT_TRAIL_LIMIT) {
      trail.splice(0, trail.length - TAB_EVENT_TRAIL_LIMIT);
    }
  }

  /** 注册事件监听。 */
  on(event: TabEvent, listener: TabEventListener): void {
    const arr = this.listeners.get(event) ?? [];
    arr.push(listener);
    this.listeners.set(event, arr);
  }

  /** 移除事件监听。 */
  off(event: TabEvent, listener: TabEventListener): void {
    const arr = this.listeners.get(event);
    if (!arr) return;
    const idx = arr.indexOf(listener);
    if (idx >= 0) {
      arr.splice(idx, 1);
    }
  }

  /**
   * 绑定 webContents 生命周期事件。
   * 依据：契约 D §3
   *
   * 设计理由（AGENTS.md §七.2）：
   * webContents 事件映射到 Tab 状态变更，保证状态与实际加载同步。
   */
  private bindWebContentsEvents(tab: Tab): void {
    const wc = tab.webContents;

    wc.on('focus', () => {
      if (tab.active && this.tabs.get(tab.id) === tab) {
        this.emit('focused', this.toSnapshot(tab));
      }
    });

    // 拦截 window.open / target=_blank 链接点击
    // 根据设置决定在当前标签页打开还是新标签页打开（默认当前标签页）
    // 阶段 2：GenOffice 编辑器内链接一律交浏览器新标签承载，绝不让编辑器
    // webContents 自身导航（编辑器页面一旦被外部站点替换即状态丢失）
    if (typeof wc.setWindowOpenHandler === 'function') {
      wc.setWindowOpenHandler(({ url }: WindowOpenHandlerDetails): WindowOpenHandlerResponse => {
        // 忽略空 URL 和 about:blank
        if (!url || url === 'about:blank') {
          return { action: 'deny' };
        }

        if (tab.viewKind === 'genoffice') {
          this.create({ windowId: tab.windowId, url, active: true, workspaceId: tab.workspaceId });
          return { action: 'deny' };
        }

        const behavior = this.linkBehaviorResolver?.(url) ?? 'current';
        if (behavior === 'new-tab') {
          // 在新标签页打开（继承来源标签的工作区，保证同一账号上下文）
          const created = this.create({
            windowId: tab.windowId,
            url,
            active: true,
            workspaceId: tab.workspaceId,
          });
          // dev.48：pi 模块内打开的网页，右侧栏图标钉定为 π 品牌图标
          //（来源 tab 即 pi 页时，解析器返回钉定图标 URL）
          const pinnedIcon = this.piIconPinner?.(tab.url);
          if (created && pinnedIcon) {
            created.favicon = pinnedIcon;
            created.piIconPinned = true;
            this.emitUpdated(created);
          }
        } else {
          // 在当前标签页打开
          tab.url = url;
          tab.loading = true;
          this.emitUpdated(tab);
          wc.loadURL(url).catch((err: unknown) => {
            // ERR_ABORTED (-3)：本次导航被页面自身导航/重定向中断（如目标页立即跳转），
            // 属预期行为，静默忽略；其余错误才记录。
            if (isAbortedError(err)) return;
            console.error(`[tab ${tab.id}] window-open loadURL failed:`, err);
          });
        }
        // 总是 deny，阻止 Electron 创建新 BrowserWindow
        return { action: 'deny' };
      });
    }

    wc.on('did-start-loading', () => {
      this.navigationStartedAt.set(tab.id, Date.now());
      this.navigationDomReadyAt.delete(tab.id);
      // render-process-gone 后 Electron 会在 reload / 新导航时创建替代渲染进程。
      // 新一轮加载已经开始即表示标签脱离崩溃终态；否则即使页面恢复，侧栏仍会
      // 永久显示红叉，后续快照也始终错误地携带 crashed=true。
      tab.crashed = false;
      tab.loading = true;
      this.emitUpdated(tab);
    });

    wc.on('dom-ready', () => {
      const startedAt = this.navigationStartedAt.get(tab.id);
      if (startedAt !== undefined) {
        this.navigationDomReadyAt.set(tab.id, Date.now());
      }
      // 恢复标签在 DOM 就绪时先于异步 autoplay 脚本安装守卫；普通标签不注册。
      this.applyRestoreAutoplayGuard(tab);
    });

    if (tab.autoplayGuardPending) {
      // did-finish-load 再覆盖一次主框架和已加载 iframe，兜住 DOM 前已启动的媒体。
      wc.on('did-finish-load', () => this.applyRestoreAutoplayGuard(tab));
    }

    wc.on('did-finish-load', () => {
      this.pushTrail(tab, 'finish-load');
      tab.loading = false;
      // 解冻加载完成：快照占位使命结束（2026-12-05）
      tab.frozenSnapshot = undefined;
      const nav = readNavigationState(wc);
      tab.canGoBack = nav.canGoBack;
      tab.canGoForward = nav.canGoForward;
      this.emitUpdated(tab);
      // 广告浮窗屏蔽（DB1 决策）：页面加载完成后注入隐藏 CSS（CSS 全局生效，
      // 后续 SPA 动态创建的浮窗同样被规则覆盖，无需重复注入）
      this.applyAdBlock(tab.id);
    });

    // 加载失败：重置 loading 状态，记录错误（防止 tab 永久卡在 loading）
    wc.on('did-fail-load', (...args: unknown[]) => {
      const errorCode = args[1];
      const errorDescription = args[2];
      const validatedUrl = args[3];

      // ERR_ABORTED (-3) 是导航被中断（如用户点击了另一个链接），不算真正的失败
      if (errorCode === -3) return;

      // 轨迹只放错误码（数字），错误描述可能含 URL，不入轨迹
      if (typeof errorCode === 'number') this.pushTrail(tab, 'load-fail', errorCode);

      tab.loading = false;
      // 加载失败也结束占位：让用户看到真实的失败页（2026-12-05）
      tab.frozenSnapshot = undefined;
      const nav = readNavigationState(wc);
      tab.canGoBack = nav.canGoBack;
      tab.canGoForward = nav.canGoForward;
      this.emitUpdated(tab);

      // 记录加载失败详情（便于调试）；无痕标签不记录 URL 与可能含 URL 的错误描述。
      if (tab.workspaceId === INCOGNITO_WORKSPACE_ID) {
        console.error(`[tab ${tab.id}] did-fail-load:`, { errorCode });
      } else {
        console.error(`[tab ${tab.id}] did-fail-load:`, {
          errorCode,
          errorDescription:
            typeof errorDescription === 'string' ? errorDescription : String(errorDescription),
          url: typeof validatedUrl === 'string' ? validatedUrl : tab.url,
        });
      }
    });

    // 加载停止兜底：确保 loading 状态最终被清理
    wc.on('did-stop-loading', () => {
      const startedAt = this.navigationStartedAt.get(tab.id);
      if (startedAt !== undefined) {
        const now = Date.now();
        const domReadyAt = this.navigationDomReadyAt.get(tab.id);
        log.info('page load timing', {
          tabId: tab.id,
          ...(tab.workspaceId === INCOGNITO_WORKSPACE_ID ? {} : { url: tab.url }),
          toDomReadyMs: domReadyAt !== undefined ? domReadyAt - startedAt : null,
          toStopLoadingMs: now - startedAt,
        });
        this.navigationStartedAt.delete(tab.id);
        this.navigationDomReadyAt.delete(tab.id);
      }
      if (tab.loading) {
        tab.loading = false;
        const nav = readNavigationState(wc);
        tab.canGoBack = nav.canGoBack;
        tab.canGoForward = nav.canGoForward;
        this.emitUpdated(tab);
      }
    });

    // 自动脚本跳转保留收藏入口；真实用户操作后不再向旧入口回填。
    const endSourceAssociation = (...args: unknown[]) => {
      const input = args[1] as { type?: string } | undefined;
      if (
        input?.type === 'mouseDown' ||
        input?.type === 'keyDown' ||
        input?.type === 'rawKeyDown'
      ) {
        tab.navigationSourceUrl = undefined;
        if (tab.autoplayGuardPending) {
          // 输入事件由 Electron 主进程确认真实性；解除后不再拦截用户主动播放。
          tab.autoplayGuardPending = false;
          this.applyRestoreAutoplayGuard(tab, true);
        }
      }
    };
    wc.on('before-mouse-event', endSourceAssociation);
    wc.on('before-input-event', endSourceAssociation);

    // 主框架导航开始：清空旧页面图标并作废旧解析任务。
    // 若不清空，新页面没有 favicon 时标签会残留上一站点图标（用户可见错配）。
    wc.on('did-start-navigation', (...args: unknown[]) => {
      const isInPlace = args[2];
      const isMainFrame = args[3];
      if (isInPlace === true || isMainFrame === false || tab.piIconPinned) return;

      if (typeof args[1] === 'string') tab.navigationSourceUrl ??= args[1];
      this.faviconSequences.set(tab.id, (this.faviconSequences.get(tab.id) ?? 0) + 1);
      if (tab.favicon !== undefined) {
        tab.favicon = undefined;
        this.emitUpdated(tab);
      }
    });

    wc.on('did-navigate', (...args: unknown[]) => {
      const url = args[1];
      // 轨迹：主框架导航里程碑（只记事件名，不记 URL——无痕标签轨迹不可与普通标签区分）
      this.pushTrail(tab, 'navigate');
      // 阶段 2：genoffice 标签的 URL 是稳定伪地址（编辑器页面在 genoffice-app://
      // 下加载，其导航事件不得覆盖伪地址——否则标签身份/路由判定失效）
      if (typeof url === 'string' && tab.viewKind === 'browser') {
        tab.url = url;
      }
      const nav = readNavigationState(wc);
      tab.canGoBack = nav.canGoBack;
      tab.canGoForward = nav.canGoForward;
      this.emitUpdated(tab);
    });

    // 页内导航（pushState/hashChange）：更新前进后退可用性。
    // GenOffice 编辑器内部导航（如切换文档）经此事件触发，canGoBack/canGoForward 随之刷新。
    wc.on('did-navigate-in-page', () => {
      const nav = readNavigationState(wc);
      tab.canGoBack = nav.canGoBack;
      tab.canGoForward = nav.canGoForward;
      this.emitUpdated(tab);
    });

    wc.on('page-title-updated', (...args: unknown[]) => {
      const title = args[1];
      if (typeof title === 'string') {
        tab.title = title;
      }
      this.emitUpdated(tab);
    });

    const resolveFavicon = (favicons: unknown) => {
      // dev.48：钉定图标的 tab（pi 模块打开的网页）不被页面真实 favicon 覆盖
      if (tab.piIconPinned) return;

      const candidates = Array.isArray(favicons)
        ? favicons.filter((item): item is string => typeof item === 'string')
        : [];

      // 未注入解析器（单测/旧路径）：保留直接透传首个候选的历史行为。
      if (!this.faviconResolver) {
        if (candidates[0]) {
          tab.favicon = candidates[0];
          this.emitUpdated(tab);
        }
        return;
      }

      const sequence = (this.faviconSequences.get(tab.id) ?? 0) + 1;
      this.faviconSequences.set(tab.id, sequence);

      void this.faviconResolver({
        pageUrl: tab.url,
        candidates,
        workspaceId: tab.workspaceId,
      })
        .then((favicon) => {
          // 标签已关闭/复用、导航已发生或已有更新事件 → 丢弃过期结果
          if (this.tabs.get(tab.id) !== tab) return;
          if (this.faviconSequences.get(tab.id) !== sequence) return;
          if (!favicon || tab.piIconPinned || tab.favicon === favicon) return;
          tab.favicon = favicon;
          this.emitUpdated(tab);
        })
        .catch((err: unknown) => {
          if (this.tabs.get(tab.id) !== tab) return;
          if (this.faviconSequences.get(tab.id) !== sequence) return;
          console.error(`[tab ${tab.id}] favicon resolve failed:`, err);
        });
    };
    wc.on('page-favicon-updated', (...args: unknown[]) => resolveFavicon(args[1]));
    wc.on('did-finish-load', () => {
      if (!this.faviconResolver || tab.piIconPinned || !/^https?:/.test(tab.url)) return;
      const pageUrl = tab.url;
      const sequence = this.faviconSequences.get(tab.id);
      // 读取已加载页面的声明，兼容 touch icon 和只声明 SVG favicon 的站点。
      void wc
        .executeJavaScript<unknown>(
          `Array.from(document.querySelectorAll('link[rel]'))
        .filter(link => /^(icon|shortcut icon|apple-touch-icon|apple-touch-icon-precomposed)$/i.test(link.rel))
        .slice(0, 32).map(link => link.href)`,
        )
        .then((icons) => {
          if (this.tabs.get(tab.id) !== tab || tab.url !== pageUrl) return;
          if (this.faviconSequences.get(tab.id) !== sequence) return;
          resolveFavicon(icons);
        })
        .catch(() => {
          if (
            this.tabs.get(tab.id) === tab &&
            tab.url === pageUrl &&
            this.faviconSequences.get(tab.id) === sequence
          )
            resolveFavicon([]);
        });
    });

    wc.on('render-process-gone', (...args: unknown[]) => {
      // 崩溃原因入轨迹（oom / crashed / killed / launch-failed …，Electron 官方枚举）。
      // 注意：必须在 frozen 早退**之前**记录——「冷冻（forcefullyCrashRenderer）→
      // 渲染进程退出」恰是疑似上游之一，先 return 会把证据丢掉。
      const details = args[1] as { reason?: unknown; exitCode?: unknown } | undefined;
      this.pushTrail(
        tab,
        'render-process-gone',
        typeof details?.reason === 'string' ? details.reason : undefined,
      );
      // 冷冻 / 主动释放内存（2026-12-04）都会结束渲染进程，属预期退出，不算崩溃。
      if (tab.frozen || tab.released) return;
      tab.crashed = true;
      tab.loading = false;
      this.emit('crashed', this.toSnapshot(tab));
    });

    // 渲染进程失去响应 / 恢复响应：无外部参数，只作为时间线锚点入轨迹。
    wc.on('unresponsive', () => this.pushTrail(tab, 'unresponsive'));
    wc.on('responsive', () => this.pushTrail(tab, 'responsive'));

    // DevTools 开关会短暂扰动渲染层，与销毁疑似相关的排查线索（被动观察，不改变行为）。
    wc.on('devtools-opened', () => this.pushTrail(tab, 'devtools-opened'));
    wc.on('devtools-closed', () => this.pushTrail(tab, 'devtools-closed'));

    // HTML5 全屏（如内嵌视频点击全屏）：更新 tab.htmlFullscreen 并推送 updated 事件。
    // view-integration 据此将 BrowserView 撑满整个窗口，覆盖浏览器 UI 栏
    // （左/右侧边栏、地址栏）；退出全屏时恢复常规布局。
    wc.on('enter-html-full-screen', () => {
      tab.htmlFullscreen = true;
      this.emit('updated', this.toSnapshot(tab));
    });
    wc.on('leave-html-full-screen', () => {
      tab.htmlFullscreen = false;
      this.emit('updated', this.toSnapshot(tab));
    });

    // webContents 被销毁的自愈摘除 + 诊断归因（2026-12-01「标签关不掉」根因修复）。
    //
    // 与 render-process-gone 的区别：崩溃只是渲染进程死掉，webContents 句柄仍可用
    // （reload 可恢复，故只置 crashed 标记）；本事件表示句柄本身已销毁，该标签
    // 再无任何可展示内容，只能摘除。不处理会留下「僵尸记录」：侧栏卡片仍在、
    // 点击无反应、关闭请求全部失败。
    //
    // 冷冻标签不会误触发：setFrozen 用 forcefullyCrashRenderer 只结束渲染进程，
    // 不销毁 webContents（解冻靠 reload 复用同一句柄）。
    //
    // 诊断：本事件同时是「谁是销毁元凶」的唯一观测点。Electron 不告知销毁来源，
    // 故用 tab.destroyIntent（预期销毁的调用方登记）区分两类：
    // - 有 intent 且标签已在 remove() 流程中 → 正常路径，静默；
    // - 标签仍在集合中 / 无 intent → 非预期销毁，输出带上下文与堆栈的 WARN，
    //   供后续收窄上游触发源（报告 §5）。判据不依赖时序假设：remove() 先摘除
    //   集合再 destroy，因此「仍在集合中」本身就等价于「不是我们主动关的」。
    wc.on('destroyed', () => {
      // 已被移除的标签（remove() 先摘集合再销毁）无需处理；同时构成幂等守卫。
      if (this.tabs.get(tab.id) !== tab) return;

      // 预期销毁（removeWindowTabs 先销毁后摘集合，同步派发时会走到这里）：
      // 由该方法的既有清理链路负责，本监听不重复摘除、不刷 WARN。
      if (tab.destroyIntent) return;

      // 终局条目先入轨迹，再输出 WARN——轨迹与本监听在同一同步段内完成，
      // 不依赖时序假设（Electron 部分版本同步派发 destroyed）。
      this.pushTrail(tab, 'destroyed');

      log.warn('tab webContents destroyed unexpectedly, auto-removing tab', {
        tabId: tab.id,
        windowId: tab.windowId,
        workspaceId: tab.workspaceId,
        paneId: tab.paneId,
        url: tab.url,
        title: tab.title,
        viewKind: tab.viewKind,
        /** 是否为唯一活动标签（活动页被销毁会直接造成白屏，优先级更高） */
        active: tab.active,
        /** 冷冻态说明：为 true 时由 forcefullyCrashRenderer 触发属预期，若仍看到本条需关注 */
        frozen: tab.frozen,
        /** 预期销毁的登记来源；null = 从未有任何代码声明要销毁它 */
        destroyIntent: tab.destroyIntent ?? null,
        /** 已加载时长（ms）：越短越可能是启动竞态，越长越可能是内存回收 */
        aliveMs: Date.now() - tab.createdAt,
        /** 渲染进程崩溃标记：true 表示先前已崩溃（reload 后重建进程的窗口期） */
        crashed: tab.crashed,
        /**
         * 事件轨迹（2026-12-03）：销毁前的关键事件时间线（崩溃原因 / 导航里程碑 /
         * 冷冻 / 无响应 / DevTools / 销毁意图）。copy 一份快照——下方自愈 remove()
         * 会追加新的 intent 条目，日志应反映 WARN 时刻的状态。
         */
        trail: [...(tab.eventTrail ?? [])],
        /** 调用栈：直接给出「销毁动作由谁发起」，这是收窄触发源的关键证据 */
        stack: new Error('destroyed').stack?.split('\n').slice(1, 7).join('\n') ?? null,
      });

      try {
        this.remove(tab.id);
      } catch (error) {
        // 理论不可达（上面已确认标签仍在集合中）；防御为不抛出到 Electron 事件循环
        log.error('auto-remove after webContents destroyed failed', {
          tabId: tab.id,
          error: String(error),
        });
      }
    });
  }

  /**
   * 销毁所有 tab 的 webContents（进程退出清理用）。
   *
   * BrowserView 的 webContents 不会被 BrowserWindow.destroy() 自动回收，
   * 需显式 destroy 以释放底层渲染进程线程与 GPU 资源，避免退出后残留进程。
   */
  disposeAll(): void {
    for (const tab of this.tabs.values()) {
      // 登记销毁意图（诊断归因）：退出清理属预期销毁，不应触发「非预期」告警
      tab.destroyIntent = 'TabManager.disposeAll';
      this.pushTrail(tab, 'intent', 'disposeAll');
      try {
        tab.webContents.destroy?.();
      } catch {
        // 忽略：webContents 可能已销毁
      }
    }
    this.tabs.clear();
    this.windowTabs.clear();
    this.activeTabPerPane.clear();
    this.lastUpdatedKeys.clear();
    this.faviconSequences.clear();
    this.navigationStartedAt.clear();
    this.navigationDomReadyAt.clear();
  }

  /** 安装/解除恢复标签媒体守卫；不向 executeJavaScript 传 userGesture，避免自我授信。 */
  private applyRestoreAutoplayGuard(tab: Tab, release = false): void {
    if (!release && !tab.autoplayGuardPending) return;
    if (tab.webContents.isDestroyed?.()) return;

    const script = release
      ? buildRestoreAutoplayGuardReleaseScript()
      : buildRestoreAutoplayGuardScript();
    // mainFrame 仅由真实 Electron webContents 提供；用局部结构投影避免污染
    // WebContentsLike（剪藏层对同一字段有更宽的泛型契约）。
    const mainFrame = (
      tab.webContents as WebContentsLike & {
        readonly mainFrame?: { readonly framesInSubtree?: readonly AutoplayGuardFrame[] };
      }
    ).mainFrame;
    const frames = mainFrame?.framesInSubtree;
    if (frames && frames.length > 0) {
      for (const frame of frames) {
        if (!frame.detached) this.executeAutoplayGuardScript(frame, script);
      }
      return;
    }
    // 单测 mock 未提供 mainFrame 时退回主框架执行，保持核心逻辑可独立测试。
    this.executeAutoplayGuardScript(tab.webContents, script);
  }

  private executeAutoplayGuardScript(
    target: { executeJavaScript(code: string, userGesture?: boolean): Promise<unknown> },
    script: string,
  ): void {
    try {
      void target.executeJavaScript(script).catch(() => {
        /* 页面正在卸载/导航时注入失败不影响下次 dom-ready/did-finish-load 重试 */
      });
    } catch {
      /* webContents 可能已销毁 */
    }
  }

  /** 取消同栏其他 tab 的激活态（双栏时另一栏活动标签不受影响）。 */
  private deactivateOthersInPane(windowId: number, paneId: PaneId, exceptTabId: number): void {
    const set = this.windowTabs.get(windowId);
    if (!set) return;
    for (const tabId of set) {
      if (tabId !== exceptTabId) {
        const tab = this.tabs.get(tabId);
        if (tab?.paneId === paneId) {
          tab.active = false;
        }
      }
    }
  }

  /**
   * 解析「未显式指定工作区」的建标签请求应归属的工作区（TP7）：
   * 继承窗口当前活动标签的工作区；无活动标签（如首开标签）→ 默认工作区。
   */
  private resolveWorkspaceForWindow(windowId: number, paneId: PaneId = DEFAULT_PANE_ID): string {
    const activeId = this.activeTabPerPane.get(paneKey(windowId, paneId));
    if (activeId !== undefined) {
      const active = this.tabs.get(activeId);
      if (active) return active.workspaceId;
    }
    return DEFAULT_WORKSPACE_ID;
  }

  /** 仅在快照内容变化时推送 updated，避免加载高峰期重复 IPC / 渲染。 */
  private emitUpdated(tab: Tab): void {
    const snapshot = this.toSnapshot(tab);
    const key = [
      snapshot.url,
      snapshot.title,
      snapshot.favicon ?? '',
      snapshot.loading ? '1' : '0',
      snapshot.canGoBack ? '1' : '0',
      snapshot.canGoForward ? '1' : '0',
      snapshot.active ? '1' : '0',
      snapshot.crashed ? '1' : '0',
      snapshot.indexInWindow,
      snapshot.workspaceId,
      snapshot.paneId,
      snapshot.viewKind,
      snapshot.dirty ? '1' : '0',
      snapshot.pinned ? '1' : '0',
      snapshot.frozen ? '1' : '0',
      // 已释放内存（不进快照）：状态翻转时仍要推一次 updated，
      // 否则「释放 → 点击恢复」的 loading 变化可能被去重键吞掉。
      tab.released ? '1' : '0',
    ].join('\u0000');
    if (this.lastUpdatedKeys.get(tab.id) === key) return;
    this.lastUpdatedKeys.set(tab.id, key);
    this.emit('updated', snapshot);
  }

  /** Tab → TabSnapshot（剔除不可序列化字段）。 */
  private toSnapshot(tab: Tab): TabSnapshot {
    return {
      id: tab.id,
      windowId: tab.windowId,
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      active: tab.active,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      crashed: tab.crashed,
      indexInWindow: tab.indexInWindow,
      workspaceId: tab.workspaceId,
      paneId: tab.paneId ?? DEFAULT_PANE_ID,
      viewKind: tab.viewKind,
      dirty: tab.dirty,
      pinned: tab.pinned,
      frozen: tab.frozen,
      maintenanceExempt: this.isMaintenanceExempt(tab),
      frozenSnapshot: tab.frozenSnapshot,
    };
  }

  /** 分发事件。 */
  private emit(event: TabEvent, snapshot: TabSnapshot): void {
    const arr = this.listeners.get(event);
    if (!arr) return;
    for (const listener of arr) {
      listener(snapshot);
    }
  }
}
