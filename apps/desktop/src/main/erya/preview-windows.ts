/** 单一回复气泡；原生窗口可拖出主窗口，隐藏保留会话。 */
import { BrowserWindow, screen, type WebContents } from 'electron';
export type BubbleRole = 'assistant';
export class EryaPreviewWindows {
  private readonly windows = new Map<number, BrowserWindow>();
  private readonly owners = new Map<WebContents, { parentId: number; role: BubbleRole }>();
  constructor(
    private readonly options: {
      parent: (id: number) => BrowserWindow | undefined;
      preload: string;
      url: (id: number, role: BubbleRole) => string;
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
    return {
      width: Math.max(80, Math.min(560, area.width - 24)),
      height: Math.max(40, Math.min(900, area.height - 24)),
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
    if (old.width !== nextWidth || old.height !== nextHeight)
      win.setBounds({ ...old, width: nextWidth, height: nextHeight });
  }
  async show(parentId: number) {
    const parent = this.options.parent(parentId);
    if (!parent || parent.isDestroyed()) throw Error('PERMISSION_DENIED');
    let win = this.windows.get(parentId);
    if (!win || win.isDestroyed()) {
      const b = parent.getContentBounds();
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
        x: Math.round(b.x + b.width - 292),
        y: Math.round(b.y + 74),
        width: 280,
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
