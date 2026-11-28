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

export interface ClipperPanelOptions {
  /** 下载等持续任务面板可以保持打开，由用户显式关闭。 */
  readonly closeOnBlur?: boolean;
  readonly getParentWindow: () => PanelHostWindow | null;
  readonly preloadPath: string;
  readonly getLayout: () => { leftWidth: number; rightWidth: number; bottomHeight: number };
  /** 加载面板页面（dev: dev server + ?view=clipper；prod: loadFile + query） */
  readonly onLoad: (win: BrowserWindow, tabId: number) => Promise<void>;
  /** 面板宽度上限（px），默认剪藏 560；下载面板传 DOWNLOAD_PANEL_WIDTH（560 × 2/3） */
  readonly width?: number;
  /** 水平定位策略：'center'（默认）中区居中；'right-edge' 网页右缘贴齐避让滚动条 */
  readonly align?: 'center' | 'right-edge';
  readonly createWindow?: (options: Electron.BrowserWindowConstructorOptions) => BrowserWindow;
}

/** 计算面板位置：剪藏水平居中于中区；下载面板贴网页右缘（避让页面滚动条），底部均贴状态栏上方 */
export function computeClipperPanelBounds(params: {
  contentBounds: { x: number; y: number; width: number; height: number };
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  /** 面板宽度上限（px），默认剪藏 560 */
  width?: number;
  /** 'center'（默认）中区居中；'right-edge' 网页右缘贴齐、左移滚动条宽度 + 间隙 */
  align?: 'center' | 'right-edge';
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
  const x =
    align === 'right-edge'
      ? Math.round(Math.max(middleLeft, rightEdgeX))
      : Math.round(middleLeft + (middleWidth - width) / 2);
  const y = Math.round(contentBounds.y + contentBounds.height - bottomHeight - height - PANEL_GAP);
  return { x, y, width, height };
}

export class ClipperPanel {
  private win: BrowserWindow | null = null;
  private readonly options: ClipperPanelOptions;

  constructor(options: ClipperPanelOptions) {
    this.options = options;
  }

  get isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  /** 打开面板；已打开时先关闭再按新 tabId 重载，避免旧页面残留 */
  open(tabId: number): void {
    if (this.isOpen) this.close();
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
      .onLoad(win, tabId)
      .then(() => {
        if (!win.isDestroyed()) win.show();
      })
      .catch((err: unknown) => {
        log.error('clipper panel load failed', { error: String(err) });
        if (!win.isDestroyed()) win.destroy();
        this.win = null;
      });
    log.info('clipper panel opened', { tabId });
  }

  /** 关闭并销毁面板窗口（幂等） */
  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    log.info('clipper panel closed');
  }

  private reposition(win: BrowserWindow, parent: PanelHostWindow): void {
    if (win.isDestroyed()) return;
    const bounds = computeClipperPanelBounds({
      contentBounds: parent.getContentBounds(),
      ...this.options.getLayout(),
      width: this.options.width,
      align: this.options.align,
    });
    win.setBounds(bounds);
  }
}
