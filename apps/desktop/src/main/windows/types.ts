/**
 * M1 Window Lifecycle · 类型定义
 *
 * 依据：02-架构设计 §1 进程模型 / 04-模块全景 M1
 *
 * 设计理由（AGENTS.md §七.2）：
 * BrowserWindowLike 接口将 WindowManager 与 Electron BrowserWindow 解耦，
 * 使 WindowManager 的核心逻辑（ID 分配 / 集合管理 / 事件分发）可在单测中
 * 用 mock 验证，无需启动真实 Electron 实例。
 */

/**
 * BrowserWindow 的最小依赖接口（便于测试 mock）。
 * 完整实现由 Electron 在运行时提供。
 */
export interface BrowserWindowLike {
  /** Electron 内部 webContents（用于 IPC 事件推送 + send） */
  readonly webContents: WebContentsLike;
  /** 显示窗口 */
  show(): void;
  /** 隐藏窗口 */
  hide(): void;
  /** 关闭窗口（触发 'closed' 事件） */
  close(): void;
  /** 强制销毁窗口（不触发 close 事件，直接释放资源，退出清理用） */
  destroy(): void;
  /** 窗口是否已销毁 */
  isDestroyed(): boolean;
  /** 最小化 */
  minimize(): void;
  /** 最大化 */
  maximize(): void;
  /** 取消最大化 */
  unmaximize(): void;
  /** 是否已最大化 */
  isMaximized(): boolean;
  /** 设置全屏 */
  setFullScreen(flag: boolean): void;
  /** 是否全屏 */
  isFullScreen(): boolean;
  /** 从最小化/最大化恢复 */
  restore(): void;
  /** 获取窗口外边界（含标题栏/边框，用于窗口管理） */
  getBounds(): { x: number; y: number; width: number; height: number };
  /** 获取窗口内容区域边界（排除标题栏/边框，用于计算 BrowserView 的 bounds） */
  getContentBounds(): { x: number; y: number; width: number; height: number };
  /** 获取窗口位置（屏幕坐标，Electron BrowserWindow.getPosition；拖拽窗口用） */
  getPosition?(): number[];
  /** 设置窗口位置（屏幕坐标，Electron BrowserWindow.setPosition；拖拽窗口用） */
  setPosition?(x: number, y: number): void;
  /**
   * 获取正常态 bounds（最大化/全屏时 Electron 内部记住的还原尺寸；
   * 窗口状态记忆用。可选：旧测试替身无此方法时追踪方自行降级）。
   */
  getNormalBounds?(): { x: number; y: number; width: number; height: number };
  /** 是否最小化（窗口状态记忆用：最小化时 getBounds 在 Windows 返回 -32000 哨兵位） */
  isMinimized?(): boolean;
  /** 窗口是否可见（托盘驻留判断「全部隐藏」时用；可选：旧测试替身无此方法） */
  isVisible?(): boolean;
  /** 挂载 BrowserView 到窗口（传 null 移除） */
  setBrowserView(view: unknown): void;
  /**
   * 窗口根视图容器（Electron BrowserWindow.contentView）。
   * 阶段 2 GenOffice 编辑器为 WebContentsView，必须经 contentView.addChildView
   * 挂载；removeChildView 卸载。可选：旧测试替身无此属性时相关分支降级跳过。
   */
  contentView?: {
    addChildView(view: unknown): void;
    removeChildView(view: unknown): void;
  };
  /** 聚焦窗口（可选，Electron BrowserWindow 才有；focusActivePage 用，P2-7） */
  focus?(): void;
  /** 设置窗口背景色（可选，Electron BrowserWindow 才有；主题切换防白闪用，P2-7） */
  setBackgroundColor?(color: string): void;
  /** 注册事件监听 */
  on(event: string, handler: (...args: unknown[]) => void): void;
  once(event: string, handler: (...args: unknown[]) => void): void;
  /** 移除事件监听（dispose 时清理，避免 listener 残留） */
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
}

/**
 * WebContents 的最小依赖接口（用于 IPC 事件推送）。
 */
export interface WebContentsLike {
  /** 主框架身份用于受控邮件来源读取；旧测试替身缺失时拒绝授权。 */
  readonly mainFrame?: unknown;
  /** Electron 内部 id */
  readonly id: number;
  /** 向渲染进程推送消息（main → renderer 单向推送） */
  send(channel: string, ...args: readonly unknown[]): void;
  /** 截取页面为图像（可选，Electron webContents 才有；窗口截图用，P2-7） */
  capturePage?(): Promise<{ isEmpty(): boolean; toDataURL(): string }>;
}

/**
 * 受管理的窗口实例：包含 Urchin 内部 windowId 与 BrowserWindow 引用。
 */
export interface ManagedWindow {
  /** Urchin 内部窗口 ID（单调递增正整数，与 BrowserWindow.id 不同） */
  readonly id: number;
  /** 底层 BrowserWindow 实例 */
  readonly browserWindow: BrowserWindowLike;
  /** 是否为隐私窗口 */
  readonly isIncognito: boolean;
}

/**
 * 创建窗口的选项。
 */
export interface CreateWindowOptions {
  /** 初始 URL（可选，默认走主进程加载逻辑） */
  url?: string;
  /** 是否隐私窗口 */
  incognito?: boolean;
  /** 初始宽度 */
  width?: number;
  /** 初始高度 */
  height?: number;
  /** 初始 x 坐标（屏幕 DIP；与 y 成对提供时生效，省略则由 Electron 居中。窗口状态恢复用） */
  x?: number;
  /** 初始 y 坐标（屏幕 DIP；与 x 成对提供时生效。窗口状态恢复用） */
  y?: number;
  /** 创建后立即最大化（恢复上次会话最大化态；显示前调用避免正常尺寸闪现） */
  maximize?: boolean;
}

/**
 * BrowserWindow 工厂函数类型（依赖注入）。
 * WindowManager 通过它创建真实 BrowserWindow，测试时注入 mock。
 */
export type BrowserWindowFactory = (opts: CreateWindowOptions) => BrowserWindowLike;

/**
 * 窗口事件类型。
 */
export type WindowEvent = 'window-created' | 'window-closed';

/**
 * 窗口事件监听器。
 */
export type WindowEventListener = (windowId: number) => void;
