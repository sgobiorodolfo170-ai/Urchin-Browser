/**
 * 手机互传 · IPC handlers（2026-12-10 用户指令；2026-12-11 起为标签页）。
 *
 * 左侧栏手机按钮 → 打开 urchin://phone-link 标签页 → 页面挂载时 start 起本地
 * 局域网服务并拿到二维码。服务生命周期跟随**标签页**而不是页面可见性：
 * 切到别的标签不停止（手机保持连接），标签被关闭时由主进程调用返回的 stop()。
 * 会话变化（手机连接 / 收发文件列表）经 `phone-link:changed` 单向事件推送给
 * 渲染层（同 tab:maintenance 模式）。
 *
 * 设计理由：
 * - 服务与标签同生命周期，不在后台常驻监听端口；
 * - 二维码在主进程生成（qrcode 只进主进程 bundle），渲染层只显示 data URL；
 * - 文件路径不出主进程：渲染层只按 id 触发打开 / 定位 / 移除。
 */
import { dialog, shell, type BrowserWindow, type IpcMain } from 'electron';
import QRCode from 'qrcode';
import { registerHandler, type PhoneLinkSession } from '@urchin/ipc-contract';
import { PhoneLinkServer } from './phone-link-server';

export interface PhoneLinkHandlerDeps {
  /** 手机上传文件的落盘目录（<数据目录>/phone-transfer）。 */
  readonly receivedDir: string;
  /** 当前主窗口（文件选择对话框的属主；可能已关闭）。 */
  readonly getWindow: () => BrowserWindow | null;
  /** 把会话快照推给主窗口渲染层。 */
  readonly notify: (session: PhoneLinkSession) => void;
}

/** 注册结果：标签页关闭时由主进程调用 stop 收掉监听。 */
export interface PhoneLinkHandle {
  readonly stop: () => Promise<void>;
}

const EMPTY_SESSION: PhoneLinkSession = {
  running: false,
  connected: false,
  received: [],
  offered: [],
};

export function registerPhoneLinkHandlers(
  ipcMain: IpcMain,
  deps: PhoneLinkHandlerDeps,
): PhoneLinkHandle {
  let server: PhoneLinkServer | null = null;
  let qrDataUrl: string | undefined;
  /** 并发的 start（双击按钮等）复用同一个启动过程，避免起两个监听端口。 */
  let starting: Promise<PhoneLinkSession> | null = null;

  const session = (withQr = false): PhoneLinkSession => {
    const base = server?.session() ?? EMPTY_SESSION;
    return withQr && qrDataUrl ? { ...base, qrDataUrl } : base;
  };
  const notify = (): void => deps.notify(session());

  const stopNow = async (): Promise<void> => {
    const current = server;
    server = null;
    qrDataUrl = undefined;
    if (current) await current.stop();
    notify();
  };

  registerHandler(ipcMain, 'phone-link.start', () => {
    if (starting) return starting;
    if (server) return session(true);
    starting = (async () => {
      const created = new PhoneLinkServer({
        receivedDir: deps.receivedDir,
        onChanged: () => notify(),
      });
      try {
        await created.start();
        qrDataUrl = await QRCode.toDataURL(created.url, {
          margin: 1,
          width: 240,
          errorCorrectionLevel: 'M',
        });
        server = created;
        notify();
        return session(true);
      } catch (error) {
        await created.stop().catch(() => undefined);
        throw error;
      } finally {
        starting = null;
      }
    })();
    return starting;
  });

  registerHandler(ipcMain, 'phone-link.stop', async () => {
    await stopNow();
    return { ok: true as const };
  });

  registerHandler(ipcMain, 'phone-link.status', () => session(false));

  registerHandler(ipcMain, 'phone-link.pickFiles', async (req) => {
    if (!server) return { offered: [] };
    if (req.paths && req.paths.length > 0) {
      return { offered: server.offerFiles(req.paths) };
    }
    const owner = deps.getWindow();
    const result = owner
      ? await dialog.showOpenDialog(owner, {
          title: '选择要发送到手机的文件',
          properties: ['openFile', 'multiSelections'],
        })
      : await dialog.showOpenDialog({
          title: '选择要发送到手机的文件',
          properties: ['openFile', 'multiSelections'],
        });
    if (result.canceled) return { offered: server.session().offered };
    return { offered: server.offerFiles(result.filePaths) };
  });

  registerHandler(ipcMain, 'phone-link.fileAction', (req) => {
    if (!server) return session();
    const path = server.resolvePath(req.direction, req.id);
    if (path) {
      if (req.action === 'open') {
        void shell.openPath(path).catch(() => undefined);
      } else if (req.action === 'reveal') {
        shell.showItemInFolder(path);
      } else if (req.direction === 'received') {
        server.removeReceived(req.id);
      } else {
        server.removeOffered(req.id);
      }
    }
    return session();
  });

  return { stop: stopNow };
}
