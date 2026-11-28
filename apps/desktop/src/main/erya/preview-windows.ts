/** 单一回复气泡；原生窗口可拖出主窗口，隐藏保留会话。 */
import { BrowserWindow, screen, type WebContents } from 'electron';
export type BubbleRole = 'assistant';

/** 网页区几何：气泡默认位置与生长边界由 bootstrap 按窗口布局计算后提供。 */
export interface BubblePageArea {
  /** 网页区右缘（不含右栏；右缘再让出滚动条与间隙） */
  right: number;
  /** 网页区顶缘（标签栏/书签栏之下） */
  top: number;
  /** 网页区可用高度（扣除状态栏悬浮区后） */
  height: number;
}

/** 气泡右缘距网页右缘的总内缩：滚动条 17px + 间隙 8px */
const BUBBLE_RIGHT_INSET = 25;
/** 气泡顶边与网页区顶边的间隙 */
const BUBBLE_TOP_GAP = 8;
/** 气泡初始宽度（随后按内容自适应） */
const BUBBLE_WIDTH = 280;

export class EryaPreviewWindows {
  private readonly windows = new Map<number, BrowserWindow>();
  private readonly owners = new Map<WebContents, { parentId: number; role: BubbleRole }>();
  constructor(
    private readonly options: {
      parent: (id: number) => BrowserWindow | undefined;
      preload: string;
      url: (id: number, role: BubbleRole) => string;
      /** 网页区几何（缺省时退回旧的窗口右上角定位） */
      pageArea?: (parentId: number) => BubblePageArea | undefined;
    },
  ) {}
  owner(sender: WebContents) {
    return this.owners.get(sender);
  }
  limits(sender: WebContents) {
    const owner = this.owner(sender),
      win = owner && this.windows.get(owner.parentId);
    if (!win || win.isDestroyed()) return undefined;
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const page = owner && this.options.pageArea?.(owner.parentId);
    return {
      width: Math.max(80, Math.min(560, area.width - 24)),
      // 高度不超出网页区（不进状态栏/地址栏悬浮区），顶不遮标签栏
      height: Math.max(40, Math.min(900, area.height - 24, page ? page.height - 8 : 900)),
    };
  }
  resize(sender: WebContents, width: number, height: number) {
    const owner = this.owner(sender),
      limits = this.limits(sender);
    if (!owner || !limits) throw Error('PERMISSION_DENIED');
    const win = this.windows.get(owner.parentId)!;
    const old = win.getBounds();
    const nextWidth = Math.min(Math.ceil(width), limits.width),
      nextHeight = Math.min(Math.ceil(height), limits.height);
    if (old.width !== nextWidth || old.height !== nextHeight) {
      // 右缘锚定：变宽时向左生长，右缘不越过网页滚动条；用户手动拖动后的位置仍被尊重
      const page = this.options.pageArea?.(owner.parentId);
      const rightLimit = page ? page.right - BUBBLE_RIGHT_INSET : undefined;
      const x =
        rightLimit === undefined ? old.x : Math.min(old.x, Math.round(rightLimit - nextWidth));
      win.setBounds({ x, y: old.y, width: nextWidth, height: nextHeight });
    }
  }
  async show(parentId: number) {
    const parent = this.options.parent(parentId);
    if (!parent || parent.isDestroyed()) throw Error('PERMISSION_DENIED');
    let win = this.windows.get(parentId);
    if (!win || win.isDestroyed()) {
      const b = parent.getContentBounds();
      const page = this.options.pageArea?.(parentId);
      // 默认位置（2026-11-29 用户指令）：网页区右上角——顶不遮标签栏、右不遮滚动条、
      // 双栏时贴右栏左侧（x 轴随布局右移），为左侧完整会话弹窗让出空间
      const x =
        page === undefined
          ? Math.round(b.x + b.width - 292)
          : Math.round(page.right - BUBBLE_RIGHT_INSET - BUBBLE_WIDTH);
      const y = page === undefined ? Math.round(b.y + 74) : Math.round(page.top + BUBBLE_TOP_GAP);
      win = new BrowserWindow({
        parent,
        show: false,
        frame: false,
        resizable: false,
        movable: true,
        transparent: true,
        skipTaskbar: true,
        autoHideMenuBar: true,
        backgroundColor: '#00000000',
        x,
        y,
        width: BUBBLE_WIDTH,
        height: 64,
        minWidth: 80,
        minHeight: 40,
        webPreferences: {
          preload: this.options.preload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      this.windows.set(parentId, win);
      this.owners.set(win.webContents, { parentId, role: 'assistant' });
      const sender = win.webContents;
      const close = () => {
        const current = this.windows.get(parentId);
        if (current && !current.isDestroyed()) current.destroy();
      };
      parent.once('closed', close);
      win.on('closed', () => {
        this.owners.delete(sender);
        this.windows.delete(parentId);
        parent.removeListener('closed', close);
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      try {
        await win.loadURL(this.options.url(parentId, 'assistant'));
      } catch {
        win.destroy();
        throw Error('TOOL_FAILED');
      }
    }
    win.showInactive();
  }
  hide(id: number) {
    this.windows.get(id)?.hide();
  }
  dispose() {
    for (const win of this.windows.values()) if (!win.isDestroyed()) win.destroy();
    this.windows.clear();
    this.owners.clear();
  }
}
