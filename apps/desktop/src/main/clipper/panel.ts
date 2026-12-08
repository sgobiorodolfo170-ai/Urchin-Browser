/**
 * M26 剪藏 · 面板窗口
 *
 * 独立无边框子窗口，复用收藏夹面板/状态栏的窗口模式：
 * - 面板悬浮于网页之上，避免 BrowserView 遮挡 React 浮层的问题；
 * - 失焦即关闭（点击主窗口/网页后自动收起）；
 * - 跟随主窗口移动与缩放重新定位；
 * - 页面由渲染进程 `?view=clipper&tabId=<id>` 动态加载。
 */
import { BrowserWindow } from 'electron';
import { createLogger } from '@urchin/logger';

const log = createLogger('clipper-panel');

/** 面板尺寸（px） */
const PANEL_WIDTH = 560;
const PANEL_HEIGHT = 700;
/** 下载面板宽度 = 560 × 2/3（2026-11-28 用户指令），资源列表窄栏够用且少遮挡网页 */
export const DOWNLOAD_PANEL_WIDTH = Math.round((PANEL_WIDTH * 2) / 3);
/** Windows 经典滚动条宽度（与收藏夹面板 bookmark-panel.ts 同值），右缘贴齐时避让页面滑块 */
const SCROLLBAR_WIDTH = 17;
/** 面板与状态栏/内容区边缘的间距 */
const PANEL_GAP = 8;

interface PanelHostWindow {
  getContentBounds(): { x: number; y: number; width: number; height: number };
  on(event: string, handler: (...args: unknown[]) => void): void;
  removeListener?(event: string, handler: (...args: unknown[]) => void): void;
  isDestroyed?(): boolean;
}
export type { PanelHostWindow };

/** 面板锚点：地址栏对应按钮的屏幕坐标矩形（2026-12-08 用户指令：弹窗跟随按钮下方）。 */
export interface PanelAnchor {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * 面板内选项卡（下载面板：资源列表 / 下载列表）。
 *
 * 下载动作触发自动弹出时直接定位「下载列表」（2026-12-04 用户指令），
 * 使下载进度无需用户再点一次选项卡即可见。
 */
export type ClipperPanelTab = 'resources' | 'downloads';

/**
 * 主进程 → 面板页面的选项卡切换推送。
 *
 * 面板已打开时原地切换（不重建窗口），避免用户正在看的列表闪烁/滚动位置丢失，
 * 也避免批量资源下载（每项一次 created）反复重建面板。
 * 渲染侧监听点：src/renderer/panel/ResourcePanelApp.tsx（字面量同名通道）。
 */
export const CLIPPER_PANEL_SELECT_TAB_CHANNEL = 'clipper:select-tab';

/** 打开面板的可选行为。 */
export interface ClipperPanelOpenOptions {
  /** 初始选项卡，默认 'resources'（经页面 query 传递，不依赖推送时序）。 */
  readonly tab?: ClipperPanelTab;
  /**
   * 是否抢焦点，默认 true。
   * 下载动作自动弹出传 false（showInactive）：面板只是通知进度，不该打断用户浏览/输入。
   */
  readonly focus?: boolean;
}

export interface ClipperPanelOptions {
  /** 下载等持续任务面板可以保持打开，由用户显式关闭。 */
  readonly closeOnBlur?: boolean;
  readonly getParentWindow: () => PanelHostWindow | null;
  readonly preloadPath: string;
  readonly getLayout: () => { leftWidth: number; rightWidth: number; bottomHeight: number };
  /** 加载面板页面（dev: dev server + ?view=clipper；prod: loadFile + query） */
  readonly onLoad: (win: BrowserWindow, tabId: number, tab: ClipperPanelTab) => Promise<void>;
  /** 面板宽度上限（px），默认剪藏 560；下载面板传 DOWNLOAD_PANEL_WIDTH（560 × 2/3） */
  readonly width?: number;
  /** 水平定位策略：'center'（默认）中区居中；'right-edge' 网页右缘贴齐避让滚动条 */
  readonly align?: 'center' | 'right-edge';
  /** 取触发按钮的屏幕矩形；存在时面板落在按钮正下方（否则回退底部贴齐） */
  readonly getAnchor?: () => PanelAnchor | null;
  readonly createWindow?: (options: Electron.BrowserWindowConstructorOptions) => BrowserWindow;
}

/**
 * 计算面板位置。
 *
 * 有锚点（地址栏按钮）时：面板顶边 = 按钮底边 + 间隙，左缘与按钮左缘对齐，
 * 并夹到中区范围内（不越左栏、不越过网页右缘）。
 * 无锚点时回退旧几何：剪藏水平居中于中区；下载面板贴网页右缘，底部贴状态栏上方。
 */
export function computeClipperPanelBounds(params: {
  contentBounds: { x: number; y: number; width: number; height: number };
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  /** 面板宽度上限（px），默认剪藏 560 */
  width?: number;
  /** 'center'（默认）中区居中；'right-edge' 网页右缘贴齐、左移滚动条宽度 + 间隙 */
  align?: 'center' | 'right-edge';
  /** 触发按钮的屏幕矩形（可选）；存在时面板跟随按钮下方 */
  anchor?: PanelAnchor | null;
}): { x: number; y: number; width: number; height: number } {
  const { contentBounds, leftWidth, rightWidth, bottomHeight } = params;
  const panelWidth = params.width ?? PANEL_WIDTH;
  const align = params.align ?? 'center';
  const middleWidth = Math.max(0, contentBounds.width - leftWidth - rightWidth);
  const width = Math.min(panelWidth, Math.max(320, middleWidth - PANEL_GAP * 2));
  const height = Math.min(
    PANEL_HEIGHT,
    Math.max(360, contentBounds.height - bottomHeight - PANEL_GAP * 3),
  );
  // 右缘贴齐：x = 网页（中区）右缘 - 滚动条宽 - 面板宽 - 间隙，不遮挡页面滑块（同收藏夹面板规则）；
  // 中区过窄时钳到中区左缘，避免面板越过左栏。
  const middleLeft = contentBounds.x + leftWidth;
  const rightEdgeX =
    contentBounds.x + contentBounds.width - rightWidth - SCROLLBAR_WIDTH - width - PANEL_GAP;
  const anchor = params.anchor;
  if (anchor) {
    const top = Math.round(anchor.y + anchor.height + PANEL_GAP);
    const bottomLimit = contentBounds.y + contentBounds.height - PANEL_GAP;
    return {
      x: Math.round(Math.max(middleLeft, Math.min(anchor.x, Math.max(middleLeft, rightEdgeX)))),
      y: top,
      width,
      height: Math.max(240, Math.min(PANEL_HEIGHT, bottomLimit - top)),
    };
  }
  const x =
    align === 'right-edge'
      ? Math.round(Math.max(middleLeft, rightEdgeX))
      : Math.round(middleLeft + (middleWidth - width) / 2);
  const y = Math.round(contentBounds.y + contentBounds.height - bottomHeight - height - PANEL_GAP);
  return { x, y, width, height };
}

export class ClipperPanel {
  private win: BrowserWindow | null = null;
  /** 面板页面是否加载完成（selectTab 的推送前提：页面未就绪时推送会丢失） */
  private ready = false;
  private readonly options: ClipperPanelOptions;

