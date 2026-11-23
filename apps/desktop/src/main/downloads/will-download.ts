/**
 * 下载域 · will-download 完整下载挂钩
 *
 * 职责：把 Chromium 真实下载接到 Urchin 下载体系——
 * 1. downloadsPath 为空时保存到 <数据存储位置>/downloads；自定义时保存到指定目录。
 * 2. 下载进度/状态同步到 DownloadManager（收藏夹面板「下载」页展示用）。
 *
 * 默认 session 覆盖默认工作区；自定义工作区（TP7 持久化分区）逐 session 安装。
 */
import { join } from 'node:path';
import { session } from 'electron';
import type { Session } from 'electron';
import type { DownloadManager } from './download-manager';
import { createLogger } from '@urchin/logger';

const log = createLogger('will-download');

/** 默认下载子目录名（相对用户数据目录；DD1 决策：下载属用户个人数据） */
const DOWNLOADS_DIR = 'downloads';

/** will-download 依赖注入（便于测试） */
export interface WillDownloadDeps {
  /** 读取设置（downloadsPath 等） */
  getSetting: (key: string) => unknown;
  /** 用户数据目录绝对路径（默认下载目录的父目录） */
  getDataDir: () => string;
  /** 下载管理器（同步进度/状态） */
  downloadManager: DownloadManager;
}

/**
 * 安装下载挂钩到指定 Session（幂等：重复调用先移除旧监听）。
 * 需在 app ready 后、首次下载前调用。
 */
export function installWillDownloadForSession(ses: Session, deps: WillDownloadDeps): void {
  // 幂等：移除上一次安装的监听，避免热重载/重复初始化叠加
  ses.removeAllListeners('will-download');
  ses.on('will-download', (event, item) => {
    handleDownload(event, item, deps);
  });
  log.info('will-download handler installed for session');
}

/**
 * 安装下载挂钩到默认 session（向后兼容入口）。
 */
export function installWillDownload(deps: WillDownloadDeps): void {
  installWillDownloadForSession(session.defaultSession, deps);
}

/** 单个下载的完整流程。 */
function handleDownload(
  _event: Electron.Event,
  item: Electron.DownloadItem,
  deps: WillDownloadDeps,
): void {
  const filename = item.getFilename() || 'download';
  const configured = deps.getSetting('downloadsPath');
  const targetDir =
    typeof configured === 'string' && configured.trim()
      ? configured.trim()
      : join(deps.getDataDir(), DOWNLOADS_DIR);
  item.setSavePath(join(targetDir, filename));

  // 同步到 DownloadManager（收藏夹面板「下载」页展示）
  const download = deps.downloadManager.create({
    filename,
    url: item.getURL(),
    savePath: item.getSavePath(),
    totalBytes: item.getTotalBytes(),
    mimeType: item.getMimeType(),
  });

  deps.downloadManager.bindControl(download.id, item);

  item.on('updated', (_e, state) => {
    deps.downloadManager.update(download.id, {
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      state: item.isPaused() ? 'paused' : state === 'interrupted' ? 'interrupted' : 'progressing',
    });
  });
  item.on('done', (_e, state) => {
    deps.downloadManager.unbindControl(download.id);
    if (state === 'completed') {
      deps.downloadManager.update(download.id, {
        state: 'completed',
        receivedBytes: item.getReceivedBytes(),
      });
    } else {
      deps.downloadManager.update(download.id, {
        state: state === 'cancelled' ? 'cancelled' : 'interrupted',
      });
    }
  });
}
