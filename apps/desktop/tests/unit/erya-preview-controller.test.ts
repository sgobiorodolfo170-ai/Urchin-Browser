// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { eryaNativeDatabase, eryaSqlStore } from '../helpers/erya-native';
import { runMigrations, MIGRATIONS_MAIN } from '../../src/main/storage/migrations';
import { SettingsManager } from '../../src/main/settings/settings-manager';
import { SujiPersistence } from '../../src/main/settings/suji-persistence';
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
  static created: NativeWindow[] = [];
  webContents = new Contents();
  bounds = { x: 0, y: 0, width: 1100, height: 850 };
  destroyed = false;
  constructor() {
    super();
    NativeWindow.created.push(this);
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
  safeStorage: {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: (text: string) =>
      Promise.resolve(Buffer.from(Buffer.from(text).toString('base64'))),
    decryptStringAsync: (cipher: Buffer) =>
      Promise.resolve({
        result: Buffer.from(cipher.toString(), 'base64').toString(),
        shouldReEncrypt: false,
      }),
  },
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
    settingsManager: new SettingsManager(new SujiPersistence(mainStore, root)),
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
    assistant: async () => {
      await request({ action: 'show', workspaceId: 'default' });
      const sender = NativeWindow.created.find(
        (w) => w.webContents.url.includes('view=erya-assistant') && !w.destroyed,
      )!.webContents;
      return (req: EryaPreviewRequest) => request(req, { sender, senderFrame: sender.mainFrame });
    },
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
  it.each([
    'approved',
    'four',
    'same-position',
    'read-only',
    'rejected',
    'subset',
    'extra',
    'reordered',
    'split-plan',
    'forbidden-create',
    'stale',
    'outbound-stale',
    'prepare-race',
    'ack-lost',
    'later-selected-edit',
    'outside-after-commit',
  ] as const)(
    'atomically lays out exactly the approved selected canvas group: %s',
    async (mode) => {
      const f = await fixture();
      let requests = 0,
        undo: (() => void) | undefined;
      const geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' };
      const ids = mode === 'four' || mode === 'subset' ? ['a', 'b', 'c', 'd'] : ['a', 'b'];
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          requests++;
          expect(body).not.toMatch(/UNSELECTED_SECRET|secret.png|PRIVATE_TASK/);
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as {
            canvasMode: string;
            contextRefs: { resourceType: string }[];
            selectedStickies: {
              resource: { resourceId: string };
              text: string;
              geometry: object;
            }[];
          };
          expect(input.canvasMode).toBe('layout');
          expect(input.selectedStickies.map((item) => item.resource.resourceId)).toEqual(ids);
          input.selectedStickies.forEach((item) => {
            expect(item.text).toBe('source ' + item.resource.resourceId);
            expect(item.geometry).toEqual(geometry);
          });
          let items = input.selectedStickies.map((item, index) => ({
            resource: item.resource,
            x: mode === 'same-position' ? 10 : 400 + index * 300,
            y: mode === 'same-position' ? 20 : 80,
          }));
          if (mode === 'subset') items = items.slice(0, 3);
          if (mode === 'extra')
            items.push({
              resource: { ...items[0]!.resource, resourceId: 'outside' },
              x: 999,
              y: 999,
            });
          if (mode === 'reordered') items.reverse();
          const parent = input.contextRefs.find((ref) => ref.resourceType === 'canvas');
          const writes =
            mode === 'split-plan'
              ? items.map((item) => ({
                  toolId: 'sticky.move',
                  toolVersion: 1,
                  arguments: {
                    ...item,
                    notebookId: 'nb',
                    expectedSnapshotRevision: 'a'.repeat(64),
                  },
                }))
              : mode === 'forbidden-create'
                ? [
                    {
                      toolId: 'sticky.create',
                      toolVersion: 1,
                      arguments: { resource: parent, text: 'not allowed', ...geometry },
                    },
                  ]
                : [
                    {
                      toolId: 'sticky.layout',
                      toolVersion: 1,
                      arguments: { resource: parent, items },
                    },
                  ];
          const reads = input.selectedStickies.map((item) => ({
            toolId: 'sticky.read',
            toolVersion: 1,
            arguments: { resource: item.resource, notebookId: 'nb' },
          }));
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: [...reads, ...(mode === 'read-only' ? [] : writes)],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        const sources = ['a', 'b', 'c', 'd'].map((id) => ({
          id,
          notebookId: 'nb',
          text: 'source ' + id,
          ...geometry,
          fontSize: 18,
          createdAt: 1,
          updatedAt: 1,
          extension: { keep: true },
        }));
        const initial = {
          version: 1,
          notebooks: [{ id: 'nb', name: 'Selected notebook', createdAt: 1 }],
          notes: [],
          tasks: [
            { id: 'task', notebookId: 'nb', text: 'PRIVATE_TASK', done: false, createdAt: 1 },
          ],
          stickies: [
            ...sources,
            { ...sources[0]!, id: 'outside', text: 'UNSELECTED_SECRET' },
            { ...sources[0]!, id: 'media', imagePath: 'C:\\private\\secret.png' },
          ],
          images: [{ filePath: 'C:\\private\\secret.png' }],
          viewports: { nb: { panX: 12, panY: 13, zoom: 0.5 } },
        };
        settings.set('notebook.state', initial);
        const read = () => settings.get('notebook.state') as typeof initial;
        const assistant = await f.assistant(),
          config = await assistant({
            action: 'model.save',
            workspaceId: 'default',
            expectedRevision: null,
            credential: 'synthetic',
            settings: {
              endpoint: `http://127.0.0.1:${address.port}/v1/`,
              model: 'fixture',
              allowLoopbackHttp: true,
              maxOutputTokens: 128,
              timeoutMs: 1000,
            },
          });
        if (!config.ok) throw Error(config.code);
        const parent = config.data.notebooks!.find((item) => item.id === 'nb')!;
        const refs = ids.map((id) => {
          const item = config.data.stickies!.find((item) => item.id === id)!;
          return {
            resourceType: 'sticky' as const,
            scope: 'profile' as const,
            resourceId: id,
            resourceRevision: item.revision,
          };
        });
        const input = {
          ...f.input,
          targetKind: 'canvas-layout' as const,
          folderId: 'nb',
          folderRevision: parent.revision,
          stickyConsent: true as const,
          stickySelection: refs,
          modelRevision: config.data.model!.revision,
          goal: 'Arrange only selected text stickies, preserving all text and sizes',
        };
        expect(await f.request({ ...input, stickyConsent: undefined })).toMatchObject({
          ok: false,
          code: 'PERMISSION_DENIED',
        });
        const pending = f.request(input),
          ticket = await vi.waitFor(async () => {
            const current = await assistant({ action: 'context' });
            if (!current.ok || !current.data.outbound) throw Error('waiting');
            return current.data.outbound;
          });
        expect(requests).toBe(0);
        expect(read().stickies).toEqual(initial.stickies);
        if (mode === 'outbound-stale')
          settings.set('notebook.state', {
            ...read(),
            stickies: read().stickies.map((item) =>
              item.id === 'b' ? { ...item, text: 'user edited before dispatch' } : item,
            ),
          });
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: true,
        });
        const prepared = await pending;
        if (!prepared.ok) throw Error(prepared.code);
        if (mode === 'outbound-stale') {
          expect(requests).toBe(0);
          expect(read().stickies).toHaveLength(initial.stickies.length);
          return;
        }
        expect(requests).toBe(1);
        expect(read().stickies).toEqual(initial.stickies);
        if (
          ['subset', 'extra', 'reordered', 'split-plan', 'forbidden-create', 'read-only'].includes(
            mode,
          )
        ) {
          expect(prepared.data.tasks[0]).toMatchObject({
            state: mode === 'read-only' ? 'completed' : 'failed',
            approval: null,
          });
          return;
        }
        expect(prepared.data.tasks[0]!.approval).toBeNull();
        const current = await assistant({ action: 'context' });
        if (!current.ok) throw Error(current.code);
        const task = current.data.tasks[0]!;
        expect(task.approval).toMatchObject({ kind: 'canvas-layout', valid: true });
        expect(task.approval!.sources!.map((item) => item.resource.resourceId)).toEqual(ids);
        expect(
          task.approval!.placements!.map((item) => [item.resource.resourceId, item.x, item.y]),
        ).toEqual(
          ids.map((id, index) => [
            id,
            mode === 'same-position' ? 10 : 400 + index * 300,
            mode === 'same-position' ? 20 : 80,
          ]),
        );
        if (mode === 'rejected') {
          expect(
            await assistant({
              action: 'reject',
              workspaceId: 'default',
              taskId: task.id,
              expectedRevision: task.revision,
              approvalId: task.approval!.id,
              approvalRevision: task.approval!.revision,
              idempotencyKey: randomUUID(),
            }),
          ).toMatchObject({ ok: true, data: { tasks: [{ state: 'cancelled' }] } });
          expect(read().stickies).toEqual(initial.stickies);
          return;
        }
        if (mode === 'stale') {
          settings.set('notebook.state', {
            ...read(),
            stickies: read().stickies.map((item) => (item.id === 'b' ? { ...item, x: 500 } : item)),
          });
          const invalid = await assistant({ action: 'context' });
          if (!invalid.ok) throw Error(invalid.code);
          expect(invalid.data.tasks[0]!.approval).toMatchObject({ valid: false });
          expect(invalid.data.tasks[0]!.approval!.sources).toBeUndefined();
        }
        if (
          ['prepare-race', 'ack-lost', 'later-selected-edit', 'outside-after-commit'].includes(mode)
        ) {
          const handle = h.journal!.handle.bind(h.journal!);
          let interrupt = true;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && interrupt && mode !== 'prepare-race') {
              interrupt = false;
              throw Error('ACK_LOST');
            }
            const result = handle(action);
            if (action.action === 'prepare' && mode === 'prepare-race')
              settings.set('notebook.state', { ...read(), marker: 'concurrent UI' });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(read().stickies[0]!.x).toBe(10);
          expect(read().stickies[1]!.x).toBe(500);
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (
          ['prepare-race', 'ack-lost', 'later-selected-edit', 'outside-after-commit'].includes(mode)
        ) {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          if (mode === 'later-selected-edit' || mode === 'outside-after-commit')
            settings.set('notebook.state', {
              ...read(),
              stickies: read().stickies.map((item) =>
                item.id === (mode === 'later-selected-edit' ? 'b' : 'outside')
                  ? { ...item, text: 'later user edit' }
                  : item,
              ),
            });
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: {
              tasks: [
                {
                  state:
                    mode === 'ack-lost' || mode === 'outside-after-commit' ? 'completed' : 'paused',
                },
              ],
            },
          });
        } else
          expect(approved.data.tasks[0]).toMatchObject({
            state: 'completed',
            layoutResult: { stickyIds: ids },
          });
        expect(read().stickies).toHaveLength(initial.stickies.length);
        read().stickies.forEach((item, index) => {
          const selectedIndex = ids.indexOf(item.id),
            applied = selectedIndex >= 0 && mode !== 'prepare-race';
          const { updatedAt, ...actual } = item,
            { updatedAt: oldTime, ...before } = initial.stickies[index]!;
          expect(actual).toEqual({
            ...before,
            x: applied && mode !== 'same-position' ? 400 + selectedIndex * 300 : geometry.x,
            y: applied && mode !== 'same-position' ? 80 : geometry.y,
            text:
              (mode === 'later-selected-edit' && item.id === 'b') ||
              (mode === 'outside-after-commit' && item.id === 'outside')
                ? 'later user edit'
                : initial.stickies[index]!.text,
          });
          expect(updatedAt).toBeGreaterThanOrEqual(oldTime);
        });
        expect(read().images).toEqual(initial.images);
        expect(read().tasks).toEqual(initial.tasks);
        expect(read().viewports).toEqual(initial.viewports);
        if (mode === 'approved') {
          expect(await f.request(input)).toMatchObject({
            ok: true,
            data: { tasks: [{ state: 'completed' }] },
          });
          expect(requests).toBe(1);
          expect(await f.request({ ...input, targetKind: 'canvas-summary' })).toMatchObject({
            ok: false,
            code: 'IDEMPOTENCY_CONFLICT',
          });
          expect(await f.request({ ...input, stickySelection: [...refs].reverse() })).toMatchObject(
            { ok: false, code: 'IDEMPOTENCY_CONFLICT' },
          );
        }
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'approved',
    'four-sources',
    'oversized',
    'rejected',
    'outbound-denied',
    'read-only',
    'forbidden-update',
    'outbound-stale',
    'stale',
    'prepare-race',
    'ack-lost',
    'summary-after-commit',
    'source-after-commit',
  ] as const)(
    'summarizes only the exact selected canvas group into one independently approved sticky: %s',
    async (mode) => {
      const f = await fixture();
      let requests = 0,
        undo: (() => void) | undefined;
      const geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' },
        summaryGeometry = { ...geometry, x: 600, y: 80, color: 'sky' };
      const sourceIds =
        mode === 'four-sources'
          ? ['source-a', 'source-b', 'source-c', 'source-d']
          : ['source-a', 'source-b'];
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          requests++;
          expect(body).not.toMatch(/UNSELECTED_SECRET|secret.png|secret.mp4|PRIVATE_TASK/);
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as {
            contextRefs: { resourceType: string }[];
            selectedSticky?: unknown;
            selectedStickies: {
              resource: { resourceId: string };
              notebookId: string;
              snapshotRevision: string;
              text: string;
              geometry: object;
            }[];
          };
          expect(input.selectedSticky).toBeUndefined();
          expect(input.selectedStickies.map((item) => item.resource.resourceId)).toEqual(sourceIds);
          input.selectedStickies.forEach((item, index) => {
            expect(item.text).toBe('SOURCE_BODY_' + sourceIds[index]);
            expect(item.geometry).toEqual(geometry);
          });
          const reads = input.selectedStickies.map((item) => ({
            toolId: 'sticky.read',
            toolVersion: 1,
            arguments: { resource: item.resource, notebookId: 'nb' },
          }));
          const write =
            mode === 'forbidden-update'
              ? {
                  toolId: 'sticky.update',
                  toolVersion: 1,
                  arguments: {
                    resource: input.selectedStickies[0]!.resource,
                    notebookId: 'nb',
                    expectedSnapshotRevision: input.selectedStickies[0]!.snapshotRevision,
                    text: 'Forbidden source replacement',
                  },
                }
              : {
                  toolId: 'sticky.create',
                  toolVersion: 1,
                  arguments: {
                    resource: input.contextRefs.find((ref) => ref.resourceType === 'canvas'),
                    text: 'Source facts: approved summary\nSuggestions: optional next step',
                    ...summaryGeometry,
                  },
                };
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: [...reads, ...(mode === 'read-only' ? [] : [write])],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        const sources = ['source-a', 'source-b', 'source-c', 'source-d'].map((id) => ({
          id,
          notebookId: 'nb',
          text:
            mode === 'oversized' && (id === 'source-a' || id === 'source-b')
              ? 'x'.repeat(9000)
              : 'SOURCE_BODY_' + id,
          ...geometry,
          fontSize: 14,
          createdAt: 1,
          updatedAt: 1,
        }));
        const initial = {
          version: 1,
          notebooks: [
            { id: 'nb', name: 'Selected notebook', createdAt: 1 },
            { id: 'other', name: 'other', createdAt: 1 },
          ],
          notes: [],
          tasks: [
            { id: 'task', notebookId: 'nb', text: 'PRIVATE_TASK', done: false, createdAt: 1 },
          ],
          stickies: [
            ...sources,
            { ...sources[0]!, id: 'outside', text: 'UNSELECTED_SECRET' },
            { ...sources[0]!, id: 'foreign', notebookId: 'other', text: 'UNSELECTED_SECRET' },
            {
              ...sources[0]!,
              id: 'media',
              text: 'UNSELECTED_SECRET',
              imagePath: 'C:\\private\\secret.png',
            },
          ],
          images: [{ id: 'image', filePath: 'C:\\private\\secret.mp4' }],
          viewports: { nb: { panX: 12, panY: 13, zoom: 0.5 } },
        };
        settings.set('notebook.state', initial);
        const read = () => settings.get('notebook.state') as typeof initial;
        const assistant = await f.assistant(),
          config = await assistant({
            action: 'model.save',
            workspaceId: 'default',
            expectedRevision: null,
            credential: 'synthetic',
            settings: {
              endpoint: `http://127.0.0.1:${address.port}/v1/`,
              model: 'fixture',
              allowLoopbackHttp: true,
              maxOutputTokens: 128,
              timeoutMs: 1000,
            },
          });
        if (!config.ok) throw Error(config.code);
        const parent = config.data.notebooks!.find((item) => item.id === 'nb')!;
        const refs = sourceIds.map((id) => {
          const item = config.data.stickies!.find((item) => item.id === id)!;
          return {
            resourceType: 'sticky' as const,
            scope: 'profile' as const,
            resourceId: id,
            resourceRevision: item.revision,
          };
        });
        const input = {
          ...f.input,
          targetKind: 'canvas-summary' as const,
          folderId: parent.id,
          folderRevision: parent.revision,
          modelRevision: config.data.model!.revision,
          goal: 'Summarize only the explicitly selected text stickies, preserve all sources',
          stickyConsent: true as const,
          stickySelection: refs,
        };
        expect(await f.request({ ...input, stickyConsent: undefined })).toMatchObject({
          ok: false,
          code: 'PERMISSION_DENIED',
        });
        expect((await f.request({ ...input, stickySelection: [refs[0]!, refs[0]!] })).ok).toBe(
          false,
        );
        expect(
          (
            await f.request({
              ...input,
              stickySelection: [refs[0]!, { ...refs[1]!, resourceId: 'foreign' }],
              idempotencyKey: randomUUID(),
            })
          ).ok,
        ).toBe(false);
        expect(
          (
            await f.request({
              ...input,
              stickySelection: [refs[0]!, { ...refs[1]!, resourceId: 'media' }],
              idempotencyKey: randomUUID(),
            })
          ).ok,
        ).toBe(false);
        expect(requests).toBe(0);
        if (mode === 'oversized') {
          expect(await f.request(input)).toMatchObject({ ok: false, code: 'SOURCE_LIMIT' });
          expect(requests).toBe(0);
          expect(read().stickies).toEqual(initial.stickies);
          return;
        }
        const pending = f.request(input),
          ticket = await vi.waitFor(async () => {
            const current = await assistant({ action: 'context' });
            if (!current.ok || !current.data.outbound) throw Error('waiting');
            return current.data.outbound;
          });
        expect(requests).toBe(0);
        expect(read().stickies).toEqual(initial.stickies);
        if (mode === 'outbound-stale')
          settings.set('notebook.state', {
            ...read(),
            stickies: read().stickies.map((item) =>
              item.id === 'source-b' ? { ...item, text: 'source changed before dispatch' } : item,
            ),
          });
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: mode !== 'outbound-denied',
        });
        const prepared = await pending;
        if (!prepared.ok) throw Error(prepared.code);
        if (mode === 'outbound-stale' || mode === 'outbound-denied') {
          expect(requests).toBe(0);
          expect(read().stickies).toHaveLength(initial.stickies.length);
          return;
        }
        expect(requests).toBe(1);
        expect(read().stickies).toEqual(initial.stickies);
        if (mode === 'read-only' || mode === 'forbidden-update') {
          expect(prepared.data.tasks[0]).toMatchObject({
            state: mode === 'read-only' ? 'completed' : 'failed',
            approval: null,
          });
          return;
        }
        expect(prepared.data.tasks[0]!.approval).toBeNull();
        const current = await assistant({ action: 'context' });
        if (!current.ok) throw Error(current.code);
        const task = current.data.tasks[0]!;
        if (mode === 'rejected') {
          expect(
            await assistant({
              action: 'reject',
              workspaceId: 'default',
              taskId: task.id,
              expectedRevision: task.revision,
              approvalId: task.approval!.id,
              approvalRevision: task.approval!.revision,
              idempotencyKey: randomUUID(),
            }),
          ).toMatchObject({ ok: true, data: { tasks: [{ state: 'cancelled' }] } });
          expect(read().stickies).toEqual(initial.stickies);
          return;
        }
        expect(task.approval).toMatchObject({
          kind: 'sticky-summary',
          valid: true,
          afterGeometry: summaryGeometry,
        });
        expect(task.approval!.sources!.map((item) => item.resource.resourceId)).toEqual(sourceIds);
        if (mode === 'stale') {
          settings.set('notebook.state', {
            ...read(),
            stickies: read().stickies.map((item) =>
              item.id === 'source-b' ? { ...item, x: 500 } : item,
            ),
          });
          const invalid = await assistant({ action: 'context' });
          if (!invalid.ok) throw Error(invalid.code);
          expect(invalid.data.tasks[0]!.approval).toMatchObject({ valid: false });
          expect(invalid.data.tasks[0]!.approval!.sources).toBeUndefined();
        }
        if (
          mode === 'prepare-race' ||
          mode === 'ack-lost' ||
          mode === 'summary-after-commit' ||
          mode === 'source-after-commit'
        ) {
          const handle = h.journal!.handle.bind(h.journal!);
          let interrupt = true;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && interrupt && mode !== 'prepare-race') {
              interrupt = false;
              throw Error('ACK_LOST');
            }
            const result = handle(action);
            if (action.action === 'prepare' && mode === 'prepare-race')
              settings.set('notebook.state', { ...read(), marker: 'concurrent source snapshot' });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(read().stickies).toHaveLength(initial.stickies.length);
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (
          mode === 'prepare-race' ||
          mode === 'ack-lost' ||
          mode === 'summary-after-commit' ||
          mode === 'source-after-commit'
        ) {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          if (mode === 'summary-after-commit' || mode === 'source-after-commit')
            settings.set('notebook.state', {
              ...read(),
              stickies: read().stickies.map((item, index) =>
                (
                  mode === 'summary-after-commit'
                    ? index === initial.stickies.length
                    : item.id === 'source-a'
                )
                  ? { ...item, text: 'later user edit' }
                  : item,
              ),
            });
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: {
              tasks: [
                {
                  state:
                    mode === 'ack-lost' || mode === 'source-after-commit' ? 'completed' : 'paused',
                },
              ],
            },
          });
        } else
          expect(approved.data.tasks[0]).toMatchObject({
            state: 'completed',
            stickyResult: { action: 'sticky.create' },
          });
        expect(read().stickies).toHaveLength(
          initial.stickies.length + (mode === 'prepare-race' ? 0 : 1),
        );
        expect(read().stickies.slice(0, initial.stickies.length)).toEqual(
          mode === 'source-after-commit'
            ? initial.stickies.map((item) =>
                item.id === 'source-a' ? { ...item, text: 'later user edit' } : item,
              )
            : initial.stickies,
        );
        expect(read().images).toEqual(initial.images);
        expect(read().tasks).toEqual(initial.tasks);
        expect(read().viewports).toEqual(initial.viewports);
        if (mode === 'approved') {
          expect(await f.request(input)).toMatchObject({
            ok: true,
            data: { tasks: [{ state: 'completed' }] },
          });
          expect(requests).toBe(1);
          expect(await f.request({ ...input, stickySelection: [...refs].reverse() })).toMatchObject(
            { ok: false, code: 'IDEMPOTENCY_CONFLICT' },
          );
          expect(
            await f.request({ ...input, targetKind: 'canvas', stickySelection: undefined }),
          ).toMatchObject({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
        }
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'create',
    'update',
    'move',
    'read-only',
    'stale',
    'prepare-race',
    'ack-lost',
    'changed-after-commit',
  ] as const)(
    'controls selected text canvas objects and previews layout without outside writes: %s',
    async (mode) => {
      const f = await fixture();
      let requests = 0,
        undo: (() => void) | undefined;
      const geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' },
        targetGeometry = { ...geometry, x: -50, y: 80 };
      const action =
        mode === 'create' ? 'sticky.create' : mode === 'move' ? 'sticky.move' : 'sticky.update';
      const originalText = 'SELECTED_STICKY_TEXT';
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          requests++;
          expect(body).not.toMatch(/UNSELECTED_STICKY_SECRET|secret.png|secret.mp4|PRIVATE_TASK/);
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as {
            contextRefs: { resourceType: string }[];
            selectedSticky?: {
              resource: object;
              notebookId: string;
              snapshotRevision: string;
              text: string;
              geometry: object;
            };
          };
          if (mode === 'create') expect(input.selectedSticky).toBeUndefined();
          else {
            expect(input.selectedSticky!.text).toBe(originalText);
            expect(input.selectedSticky!.geometry).toEqual(geometry);
          }
          const resource =
            mode === 'create'
              ? input.contextRefs.find((ref) => ref.resourceType === 'canvas')
              : input.selectedSticky!.resource;
          const readArgs = { resource, notebookId: 'nb' };
          const writeArgs =
            mode === 'create'
              ? { resource, text: 'Approved sticky', ...targetGeometry }
              : {
                  ...readArgs,
                  expectedSnapshotRevision: input.selectedSticky!.snapshotRevision,
                  ...(mode === 'move' ? { x: -50, y: 80 } : { text: 'Approved sticky' }),
                };
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: [
                        ...(mode === 'create'
                          ? []
                          : [{ toolId: 'sticky.read', toolVersion: 1, arguments: readArgs }]),
                        ...(mode === 'read-only'
                          ? []
                          : [{ toolId: action, toolVersion: 1, arguments: writeArgs }]),
                      ],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        const outside = {
          id: 'outside',
          notebookId: 'nb',
          text: 'UNSELECTED_STICKY_SECRET',
          ...geometry,
          fontSize: 14,
          createdAt: 1,
          updatedAt: 1,
        };
        const media = { ...outside, id: 'media', imagePath: 'C:\\private\\secret.png' };
        const initial = {
          version: 1,
          notebooks: [
            { id: 'nb', name: 'Selected notebook', createdAt: 1 },
            { id: 'other', name: 'other', createdAt: 1 },
          ],
          notes: [],
          tasks: [
            {
              id: 'private-task',
              notebookId: 'nb',
              text: 'PRIVATE_TASK',
              done: false,
              createdAt: 1,
            },
          ],
          stickies: [
            {
              id: 'chosen',
              notebookId: 'nb',
              text: originalText,
              ...geometry,
              fontSize: 14,
              createdAt: 1,
              updatedAt: 1,
            },
            outside,
            media,
          ],
          images: [{ id: 'image', filePath: 'C:\\private\\secret.mp4' }],
          viewports: { nb: { panX: 10, panY: 20, zoom: 0.5 } },
        };
        settings.set('notebook.state', initial);
        const read = () => settings.get('notebook.state') as typeof initial;
        const assistant = await f.assistant(),
          config = await assistant({
            action: 'model.save',
            workspaceId: 'default',
            expectedRevision: null,
            settings: {
              endpoint: `http://127.0.0.1:${address.port}/v1/`,
              model: 'fixture',
              allowLoopbackHttp: true,
              maxOutputTokens: 128,
              timeoutMs: 1000,
            },
            credential: 'synthetic',
          });
        if (!config.ok) throw Error(config.code);
        expect(config.data.stickies!.some((item) => item.id === 'media')).toBe(false);
        const selected = config.data.stickies!.find((item) => item.id === 'chosen')!,
          parent = config.data.notebooks!.find((item) => item.id === 'nb')!;
        const input = {
          ...f.input,
          targetKind: mode === 'create' ? ('canvas' as const) : ('sticky' as const),
          folderId: mode === 'create' ? parent.id : selected.id,
          folderRevision: mode === 'create' ? parent.revision : selected.revision,
          ...(mode === 'create'
            ? {}
            : {
                notebookId: 'nb',
                noteSnapshotRevision: selected.snapshotRevision,
                stickyConsent: true as const,
              }),
          modelRevision: config.data.model!.revision,
          goal: 'Apply only the selected text sticky operation',
        };
        if (mode !== 'create') {
          expect(await f.request({ ...input, stickyConsent: undefined })).toMatchObject({
            ok: false,
            code: 'PERMISSION_DENIED',
          });
          expect(
            await f.request({ ...input, folderId: 'media', idempotencyKey: randomUUID() }),
          ).toMatchObject({ ok: false, code: 'NO_FOLDER' });
          expect(
            await f.request({ ...input, notebookId: 'other', idempotencyKey: randomUUID() }),
          ).toMatchObject({ ok: false, code: 'NO_FOLDER' });
        }
        const pending = f.request(input),
          ticket = await vi.waitFor(async () => {
            const current = await assistant({ action: 'context' });
            if (!current.ok || !current.data.outbound) throw Error('waiting');
            return current.data.outbound;
          });
        expect(requests).toBe(0);
        expect(read().stickies).toEqual(initial.stickies);
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: true,
        });
        const prepared = await pending;
        if (!prepared.ok) throw Error(prepared.code);
        expect(requests).toBe(1);
        expect(read().stickies).toEqual(initial.stickies);
        if (mode === 'read-only') {
          expect(prepared.data.tasks[0]).toMatchObject({ state: 'completed', approval: null });
          return;
        }
        expect(prepared.data.tasks[0]!.approval).toBeNull();
        const current = await assistant({ action: 'context' });
        if (!current.ok) throw Error(current.code);
        const task = current.data.tasks[0]!;
        expect(task.approval).toMatchObject({
          kind:
            mode === 'create' ? 'sticky-create' : mode === 'move' ? 'sticky-move' : 'sticky-update',
          valid: true,
          content: mode === 'move' ? originalText : 'Approved sticky',
          afterGeometry: mode === 'move' || mode === 'create' ? targetGeometry : geometry,
        });
        if (mode !== 'create')
          expect(task.approval).toMatchObject({
            beforeContent: originalText,
            beforeGeometry: geometry,
          });
        if (mode === 'stale') {
          settings.set('notebook.state', {
            ...read(),
            stickies: read().stickies.map((item) =>
              item.id === 'chosen' ? { ...item, x: 500 } : item,
            ),
          });
          expect(await assistant({ action: 'context' })).toMatchObject({
            ok: true,
            data: { tasks: [{ approval: { valid: false, beforeContent: '' } }] },
          });
        }
        if (mode === 'prepare-race' || mode === 'ack-lost' || mode === 'changed-after-commit') {
          const handle = h.journal!.handle.bind(h.journal!);
          let interrupt = true;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && interrupt && mode !== 'prepare-race') {
              interrupt = false;
              throw Error('ACK_LOST');
            }
            const result = handle(action);
            if (action.action === 'prepare' && mode === 'prepare-race')
              settings.set('notebook.state', { ...read(), marker: 'during prepare' });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(read().stickies[0]).toMatchObject({ text: originalText, x: 500 });
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (mode === 'prepare-race' || mode === 'ack-lost' || mode === 'changed-after-commit') {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          if (mode === 'changed-after-commit')
            settings.set('notebook.state', {
              ...read(),
              stickies: read().stickies.map((item) =>
                item.id === 'chosen' ? { ...item, text: 'later user edit' } : item,
              ),
            });
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: { tasks: [{ state: mode === 'ack-lost' ? 'completed' : 'paused' }] },
          });
        } else
          expect(approved.data.tasks[0]).toMatchObject({
            state: 'completed',
            stickyResult: { action },
          });
        expect(read().stickies.slice(1, 3)).toEqual([outside, media]);
        expect(read().images).toEqual(initial.images);
        expect(read().tasks).toEqual(initial.tasks);
        expect(read().viewports).toEqual(initial.viewports);
        if (mode === 'create') {
          expect(read().stickies).toHaveLength(4);
          expect(read().stickies[3]).toMatchObject({
            text: 'Approved sticky',
            ...targetGeometry,
            fontSize: 14,
          });
          expect(await f.request(input)).toMatchObject({
            ok: true,
            data: { tasks: [{ state: 'completed' }] },
          });
          expect(read().stickies).toHaveLength(4);
        } else {
          expect(read().stickies).toHaveLength(3);
          expect(read().stickies[0]).toMatchObject({
            ...(mode === 'move' ? targetGeometry : geometry),
            text:
              mode === 'changed-after-commit'
                ? 'later user edit'
                : mode === 'move' || mode === 'prepare-race'
                  ? originalText
                  : 'Approved sticky',
          });
        }
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'update',
    'complete',
    'reopen',
    'noop',
    'same-text',
    'read-only',
    'stale',
    'ack-lost',
    'prepare-race',
    'changed-after-commit',
  ] as const)(
    'controls exact selected task reading and one approved mutation: %s',
    async (mode) => {
      const f = await fixture();
      let requests = 0,
        undo: (() => void) | undefined;
      const originalText = 'SELECTED_TASK_BODY '.repeat(20).trim(),
        originalDone = mode === 'reopen' || mode === 'noop';
      const writeTool =
        mode === 'complete' || mode === 'reopen' || mode === 'noop'
          ? 'task.complete'
          : 'task.update';
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          requests++;
          expect(body).not.toContain('UNSELECTED_TASK_SECRET');
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as {
            selectedTask: {
              resource: object;
              notebookId: string;
              snapshotRevision: string;
              text: string;
              done: boolean;
            };
          };
          expect(input.selectedTask.text).toBe(originalText);
          expect(input.selectedTask.done).toBe(originalDone);
          const resource = input.selectedTask.resource,
            notebookId = input.selectedTask.notebookId;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: [
                        {
                          toolId: 'task.read',
                          toolVersion: 1,
                          arguments: { resource, notebookId },
                        },
                        ...(mode === 'read-only'
                          ? []
                          : [
                              {
                                toolId: writeTool,
                                toolVersion: 1,
                                arguments: {
                                  resource,
                                  notebookId,
                                  expectedSnapshotRevision: input.selectedTask.snapshotRevision,
                                  ...(writeTool === 'task.complete'
                                    ? { done: mode !== 'reopen' }
                                    : {
                                        text:
                                          mode === 'same-text'
                                            ? originalText.trim()
                                            : 'Approved revised task',
                                      }),
                                },
                              },
                            ]),
                      ],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        settings.set('notebook.state', {
          version: 1,
          notebooks: [
            { id: 'nb', name: 'Selected notebook', createdAt: 1 },
            { id: 'other', name: 'Other notebook', createdAt: 1 },
          ],
          notes: [],
          tasks: [
            {
              id: 'chosen',
              notebookId: 'nb',
              text: originalText,
              done: originalDone,
              createdAt: 1,
            },
            {
              id: 'outside',
              notebookId: 'other',
              text: 'UNSELECTED_TASK_SECRET',
              done: false,
              createdAt: 1,
            },
          ],
          stickies: [],
          images: [],
        });
        const assistant = await f.assistant(),
          config = await assistant({
            action: 'model.save',
            workspaceId: 'default',
            expectedRevision: null,
            settings: {
              endpoint: `http://127.0.0.1:${address.port}/v1/`,
              model: 'fixture',
              allowLoopbackHttp: true,
              maxOutputTokens: 128,
              timeoutMs: 1000,
            },
            credential: 'synthetic',
          });
        if (!config.ok) throw Error(config.code);
        const item = config.data.taskItems!.find((item) => item.id === 'chosen')!;
        const input = {
          ...f.input,
          targetKind: 'task-item' as const,
          folderId: item.id,
          folderRevision: item.revision,
          notebookId: item.notebookId,
          noteSnapshotRevision: item.snapshotRevision,
          taskConsent: true as const,
          modelRevision: config.data.model!.revision,
          goal: 'Edit only the explicitly selected task',
        };
        expect(await f.request({ ...input, taskConsent: undefined })).toMatchObject({
          ok: false,
          code: 'PERMISSION_DENIED',
        });
        expect(
          await f.request({ ...input, notebookId: 'other', idempotencyKey: randomUUID() }),
        ).toMatchObject({ ok: false, code: 'NO_FOLDER' });
        expect(requests).toBe(0);
        const pending = f.request(input);
        const ticket = await vi.waitFor(async () => {
          const current = await assistant({ action: 'context' });
          if (!current.ok || !current.data.outbound) throw Error('waiting');
          return current.data.outbound;
        });
        expect(requests).toBe(0);
        expect(ticket.body).toContain(originalText);
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: true,
        });
        const prepared = await pending;
        if (!prepared.ok) throw Error(prepared.code);
        const read = () =>
          settings.get('notebook.state') as {
            tasks: { id: string; text: string; done: boolean }[];
          };
        expect(read().tasks[0]).toMatchObject({ text: originalText, done: originalDone });
        if (mode === 'read-only') {
          expect(prepared.data.tasks[0]).toMatchObject({ state: 'completed', approval: null });
          return;
        }
        expect(prepared.data.tasks[0]!.approval).toBeNull();
        const current = await assistant({ action: 'context' });
        if (!current.ok) throw Error(current.code);
        const task = current.data.tasks[0]!;
        expect(task.approval).toMatchObject({
          kind: writeTool === 'task.update' ? 'task-update' : 'task-complete',
          beforeContent: originalText,
          beforeDone: originalDone,
          afterDone: writeTool === 'task.complete' ? mode !== 'reopen' : originalDone,
          valid: true,
        });
        if (mode === 'stale') {
          settings.set('notebook.state', { ...read(), marker: 'concurrent' });
          expect(await assistant({ action: 'context' })).toMatchObject({
            ok: true,
            data: { tasks: [{ approval: { valid: false, beforeContent: '' } }] },
          });
        }
        if (mode === 'prepare-race' || mode === 'ack-lost' || mode === 'changed-after-commit') {
          const handle = h.journal!.handle.bind(h.journal!);
          let interrupt = true;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && interrupt && mode !== 'prepare-race') {
              interrupt = false;
              throw Error('ACK_LOST');
            }
            const result = handle(action);
            if (action.action === 'prepare' && mode === 'prepare-race')
              settings.set('notebook.state', { ...read(), marker: 'during wait' });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(read().tasks[0]!.text).toBe(originalText);
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (mode === 'ack-lost' || mode === 'prepare-race' || mode === 'changed-after-commit') {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          if (mode === 'changed-after-commit')
            settings.set('notebook.state', {
              ...read(),
              tasks: read().tasks.map((item) =>
                item.id === 'chosen' ? { ...item, text: 'later user edit' } : item,
              ),
            });
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: { tasks: [{ state: mode === 'ack-lost' ? 'completed' : 'paused' }] },
          });
        } else
          expect(approved.data.tasks[0]).toMatchObject({
            state: 'completed',
            taskItemChanged: { taskId: 'chosen', action: writeTool },
          });
        expect(read().tasks).toHaveLength(2);
        expect(read().tasks[1]).toMatchObject({
          id: 'outside',
          text: 'UNSELECTED_TASK_SECRET',
          done: false,
        });
        expect(read().tasks[0]).toMatchObject({
          text:
            mode === 'changed-after-commit'
              ? 'later user edit'
              : mode === 'prepare-race' || writeTool === 'task.complete'
                ? originalText
                : mode === 'same-text'
                  ? originalText.trim()
                  : 'Approved revised task',
          done: writeTool === 'task.complete' ? mode !== 'reopen' : originalDone,
        });
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'update',
    'read-only',
    'stale',
    'ack-lost',
    'prepare-race',
    'changed-after-commit',
  ] as const)(
    'reads only a consented note and guards the exact approved update: %s',
    async (mode) => {
      const f = await fixture();
      let requests = 0,
        undo: (() => void) | undefined;
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          requests++;
          expect(body).toContain('EXPLICIT_SELECTED_BODY');
          expect(body).not.toContain('UNSELECTED_PRIVATE_BODY');
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as {
            contextRefs: { resourceType: string }[];
            selectedNote: { resource: unknown; notebookId: string; snapshotRevision: string };
          };
          const selected = input.selectedNote;
          const read = {
            toolId: 'note.read',
            toolVersion: 1,
            arguments: { resource: selected.resource, notebookId: selected.notebookId },
          };
          const update = {
            toolId: 'note.update',
            toolVersion: 1,
            arguments: {
              resource: selected.resource,
              notebookId: selected.notebookId,
              expectedSnapshotRevision: selected.snapshotRevision,
              title: 'Revised title',
              content: 'Approved revised body',
            },
          };
          const page = {
            toolId: 'page.read',
            toolVersion: 1,
            arguments: { resource: input.contextRefs.find((ref) => ref.resourceType === 'tab') },
          };
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: mode === 'read-only' ? [read] : [page, read, update],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        settings.set('notebook.state', {
          version: 1,
          notebooks: [{ id: 'nb', name: 'Chosen notebook' }],
          notes: [
            {
              id: 'selected',
              notebookId: 'nb',
              title: 'Original title',
              content: 'EXPLICIT_SELECTED_BODY',
              updatedAt: 1,
            },
            {
              id: 'unselected',
              notebookId: 'nb',
              title: 'Other title',
              content: 'UNSELECTED_PRIVATE_BODY',
              updatedAt: 1,
            },
          ],
          tasks: [],
          stickies: [],
          images: [],
        });
        const current = () =>
          settings.get('notebook.state') as { notes: { id: string; content: string }[] };
        const selectedBody = () => current().notes.find((note) => note.id === 'selected')!.content;
        const assistant = await f.assistant();
        const config = await assistant({
          action: 'model.save',
          workspaceId: 'default',
          expectedRevision: null,
          settings: {
            endpoint: `http://127.0.0.1:${address.port}/v1/`,
            model: 'fixture',
            allowLoopbackHttp: true,
            maxOutputTokens: 128,
            timeoutMs: 1000,
          },
          credential: 'synthetic',
        });
        if (!config.ok) throw Error(config.code);
        const target = config.data.notes!.find((note) => note.id === 'selected')!;
        const send = {
          ...f.input,
          targetKind: 'note' as const,
          folderId: target.id,
          folderRevision: target.revision,
          notebookId: target.notebookId,
          noteSnapshotRevision: target.snapshotRevision,
          noteConsent: true as const,
          modelRevision: config.data.model!.revision,
          goal: 'Revise only the explicitly selected note',
        };
        expect(await f.request({ ...send, noteConsent: undefined })).toMatchObject({
          ok: false,
          code: 'PERMISSION_DENIED',
        });
        expect(requests).toBe(0);
        const pending = f.request(send);
        const ticket = await vi.waitFor(async () => {
          const response = await assistant({ action: 'context' });
          if (!response.ok || !response.data.outbound) throw Error('waiting');
          return response.data.outbound;
        });
        expect(ticket.body).toContain('EXPLICIT_SELECTED_BODY');
        expect(ticket.body).not.toContain('UNSELECTED_PRIVATE_BODY');
        expect(requests).toBe(0);
        expect(selectedBody()).toBe('EXPLICIT_SELECTED_BODY');
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: true,
        });
        const planned = await pending;
        expect(JSON.stringify(planned)).not.toContain('EXPLICIT_SELECTED_BODY');
        const ready = await assistant({ action: 'context' });
        if (!ready.ok) throw Error(ready.code);
        const task = ready.data.tasks[0]!;
        if (mode === 'read-only') {
          expect(task.state).toBe('completed');
          expect(selectedBody()).toBe('EXPLICIT_SELECTED_BODY');
          return;
        }
        expect(task.approval).toMatchObject({
          kind: 'note-update',
          beforeTitle: 'Original title',
          beforeContent: 'EXPLICIT_SELECTED_BODY',
          title: 'Revised title',
          content: 'Approved revised body',
          valid: true,
        });
        expect(selectedBody()).toBe('EXPLICIT_SELECTED_BODY');
        const change = (content: string) =>
          settings.set('notebook.state', {
            ...current(),
            notes: current().notes.map((note) =>
              note.id === 'selected' ? { ...note, content } : note,
            ),
          });
        if (mode === 'stale') {
          change('Concurrent user edit');
          const invalid = await assistant({ action: 'context' });
          expect(invalid).toMatchObject({
            ok: true,
            data: { tasks: [{ approval: { valid: false, beforeContent: '' } }] },
          });
        }
        if (['ack-lost', 'changed-after-commit', 'prepare-race'].includes(mode)) {
          const original = h.journal!.handle.bind(h.journal!);
          let interrupted = false;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && mode !== 'prepare-race' && !interrupted) {
              interrupted = true;
              throw Error('ACK_LOST');
            }
            const result = original(action);
            if (action.action === 'prepare' && mode === 'prepare-race')
              settings.set('notebook.state', { ...current(), marker: 'new snapshot' });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(selectedBody()).toBe('Concurrent user edit');
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (mode === 'update')
          expect(approved.data.tasks[0]).toMatchObject({ state: 'completed', noteUpdated: true });
        else {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          if (mode === 'changed-after-commit') change('Later user edit');
          const checked = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(checked).toMatchObject({
            ok: true,
            data: { tasks: [{ state: mode === 'ack-lost' ? 'completed' : 'paused' }] },
          });
        }
        expect(selectedBody()).toBe(
          mode === 'prepare-race'
            ? 'EXPLICIT_SELECTED_BODY'
            : mode === 'changed-after-commit'
              ? 'Later user edit'
              : 'Approved revised body',
        );
        expect(current().notes).toHaveLength(2);
        expect(current().notes.find((note) => note.id === 'unselected')!.content).toBe(
          'UNSELECTED_PRIVATE_BODY',
        );
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'approved',
    'stale',
    'journal-interrupted',
    'prepare-race',
    'task-approved',
    'task-stale',
    'task-journal-interrupted',
    'task-prepare-race',
    'task-changed-after-commit',
  ] as const)(
    'creates a note or task only after independent approval and reconciles without replay: %s',
    async (variant) => {
      const taskCreation = variant.startsWith('task-'),
        mode = variant.replace('task-', '');
      const f = await fixture();
      let requests = 0;
      let undo: (() => void) | undefined;
      const server = createServer((req, res) => {
        requests++;
        let body = '';
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          expect(body).not.toContain('PRIVATE_EXISTING_NOTE');
          expect(body).not.toContain('PRIVATE_EXISTING_TASK');
          const input = JSON.parse(
            (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content,
          ) as { contextRefs: { resourceType: string }[] };
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      schemaVersion: 1,
                      steps: [
                        {
                          toolId: taskCreation ? 'task.create' : 'note.create',
                          toolVersion: 1,
                          arguments: {
                            resource: input.contextRefs.find(
                              (ref) =>
                                ref.resourceType === (taskCreation ? 'task-list' : 'notebook'),
                            ),
                            ...(taskCreation
                              ? { text: 'Explicit task content' }
                              : { title: 'Approved note', content: 'Explicit user content' }),
                          },
                        },
                      ],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const settings = f.ctx.settingsManager;
        settings.set('notebook.state', {
          version: 1,
          notebooks: [{ id: 'nb', name: 'Selected notebook', createdAt: 1 }],
          notes: [
            { id: 'existing', notebookId: 'nb', title: 'old', content: 'PRIVATE_EXISTING_NOTE' },
          ],
          tasks: taskCreation
            ? [
                {
                  id: 'old-task',
                  notebookId: 'nb',
                  text: 'PRIVATE_EXISTING_TASK',
                  done: false,
                  createdAt: 1,
                },
              ]
            : [],
          stickies: [],
          images: [],
        });
        const count = () =>
          (settings.get('notebook.state') as { notes: unknown[]; tasks: unknown[] })[
            taskCreation ? 'tasks' : 'notes'
          ].length;
        const assistant = await f.assistant();
        const config = await assistant({
          action: 'model.save',
          workspaceId: 'default',
          expectedRevision: null,
          settings: {
            endpoint: `http://127.0.0.1:${address.port}/v1/`,
            model: 'fixture',
            allowLoopbackHttp: true,
            maxOutputTokens: 128,
            timeoutMs: 1000,
          },
          credential: 'synthetic',
        });
        if (!config.ok) throw Error(config.code);
        const target = config.data.notebooks![0]!;
        const sendInput = {
          ...f.input,
          targetKind: taskCreation ? ('tasks' as const) : ('notebook' as const),
          folderId: target.id,
          folderRevision: target.revision,
          modelRevision: config.data.model!.revision,
          goal: taskCreation
            ? 'Create one task with explicit task content'
            : 'Create a note from explicit user content',
        };
        if (taskCreation)
          expect(await f.request({ ...sendInput, modelRevision: undefined })).toMatchObject({
            ok: false,
            code: 'UNSUPPORTED_GOAL',
          });
        const pending = f.request(sendInput);
        const ticket = await vi.waitFor(async () => {
          const current = await assistant({ action: 'context' });
          if (!current.ok || !current.data.outbound) throw Error('waiting');
          return current.data.outbound;
        });
        expect(count()).toBe(1);
        expect(requests).toBe(0);
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve: true,
        });
        const prepared = await pending;
        expect(requests).toBe(1);
        if (!prepared.ok) throw Error(prepared.code);
        const task = prepared.data.tasks[0]!;
        expect(task.approval).toMatchObject({
          kind: taskCreation ? 'task' : 'note',
          title: taskCreation ? '新增任务（未完成）' : 'Approved note',
          content: taskCreation ? 'Explicit task content' : 'Explicit user content',
          folder: 'Selected notebook',
        });
        expect(count()).toBe(1);
        if (mode === 'stale')
          settings.set('notebook.state', {
            ...(settings.get('notebook.state') as object),
            marker: 'another UI save',
          });
        if (taskCreation && mode === 'stale') {
          const current = await assistant({ action: 'context' });
          expect(current).toMatchObject({
            ok: true,
            data: { tasks: [{ approval: { valid: false } }] },
          });
        }
        if (mode === 'prepare-race') {
          const original = h.journal!.handle.bind(h.journal!);
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            const result = original(action);
            if (action.action === 'prepare')
              settings.set('notebook.state', {
                ...(settings.get('notebook.state') as object),
                marker: 'changed during journal wait',
              });
            return result;
          });
          undo = () => spy.mockRestore();
        }
        if (mode === 'journal-interrupted' || mode === 'changed-after-commit') {
          const original = h.journal!.handle.bind(h.journal!);
          let interrupt = true;
          const spy = vi.spyOn(h.journal!, 'handle').mockImplementation((action) => {
            if (action.action === 'commit' && interrupt) {
              interrupt = false;
              throw Error('HOST_ACK_LOST');
            }
            return original(action);
          });
          undo = () => spy.mockRestore();
        }
        const approved = await assistant({
          action: 'approve',
          workspaceId: 'default',
          taskId: task.id,
          expectedRevision: task.revision,
          approvalId: task.approval!.id,
          approvalRevision: task.approval!.revision,
          idempotencyKey: randomUUID(),
        });
        if (mode === 'stale') {
          expect(approved).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
          expect(count()).toBe(1);
          return;
        }
        if (!approved.ok) throw Error(approved.code);
        if (mode === 'prepare-race') {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          expect(count()).toBe(1);
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: { tasks: [{ state: 'paused', unknown: true }] },
          });
          expect(count()).toBe(1);
          return;
        }
        expect(count()).toBe(2);
        if (taskCreation) {
          const state = settings.get('notebook.state') as {
            tasks: { id: string; text: string; done: boolean }[];
            notes: { content: string }[];
          };
          expect(state.tasks[0]).toMatchObject({
            id: 'old-task',
            text: 'PRIVATE_EXISTING_TASK',
            done: false,
          });
          expect(state.tasks[1]).toMatchObject({ text: 'Explicit task content', done: false });
          expect(state.notes[0]!.content).toBe('PRIVATE_EXISTING_NOTE');
          if (mode === 'changed-after-commit')
            settings.set('notebook.state', {
              ...state,
              tasks: state.tasks.map((item) =>
                item.id === 'old-task' ? item : { ...item, text: 'later user edit' },
              ),
            });
        }
        if (mode === 'journal-interrupted' || mode === 'changed-after-commit') {
          expect(approved.data.tasks[0]).toMatchObject({ state: 'paused', unknown: true });
          undo!();
          undo = undefined;
          const reconciled = await assistant({
            action: 'reconcile',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: approved.data.tasks[0]!.revision,
          });
          expect(reconciled).toMatchObject({
            ok: true,
            data: {
              tasks: [
                {
                  ...(mode === 'changed-after-commit'
                    ? { state: 'paused', unknown: true }
                    : {
                        state: 'completed',
                        ...(taskCreation
                          ? { taskItemResult: { text: 'Explicit task content' } }
                          : { noteCreated: true }),
                      }),
                },
              ],
            },
          });
          expect(count()).toBe(2);
          if (mode === 'changed-after-commit')
            expect(
              (settings.get('notebook.state') as { tasks: { text: string }[] }).tasks[1]!.text,
            ).toBe('later user edit');
        } else
          expect(approved.data.tasks[0]).toMatchObject({
            state: 'completed',
            ...(taskCreation
              ? { taskItemResult: { text: 'Explicit task content', notebook: 'Selected notebook' } }
              : { noteCreated: true }),
          });
        if (taskCreation && mode === 'approved') {
          const repeated = await f.request(sendInput);
          expect(repeated).toMatchObject({ ok: true, data: { tasks: [{ state: 'completed' }] } });
          expect(count()).toBe(2);
          expect(requests).toBe(1);
          expect(await f.request({ ...sendInput, targetKind: 'notebook' })).toMatchObject({
            ok: false,
            code: 'IDEMPOTENCY_CONFLICT',
          });
        }
      } finally {
        undo?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await f.cleanup();
      }
    },
  );
  it('exports and restores only through the assistant and excludes deleted IDs from old backups', async () => {
    const f = await fixture();
    try {
      const assistant = await f.assistant();
      expect(await f.request({ action: 'memory.export', workspaceId: 'default' })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      const saved = await assistant({
        action: 'memory.save',
        workspaceId: 'default',
        expectedRevision: 0,
        content: 'forget this',
        confirmed: true,
      });
      if (!saved.ok) throw Error(saved.code);
      const exported = await assistant({ action: 'memory.export', workspaceId: 'default' });
      if (!exported.ok) throw Error(exported.code);
      const backup = exported.data.memoryBackup!;
      await assistant({
        action: 'memory.delete',
        workspaceId: 'default',
        expectedRevision: 1,
        memoryId: saved.data.memory!.items[0]!.id,
        confirmed: true,
      });
      expect(
        await assistant({
          action: 'memory.restore',
          workspaceId: 'default',
          expectedRevision: 2,
          backup,
          confirmed: true,
        }),
      ).toMatchObject({ ok: true, data: { memory: { revision: 3, items: [] } } });
    } finally {
      await f.cleanup();
    }
  });
  it('quarantines legacy unprotected memory until explicit discard, then starts a new protected generation', async () => {
    const f = await fixture();
    try {
      f.ctx.storageLayer!.mainStore.set('erya.memory.v1.default', {
        revision: 1,
        items: [
          {
            id: randomUUID(),
            content: 'untrusted old record',
            confirmedAt: 1,
            source: 'user-confirmed',
          },
        ],
      });
      const assistant = await f.assistant();
      expect(await assistant({ action: 'context' })).toMatchObject({
        ok: true,
        data: { memoryGuardBlocked: true },
      });
      expect(
        await f.request({ action: 'memory.startFresh', workspaceId: 'default', confirmed: true }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(
        await assistant({ action: 'memory.startFresh', workspaceId: 'default', confirmed: true }),
      ).toMatchObject({
        ok: true,
        data: { memoryGuardBlocked: false, memory: { revision: 2, items: [] } },
      });
    } finally {
      await f.cleanup();
    }
  });
  it('restricts confirmed memory to trusted assistant and workspace with stale-write protection', async () => {
    const f = await fixture();
    try {
      const req = {
        action: 'memory.save' as const,
        workspaceId: 'default',
        expectedRevision: 0,
        content: 'explicit preference',
        confirmed: true as const,
      };
      expect(await f.request(req)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const assistant = await f.assistant();
      expect(await assistant({ ...req, workspaceId: 'foreign' })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      const saved = await assistant(req);
      if (!saved.ok) throw Error(saved.code);
      expect(saved.data.memory?.items[0]?.content).toBe(req.content);
      expect(
        await f.request({
          action: 'memory.select',
          workspaceId: 'default',
          selection: { revision: 1, ids: [saved.data.memory!.items[0]!.id] },
          confirmed: true,
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await f.request({ action: 'context' })).not.toHaveProperty('data.memory.items');
      expect(await assistant(req)).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      expect(
        await assistant({
          action: 'memory.delete',
          workspaceId: 'default',
          expectedRevision: 1,
          memoryId: saved.data.memory!.items[0]!.id,
          confirmed: true,
        }),
      ).toMatchObject({ ok: true, data: { memory: { revision: 2, items: [] } } });
    } finally {
      await f.cleanup();
    }
  });
  it.each([
    'cancel',
    'change',
    'navigate',
    'memory-delete',
    'memory-revoke',
    'memory-correct',
    'memory-expire',
  ] as const)(
    'invalidates outstanding outbound consent after %s without dispatch',
    async (mode) => {
      const f = await fixture();
      try {
        const assistant = await f.assistant();
        const settings = {
          endpoint: 'http://127.0.0.1:9/v1/',
          model: 'fixture',
          allowLoopbackHttp: true,
          maxOutputTokens: 128,
          timeoutMs: 1000,
        };
        const saved = await assistant({
          action: 'model.save',
          workspaceId: 'default',
          expectedRevision: null,
          settings,
          credential: 'synthetic',
        });
        if (!saved.ok) throw Error(saved.code);
        const mem = await assistant({
          action: 'memory.save',
          workspaceId: 'default',
          expectedRevision: 0,
          content: 'selected-preference',
          expiresAt: Date.now() + 10000,
          confirmed: true,
        });
        if (!mem.ok) throw Error(mem.code);
        const memoryId = mem.data.memory!.items[0]!.id;
        await assistant({
          action: 'memory.select',
          workspaceId: 'default',
          selection: { revision: 1, ids: [memoryId] },
          confirmed: true,
        });
        const pending = f.request({ ...f.input, modelRevision: saved.data.model!.revision });
        const snapshot = await vi.waitFor(async () => {
          const c = await assistant({ action: 'context' });
          if (!c.ok || !c.data.outbound) throw Error('waiting');
          return c.data;
        });
        expect(snapshot.outbound!.body).toContain('selected-preference');
        expect(await f.request({ action: 'context' })).toMatchObject({
          ok: true,
          data: { outbound: null },
        });
        if (mode === 'memory-expire') {
          const later = Date.now() + 20000;
          vi.spyOn(Date, 'now').mockReturnValue(later);
        } else if (mode === 'memory-correct')
          await assistant({
            action: 'memory.correct',
            workspaceId: 'default',
            expectedRevision: 1,
            memoryId,
            content: 'corrected-preference',
            expiresAt: null,
            confirmed: true,
          });
        else if (mode === 'memory-delete')
          await assistant({
            action: 'memory.delete',
            workspaceId: 'default',
            expectedRevision: 1,
            memoryId,
            confirmed: true,
          });
        else if (mode === 'memory-revoke')
          await assistant({
            action: 'memory.select',
            workspaceId: 'default',
            selection: { revision: 1, ids: [] },
            confirmed: true,
          });
        else if (mode === 'cancel')
          await assistant({
            action: 'cancel',
            workspaceId: 'default',
            taskId: snapshot.tasks[0]!.id,
            expectedRevision: snapshot.tasks[0]!.revision,
          });
        else if (mode === 'navigate') f.page.emit('did-start-navigation', { isMainFrame: true });
        else
          await assistant({
            action: 'model.save',
            workspaceId: 'default',
            expectedRevision: saved.data.model!.revision,
            settings: { ...settings, model: 'new' },
            credential: 'replacement',
          });
        const result = await pending;
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.data.tasks[0]!.state).toBe(mode === 'cancel' ? 'cancelled' : 'failed');
        expect(f.manager.search('Synthetic page')).toHaveLength(0);
        expect(
          await assistant({
            action: 'outbound.decide',
            workspaceId: 'default',
            ticketId: snapshot.outbound!.ticketId,
            payloadHash: snapshot.outbound!.payloadHash,
            approve: true,
          }),
        ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      } finally {
        vi.restoreAllMocks();
        await f.cleanup();
      }
    },
  );
  it('restricts model settings to the assistant and separates outbound approval from actual writes', async () => {
    const f = await fixture();
    let requests = 0;
    const received: string[] = [];
    const server = createServer((req, res) => {
      requests++;
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        received.push(body);
        const p = JSON.parse(body) as { messages: { content: string }[] };
        const content = JSON.parse(p.messages[1]!.content) as {
          contextRefs: { resourceType: string }[];
          page: { title: string; url: string };
        };
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    schemaVersion: 1,
                    steps: [
                      {
                        toolId: 'bookmark.create',
                        toolVersion: 1,
                        arguments: {
                          resource: content.contextRefs.find(
                            (r) => r.resourceType === 'bookmark-folder',
                          ),
                          title: content.page.title,
                          url: content.page.url,
                        },
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('server');
    try {
      const assistant = await f.assistant();
      const save = {
        action: 'model.save' as const,
        workspaceId: 'default',
        expectedRevision: null,
        settings: {
          endpoint: `http://127.0.0.1:${addr.port}/v1/`,
          model: 'fixture',
          allowLoopbackHttp: true,
          maxOutputTokens: 128,
          timeoutMs: 1000,
        },
        credential: 'synthetic-key',
      };
      expect(await f.request(save)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const saved = await assistant(save);
      if (!saved.ok) throw Error(saved.code);
      expect(saved.data.model).toBeTruthy();
      expect(requests).toBe(0);
      const mem = await assistant({
        action: 'memory.save',
        workspaceId: 'default',
        expectedRevision: 0,
        content: 'use-this-memory',
        confirmed: true,
      });
      if (!mem.ok) throw Error(mem.code);
      await assistant({
        action: 'memory.save',
        workspaceId: 'default',
        expectedRevision: 1,
        content: 'never-send-unselected',
        confirmed: true,
      });
      await assistant({
        action: 'memory.select',
        workspaceId: 'default',
        selection: { revision: 2, ids: [mem.data.memory!.items[0]!.id] },
        confirmed: true,
      });
      const pending = f.request({
        ...f.input,
        goal: '请收藏此页',
        modelRevision: saved.data.model!.revision,
      });
      const ticket = await vi.waitFor(async () => {
        const c = await assistant({ action: 'context' });
        if (!c.ok || !c.data.outbound) throw Error('waiting for outbound ticket');
        return c.data.outbound;
      });
      expect(requests).toBe(0);
      const decision = {
        action: 'outbound.decide' as const,
        workspaceId: 'default',
        ticketId: ticket.ticketId,
        payloadHash: ticket.payloadHash,
        approve: true,
      };
      expect(await f.request(decision)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await assistant({ ...decision, payloadHash: 'b'.repeat(64) })).toMatchObject({
        ok: false,
        code: 'REVISION_CONFLICT',
      });
      await assistant(decision);
      const waiting = await pending;
      if (!waiting.ok) throw Error(waiting.code);
      expect(requests).toBe(1);
      expect(received[0]).toContain('use-this-memory');
      expect(received[0]).not.toContain('never-send-unselected');
      expect(waiting.data.reportedTokens).toBe(3);
      expect(f.manager.search('Synthetic page')).toHaveLength(0);
      const task = waiting.data.tasks[0]!;
      expect(task.state).toBe('awaiting_approval');
      await assistant({
        action: 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      expect(f.manager.search('Synthetic page')).toHaveLength(1);
      expect(await assistant(decision)).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      const refreshed = await assistant({ action: 'context' });
      if (!refreshed.ok) throw Error(refreshed.code);
      const again = f.request({
        ...f.input,
        folderRevision: refreshed.data.folders.find((folder) => folder.id === f.input.folderId)!
          .revision,
        idempotencyKey: randomUUID(),
        modelRevision: saved.data.model!.revision,
      });
      const next = await vi.waitFor(async () => {
        const c = await assistant({ action: 'context' });
        if (!c.ok || !c.data.outbound) throw Error('waiting');
        return c.data.outbound;
      });
      expect(next.body).not.toContain('use-this-memory');
      await assistant({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: next.ticketId,
        payloadHash: next.payloadHash,
        approve: false,
      });
      await again;
      expect(requests).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await f.cleanup();
    }
  });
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
