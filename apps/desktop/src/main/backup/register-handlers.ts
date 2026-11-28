/**
 * Backup 域 · IPC Handler 注册（设置-数据 · 数据备份与恢复，H-存储层 ST7）
 *
 * 职责：注册 backup.create / backup.restoreFromFile / backup.restart。
 *
 * 设计理由（AGENTS.md §七.2 + §六 可测试性）：
 * - IPC handler 只做协议适配，业务逻辑委托给 create-backup / stage-restore；
 * - 超时放宽（IP7 per-channel 覆盖）：备份打包与解包携带文档树，
 *   可能远超默认 30s——create 5min / restoreFromFile 2min；
 * - 对话框经依赖注入（同 files/import 域先例），单测可 mock；
 * - restoreFromFile 只做「校验 + 暂存 + 写标记」，不触碰在线数据；
 *   真正落位发生在下次启动（apply-restore），语义为「重启生效」。
 */
import { extname } from 'node:path';
import { app, dialog, BrowserWindow } from 'electron';
import { registerHandler, IpcError, IpcErrorCode } from '@urchin/ipc-contract';
import type { IpcMain } from 'electron';
import { createLogger } from '@urchin/logger';
import { createBackupArchive } from './create-backup';
import { stageRestoreFromArchive } from './stage-restore';
import { defaultSnapshotDatabaseFactory } from './prod-sqlite';
import { createProdPiRestorePlan } from './prod-pi-restore';
import { defaultBackupFileName } from './scope';

const log = createLogger('backup-ipc');

/** showSaveDialog / showOpenDialog 返回的简化形状（便于 mock）。 */
export interface SaveDialogResult {
  readonly canceled: boolean;
  readonly filePath?: string;
}
export interface OpenDialogResult {
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

export interface BackupHandlerDeps {
  readonly ipcMain: IpcMain;
  /** 用户数据目录（DD1，urchin.db 与文档树所在） */
  readonly dataDir: string;
  /** userData 根（暂存目录/恢复标记/临时快照落点） */
  readonly userDataPath: string;
  /** pi 库实际生效路径（StorageLayer.piDatabasePath） */
  readonly piDatabasePath: string | null;
  /** 弹出另存对话框（默认 electron dialog；单测注入 mock） */
  readonly showSaveDialog?: (options: Electron.SaveDialogOptions) => Promise<SaveDialogResult>;
  /** 弹出打开对话框（默认 electron dialog；单测注入 mock） */
  readonly showOpenDialog?: (options: Electron.OpenDialogOptions) => Promise<OpenDialogResult>;
}

function defaultSaveDialog(options: Electron.SaveDialogOptions): Promise<SaveDialogResult> {
  const focused = BrowserWindow.getFocusedWindow();
  return focused ? dialog.showSaveDialog(focused, options) : dialog.showSaveDialog(options);
}

function defaultOpenDialog(options: Electron.OpenDialogOptions): Promise<OpenDialogResult> {
  const focused = BrowserWindow.getFocusedWindow();
  return focused ? dialog.showOpenDialog(focused, options) : dialog.showOpenDialog(options);
}

export function registerBackupHandlers(deps: BackupHandlerDeps): void {
  const { ipcMain } = deps;

  // backup.create：另存对话框 → 在线快照两库 + 净化 + 文档树打包 → 落盘 zip
  registerHandler(
    ipcMain,
    'backup.create',
    async () => {
      const options: Electron.SaveDialogOptions = {
        title: '备份浏览器数据',
        defaultPath: defaultBackupFileName(new Date()),
        filters: [
          { name: '顽童浏览器备份文件', extensions: ['zip'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        buttonLabel: '保存备份',
      };
      const result = deps.showSaveDialog
        ? await deps.showSaveDialog(options)
        : await defaultSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { canceled: true, path: null };
      }
      let target = result.filePath;
      if (!extname(target)) target = `${target}.zip`;
      try {
        await createBackupArchive({
          dataDir: deps.dataDir,
          userDataPath: deps.userDataPath,
          piDatabasePath: deps.piDatabasePath,
          targetPath: target,
          appVersion: app.getVersion(),
          snapshotDatabaseFactory: await defaultSnapshotDatabaseFactory(),
        });
        return { canceled: false, path: target };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.error('backup.create failed', { error: message });
        throw new IpcError(IpcErrorCode.INTERNAL, `备份失败：${message}`, {
          channel: 'backup.create',
        });
      }
    },
    // 备份携带文档树，可能远超默认 30s（IP7 per-channel 覆盖）
    { timeoutMs: 300_000 },
  );

  // backup.restoreFromFile：打开对话框 → 校验 + 安全解包到暂存区 → 写恢复标记
  registerHandler(
    ipcMain,
    'backup.restoreFromFile',
    async () => {
      const options: Electron.OpenDialogOptions = {
        title: '选择备份文件',
        filters: [
          { name: '顽童浏览器备份文件', extensions: ['zip'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      };
      const result = deps.showOpenDialog
        ? await deps.showOpenDialog(options)
        : await defaultOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, info: null };
      }
      const archivePath = result.filePaths[0]!;
      try {
        const { manifest } = await stageRestoreFromArchive({
          archivePath,
          userDataPath: deps.userDataPath,
        });
        // AI 恢复可行性预检（此刻的 pi 槽位状态；下次启动应用时会再复核一次）
        let aiRestoreScheduled = manifest.includesAiConversations;
        let aiRestoreNote: string | undefined;
        if (manifest.includesAiConversations) {
          const plan = await createProdPiRestorePlan()({
            userDataPath: deps.userDataPath,
            dataDir: deps.dataDir,
          });
          aiRestoreScheduled = plan.action === 'copy';
          if (plan.action === 'skip' && plan.reason) aiRestoreNote = plan.reason;
        }
        return {
          canceled: false,
          info: {
            appVersion: manifest.appVersion,
            createdAt: manifest.createdAt,
            includesAiConversations: manifest.includesAiConversations,
            aiRestoreScheduled,
            aiRestoreNote,
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn('backup.restoreFromFile failed', { error: message });
        throw new IpcError(IpcErrorCode.INTERNAL, `恢复备份失败：${message}`, {
          channel: 'backup.restoreFromFile',
        });
      }
    },
    { timeoutMs: 120_000 },
  );

  // backup.restart：恢复已安排后立即重启。relaunch 挂起重启意图 + 正常 quit
  // （退出清理照常执行），恢复落位在新进程启动时（apply-restore）。
  registerHandler(ipcMain, 'backup.restart', () => {
    setImmediate(() => {
      app.relaunch();
      app.quit();
    });
    return { ok: true };
  });
}
