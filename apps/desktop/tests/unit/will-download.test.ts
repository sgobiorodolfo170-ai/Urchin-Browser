import { EventEmitter } from 'node:events';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from 'electron';
import type { DownloadManager } from '../../src/main/downloads/download-manager';
import { installWillDownloadForSession } from '../../src/main/downloads/will-download';

const dialogs = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showMessageBox: vi.fn() }));

vi.mock('electron', () => ({
  session: { defaultSession: {} },
  dialog: dialogs,
}));

function triggerDownload(configured: unknown) {
  let savePath = '';
  const item = {
    getFilename: vi.fn(() => 'archive.zip'),
    getURL: vi.fn(() => 'https://example.com/archive.zip'),
    getSavePath: vi.fn(() => savePath),
    setSavePath: vi.fn((path: string) => {
      savePath = path;
    }),
    getTotalBytes: vi.fn(() => 100),
    getMimeType: vi.fn(() => 'application/zip'),
    getReceivedBytes: vi.fn(() => 0),
    isPaused: vi.fn(() => false),
    on: vi.fn(),
  };
  const downloadManager = {
    create: vi.fn(() => ({ id: 'download-1' })),
    bindControl: vi.fn(),
    update: vi.fn(),
    unbindControl: vi.fn(),
  };
  const ses = new EventEmitter();
  const dataDir = resolve('test-data');
  installWillDownloadForSession(ses as unknown as Session, {
    getSetting: vi.fn(() => configured),
    getDataDir: () => dataDir,
    downloadManager: downloadManager as unknown as DownloadManager,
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

  it('uses a trimmed custom downloads directory', () => {
    const custom = resolve('custom-downloads');
    const { item } = triggerDownload(`  ${custom}  `);
    expect(item.setSavePath).toHaveBeenCalledWith(join(custom, 'archive.zip'));
  });
});
