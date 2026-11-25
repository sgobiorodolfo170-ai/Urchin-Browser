/** 两个固定角色子窗口。隐藏保留任务；窗口本身不成为数据/权限来源。 */
import { BrowserWindow, type WebContents } from 'electron';
export type BubbleRole = 'user' | 'assistant';
export class EryaPreviewWindows {
  private readonly windows = new Map<number, Map<BubbleRole, BrowserWindow>>();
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
  async show(parentId: number) {
    const parent = this.options.parent(parentId);
    if (!parent || parent.isDestroyed()) throw Error('PERMISSION_DENIED');
    let pair = this.windows.get(parentId);
    if (!pair) {
      pair = new Map();
      this.windows.set(parentId, pair);
      parent.on('move', () => this.clamp(parentId));
      parent.on('resize', () => this.clamp(parentId));
      parent.on('closed', () => {
        for (const w of pair!.values()) if (!w.isDestroyed()) w.destroy();
        this.windows.delete(parentId);
      });
    }
    for (const role of ['user', 'assistant'] as const) {
      let win = pair.get(role);
      if (!win || win.isDestroyed()) {
        const b = parent.getContentBounds(),
          narrow = b.width < 800,
          width = Math.min(role === 'user' ? 360 : 440, b.width - 24),
          height = Math.min(
            role === 'user' ? 220 : 420,
            narrow ? (b.height - 310) / 2 : b.height - 310,
          );
        win = new BrowserWindow({
          parent,
          show: false,
          frame: false,
          resizable: true,
          skipTaskbar: true,
          autoHideMenuBar: true,
          backgroundColor: '#f9fafb',
          x: Math.round(role === 'user' || narrow ? b.x + 12 : b.x + b.width - width - 12),
          y: Math.round(
            b.y +
              54 +
              (role === 'assistant' && narrow ? height + 12 : role === 'assistant' ? 20 : 0),
          ),
          width: Math.max(200, Math.round(width)),
          height: Math.max(120, Math.round(height)),
          minWidth: 200,
          minHeight: 120,
          webPreferences: {
            preload: this.options.preload,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        });
        pair.set(role, win);
        this.owners.set(win.webContents, { parentId, role });
        const sender = win.webContents;
        win.on('closed', () => {
          this.owners.delete(sender);
          pair.delete(role);
        });
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', (e) => e.preventDefault());
        win.on('moved', () => this.clamp(parentId));
        win.on('resized', () => this.clamp(parentId));
        try {
          await win.loadURL(this.options.url(parentId, role));
        } catch {
          win.destroy();
          throw Error('TOOL_FAILED');
        }
      }
      win.showInactive();
    }
  }
  private clamp(id: number) {
    const parent = this.options.parent(id);
    if (!parent || parent.isDestroyed()) return;
    const b = parent.getContentBounds();
    for (const w of this.windows.get(id)?.values() ?? []) {
      if (w.isDestroyed()) continue;
      const old = w.getBounds(),
        width = Math.max(200, Math.min(old.width, b.width - 24)),
        height = Math.max(120, Math.min(old.height, b.height - 240));
      const next = {
        x: Math.round(Math.max(b.x + 12, Math.min(old.x, b.x + b.width - width - 12))),
        y: Math.round(Math.max(b.y + 44, Math.min(old.y, b.y + b.height - height - 200))),
        width: Math.round(width),
        height: Math.round(height),
      };
      if (JSON.stringify(old) !== JSON.stringify(next)) w.setBounds(next);
    }
  }
  hide(id: number, role: BubbleRole) {
    this.windows.get(id)?.get(role)?.hide();
  }
  dispose() {
    for (const pair of this.windows.values())
      for (const w of pair.values()) if (!w.isDestroyed()) w.destroy();
    this.windows.clear();
    this.owners.clear();
  }
}
