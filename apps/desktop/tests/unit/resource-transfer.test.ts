import { describe, it, expect, vi, afterEach } from 'vitest';
import type { WebContents } from 'electron';
import type { PageResource } from '@urchin/ipc-contract';
import {
  ResourceDownloadQueue,
  takeResourceTransfer,
} from '../../src/main/downloads/resource-transfer';
import { DownloadManager } from '../../src/main/downloads/download-manager';
const resources = Array.from({ length: 5 }, (_, i): PageResource => ({
  id: String(i),
  url: `https://example.com/${i}.pdf`,
  name: `${i}.pdf`,
  category: 'documents',
  stream: false,
}));
afterEach(() => vi.useRealTimers());
describe('resource download queue', () => {
  it('bounds concurrency, deduplicates and advances after completion', () => {
    vi.useFakeTimers();
    const manager = new DownloadManager();
    const contents = {
      id: 101,
      downloadURL: vi.fn(),
      isDestroyed: () => false,
      getURL: () => 'https://example.com/page',
    } as unknown as WebContents;
    const queue = new ResourceDownloadQueue(manager);
    expect(queue.enqueue(contents, resources)).toBe(5);
    expect(queue.enqueue(contents, resources)).toBe(0);
    expect(contents.downloadURL).toHaveBeenCalledTimes(3);
    const transfer = takeResourceTransfer(101, resources[0]!.url)!;
    expect(transfer).toBeDefined();
    transfer.finish();
    expect(contents.downloadURL).toHaveBeenCalledTimes(4);
    vi.runAllTimers();
  });
  it('cancels queued tasks and never starts streams', () => {
    vi.useFakeTimers();
    const manager = new DownloadManager();
    const downloadURL = vi.fn();
    const contents = {
      id: 102,
      downloadURL,
      isDestroyed: () => false,
      getURL: () => 'https://example.com/page',
    } as unknown as WebContents;
    const queue = new ResourceDownloadQueue(manager);
    expect(
      queue.enqueue(contents, [
        ...resources,
        { ...resources[0]!, id: 'stream', url: 'https://example.com/a.m3u8', stream: true },
      ]),
    ).toBe(5);
    const queued = manager.list().find((d) => d.url === resources[4]!.url)!;
    manager.cancel(queued.id);
    vi.runAllTimers();
    expect(downloadURL).toHaveBeenCalledTimes(4);
    expect(manager.get(queued.id)?.state).toBe('cancelled');
  });
  it('prefers saveAs as transfer filename for batch gallery renames', () => {
    vi.useFakeTimers();
    const manager = new DownloadManager();
    const contents = {
      id: 103,
      downloadURL: vi.fn(),
      isDestroyed: () => false,
      getURL: () => 'https://example.com/page',
    } as unknown as WebContents;
    const queue = new ResourceDownloadQueue(manager);
    queue.enqueue(contents, [{ ...resources[0]!, saveAs: '套图01.jpg' }]);
    expect(manager.list().find((d) => d.url === resources[0]!.url)?.filename).toBe('套图01.jpg');
    const transfer = takeResourceTransfer(103, resources[0]!.url)!;
    expect(transfer.filename).toBe('套图01.jpg');
    transfer.finish();
    vi.runAllTimers();
  });
});
