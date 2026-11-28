/** 单一回复气泡；原生窗口可拖出主窗口，隐藏保留会话。 */
import { BrowserWindow, screen, type WebContents } from 'electron';
export type BubbleRole = 'assistant';

/** 气泡可用区域盒（四边均为最终值），由 bootstrap 按「会话弹窗右缘 → 页面滚动条左缘」实时计算。 */
export interface BubblePageArea {
  /** 左边界：会话弹窗（地址栏卡片）右缘 + 间隙，气泡左缘不得越过 */
  left: number;
  /** 右边界：页面滚动条左缘（内容右缘 - 外框 - 右栏宽 - 滚动条宽） */
  right: number;
  /** 顶边界：标签栏/书签栏之下 + 间隙 */
  top: number;
  /** 下方不做约束：高度只兜底到窗口内容区底缘 */
  height: number;
}

/** 气泡初始宽度（随后按内容自适应，受 pageArea 带宽收窄） */
const BUBBLE_WIDTH = 280;

export class EryaPreviewWindows {
  private readonly windows = new Map<number, BrowserWindow>();
  private readonly owners = new Map<WebContents, { parentId: number; role: BubbleRole }>();
  constructor(
    private readonly options: {
      parent: (id: number) => BrowserWindow | undefined;
      preload: string;
      url: (id: number, role: BubbleRole) => string;
      /** 气泡可用区域盒（缺省时退回旧的窗口右上角定位） */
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
      // 宽度不超出预留带（左不过会话弹窗滑动带、右不过页面滚动条）
      width: Math.max(80, Math.min(560, area.width - 24, page ? page.right - page.left : 560)),
      // 高度不超出网页区（不进状态栏/地址栏悬浮区），顶不遮标签栏
      height: Math.max(40, Math.min(900, area.height - 24, page ? page.height : 900)),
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
      // 变宽时右缘不越过页面滚动条；用户手动拖动后的位置仍被尊重
      const page = this.options.pageArea?.(owner.parentId);
      const x = page ? Math.min(old.x, Math.round(page.right - nextWidth)) : old.x;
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
      // 默认位置（2026-11-29 用户指令，以截图红框为准）：会话弹窗右缘与页面滚动条
      // 左缘之间的带内、顶部与书签栏下沿对齐；左缘贴弹窗右缘（不遮完整会话弹窗），
      // 双栏时该带自然落在右栏上层（右栏右上）
      const x = page === undefined ? Math.round(b.x + b.width - 292) : Math.round(page.left);
      const y = page === undefined ? Math.round(b.y + 74) : Math.round(page.top);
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
        width:
          page === undefined
            ? BUBBLE_WIDTH
            : Math.min(BUBBLE_WIDTH, Math.round(page.right - page.left)),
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
