// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { eryaNativeDatabase, eryaSqlStore } from '../helpers/erya-native';
import { runMigrations, MIGRATIONS_MAIN } from '../../src/main/storage/migrations';
import { BookmarkManager } from '../../src/main/bookmarks/bookmark-manager';
import { SqliteBookmarkPersistence } from '../../src/main/bookmarks/sqlite-persistence';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
import type { AppContext } from '../../src/main/bootstrap/app-context';
import type { EryaPreviewRequest } from '../../src/shared/erya-preview-contract';
import { eryaPreviewResultSchema } from '../../src/shared/erya-preview-contract';
const h = vi.hoisted<{
  handlers: Map<string, (event: unknown, req: unknown) => Promise<unknown>>;
  journal: EryaJournalStore | null;
  parent: unknown;
}>(() => ({
  handlers: new Map<string, (event: unknown, req: unknown) => Promise<unknown>>(),
  journal: null,
  parent: null,
}));
class Contents extends EventEmitter {
  mainFrame = {};
  url = '';
  getURL() {
    return this.url;
  }
  getTitle() {
    return 'Synthetic page';
  }
  isDestroyed() {
    return false;
  }
  executeJavaScript() {
    return Promise.resolve('Untrusted synthetic body');
  }
  setWindowOpenHandler() {
    /* Native-only window control. */
  }
}
class NativeWindow extends EventEmitter {
  webContents = new Contents();
  bounds = { x: 0, y: 0, width: 1100, height: 850 };
  destroyed = false;
  constructor() {
    super();
  }
  static fromWebContents() {
    return h.parent;
  }
  isDestroyed() {
    return this.destroyed;
  }
  getContentBounds() {
    return this.bounds;
  }
  getBounds() {
    return this.bounds;
  }
  setBounds(bounds: typeof this.bounds) {
    this.bounds = bounds;
  }
  showInactive() {
    /* Native-only visibility. */
  }
  hide() {
    /* Native-only visibility. */
  }
  loadURL(url: string) {
    this.webContents.url = url;
    return Promise.resolve();
  }
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (event: unknown, req: unknown) => Promise<unknown>) =>
      h.handlers.set(name, handler),
    removeHandler: (name: string) => h.handlers.delete(name),
  },
  nativeTheme: { shouldUseDarkColors: false },
  BrowserWindow: NativeWindow,
}));
vi.mock('../../src/main/erya/journal-client', () => ({
  EryaJournalClient: {
    open: () => ({
      request: (a: Parameters<EryaJournalStore['handle']>[0]) =>
        Promise.resolve().then(() => h.journal!.handle(a)),
      session: (a: Parameters<EryaJournalStore['session']>[0]) =>
        Promise.resolve().then(() => h.journal!.session(a)),
      recovery: (a: Parameters<EryaJournalStore['recovery']>[0]) =>
        Promise.resolve().then(() => h.journal!.recovery(a)),
      close: () => Promise.resolve(),
    }),
  },
}));
const { installEryaPreview } = await import('../../src/main/erya/preview-bootstrap');
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'erya-product-unit-')),
    db = eryaNativeDatabase(join(root, 'main.db'));
  runMigrations(db, MIGRATIONS_MAIN);
  const sql = eryaSqlStore(db),
    mainStore = {
      ...sql,
      get: <T>(key: string) => {
        const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as
          { value: string } | undefined;
        return row ? (JSON.parse(row.value) as T) : null;
      },
      set: (key: string, value: unknown) => {
        db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?)').run(
          key,
          JSON.stringify(value),
          Date.now(),
        );
      },
    };
  const profile = randomUUID();
  mainStore.set('erya.profileId', profile);
  h.journal = new EryaJournalStore(eryaNativeDatabase(join(root, 'erya.db')), profile);
  const manager = new BookmarkManager(new SqliteBookmarkPersistence(sql)),
    folder = manager.create({ title: 'Synthetic folder' });
  const parent = new NativeWindow();
  h.parent = parent;
  const bar = new Contents();
  bar.url = pathToFileURL(join(root, 'renderer', 'index.html')).href + '?view=statusbar&windowId=1';
  const page = new Contents();
  page.url = 'https://example.invalid/page';
  const wm = Object.assign(new EventEmitter(), {
    getWindow: (id: number) =>
      id === 1 ? { id: 1, isIncognito: false, browserWindow: parent } : undefined,
  });
  const tab = {
    id: 1,
    windowId: 1,
    workspaceId: 'default',
    viewKind: 'browser',
    webContents: page,
    url: page.url,
  };
  const ctx = {
    currentDataDir: root,
    storageLayer: { mainStore },
    bookmarkManager: manager,
    windowManager: wm,
    statusBars: { resolveWindowId: (sender: unknown) => (sender === bar ? 1 : undefined) },
    tabManager: {
      getTab: (id: number) => (id === 1 ? tab : undefined),
      getActiveTabInPane: () => tab,
    },
  } as unknown as AppContext;
  const dispose = installEryaPreview(ctx, {
    rendererDir: join(root, 'renderer'),
    preload: 'unused',
    worker: 'unused',
  });
  const request = async (
    req: EryaPreviewRequest,
    event: unknown = { sender: bar, senderFrame: bar.mainFrame },
  ) => eryaPreviewResultSchema.parse(await h.handlers.get('erya.preview')!(event, req));
  const context = await request({ action: 'context' });
  if (!context.ok) throw Error(context.code);
  const input = {
    action: 'send' as const,
    workspaceId: 'default',
    goal: '收藏当前页',
    folderId: folder.id,
    pageRevision: context.data.page!.revision,
    folderRevision: context.data.folders[0]!.revision,
    idempotencyKey: randomUUID(),
    consent: true as const,
  };
  return {
    ctx,
    manager,
    bar,
    page,
    request,
    input,
    context,
    dispose,
    cleanup: async () => {
      await dispose();
      h.journal!.close();
      h.journal = null;
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
describe('Erya product controller with real SQL and execution', () => {
  it('persists preparation, requires the bound approval, writes once and hides without deletion', async () => {
    const f = await fixture();
    try {
      const waiting = await f.request(f.input);
      expect(waiting.ok).toBe(true);
      if (!waiting.ok) return;
      const task = waiting.data.tasks[0]!;
      expect(task.state).toBe('awaiting_approval');
      expect(f.manager.search('Synthetic page')).toHaveLength(0);
      expect(await f.request({ ...f.input, goal: 'other' })).toMatchObject({
        ok: false,
        code: 'UNSUPPORTED_GOAL',
      });
      expect(await f.request({ ...f.input, folderRevision: 'changed' })).toMatchObject({
        ok: false,
        code: 'IDEMPOTENCY_CONFLICT',
      });
      expect(
        await f.request({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: 'wrong',
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const done = await f.request({
        action: 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      expect(done.ok && done.data.tasks[0]!.state).toBe('completed');
      expect(f.manager.search('Synthetic page')).toHaveLength(1);
      expect((await f.request(f.input)).ok).toBe(true);
      expect(f.manager.search('Synthetic page')).toHaveLength(1);
      expect(
        (await f.request({ action: 'hide', workspaceId: 'default', role: 'assistant' })).ok,
      ).toBe(true);
    } finally {
      await f.cleanup();
    }
  });
  it('rejects forged frames/scopes, changed source revisions and unsupported instructions before writes', async () => {
    const f = await fixture();
    try {
      expect(await f.request(f.input, { sender: f.bar, senderFrame: {} })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      expect(await f.request({ ...f.input, workspaceId: 'foreign' })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      expect(await f.request({ ...f.input, pageRevision: 'stale' })).toMatchObject({
        ok: false,
        code: 'REVISION_CONFLICT',
      });
      expect(await f.request({ ...f.input, goal: 'send email' })).toMatchObject({
        ok: false,
        code: 'UNSUPPORTED_GOAL',
      });
      expect(f.manager.getCount()).toBe(1);
      f.ctx.currentDataDir = 'other';
      expect(await f.request({ action: 'context' })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
    } finally {
      await f.cleanup();
    }
  });
  it('rejects stale approval after navigation and supports explicit cancellation', async () => {
    const f = await fixture();
    try {
      const waiting = await f.request(f.input);
      if (!waiting.ok) throw Error(waiting.code);
      const t = waiting.data.tasks[0]!;
      f.page.emit('did-start-navigation', { isMainFrame: true });
      expect(
        await f.request({
          action: 'approve',
          workspaceId: 'default',
          taskId: t.id,
          expectedRevision: t.revision,
          approvalId: t.approval!.id,
          approvalRevision: t.approval!.revision,
          idempotencyKey: randomUUID(),
        }),
      ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      const stopped = await f.request({
        action: 'cancel',
        workspaceId: 'default',
        taskId: t.id,
        expectedRevision: t.revision,
      });
      expect(stopped.ok && stopped.data.tasks[0]!.state).toBe('cancelled');
      expect(f.manager.getCount()).toBe(1);
    } finally {
      await f.cleanup();
    }
  });
});
