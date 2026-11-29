/**
 * 下载域 · will-download 完整下载挂钩
 *
 * 职责：把 Chromium 真实下载接到 Urchin 下载体系——
 * 1. downloadsPath 为空时保存到 <数据存储位置>/downloads；自定义时保存到指定目录。
 * 2. 下载进度/状态同步到 DownloadManager（独立下载面板展示用）。
 *
 * 默认 session 覆盖默认工作区；自定义工作区（TP7 持久化分区）逐 session 安装。
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { session } from 'electron';
import type { Session } from 'electron';
import type { DownloadManager } from './download-manager';
import { createLogger } from '@urchin/logger';

import { classifyResource } from './resource-discovery';
import { takeResourceTransfer } from './resource-transfer';
import { safeDownloadFilename, reserveDownloadPath, releaseDownloadPath } from './download-paths';
export { safeDownloadFilename } from './download-paths';
const restoring = new WeakMap<Session, { id: string; path: string }[]>();

export function restoreNativeDownload(
  id: string,
  manager: DownloadManager,
  resolveSession: (partition: string) => Session,
): void {
  const item = manager.get(id);
  const record = manager.getRecovery(id);
  if (!item || !record || !item.resumable) throw new Error('下载没有有效断点');
  if (!existsSync(item.savePath) || statSync(item.savePath).size < record.offset)
    throw new Error('下载临时文件缺失或已被修改');
  const ses = resolveSession(record.partition);
  const entries = restoring.get(ses) ?? [];
  entries.push({ id, path: item.savePath });
  restoring.set(ses, entries);
  try {
    ses.createInterruptedDownload({
      path: item.savePath,
      urlChain: record.urlChain,
      mimeType: item.mimeType,
      offset: record.offset,
      length: record.length,
      eTag: record.eTag,
      lastModified: record.lastModified,
      startTime: item.startTime / 1000,
    });
  } catch (error) {
    entries.splice(
      entries.findIndex((entry) => entry.id === id),
      1,
    );
    throw error;
  }
}

const log = createLogger('will-download');

/** 默认下载子目录名（相对用户数据目录；DD1 决策：下载属用户个人数据） */
const DOWNLOADS_DIR = 'downloads';

/** will-download 依赖注入（便于测试） */
export interface WillDownloadDeps {
  partition?: string;
  /** 读取设置（downloadsPath 等） */
  getSetting: (key: string) => unknown;
  /** 用户数据目录绝对路径（默认下载目录的父目录） */
  getDataDir: () => string;
  /** 下载管理器（同步进度/状态） */
  downloadManager: DownloadManager;
  /** 无痕下载只驻留内存，不写历史与断点。 */
  ephemeral?: boolean;
}

/**
 * 安装下载挂钩到指定 Session（幂等：重复调用先移除旧监听）。
 * 需在 app ready 后、首次下载前调用。
 */
export function installWillDownloadForSession(ses: Session, deps: WillDownloadDeps): void {
  // 幂等：移除上一次安装的监听，避免热重载/重复初始化叠加
  ses.removeAllListeners('will-download');
  ses.on('will-download', (event, item, contents) => {
    const entries = restoring.get(ses);
    const index = entries?.findIndex((entry) => entry.path === item.getSavePath()) ?? -1;
    const recoveryId = index >= 0 ? entries?.splice(index, 1)[0]?.id : undefined;
    handleDownload(event, item, deps, contents?.id, ses, recoveryId);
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
  contentsId?: number,
  ses?: Session,
  recoveryId?: string,
): void {
  const transfer = takeResourceTransfer(contentsId, item.getURLChain?.()[0] ?? item.getURL());
  if (transfer && deps.downloadManager.get(transfer.id)?.state === 'cancelled') {
    item.cancel();
    transfer.finish();
    return;
  }
  const previous = recoveryId ? deps.downloadManager.get(recoveryId) : undefined;
  const filename =
    previous?.filename ??
    safeDownloadFilename(transfer?.filename ?? (item.getFilename() || 'download'));
  const configured = deps.getSetting('downloadsPath');
  const targetDir =
    !transfer && typeof configured === 'string' && configured.trim()
      ? configured.trim()
      : join(deps.getDataDir(), DOWNLOADS_DIR);
  const category = transfer?.category ?? classifyResource(filename, item.getMimeType());
  const directory =
    transfer || item.getURL().startsWith('blob:') ? join(targetDir, category) : targetDir;
  let savePath = previous?.savePath ?? '';
  try {
    if (!previous) savePath = reserveDownloadPath(directory, filename);
    item.setSavePath(savePath);
  } catch (error) {
    releaseDownloadPath(savePath);
    item.cancel();
    if (transfer) {
      deps.downloadManager.update(transfer.id, { state: 'interrupted' });
      transfer.finish();
    }
    log.error('download directory unavailable', { error: String(error) });
    return;
  }

  // 同步到 DownloadManager（独立下载面板展示）
  const details = {
    filename,
    url: item.getURL(),
    savePath: item.getSavePath(),
    totalBytes: item.getTotalBytes(),
    mimeType: item.getMimeType(),
  };
  const download = previous
    ? deps.downloadManager.update(previous.id, { state: 'progressing', error: undefined })
    : transfer
      ? deps.downloadManager.update(transfer.id, { ...details, state: 'progressing' })
      : deps.ephemeral
        ? deps.downloadManager.create(details, true)
        : deps.downloadManager.create(details);

  const checkpoint = (): void => {
    const offset = item.getReceivedBytes();
    const length = item.getTotalBytes();
    const isBlob = item.getURL().startsWith('blob:');
    const recoverable = !isBlob && offset > 0 && length > offset;
    if (ses && !isBlob && !deps.ephemeral)
      deps.downloadManager.setRecovery(download.id, {
        partition: deps.partition ?? '',
        urlChain: item.getURLChain?.() ?? [item.getURL()],
        offset,
        length,
        eTag: item.getETag?.(),
        lastModified: item.getLastModifiedTime?.(),
      });
    if (deps.downloadManager.get(download.id))
      deps.downloadManager.update(download.id, {
        engine: isBlob ? 'blob' : 'native',
        resumable: recoverable,
        receivedBytes: offset,
        totalBytes: length,
      });
  };
  checkpoint();
  deps.downloadManager.bindControl(download.id, {
    pause: () => {
      item.pause();
      checkpoint();
    },
    resume: () => {
      if (!item.canResume()) throw new Error('服务器不支持继续下载');
      item.resume();
    },
    cancel: () => item.cancel(),
  });

  item.on('updated', (_e, state) => {
    if (!deps.downloadManager.get(download.id)) return;
    checkpoint();
    deps.downloadManager.update(download.id, {
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      state: item.isPaused() ? 'paused' : state === 'interrupted' ? 'interrupted' : 'progressing',
    });
  });
  item.on('done', (_e, state) => {
    releaseDownloadPath(savePath);
    deps.downloadManager.unbindControl(download.id);
    transfer?.finish();
    if (!deps.downloadManager.get(download.id)) return;
    if (state === 'completed') {
      deps.downloadManager.update(download.id, {
        state: 'completed',
        receivedBytes: item.getReceivedBytes(),
        resumable: false,
      });
    } else {
      checkpoint();
      deps.downloadManager.update(download.id, {
        state: state === 'cancelled' ? 'cancelled' : 'interrupted',
        resumable:
          state !== 'cancelled' && (deps.downloadManager.get(download.id)?.resumable ?? false),
        error: state === 'interrupted' ? '下载中断，可尝试继续；链接过期时请重新探索' : undefined,
      });
    }
  });
  if (previous) item.resume();
}