  constructor(options: ClipperPanelOptions) {
    this.options = options;
  }

  get isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  /**
   * 打开面板；已打开时先关闭再按新 tabId 重载，避免旧页面残留。
   *
   * @param options.tab 初始选项卡（默认 'resources'），随页面 query 下发，不依赖推送时序
   * @param options.focus 是否抢焦点（默认 true）；自动弹出场景传 false 走 showInactive
   */
  open(tabId: number, options: ClipperPanelOpenOptions = {}): void {
    if (this.isOpen) this.close();
    const tab = options.tab ?? 'resources';
    this.ready = false;
    const parent = this.options.getParentWindow();
    if (!parent) {
      log.warn('clipper panel: parent window not available');
      return;
    }

    const create = this.options.createWindow ?? ((options) => new BrowserWindow(options));
    const win = create({
      ...computeClipperPanelBounds({
        contentBounds: parent.getContentBounds(),
        ...this.options.getLayout(),
        width: this.options.width,
        align: this.options.align,
        anchor: this.options.getAnchor?.() ?? null,
      }),
      show: false,
      frame: false,
      resizable: false,
      /** 允许用户按住标题栏拖动窗口（无边框窗口必须显式允许移动） */
      movable: true,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      hasShadow: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        preload: this.options.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    this.win = win;

    // 点击面板外（主窗口/网页）→ 失焦关闭；与收藏夹面板一致。
    if (this.options.closeOnBlur !== false) win.on('blur', () => this.close());
    const onParentMove = (): void => this.reposition(win, parent);
    parent.on('move', onParentMove);
    parent.on('resize', onParentMove);
    const onParentClosed = (): void => this.close();
    parent.on('closed', onParentClosed);
    win.on('closed', () => {
      parent.removeListener?.('move', onParentMove);
      parent.removeListener?.('resize', onParentMove);
      parent.removeListener?.('closed', onParentClosed);
      this.win = null;
    });

    // 安全：面板页面只允许本应用内部页面，不允许导航/弹窗。
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());

    void this.options
      .onLoad(win, tabId, tab)
      .then(() => {
        if (win.isDestroyed()) return;
        // 加载期间面板可能已被关闭/重建：只认当前窗口，避免旧 promise 给新窗口打标记
        if (this.win === win) this.ready = true;
        if (options.focus === false) win.showInactive();
        else win.show();
      })
      .catch((err: unknown) => {
        log.error('clipper panel load failed', { error: String(err) });
        if (!win.isDestroyed()) win.destroy();
        this.win = null;
        this.ready = false;
      });
    log.info('clipper panel opened', { tabId, tab, focus: options.focus !== false });
  }

  /**
   * 已打开时原地切换选项卡（推送事件，不重建窗口）。
   *
   * @returns true = 已推送；false = 面板未打开或页面尚未加载完成
   *          （调用方此时应改用 open(tabId, { tab }) 按 query 重载，保证结果确定）
   */
  selectTab(tab: ClipperPanelTab): boolean {
    const win = this.win;
    if (!win || win.isDestroyed() || !this.ready) return false;
    win.webContents.send(CLIPPER_PANEL_SELECT_TAB_CHANNEL, { tab });
    return true;
  }

  /** 关闭并销毁面板窗口（幂等） */
  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.ready = false;
    log.info('clipper panel closed');
  }

  private reposition(win: BrowserWindow, parent: PanelHostWindow): void {
    if (win.isDestroyed()) return;
    const bounds = computeClipperPanelBounds({
      contentBounds: parent.getContentBounds(),
      ...this.options.getLayout(),
      width: this.options.width,
      align: this.options.align,
      anchor: this.options.getAnchor?.() ?? null,
    });
    win.setBounds(bounds);
  }
}
