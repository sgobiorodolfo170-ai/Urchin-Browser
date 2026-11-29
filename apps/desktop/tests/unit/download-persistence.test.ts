import { describe, it, expect, vi, afterEach } from 'vitest';
import { DownloadManager } from '../../src/main/downloads/download-manager';
import type { DatabaseFacade } from '../../src/main/storage';
function store() {
  let value: unknown = null;
  return {
    get: () => value,
    set: (_key: string, next: unknown) => {
      value = JSON.parse(JSON.stringify(next)) as unknown;
    },
    query: () => [],
    run: () => undefined,
  } as DatabaseFacade;
}
afterEach(() => vi.useRealTimers());
describe('download persistence', () => {
  it('retains completed history and restores unfinished jobs as resumable interruptions', () => {
    vi.useFakeTimers();
    const db = store();
    const manager = new DownloadManager();
    manager.configurePersistence(db, vi.fn());
    const item = manager.create({
      filename: 'large.zip',
      url: 'https://example.com/large.zip',
      savePath: '/data/large.zip',
      totalBytes: 100,
    });
    manager.setRecovery(item.id, {
      partition: '',
      urlChain: [item.url],
      offset: 40,
      length: 100,
      eTag: 'v1',
    });
    manager.update(item.id, { receivedBytes: 40, resumable: true });
    const complete = manager.create({
      filename: 'done.pdf',
      url: 'https://example.com/done.pdf',
      savePath: '/data/done.pdf',
      totalBytes: 10,
    });
    manager.update(complete.id, { state: 'completed' });
    manager.shutdown();
    const restore = vi.fn();
    const restarted = new DownloadManager();
    restarted.configurePersistence(db, restore);
    expect(restarted.get(item.id)).toMatchObject({
      state: 'interrupted',
      receivedBytes: 40,
      resumable: true,
    });
    expect(restarted.get(complete.id)?.state).toBe('completed');
    restarted.clear();
    expect(restarted.get(item.id)).toBeDefined();
    restarted.resume(item.id);
    expect(restore).toHaveBeenCalledWith(item.id);
    restarted.shutdown();
  });
  it('keeps ephemeral downloads out of history and restart recovery', () => {
    vi.useFakeTimers();
    const db = store();
    const manager = new DownloadManager();
    manager.configurePersistence(db, vi.fn());
    const persistent = manager.create({
      filename: 'visible.pdf',
      url: 'https://example.com/visible.pdf',
      savePath: '/data/visible.pdf',
      totalBytes: 10,
    });
    const ephemeral = manager.create(
      {
        filename: 'private.zip',
        url: 'https://private.example/private.zip',
        savePath: '/data/private.zip',
        totalBytes: 100,
      },
      true,
    );
    manager.setRecovery(ephemeral.id, {
      partition: 'urchin-workspace-incognito',
      urlChain: [ephemeral.url],
      offset: 40,
      length: 100,
    });
    manager.update(ephemeral.id, { state: 'completed' });
    manager.flush();

    expect(manager.get(ephemeral.id)?.state).toBe('completed');
    expect(manager.list().map((item) => item.id)).toEqual([persistent.id]);
    expect(manager.getRecovery(ephemeral.id)).toBeUndefined();

    const restarted = new DownloadManager();
    restarted.configurePersistence(db, vi.fn());
    expect(restarted.get(ephemeral.id)).toBeUndefined();
    expect(restarted.get(persistent.id)).toBeDefined();
    manager.shutdown();
    restarted.shutdown();
  });

  it('throttles progress writes and persists final state immediately', () => {
    vi.useFakeTimers();
    const db = store();
    const save = vi.spyOn(db, 'set');
    const manager = new DownloadManager();
    manager.configurePersistence(db, vi.fn());
    const item = manager.create({
      filename: 'a',
      url: 'https://example.com/a',
      savePath: '/data/a',
      totalBytes: 100,
    });
    for (let i = 0; i < 100; i++) manager.update(item.id, { receivedBytes: i });
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(save).toHaveBeenCalledTimes(1);
    manager.update(item.id, { state: 'completed' });
    expect(save).toHaveBeenCalledTimes(2);
    manager.shutdown();
  });
  it('does not resume blob or media jobs across restarts', () => {
    vi.useFakeTimers();
    const db = store();
    const manager = new DownloadManager();
    manager.configurePersistence(db, vi.fn());
    const item = manager.create({
      filename: 'blob',
      url: 'blob:https://example.com/123',
      savePath: '/data/blob',
      totalBytes: 10,
    });
    manager.update(item.id, { engine: 'blob' });
    manager.flush();
    const restarted = new DownloadManager();
    restarted.configurePersistence(db, vi.fn());
    expect(restarted.get(item.id)?.resumable).toBe(false);
    expect(() => restarted.resume(item.id)).toThrow();
    manager.shutdown();
    restarted.shutdown();
  });
});
