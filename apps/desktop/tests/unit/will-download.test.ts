import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from 'electron';
import type { DownloadManager } from '../../src/main/downloads/download-manager';
import {
  installWillDownloadForSession,
  safeDownloadFilename,
} from '../../src/main/downloads/will-download';

const dialogs = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showMessageBox: vi.fn() }));

vi.mock('electron', () => ({
  session: { defaultSession: {} },
  dialog: dialogs,
}));

function triggerDownload(
  configured: unknown,
  ephemeral = false,
  options: { url?: string; filename?: string; mimeType?: string } = {},
) {
  let savePath = '';
  const item = {
    getFilename: vi.fn(() => options.filename ?? 'archive.zip'),
    getURL: vi.fn(() => options.url ?? 'https://example.com/archive.zip'),
    getSavePath: vi.fn(() => savePath),
    setSavePath: vi.fn((path: string) => {
      savePath = path;
    }),
    getTotalBytes: vi.fn(() => 100),
    getMimeType: vi.fn(() => options.mimeType ?? 'application/zip'),
    getReceivedBytes: vi.fn(() => 0),
    isPaused: vi.fn(() => false),
    on: vi.fn(),
  };
  const downloadManager = {
    create: vi.fn(() => ({ id: 'download-1' })),
    bindControl: vi.fn(),
    update: vi.fn(),
    unbindControl: vi.fn(),
    setRecovery: vi.fn(),
    get: vi.fn(),
  };
  const ses = new EventEmitter();
  const dataDir = mkdtempSync(join(tmpdir(), 'urchin-download-unit-'));
  installWillDownloadForSession(ses as unknown as Session, {
    getSetting: vi.fn(() => configured),
    getDataDir: () => dataDir,
    downloadManager: downloadManager as unknown as DownloadManager,
    ephemeral,
  });
  const handler = ses.listeners('will-download')[0] as (event: unknown, value: unknown) => void;
  handler({}, item);
  return { item, downloadManager, dataDir };
}

describe('will-download save location', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['', '   ', undefined, null])(
    'uses the data downloads directory when downloadsPath is %j',
    (configured) => {
      const { item, downloadManager, dataDir } = triggerDownload(configured);
      const expected = join(dataDir, 'downloads', 'archive.zip');
      expect(item.setSavePath).toHaveBeenCalledWith(expected);
      expect(downloadManager.create).toHaveBeenCalledWith(
        expect.objectContaining({ savePath: expected }),
      );
      expect(dialogs.showSaveDialog).not.toHaveBeenCalled();
      expect(dialogs.showMessageBox).not.toHaveBeenCalled();
    },
  );

  it('keeps incognito downloads ephemeral and skips recovery metadata', () => {
    const { downloadManager } = triggerDownload('', true);
    expect(downloadManager.create).toHaveBeenCalledWith(expect.any(Object), true);
    expect(downloadManager.setRecovery).not.toHaveBeenCalled();
  });

  it('keeps ordinary link downloads directly in the selected directory', () => {
    const custom = mkdtempSync(join(tmpdir(), 'urchin-custom-download-'));
    const { item } = triggerDownload(custom);
    expect(item.setSavePath).toHaveBeenCalledWith(join(custom, 'archive.zip'));
  });

  it('keeps Blob downloads categorized by file type', () => {
    const { item, dataDir } = triggerDownload('', false, {
      url: 'blob:https://example.com/asset',
      filename: 'notes.txt',
      mimeType: 'text/plain',
    });
    expect(item.setSavePath).toHaveBeenCalledWith(
      join(dataDir, 'downloads', 'documents', 'notes.txt'),
    );
  });
});

describe('download filenames', () => {
  it('removes traversal and Windows reserved names', () => {
    expect(safeDownloadFilename('../secret.exe')).toBe('secret.exe');
    expect(safeDownloadFilename('CON.txt')).toBe('_CON.txt');
    expect(safeDownloadFilename('a:b?.pdf')).toBe('a_b_.pdf');
  });
  it('reserves simultaneous same-name destinations without overwriting', () => {
    const custom = mkdtempSync(join(tmpdir(), 'urchin-collision-'));
    triggerDownload(custom);
    const second = triggerDownload(custom);
    expect(second.item.setSavePath).toHaveBeenCalledWith(join(custom, 'archive (1).zip'));
  });
});
