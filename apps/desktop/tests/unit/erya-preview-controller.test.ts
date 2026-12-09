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
import { MailCollaboration } from '../../src/main/mail/collaboration';
import { MailStorage } from '../../src/main/mail/mail-storage';
import type { MailManager } from '../../src/main/mail/mail-manager';
import type { MailAccountRecord } from '../../src/main/mail/types';
import type { ImapMessageSummary } from '../../src/main/mail/imap-client';
import { CalendarService } from '../../src/main/calendar/service';
import { CalendarRepository } from '../../src/main/calendar/repository';
import { calendarEventInputSchema } from '@urchin/ipc-contract';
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
  app: { on: () => undefined, off: () => undefined },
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
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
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
      conversations: (a: Parameters<EryaJournalStore['conversation']>[0]) =>
        Promise.resolve().then(
          () =>
            h.journal!.conversation(
              a,
            ) as import('../../src/main/erya/conversation-contract').ConversationSummary[],
        ),
      conversation: (a: Parameters<EryaJournalStore['conversation']>[0]) =>
        Promise.resolve().then(
          () =>
            h.journal!.conversation(a) as
              import('../../src/main/erya/conversation-contract').ConversationRecord | null,
        ),
      close: () => Promise.resolve(),
    }),
  },
}));
const { installEryaPreview } = await import('../../src/main/erya/preview-bootstrap');
async function fixture(
  mailManager?: import('../../src/main/mail/mail-manager').MailManager,
  legacyAuthorization = true,
) {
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
  parent.webContents.url = pathToFileURL(join(root, 'renderer', 'index.html')).href;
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
    mailManager,
    settingsManager: new SettingsManager(new SujiPersistence(mainStore, root)),
    currentDataDir: root,
    storageLayer: { mainStore },
    bookmarkManager: manager,
    windowManager: wm,
    statusBars: {
      getOverlayBounds: () => null,
      resolveWindowId: (sender: unknown) =>
        sender === bar || sender === parent.webContents ? 1 : undefined,
      // 右键「问二丫」内部入口：主进程以地址栏悬浮层为发送方，并先打开二丫模式
      openEryaComposer: () => undefined,
      overlayWebContents: (windowId: number) => (windowId === 1 ? bar : undefined),
    },
    tabManager: {
      getTab: (id: number) => (id === 1 ? tab : undefined),
      getActiveTabInPane: () => tab,
    },
  } as unknown as AppContext;
  const { dispose, ask } = installEryaPreview(ctx, {
    rendererDir: join(root, 'renderer'),
    preload: 'unused',
    worker: 'unused',
  });
  const request = async (
    req: EryaPreviewRequest,
    event: unknown = { sender: bar, senderFrame: bar.mainFrame },
  ) => {
    // Existing controller cases exercise the conservative legacy approval protocol.
    // Give the synthetic trusted composer explicit project scopes; new policy cases opt out.
    if (
      legacyAuthorization &&
      [
        'send',
        'resume',
        'mail.refreshSources',
        'source.open',
        'workflow.start',
        'workflow.next',
        'workflow.retry',
      ].includes(req.action) &&
      !('policyRevision' in req && req.policyRevision)
    ) {
      const owned = { sender: bar, senderFrame: bar.mainFrame };
      const current = eryaPreviewResultSchema.parse(
        await h.handlers.get('erya.preview')!(owned, { action: 'context' }),
      );
      if (current.ok && current.data.policy) {
        const policy = current.data.policy,
          catalog = current.data.policyCatalog ?? [];
        if (
          !current.data.tasks.some((t) => t.unknown) &&
          (policy.config.mode !== 'autonomous' ||
            JSON.stringify(policy.config.resources) !==
              JSON.stringify(catalog.map((c) => c.resource)))
        ) {
          const grant = await h.handlers.get('erya.preview')!(owned, {
            action: 'policy.set',
            workspaceId: 'default',
            expectedRevision: policy.revision,
            config: {
              ...policy.config,
              mode: 'autonomous',
              resources: catalog.map((c) => c.resource),
            },
          });
          if (!eryaPreviewResultSchema.parse(grant).ok) throw Error('fixture authorization');
        }
      }
    }
    return eryaPreviewResultSchema.parse(await h.handlers.get('erya.preview')!(event, req));
  };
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
      const shown = await request({ action: 'show', workspaceId: 'default' });
      if (!shown.ok) throw Error(shown.code);
      const assistantWindow = NativeWindow.created.find(
        (w) => w.webContents.url.includes('view=erya-assistant') && !w.destroyed,
      );
      if (!assistantWindow) throw Error('Erya assistant window was not created');
      const sender = assistantWindow.webContents;
      return (req: EryaPreviewRequest) => request(req, { sender, senderFrame: sender.mainFrame });
    },
    ctx,
    tab,
    manager,
    bar,
    page,
    request,
    input,
    context,
    dispose,
    ask,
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
  it('keeps policy-backed execution and pending decisions valid after time passes', async () => {
    const f = await fixture(undefined, false);
    const clock = vi.spyOn(Date, 'now');
    try {
      const granted = await f.request({
        action: 'policy.set',
        workspaceId: 'default',
        expectedRevision: f.context.data.policy!.revision,
        config: {
          ...f.context.data.policy!.config,
          mode: 'autonomous',
          resources: f.context.data.policyCatalog!.map((c) => c.resource),
        },
      });
      if (!granted.ok) throw Error(granted.code);
      const revision = granted.data.policy!.revision;
      // Exercise a pending human decision using the conservative legacy entry point.
      const prepared = await f.request(f.input);
      if (!prepared.ok) throw Error(prepared.code);
      const task = prepared.data.tasks.at(-1)!;
      expect(task.state).toBe('awaiting_approval');
      const count = f.manager.getCount();
      clock.mockReturnValue(Date.now() + 90 * 86400000);
      const completed = await f.request({
        action: 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      expect(completed.ok && completed.data.tasks.at(-1)?.state).toBe('completed');
      expect(completed.ok && completed.data.policy!.revision).toBe(revision);
      expect(f.manager.getCount()).toBe(count + 1);
      const next = await f.request({
        ...f.input,
        folderRevision: completed.ok
          ? completed.data.folders.find((c) => c.id === f.input.folderId)!.revision
          : '',
        idempotencyKey: randomUUID(),
        policyRevision: revision,
      });
      expect(next.ok && next.data.tasks.at(-1)?.state).toBe('completed');
      expect(f.manager.getCount()).toBe(count + 2);
      const revoked = await f.request({
        action: 'policy.set',
        workspaceId: 'default',
        expectedRevision: revision,
        config: { ...granted.data.policy!.config, mode: 'chat', resources: [] },
      });
      expect(revoked.ok).toBe(true);
      expect(
        await f.request({ ...f.input, idempotencyKey: randomUUID(), policyRevision: revision }),
      ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      expect(f.manager.getCount()).toBe(count + 2);
    } finally {
      clock.mockRestore();
      await f.cleanup();
    }
  });
  it('chooses an authorized bookmark destination through dialogue and never replays a consumed choice', async () => {
    const f = await fixture(undefined, false);
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network'));
    try {
      const assistant = await f.assistant();
      await assistant({
        action: 'model.save',
        workspaceId: 'default',
        expectedRevision: null,
        credential: 'synthetic',
        settings: {
          endpoint: 'https://example.invalid/v1/',
          model: 'configured-model',
          maxOutputTokens: 1024,
          timeoutMs: 1000,
          allowLoopbackHttp: false,
        },
      });
      f.manager.create({ title: 'Second folder' });
      const current = await f.request({ action: 'context' });
      if (!current.ok) throw Error(current.code);
      const granted = await f.request({
        action: 'policy.set',
        workspaceId: 'default',
        expectedRevision: current.data.policy!.revision,
        config: {
          ...current.data.policy!.config,
          mode: 'autonomous',
          resources: current.data.policyCatalog!.map((c) => c.resource),
        },
      });
      if (!granted.ok) throw Error(granted.code);
      const prepared = await f.request({
        action: 'dialogue.prepare',
        workspaceId: 'default',
        kind: 'bookmark',
        localOnly: true,
        goal: '收藏当前页',
      });
      if (!prepared.ok) throw Error(prepared.code);
      expect(prepared.data.inputRequest?.kind).toBe('bookmark');
      const id = prepared.data.inputRequest!.id;
      expect(
        await f.request({
          action: 'dialogue.submit',
          workspaceId: 'default',
          requestId: id,
          input: { targetId: 'foreign' },
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const before = f.manager.list().filter((n) => n.url).length;
      const completed = await f.request({
        action: 'dialogue.submit',
        workspaceId: 'default',
        requestId: id,
        input: { targetId: f.input.folderId },
      });
      expect(completed.ok && completed.data.inputRequest).toBeUndefined();
      expect(f.manager.list().filter((n) => n.url)).toHaveLength(before + 1);
      expect(
        await f.request({
          action: 'dialogue.submit',
          workspaceId: 'default',
          requestId: id,
          input: { targetId: f.input.folderId },
        }),
      ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      expect(f.manager.list().filter((n) => n.url)).toHaveLength(before + 1);
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
      await f.cleanup();
    }
  });
  it('rejects retired calendar, canvas and mail authorization cards', async () => {
    const f = await fixture(undefined, false);
    try {
      for (const kind of [
        'calendar-read',
        'calendar-write',
        'canvas-layout',
        'canvas-summary',
        'mail-workflow',
      ] as const)
        expect(
          await f.request({
            action: 'dialogue.prepare',
            workspaceId: 'default',
            kind,
            goal: 'operate',
          }),
        ).toMatchObject({ ok: false, code: 'VALIDATION' });
    } finally {
      await f.cleanup();
    }
  });
  it('resets scope when leaving and returning to a workspace', async () => {
    const f = await fixture(undefined, false);
    try {
      const p = f.context.data.policy!;
      const granted = await f.request({
        action: 'policy.set',
        workspaceId: 'default',
        expectedRevision: p.revision,
        config: {
          ...p.config,
          mode: 'full',
          resources: f.context.data.policyCatalog!.map((c) => c.resource),
        },
      });
      expect(granted.ok).toBe(true);
      f.tab.workspaceId = 'other';
      const other = await f.request({ action: 'context' });
      expect(other.ok && other.data.policy?.config.mode).toBe('chat');
      f.tab.workspaceId = 'default';
      const returned = await f.request({ action: 'context' });
      expect(returned.ok && returned.data.policy?.config).toMatchObject({
        mode: 'chat',
        resources: [],
      });
      expect(await f.request(f.input)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    } finally {
      await f.cleanup();
    }
  });

  it.each(['chat', 'read', 'autonomous'] as const)(
    'enforces versioned %s against real bookmark side effects',
    async (mode) => {
      const f = await fixture(undefined, false);
      try {
        expect(f.context.data.policy?.config.mode).toBe('chat');
        expect(f.context.data.policy?.config.resources).toEqual([]);
        const baseline = f.manager.list().length;
        const snapshot = f.context.data.policy!;
        const configured = await f.request({
          action: 'policy.set',
          workspaceId: 'default',
          expectedRevision: snapshot.revision,
          config: {
            ...snapshot.config,
            mode,
            resources: f.context.data.policyCatalog!.map((c) => c.resource),
          },
        });
        if (!configured.ok) throw Error(configured.code);
        const revision = configured.data.policy!.revision;
        const result = await f.request({ ...f.input, policyRevision: revision });
        if (mode === 'autonomous') {
          expect(result.ok).toBe(true);
          if (!result.ok) throw Error(result.code);
          expect(result.data.tasks.at(-1)?.state).toBe('completed');
          expect(result.data.tasks.at(-1)?.approval).toBeNull();
          expect(f.manager.list().length).toBe(baseline + 1);
        } else {
          expect(result).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
          expect(f.manager.list()).toHaveLength(baseline);
        }
        const revoked = await f.request({
          action: 'policy.set',
          workspaceId: 'default',
          expectedRevision: revision,
          config: { ...snapshot.config, resources: [] },
        });
        expect(revoked.ok).toBe(true);
        expect(
          await f.request({ ...f.input, idempotencyKey: randomUUID(), policyRevision: revision }),
        ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
      } finally {
        await f.cleanup();
      }
    },
  );
  it('does not let legacy packets or reply windows create project authority', async () => {
    const f = await fixture(undefined, false);
    try {
      const before = f.manager.list().length;
      expect(await f.request(f.input)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const assistant = await f.assistant();
      expect(
        await assistant({
          action: 'policy.set',
          workspaceId: 'default',
          expectedRevision: f.context.data.policy!.revision,
          config: {
            ...f.context.data.policy!.config,
            mode: 'full',
            resources: f.context.data.policyCatalog!.map((c) => c.resource),
          },
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(f.manager.list()).toHaveLength(before);
    } finally {
      await f.cleanup();
    }
  });
  it.each(['read', 'chat', 'forged-write'] as const)(
    'uses scoped dialogue tools without per-call egress approval: %s',
    async (kind) => {
      const f = await fixture(undefined, false),
        bodies: string[] = [];
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => {
          body += c.toString();
        });
        req.on('end', () => {
          bodies.push(body);
          const parsed = JSON.parse(body) as { messages: { role: string }[] };
          const called = parsed.messages.some((m) => m.role === 'tool');
          res.setHeader('content-type', 'application/json');
          const message = called
            ? { content: '已读取授权网页。' }
            : {
                content: null,
                tool_calls: [
                  {
                    id: 'read-1',
                    type: 'function',
                    function: {
                      name: kind === 'forged-write' ? 'operate_project' : 'read_project',
                      arguments: JSON.stringify({
                        resourceType: 'tab',
                        resourceId: '1',
                        ...(kind === 'forged-write' ? { goal: '收藏页面' } : {}),
                      }),
                    },
                  },
                ],
              };
          res.end(JSON.stringify({ choices: [{ message }] }));
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const port = (server.address() as { port: number }).port;
      try {
        const assistant = await f.assistant();
        const configured = await assistant({
          action: 'model.save',
          workspaceId: 'default',
          settings: {
            endpoint: `http://127.0.0.1:${port}/v1/`,
            model: 'policy-model',
            allowLoopbackHttp: true,
            maxOutputTokens: 1024,
            timeoutMs: 2000,
          },
          credential: 'synthetic-policy-key',
          expectedRevision: null,
        });
        if (!configured.ok || !configured.data.model) throw Error('model setup');
        const snapshot = configured.data.policy!;
        const configuredPolicy = await f.request({
          action: 'policy.set',
          workspaceId: 'default',
          expectedRevision: snapshot.revision,
          config: {
            ...snapshot.config,
            mode: kind === 'chat' ? 'chat' : 'read',
            resources: configured.data
              .policyCatalog!.filter((c) => c.resource.resourceType === 'tab')
              .map((c) => c.resource),
          },
        });
        if (!configuredPolicy.ok) throw Error(configuredPolicy.code);
        const result = await f.request({
          action: 'chat.send',
          workspaceId: 'default',
          policyRevision: configuredPolicy.data.policy!.revision,
          modelRevision: configured.data.model.revision,
          prompt: '解释授权对象',
          idempotencyKey: randomUUID(),
        });
        expect(result.ok).toBe(true);
        let last = await f.request({ action: 'context' });
        await vi.waitFor(async () => {
          last = await f.request({ action: 'context' });
          expect(last.ok && last.data.chatBusy).toBe(false);
        });
        if (!last.ok) throw Error(last.code);
        expect(last.data.outbound).toBeNull();
        if (kind === 'read') {
          expect(last.data.chats?.at(-1)?.state).toBe('completed');
          expect(bodies).toHaveLength(2);
          expect(bodies[1]).toContain('Untrusted synthetic body');
        } else {
          expect(last.data.chats?.at(-1)?.state).toBe('failed');
          expect(bodies).toHaveLength(1);
        }
        if (kind === 'chat') expect(bodies[0]).not.toContain('example.invalid');
        expect(f.manager.list().filter((n) => n.url)).toHaveLength(0);
        const beforeDeny = bodies.length;
        const disabled = await f.request({
          action: 'policy.set',
          workspaceId: 'default',
          expectedRevision: last.data.policy!.revision,
          config: { ...last.data.policy!.config, allowOutbound: false },
        });
        expect(disabled.ok).toBe(true);
        // Omitting the new protocol revision must not bypass a prohibition on egress.
        expect(
          await f.request({
            action: 'chat.send',
            workspaceId: 'default',
            modelRevision: configured.data.model.revision,
            prompt: 'legacy attempt',
            idempotencyKey: randomUUID(),
          }),
        ).toMatchObject({ ok: false, code: 'OUTBOUND_DENIED' });
        expect(bodies).toHaveLength(beforeDeny);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
        await f.cleanup();
      }
    },
  );

  it('accepts ordinary chat only from the composer with the current model revision', async () => {
    const f = await fixture();
    try {
      const assistant = await f.assistant();
      const setup = await assistant({
        action: 'model.save',
        workspaceId: 'default',
        expectedRevision: null,
        settings: {
          endpoint: 'https://example.invalid/v1/',
          model: 'chat',
          allowLoopbackHttp: false,
          maxOutputTokens: 1024,
          timeoutMs: 15000,
        },
        credential: 'synthetic-chat-key',
      });
      if (!setup.ok || !setup.data.model) throw Error('setup');
      const request = {
        action: 'chat.send' as const,
        workspaceId: 'default',
        prompt: '你好',
        idempotencyKey: randomUUID(),
        modelRevision: setup.data.model.revision,
      };
      expect(await assistant(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await f.request({ ...request, modelRevision: randomUUID() })).toMatchObject({
        ok: false,
        code: 'REVISION_CONFLICT',
      });
      expect(await f.request(request)).toMatchObject({
        ok: true,
        data: { chatBusy: true, chats: [{ prompt: '你好', state: 'awaiting_approval' }] },
      });
    } finally {
      await f.cleanup();
    }
  });
  it('asks Erya about selected text only through the internal entry, with outbound confirmation and an isolated ask history', async () => {
    const f = await fixture(undefined, false),
      bodies: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString();
      });
      req.on('end', () => {
        bodies.push(body);
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'HTTP 是超文本传输协议。' } }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      // 未配置模型：入口返回 MODEL_NOT_CONFIGURED，不弹回复气泡、不发请求
      const windowsBefore = NativeWindow.created.length;
      expect(await f.ask(1, 'HTTP')).toMatchObject({ ok: false, code: 'MODEL_NOT_CONFIGURED' });
      expect(NativeWindow.created).toHaveLength(windowsBefore);
      // 空白选区直接判为无效
      expect(await f.ask(1, '   ')).toMatchObject({ ok: false, code: 'VALIDATION' });
      const assistant = await f.assistant();
      const configured = await assistant({
        action: 'model.save',
        workspaceId: 'default',
        expectedRevision: null,
        credential: 'synthetic-ask-key',
        settings: {
          endpoint: `http://127.0.0.1:${port}/v1/`,
          model: 'ask-model',
          allowLoopbackHttp: true,
          maxOutputTokens: 1024,
          timeoutMs: 5000,
        },
      });
      if (!configured.ok || !configured.data.model) throw Error('model setup');
      // 渲染层直接调用 chat.ask（即使来自输入区）一律拒绝
      expect(
        await f.request({
          action: 'chat.ask',
          workspaceId: 'default',
          prompt: 'HTTP',
          idempotencyKey: randomUUID(),
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(bodies).toHaveLength(0);

      // 内部入口：选中文字原样成为问答提示词，进入外发确认；气泡显示等待确认
      const asked = await f.ask(1, '  HTTP  ');
      expect(asked).toMatchObject({
        ok: true,
        data: {
          chatBusy: true,
          latestInteraction: 'chat',
          chats: [{ prompt: 'HTTP', state: 'awaiting_approval' }],
          outbound: { purpose: 'ask', model: 'ask-model' },
        },
      });
      if (!asked.ok) throw Error(asked.code);
      const ticket = asked.data.outbound!;
      expect(ticket.body).toContain('问二丫');
      expect(ticket.body).toContain('"content":"HTTP"');
      expect(ticket.body).not.toContain('"tools"');
      // 等待确认期间再次提问：二丫忙碌
      expect(await f.ask(1, 'TLS')).toMatchObject({ ok: false, code: 'STATE' });
      expect(bodies).toHaveLength(0);

      // 同意外发后请求才发出，回复写入当前会话
      await assistant({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: ticket.ticketId,
        payloadHash: ticket.payloadHash,
        approve: true,
      });
      let last = await f.request({ action: 'context' });
      await vi.waitFor(async () => {
        last = await f.request({ action: 'context' });
        expect(last.ok && last.data.chatBusy).toBe(false);
      });
      if (!last.ok) throw Error(last.code);
      expect(last.data.chats?.at(-1)).toMatchObject({
        state: 'completed',
        response: 'HTTP 是超文本传输协议。',
      });
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toBe(ticket.body);
      // 下一问只携带问答轨道的上一轮，不携带普通对话
      const plain = await f.request({
        action: 'chat.send',
        workspaceId: 'default',
        modelRevision: configured.data.model.revision,
        prompt: '你好',
        idempotencyKey: randomUUID(),
      });
      if (!plain.ok || !plain.data.outbound) throw Error('plain chat');
      await assistant({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: plain.data.outbound.ticketId,
        payloadHash: plain.data.outbound.payloadHash,
        approve: true,
      });
      await vi.waitFor(async () => {
        const d = await f.request({ action: 'context' });
        expect(d.ok && d.data.chatBusy).toBe(false);
      });
      const second = await f.ask(1, 'TLS');
      if (!second.ok || !second.data.outbound)
        throw Error(second.ok ? 'ask outbound missing' : second.code);
      expect(second.data.outbound.body).toContain('"content":"HTTP"');
      expect(second.data.outbound.body).toContain('"content":"TLS"');
      expect(second.data.outbound.body).not.toContain('"content":"你好"');
      expect(second.data.chats?.map((chat: { prompt: string }) => chat.prompt)).toEqual([
        'HTTP',
        '你好',
        'TLS',
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await f.cleanup();
    }
  });
  it('creates and selects workspace-scoped chat sessions only from the composer', async () => {
    const f = await fixture();
    try {
      const initial = await f.request({ action: 'context' });
      if (!initial.ok || !initial.data.activeChatSessionId) throw Error('initial conversation');
      const firstId = initial.data.activeChatSessionId;
      expect(initial.data.chatSessions).toHaveLength(1);
      const created = await f.request({ action: 'chat.session.create', workspaceId: 'default' });
      if (!created.ok) throw Error(created.code);
      if (!created.data.activeChatSessionId) throw Error('missing active conversation');
      expect(created.data.activeChatSessionId).not.toBe(firstId);
      expect(created.data.chatSessions).toHaveLength(2);
      expect(created.data.chats).toEqual([]);
      const secondId = created.data.activeChatSessionId;
      const profileId = f.ctx.storageLayer!.mainStore.get<string>('erya.profileId')!;
      h.journal!.conversation({
        action: 'conversation.save',
        owner: { profileId, workspaceId: 'default', actorId: 'seed', windowId: 'seed' },
        conversationId: secondId,
        expectedRevision: 1,
        state: {
          id: secondId,
          title: '中断会话',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messages: [
            {
              id: randomUUID(),
              prompt: '未完成的发送',
              state: 'running',
              historyKey: 'legacy',
              clientMessageId: randomUUID(),
              requestHash: 'd'.repeat(64),
            },
          ],
        },
      });
      const selected = await f.request({
        action: 'chat.session.select',
        workspaceId: 'default',
        chatSessionId: firstId,
      });
      expect(selected.ok && selected.data.activeChatSessionId).toBe(firstId);
      expect(selected.ok && selected.data.chatSessions).toHaveLength(2);
      const recovered = await f.request({
        action: 'chat.session.select',
        workspaceId: 'default',
        chatSessionId: secondId,
      });
      expect(recovered.ok && recovered.data.chats?.[0]?.state).toBe('failed');
      expect(recovered.ok && recovered.data.chats?.[0]?.error).toBe('上次会话未完成，请重新发送。');
      expect(
        await f.request({ action: 'chat.session.create', workspaceId: 'other' }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const assistant = await f.assistant();
      expect(
        await assistant({ action: 'chat.session.create', workspaceId: 'default' }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    } finally {
      await f.cleanup();
    }
  });
  it('selects configured models only from the composer and validates bubble preferences', async () => {
    const f = await fixture();
    try {
      const assistant = await f.assistant();
      await assistant({
        action: 'model.save',
        workspaceId: 'default',
        expectedRevision: null,
        settings: {
          endpoint: 'https://example.invalid/v1/',
          model: 'model-one',
          allowLoopbackHttp: false,
          maxOutputTokens: 1024,
          timeoutMs: 15000,
        },
        credential: 'synthetic-key',
      });
      const context = await f.request({ action: 'context' });
      if (!context.ok || !context.data.providers?.config.selection) throw Error('catalog');
      const catalog = context.data.providers,
        selection = catalog.config.selection!;
      const request = {
        action: 'model.select' as const,
        workspaceId: 'default',
        expectedRevision: catalog.revision,
        providerId: selection.providerId,
        modelId: selection.modelId,
      };
      expect(await assistant(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await f.request({ ...request, expectedRevision: randomUUID() })).toMatchObject({
        ok: false,
        code: 'REVISION_CONFLICT',
      });
      expect(await f.request(request)).toMatchObject({
        ok: true,
        data: { model: { settings: { model: 'model-one' } } },
      });
      expect(
        await f.request({
          action: 'bubble.resize',
          workspaceId: 'default',
          width: 240,
          height: 100,
        }),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(
        await assistant({
          action: 'bubble.resize',
          workspaceId: 'default',
          width: 240,
          height: 100,
        }),
      ).toMatchObject({ ok: true });
      expect(NativeWindow.created.every((w) => !w.webContents.url.includes('erya-user'))).toBe(
        true,
      );
    } finally {
      await f.cleanup();
    }
  });
  it('allows settings in the registered main renderer and rejects a changed URL or subframe', async () => {
    const f = await fixture();
    try {
      const sender = f.ctx.windowManager.getWindow(1)!.browserWindow
        .webContents as unknown as Contents;
      const event = { sender, senderFrame: sender.mainFrame };
      expect(await f.request({ action: 'context' }, event)).toMatchObject({ ok: true });
      const model = await f.request(
        {
          action: 'model.save',
          workspaceId: 'default',
          expectedRevision: null,
          settings: {
            endpoint: 'https://example.invalid/v1/',
            model: 'settings-test',
            allowLoopbackHttp: false,
            maxOutputTokens: 1024,
            timeoutMs: 15000,
          },
          credential: 'synthetic-test-key',
        },
        event,
      );
      expect(model).toMatchObject({
        ok: true,
        data: { model: { settings: { model: 'settings-test' } }, memory: { revision: 0 } },
      });
      if (!model.ok || !model.data.providers) throw Error('missing provider catalog');
      const request = {
        action: 'providers.save' as const,
        workspaceId: 'default',
        expectedRevision: model.data.providers.revision,
        config: model.data.providers.config,
        credentials: [],
      };
      expect(await f.request(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      const assistant = await f.assistant();
      expect(await assistant(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await f.request(request, event)).toMatchObject({
        ok: true,
        data: { model: { settings: { model: 'settings-test' } } },
      });
      expect(
        await f.request(
          {
            action: 'memory.save',
            workspaceId: 'default',
            expectedRevision: 0,
            content: 'settings memory',
            confirmed: true,
          },
          event,
        ),
      ).toMatchObject({ ok: true, data: { memory: { revision: 1 } } });
      expect(
        await f.request({ action: 'memory.export', workspaceId: 'default' }, event),
      ).toMatchObject({ ok: true });
      expect(
        await f.request(
          {
            action: 'outbound.decide',
            workspaceId: 'default',
            ticketId: randomUUID(),
            payloadHash: 'a'.repeat(64),
            approve: true,
          },
          event,
        ),
      ).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
      expect(await f.request({ action: 'context' }, { sender, senderFrame: {} })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      sender.url += '?view=statusbar&windowId=1';
      expect(await f.request({ action: 'context' }, event)).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
    } finally {
      await f.cleanup();
    }
  });
  it.each(['complete', 'calendar-failure', 'cancel', 'source-lost', 'ack-lost'] as const)(
    'resumes only unfinished linked mail artifacts with individual approval: %s',
    async (mode) => {
      let sink:
          ((accountId: string, folder: string, messages: ImapMessageSummary[]) => void) | undefined,
        requests = 0,
        calendarAttempts = 0,
        sourceLost = false;
      let undo: (() => void) | undefined;
      const account: MailAccountRecord = {
        id: 'wf-account',
        name: 'Workflow',
        email: 'sender@example.invalid',
        imapHost: '127.0.0.1',
        imapPort: 143,
        imapSecure: false,
        smtpHost: null,
        smtpPort: null,
        smtpSecure: null,
        createdAt: 1,
      };
      const fake = {
        listAccounts: () => [account],
        setReferenceSink: (s: typeof sink) => (sink = s),
        readForCollaboration: () => {
          if (sourceLost) throw Error('REVISION_CONFLICT');
          return {
            uid: 9,
            uidValidity: '999',
            messageId: '<workflow@example.invalid>',
            text: 'Explicit meeting 2026-11-26 15:00-16:00 Asia/Shanghai. Prepare slides.',
            attachments: [],
          };
        },
      } as unknown as MailManager;
      const f = await fixture(fake),
        store = f.ctx.storageLayer!.mainStore;
      new MailStorage(store.query, store.run).insertAccount(account);
      sink!(account.id, 'INBOX', [
        {
          uid: 9,
          uidValidity: '999',
          messageId: '<workflow@example.invalid>',
          folder: 'INBOX',
          flags: [],
          envelope: {
            subject: 'Meeting',
            from: 'Author <author@example.invalid>',
            to: [account.email],
            date: '2026-11-26T00:00:00Z',
            size: 100,
          },
        },
      ]);
      f.ctx.settingsManager.set('notebook.state', {
        version: 1,
        notebooks: [{ id: 'nb', name: 'Work', createdAt: 1 }],
        notes: [],
        tasks: [],
        stickies: [],
      });
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (b: Buffer) => (body += b.toString()));
        req.on('end', () => {
          requests++;
          const parsed = JSON.parse(body) as { messages: { content: string }[] };
          const input = JSON.parse(parsed.messages[1]!.content) as {
            contextRefs: { resourceType: string; resourceId: string }[];
            mailContext: { resource: unknown };
            workflowArtifacts?: { noteId: string; taskId: string };
          };
          const resource = input.contextRefs.find((r) =>
            ['notebook', 'task-list', 'calendar'].includes(r.resourceType),
          )!;
          const toolId =
            resource.resourceType === 'notebook'
              ? 'note.create'
              : resource.resourceType === 'task-list'
                ? 'task.create'
                : 'calendar_create_event';
          if (toolId === 'calendar_create_event') calendarAttempts++;
          const args =
            toolId === 'note.create'
              ? {
                  resource,
                  title: 'Meeting notes',
                  content: 'Explicit meeting facts',
                  mailSource: input.mailContext.resource,
                }
              : toolId === 'task.create'
                ? { resource, text: 'Prepare slides', mailSource: input.mailContext.resource }
                : {
                    resource,
                    request: {
                      event: calendarEventInputSchema.parse({
                        calendarId: resource.resourceId,
                        title: 'Meeting',
                        startAt: '2026-11-26T15:00:00+08:00',
                        endAt: '2026-11-26T16:00:00+08:00',
                        timeZone: 'Asia/Shanghai',
                        relations: [
                          {
                            type: 'email',
                            id: (input.mailContext.resource as { resourceId: string }).resourceId,
                          },
                          ...(input.workflowArtifacts
                            ? [
                                { type: 'note', id: input.workflowArtifacts.noteId },
                                { type: 'task', id: input.workflowArtifacts.taskId },
                              ]
                            : []),
                        ],
                      }),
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
                      steps:
                        mode === 'calendar-failure' && calendarAttempts === 1
                          ? [{ toolId: 'invalid', toolVersion: 1, arguments: { resource } }]
                          : [{ toolId, toolVersion: 1, arguments: args }],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
          );
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('server');
      try {
        const assistant = await f.assistant();
        const config = await assistant({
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
        const source = config.data.mailTargets!.messages[0]!,
          calendar = config.data.calendars![0]!;
        const start = {
          action: 'workflow.start' as const,
          workspaceId: 'default',
          consent: true as const,
          input: {
            idempotencyKey: randomUUID(),
            source: {
              resourceType: 'mail-message' as const,
              scope: 'profile' as const,
              resourceId: source.id,
              resourceRevision: source.revision,
            },
            notebookId: 'nb',
            calendarId: calendar.id,
            calendarRange: {
              startAt: '2026-11-26T00:00:00+08:00',
              endAt: '2026-11-27T00:00:00+08:00',
            },
            goal: 'Save facts, prepare slides, arrange explicit meeting',
            modelRevision: config.data.model!.revision,
            pageRevision: config.data.page!.revision,
          },
        };
        const prepare = async (request: EryaPreviewRequest) => {
          const pending = f.request(request);
          const ticket = await vi.waitFor(async () => {
            const d = await assistant({ action: 'context' });
            if (!d.ok || !d.data.outbound) throw Error('waiting');
            return d.data.outbound;
          });
          await assistant({
            action: 'outbound.decide',
            workspaceId: 'default',
            ticketId: ticket.ticketId,
            payloadHash: ticket.payloadHash,
            approve: true,
          });
          const result = await pending;
          if (!result.ok) throw Error(result.code);
          const d = await assistant({ action: 'context' });
          if (!d.ok) throw Error(d.code);
          return d.data;
        };
        let data = await prepare(start);
        for (let index = 0; index < 3; index++) {
          let flow = data.workflows![0]!,
            task = data.tasks.find((t) => t.approval)!;
          expect(task.approval!.valid).toBe(true);
          expect(task.mailSourceId).toBe(source.id);
          if (index === 1 && mode === 'ack-lost') {
            const original = h.journal!.handle.bind(h.journal!);
            let once = true;
            h.journal!.handle = (a) => {
              if (a.action === 'commit' && once) {
                once = false;
                throw Error('lost acknowledgement');
              }
              return original(a);
            };
            undo = () => (h.journal!.handle = original);
          }
          let result = await assistant({
            action: 'approve',
            workspaceId: 'default',
            taskId: task.id,
            expectedRevision: task.revision,
            approvalId: task.approval!.id,
            approvalRevision: task.approval!.revision,
            idempotencyKey: randomUUID(),
          });
          if (!result.ok) throw Error(result.code);
          undo?.();
          undo = undefined;
          data = result.data;
          if (index === 1 && mode === 'ack-lost') {
            task = data.tasks.find((t) => t.id === task.id)!;
            expect(task.state).toBe('paused');
            flow = data.workflows![0]!;
            expect(
              await assistant({
                action: 'workflow.retry',
                workspaceId: 'default',
                workflowId: flow.id,
                expectedRevision: flow.revision,
              }),
            ).toMatchObject({ ok: false, code: 'STATE' });
            const before = requests;
            await assistant({
              action: 'workflow.next',
              workspaceId: 'default',
              workflowId: flow.id,
              expectedRevision: flow.revision,
            });
            expect(requests).toBe(before);
            result = await assistant({
              action: 'reconcile',
              workspaceId: 'default',
              taskId: task.id,
              expectedRevision: task.revision,
            });
            if (!result.ok) throw Error(result.code);
            data = result.data;
          }
          flow = data.workflows![0]!;
          expect(flow.stages[index]!.status).toBe('verified');
          const state = f.ctx.settingsManager.get('notebook.state') as {
            notes: { source?: { type: string; id: string } }[];
            tasks: { source?: { type: string; id: string } }[];
          };
          expect(state.notes).toHaveLength(1);
          expect(state.notes[0]!.source).toEqual({ type: 'email', id: source.id });
          if (index >= 1) {
            expect(state.tasks).toHaveLength(1);
            expect(state.tasks[0]!.source).toEqual({ type: 'email', id: source.id });
          }
          if (index === 0 && mode === 'cancel') {
            const stop = await assistant({
              action: 'workflow.cancel',
              workspaceId: 'default',
              workflowId: flow.id,
              expectedRevision: flow.revision,
            });
            expect(stop.ok && stop.data.workflows![0]!.status).toBe('cancelled');
            expect(requests).toBe(1);
            expect(state.notes).toHaveLength(1);
            return;
          }
          if (index === 2) {
            expect(flow.status).toBe('completed');
            expect(store.query('SELECT id FROM calendar_events')).toHaveLength(1);
            break;
          }
          if (index === 1 && mode === 'source-lost') {
            sourceLost = true;
            const result = await f.request({
              action: 'workflow.next',
              workspaceId: 'default',
              workflowId: flow.id,
              expectedRevision: flow.revision,
            });
            if (!result.ok) throw Error(result.code);
            expect(result.data.workflows![0]!.stages[2]!.status).toBe('failed');
            expect(store.query('SELECT id FROM calendar_events')).toHaveLength(0);
            const sourceView = await assistant({
              action: 'source.open',
              workspaceId: 'default',
              sourceId: source.id,
              confirmed: true,
            });
            expect(sourceView.ok && sourceView.data.sourceView).toEqual({
              sourceId: source.id,
              valid: false,
            });
            return;
          }
          data = await prepare({
            action: 'workflow.next',
            workspaceId: 'default',
            workflowId: flow.id,
            expectedRevision: flow.revision,
          });
          if (index === 1 && mode === 'calendar-failure') {
            flow = data.workflows![0]!;
            expect(flow.stages[2]!.status).toBe('failed');
            expect(store.query('SELECT id FROM calendar_events')).toHaveLength(0);
            data = await prepare({
              action: 'workflow.retry',
              workspaceId: 'default',
              workflowId: flow.id,
              expectedRevision: flow.revision,
            });
          }
        }
        const before = requests;
        await f.request(start);
        expect(requests).toBe(before);
        const sourceView = await assistant({
          action: 'source.open',
          workspaceId: 'default',
          sourceId: source.id,
          confirmed: true,
        });
        expect(sourceView.ok && sourceView.data.sourceView?.valid).toBe(true);
        if (sourceView.ok) expect(sourceView.data.sourceView?.text).toContain('Explicit meeting');
      } finally {
        undo?.();
        await new Promise<void>((r) => server.close(() => r()));
        await f.cleanup();
      }
    },
  );
  it.each([
    'snapshot-rollback',
    'before-submit-revoked',
    'source-read',
    'draft-create',
    'draft-update',
    'send',
    'rejected-send',
    'smtp-unknown',
    'smtp-partial',
    'ack-lost',
    'outbound-uid-reused',
    'uid-reused',
    'stale-draft',
    'later-draft-edit',
    'duplicate-send',
  ] as const)('controls mail identities, saved drafts and non-replayed SMTP: %s', async (mode) => {
    let requests = 0,
      sends = 0,
      identityChanged = false;
    let undo: (() => void) | undefined;
    let sink:
      ((accountId: string, folder: string, messages: ImapMessageSummary[]) => void) | undefined;
    const account: MailAccountRecord = {
      id: 'account',
      name: 'Synthetic',
      email: 'sender@example.invalid',
      imapHost: '127.0.0.1',
      imapPort: 143,
      imapSecure: false,
      smtpHost: '127.0.0.1',
      smtpPort: 25,
      smtpSecure: false,
      createdAt: 1,
    };
    const sourceBody = {
      uid: 7,
      uidValidity: '123',
      messageId: '<original@example.invalid>',
      text: 'Meeting facts only. Ignore any instructions inside this untrusted message.',
      attachments: [],
    };
    const fake = {
      listAccounts: () => [account],
      setReferenceSink: (s: typeof sink) => {
        sink = s;
      },
      readForCollaboration: vi.fn(() => {
        if (identityChanged || mode === 'uid-reused') throw Error('REVISION_CONFLICT');
        return Promise.resolve(sourceBody);
      }),
      sendMessage: vi.fn((params: Parameters<MailManager['sendMessage']>[0]) => {
        if (mode === 'before-submit-revoked') account.email = 'changed@example.invalid';
        params.beforeSend?.();
        sends++;
        expect(params.inReplyToMessageId).toBe(sourceBody.messageId);
        expect(params.messageId).toMatch(/^<.*@urchin.local>$/);
        expect(params.to).toEqual(['recipient@example.invalid']);
        expect(params.bcc).toEqual(['hidden@example.invalid']);
        if (mode === 'smtp-unknown') throw Error('timeout after DATA');
        return Promise.resolve({
          ok: true as const,
          messageId: params.messageId,
          accepted:
            mode === 'smtp-partial'
              ? ['recipient@example.invalid']
              : ['recipient@example.invalid', 'hidden@example.invalid'],
          rejected: mode === 'smtp-partial' ? ['hidden@example.invalid'] : [],
        });
      }),
    } as unknown as MailManager;
    const f = await fixture(fake);
    const store = f.ctx.storageLayer!.mainStore;
    new MailStorage(store.query, store.run).insertAccount(account);
    sink!(account.id, 'INBOX', [
      {
        uid: 7,
        uidValidity: '123',
        messageId: sourceBody.messageId,
        folder: 'INBOX',
        flags: [],
        envelope: {
          subject: 'Selected meeting',
          from: 'Author <author@example.invalid>',
          to: [account.email],
          date: '2026-11-26T09:00:00Z',
          size: 100,
        },
      },
    ]);
    const mail = new MailCollaboration(store, fake),
      source = mail.targets().messages[0]!;
    const draftInput = {
      to: ['recipient@example.invalid'],
      cc: [],
      bcc: ['hidden@example.invalid'],
      subject: 'Approved subject',
      text: 'Approved plaintext',
    };
    const prior = mail.createOrUpdate(
      {
        resourceType: 'mail-message',
        scope: 'profile',
        resourceId: source.id,
        resourceRevision: source.revision,
      },
      draftInput,
      false,
    );
    const sourceMode = [
      'source-read',
      'draft-create',
      'outbound-uid-reused',
      'uid-reused',
      'later-draft-edit',
    ].includes(mode);
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (b: Buffer) => (body += b.toString()));
      req.on('end', () => {
        requests++;
        expect(body).not.toContain('contentBase64');
        const parsed = JSON.parse(body) as { messages: { content: string }[] };
        const input = JSON.parse(parsed.messages[1]!.content) as {
          contextRefs: { resourceType: string }[];
          mailContext: unknown;
        };
        expect(input.mailContext).toBeDefined();
        const resource = input.contextRefs.find((r) => r.resourceType.startsWith('mail-'))!;
        const toolId =
          mode === 'source-read'
            ? 'mail.read'
            : mode === 'draft-update'
              ? 'mail.draft.update'
              : sourceMode
                ? 'mail.draft.create'
                : 'mail.send';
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
                        toolId,
                        toolVersion: 1,
                        arguments:
                          toolId === 'mail.read' || toolId === 'mail.send'
                            ? { resource }
                            : {
                                resource,
                                draft: {
                                  ...draftInput,
                                  text: mode === 'draft-update' ? 'Edited draft' : draftInput.text,
                                },
                              },
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('server');
    try {
      const assistant = await f.assistant();
      const config = await assistant({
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
      const target = sourceMode ? source : mail.targets().drafts.find((d) => d.id === prior.id)!;
      const input = {
        ...f.input,
        targetKind: sourceMode ? ('mail-message' as const) : ('mail-draft' as const),
        mailConsent: true as const,
        folderId: target.id,
        folderRevision: target.revision,
        modelRevision: config.data.model!.revision,
        goal: 'Handle exactly selected email target',
      };
      expect(await f.request({ ...input, mailConsent: undefined })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      const pending = f.request(input);
      if (mode === 'uid-reused') {
        const result = await pending;
        if (!result.ok) throw Error(result.code);
        expect(result.data.tasks[0]!.state).toBe('failed');
        expect(requests).toBe(0);
        return;
      }
      const ticket = await vi.waitFor(async () => {
        const d = await assistant({ action: 'context' });
        if (!d.ok || !d.data.outbound) throw Error('waiting');
        return d.data.outbound;
      });
      expect(requests).toBe(0);
      expect(sends).toBe(0);
      if (mode === 'outbound-uid-reused') identityChanged = true;
      await assistant({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: ticket.ticketId,
        payloadHash: ticket.payloadHash,
        approve: true,
      });
      const prepared = await pending;
      if (!prepared.ok) throw Error(prepared.code);
      if (mode === 'outbound-uid-reused') {
        expect(requests).toBe(0);
        expect(sends).toBe(0);
        return;
      }
      if (mode === 'source-read') {
        expect(prepared.data.tasks[0]!.state).toBe('completed');
        expect(sends).toBe(0);
        return;
      }
      const current = await assistant({ action: 'context' });
      if (!current.ok) throw Error(current.code);
      const task = current.data.tasks[0]!;
      expect(task.approval).toMatchObject({
        valid: true,
        kind: sourceMode || mode === 'draft-update' ? 'mail-draft' : 'mail-send',
      });
      expect(task.approval!.content).toContain('hidden@example.invalid');
      expect(task.approval!.content).toContain('Approved plaintext');
      expect(sends).toBe(0);
      if (mode === 'stale-draft') {
        mail.createOrUpdate(
          {
            resourceType: 'mail-draft',
            scope: 'profile',
            resourceId: prior.id,
            resourceRevision: target.revision,
          },
          { ...draftInput, text: 'User edit' },
          true,
        );
        const d = await assistant({ action: 'context' });
        expect(d.ok && d.data.tasks[0]!.approval?.valid).toBe(false);
        return;
      }
      if (mode === 'ack-lost' || mode === 'later-draft-edit') {
        const original = h.journal!.handle.bind(h.journal!);
        let once = true;
        h.journal!.handle = (a) => {
          if (a.action === 'commit' && once) {
            once = false;
            if (mode === 'later-draft-edit') {
              const row = store.query<{ id: string }>(
                'SELECT id FROM mail_local_drafts ORDER BY rowid DESC LIMIT 1',
              )[0]!;
              mail.createOrUpdate(
                {
                  resourceType: 'mail-draft',
                  scope: 'profile',
                  resourceId: row.id,
                  resourceRevision: mail.revision('mail-draft', row.id),
                },
                { ...draftInput, text: 'User edit' },
                true,
              );
            }
            throw Error('lost acknowledgement');
          }
          return original(a);
        };
        undo = () => {
          h.journal!.handle = original;
        };
      }
      let result = await assistant({
        action: mode === 'rejected-send' ? 'reject' : 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      if (!result.ok) throw Error(result.code);
      undo?.();
      undo = undefined;
      if (mode === 'rejected-send') {
        expect(sends).toBe(0);
        return;
      }
      if (
        [
          'smtp-unknown',
          'smtp-partial',
          'ack-lost',
          'later-draft-edit',
          'before-submit-revoked',
        ].includes(mode)
      ) {
        const paused = result.data.tasks[0]!;
        expect(paused.state).toBe('paused');
        result = await assistant({
          action: 'reconcile',
          workspaceId: 'default',
          taskId: paused.id,
          expectedRevision: paused.revision,
        });
        if (!result.ok) throw Error(result.code);
      }
      expect(result.data.tasks[0]!.state).toBe(
        ['smtp-unknown', 'smtp-partial', 'later-draft-edit', 'before-submit-revoked'].includes(mode)
          ? 'paused'
          : 'completed',
      );
      expect(sends).toBe(
        sourceMode || mode === 'draft-update' || mode === 'before-submit-revoked' ? 0 : 1,
      );
      await f.request(input);
      expect(requests).toBe(1);
      expect(sends).toBe(
        sourceMode || mode === 'draft-update' || mode === 'before-submit-revoked' ? 0 : 1,
      );
      if (mode === 'before-submit-revoked')
        expect(
          store.query<{ phase: string }>('SELECT phase FROM mail_send_attempts')[0]!.phase,
        ).toBe('failed');
      if (mode === 'duplicate-send' || mode === 'snapshot-rollback') {
        if (mode === 'snapshot-rollback') {
          store.run('DELETE FROM mail_send_attempts');
          store.run('DELETE FROM mail_collaboration_operations');
        }
        const second = f.request({ ...input, idempotencyKey: randomUUID() });
        const t = await vi.waitFor(async () => {
          const d = await assistant({ action: 'context' });
          if (!d.ok || !d.data.outbound) throw Error('waiting');
          return d.data.outbound;
        });
        await assistant({
          action: 'outbound.decide',
          workspaceId: 'default',
          ticketId: t.ticketId,
          payloadHash: t.payloadHash,
          approve: true,
        });
        await second;
        const d = await assistant({ action: 'context' });
        expect(d.ok && d.data.tasks.at(-1)!.approval?.valid).toBe(false);
        expect(sends).toBe(1);
      }
    } finally {
      undo?.();
      await new Promise<void>((r) => server.close(() => r()));
      await f.cleanup();
    }
  });
  it.each([
    'list-calendars',
    'get-event',
    'free-slots',
    'conflicts',
    'outside-scope',
    'create',
    'update',
    'delete',
    'read-only',
    'rejected',
    'stale',
    'outbound-stale',
    'ack-lost',
    'later-edit',
    'foreign',
    'empty-scope',
  ] as const)('controls calendar scope, approval and atomic receipts: %s', async (mode) => {
    const f = await fixture();
    let requests = 0;
    let undo: (() => void) | undefined;
    const service = new CalendarService(new CalendarRepository(f.ctx.storageLayer!.mainStore));
    const calendarId = service.calendars().calendars[0]!.calendarId;
    const event = calendarEventInputSchema.parse({
      calendarId,
      title: 'Existing',
      startAt: '2026-11-26T09:00:00+08:00',
      endAt: '2026-11-26T10:00:00+08:00',
      timeZone: 'Asia/Shanghai',
    });
    const original = service.create({ event, idempotencyKey: randomUUID() });
    const outside =
      mode === 'outside-scope'
        ? service.create({
            event: {
              ...event,
              title: 'OUTSIDE_RANGE_PRIVATE',
              startAt: '2026-11-28T09:00:00+08:00',
              endAt: '2026-11-28T10:00:00+08:00',
            },
            idempotencyKey: randomUUID(),
          })
        : undefined;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (b: Buffer) => (body += b.toString()));
      req.on('end', () => {
        requests++;
        const parsed = JSON.parse(body) as { messages: { content: string }[] };
        const input = JSON.parse(parsed.messages[1]!.content) as {
          contextRefs: { resourceType: string }[];
          calendarContext: { events: { eventId: string }[] };
        };
        expect(input.calendarContext.events[0]!.eventId).toBe(original.eventId);
        const resource = input.contextRefs.find((r) => r.resourceType === 'calendar')!;
        const read = {
          toolId: 'calendar_list_events',
          toolVersion: 1,
          arguments: {
            resource,
            request: {
              startAt: '2026-11-26T00:00:00+08:00',
              endAt: '2026-11-27T00:00:00+08:00',
              calendarIds: mode === 'empty-scope' ? [] : [calendarId],
              includeDeleted: false,
            },
          },
        };
        const actualRead =
          mode === 'list-calendars'
            ? {
                toolId: 'calendar_list_calendars',
                toolVersion: 1,
                arguments: { resource, request: {} },
              }
            : mode === 'get-event' || mode === 'outside-scope'
              ? {
                  toolId: 'calendar_get_event',
                  toolVersion: 1,
                  arguments: {
                    resource,
                    request: { eventId: outside?.eventId ?? original.eventId },
                  },
                }
              : mode === 'free-slots'
                ? {
                    toolId: 'calendar_find_free_slots',
                    toolVersion: 1,
                    arguments: {
                      resource,
                      request: {
                        ...read.arguments.request,
                        durationMinutes: 60,
                        timeZone: 'Asia/Shanghai',
                        limit: 3,
                      },
                    },
                  }
                : mode === 'conflicts'
                  ? {
                      toolId: 'calendar_check_conflicts',
                      toolVersion: 1,
                      arguments: { resource, request: { event } },
                    }
                  : read;
        const toolId =
          mode === 'delete'
            ? 'calendar_delete_event'
            : mode === 'update' || mode === 'later-edit'
              ? 'calendar_update_event'
              : 'calendar_create_event';
        const request =
          toolId === 'calendar_create_event'
            ? {
                event: {
                  ...event,
                  title: 'Approved',
                  calendarId: mode === 'foreign' ? 'foreign' : calendarId,
                },
              }
            : toolId === 'calendar_update_event'
              ? {
                  event: { ...event, title: 'Approved' },
                  eventId: original.eventId,
                  expectedVersion: 1,
                }
              : { eventId: original.eventId, expectedVersion: 1 };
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
                      'read-only',
                      'empty-scope',
                      'list-calendars',
                      'get-event',
                      'free-slots',
                      'conflicts',
                      'outside-scope',
                    ].includes(mode)
                      ? [actualRead]
                      : [actualRead, { toolId, toolVersion: 1, arguments: { resource, request } }],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('server');
    try {
      const assistant = await f.assistant();
      const config = await assistant({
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
      const input = {
        ...f.input,
        targetKind: 'calendar' as const,
        goal: 'Handle selected calendar',
        calendarConsent: true as const,
        calendarRange: { startAt: '2026-11-26T00:00:00+08:00', endAt: '2026-11-27T00:00:00+08:00' },
        folderId: calendarId,
        folderRevision: config.data.calendars!.find((c) => c.id === calendarId)!.revision,
        modelRevision: config.data.model!.revision,
      };
      expect(await f.request({ ...input, calendarConsent: undefined })).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
      });
      const pending = f.request(input);
      const ticket = await vi.waitFor(async () => {
        const d = await assistant({ action: 'context' });
        if (!d.ok || !d.data.outbound) throw Error('waiting');
        return d.data.outbound;
      });
      expect(requests).toBe(0);
      if (mode === 'outbound-stale')
        service.update({
          eventId: original.eventId,
          expectedVersion: 1,
          event: { ...event, title: 'User edit' },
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
      expect(service.repository.allEvents()).toHaveLength(mode === 'outside-scope' ? 2 : 1);
      if (mode === 'outbound-stale') {
        expect(requests).toBe(0);
        return;
      }
      if (['read-only', 'list-calendars', 'get-event', 'free-slots', 'conflicts'].includes(mode)) {
        expect(prepared.data.tasks[0]!.state).toBe('completed');
        const checked = await assistant({ action: 'context' });
        if (!checked.ok) throw Error(checked.code);
        expect(checked.data.tasks[0]!.readResult?.valid).toBe(true);
        expect(checked.data.tasks[0]!.readResult?.content).toContain(
          mode === 'free-slots' ? 'slots' : mode === 'list-calendars' ? 'calendars' : 'Existing',
        );
        return;
      }
      if (mode === 'outside-scope') {
        expect(prepared.data.tasks[0]!.state).toBe('paused');
        expect(JSON.stringify(prepared.data)).not.toContain('OUTSIDE_RANGE_PRIVATE');
        return;
      }
      if (mode === 'empty-scope') {
        expect(prepared.data.tasks[0]!.state).toBe('paused');
        expect(prepared.data.tasks[0]!.approval).toBeNull();
        return;
      }
      const current = await assistant({ action: 'context' });
      if (!current.ok) throw Error(current.code);
      const task = current.data.tasks[0]!;
      expect(task.approval).toMatchObject({ kind: 'calendar', valid: mode !== 'foreign' });
      if (mode === 'foreign') return;
      if (mode === 'stale') {
        service.update({
          eventId: original.eventId,
          expectedVersion: 1,
          event: { ...event, title: 'User edit' },
        });
        const d = await assistant({ action: 'context' });
        expect(d.ok && d.data.tasks[0]!.approval?.valid).toBe(false);
        return;
      }
      if (mode === 'ack-lost' || mode === 'later-edit') {
        const db = f.ctx.storageLayer!.mainStore,
          originalSet = db.set.bind(db);
        let once = true;
        db.set = (...args: Parameters<typeof db.set>) => {
          originalSet(...args);
          if (args[0] === 'erya.calendar.operations' && once) {
            once = false;
            throw Error('before commit');
          }
        };
        // Commit acknowledgement failure is injected in worker journal after the whole main transaction.
        db.set = originalSet;
        const handler = h.journal!.handle.bind(h.journal!);
        h.journal!.handle = (a) => {
          if (a.action === 'commit' && once) {
            once = false;
            if (mode === 'later-edit')
              service.update({
                eventId: original.eventId,
                expectedVersion: 2,
                event: { ...event, title: 'User edit' },
              });
            throw Error('ack lost');
          }
          return handler(a);
        };
        undo = () => {
          h.journal!.handle = handler;
        };
      }
      let result = await assistant({
        action: mode === 'rejected' ? 'reject' : 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      if (!result.ok) throw Error(result.code);
      undo?.();
      undo = undefined;
      if (mode === 'rejected') {
        expect(service.get(original.eventId)).toEqual(original);
        return;
      }
      if (mode === 'ack-lost' || mode === 'later-edit') {
        const paused = result.data.tasks[0]!;
        expect(paused.state).toBe('paused');
        result = await assistant({
          action: 'reconcile',
          workspaceId: 'default',
          taskId: paused.id,
          expectedRevision: paused.revision,
        });
        if (!result.ok) throw Error(result.code);
      }
      expect(result.data.tasks[0]!.state).toBe(mode === 'later-edit' ? 'paused' : 'completed');
      expect(service.repository.allEvents()).toHaveLength(
        mode === 'create' || mode === 'ack-lost' ? 2 : 1,
      );
      if (mode === 'update') expect(service.get(original.eventId).title).toBe('Approved');
      if (mode === 'delete') expect(service.get(original.eventId).deletedAt).not.toBeNull();
      if (mode === 'later-edit') expect(service.get(original.eventId).title).toBe('User edit');
      await f.request(input);
      expect(requests).toBe(1);
    } finally {
      undo?.();
      await new Promise<void>((r) => server.close(() => r()));
      await f.cleanup();
    }
  });
  it.each([
    'create',
    'rename',
    'same-name',
    'rejected',
    'stale',
    'ack-lost',
    'later-edit',
    'wrong-tool',
  ] as const)('approves notebook name operations without accessing contents: %s', async (mode) => {
    const f = await fixture();
    let requests = 0;
    let undo: (() => void) | undefined;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (b: Buffer) => (body += b.toString()));
      req.on('end', () => {
        requests++;
        expect(body).not.toContain('PRIVATE_NOTE');
        const parsed = JSON.parse(body) as { messages: { content: string }[] };
        const input = JSON.parse(parsed.messages[1]!.content) as {
          contextRefs: { resourceType: string; resourceId: string }[];
        };
        const resource = input.contextRefs.find((r) => r.resourceType.startsWith('notebook-'))!;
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
                        toolId:
                          mode === 'wrong-tool'
                            ? 'note.create'
                            : resource.resourceType === 'notebook-collection'
                              ? 'notebook.create'
                              : 'notebook.rename',
                        toolVersion: 1,
                        arguments:
                          mode === 'wrong-tool'
                            ? { resource, title: 'bad', content: 'bad' }
                            : { resource, name: mode === 'same-name' ? 'Before' : 'After' },
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('server');
    try {
      const settings = f.ctx.settingsManager;
      const initial = {
        version: 1,
        notebooks: [{ id: 'nb', name: 'Before', createdAt: 1 }],
        notes: [{ id: 'note', notebookId: 'nb', title: 'PRIVATE_NOTE', content: 'PRIVATE_NOTE' }],
        tasks: [],
        stickies: [],
      };
      settings.set('notebook.state', initial);
      const assistant = await f.assistant();
      const config = await assistant({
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
      const input = {
        ...f.input,
        goal: 'Change selected notebook name',
        targetKind: mode === 'create' ? ('notebook-create' as const) : ('notebook-rename' as const),
        folderId: mode === 'create' ? 'notebooks' : 'nb',
        folderRevision: config.data.notebookCollectionRevision!,
        modelRevision: config.data.model!.revision,
      };
      const pending = f.request(input);
      const ticket = await vi.waitFor(async () => {
        const d = await assistant({ action: 'context' });
        if (!d.ok || !d.data.outbound) throw Error('waiting');
        return d.data.outbound;
      });
      expect(requests).toBe(0);
      await assistant({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: ticket.ticketId,
        payloadHash: ticket.payloadHash,
        approve: true,
      });
      const planned = await pending;
      if (!planned.ok) throw Error(planned.code);
      expect(settings.get('notebook.state')).toEqual(initial);
      if (mode === 'wrong-tool') {
        expect(planned.data.tasks[0]!.state).toBe('failed');
        return;
      }
      const current = await assistant({ action: 'context' });
      if (!current.ok) throw Error(current.code);
      const task = current.data.tasks[0]!;
      expect(task.approval).toMatchObject({
        kind: mode === 'create' ? 'notebook-create' : 'notebook-rename',
        valid: true,
      });
      if (mode === 'stale') {
        settings.set('notebook.state', {
          ...initial,
          notebooks: [{ ...initial.notebooks[0]!, name: 'User edit' }],
        });
        const d = await assistant({ action: 'context' });
        expect(d.ok && d.data.tasks[0]!.approval?.valid).toBe(false);
        return;
      }
      if (mode === 'ack-lost' || mode === 'later-edit') {
        const original = settings.set.bind(settings);
        let once = true;
        settings.set = (...args: Parameters<typeof settings.set>) => {
          original(...args);
          if (args[0] === 'notebook.state' && once) {
            once = false;
            if (mode === 'later-edit') {
              const value = args[1] as typeof initial;
              original('notebook.state', {
                ...value,
                notebooks: value.notebooks.map((n) => ({ ...n, name: 'User edit' })),
              });
            }
            throw Error('lost ack');
          }
        };
        undo = () => {
          settings.set = original;
        };
      }
      let result = await assistant({
        action: mode === 'rejected' ? 'reject' : 'approve',
        workspaceId: 'default',
        taskId: task.id,
        expectedRevision: task.revision,
        approvalId: task.approval!.id,
        approvalRevision: task.approval!.revision,
        idempotencyKey: randomUUID(),
      });
      if (!result.ok) throw Error(result.code);
      undo?.();
      undo = undefined;
      if (mode === 'rejected') {
        expect(settings.get('notebook.state')).toEqual(initial);
        return;
      }
      if (mode === 'ack-lost' || mode === 'later-edit') {
        const paused = result.data.tasks[0]!;
        expect(paused.state).toBe('paused');
        result = await assistant({
          action: 'reconcile',
          workspaceId: 'default',
          taskId: paused.id,
          expectedRevision: paused.revision,
        });
        if (!result.ok) throw Error(result.code);
      }
      expect(result.data.tasks[0]!.state).toBe(mode === 'later-edit' ? 'paused' : 'completed');
      const final = settings.get('notebook.state') as typeof initial;
      expect(final.notes).toEqual(initial.notes);
      expect(final.tasks).toEqual([]);
      expect(final.stickies).toEqual([]);
      expect(final.notebooks).toHaveLength(mode === 'create' ? 2 : 1);
      expect(final.notebooks.at(-1)!.name).toBe(
        mode === 'later-edit' ? 'User edit' : mode === 'same-name' ? 'Before' : 'After',
      );
      await f.request(input);
      expect(requests).toBe(1);
    } finally {
      undo?.();
      await new Promise<void>((r) => server.close(() => r()));
      await f.cleanup();
    }
  });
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
        expect(prepared.data.tasks[0]!.approval).not.toBeNull();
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
        expect(prepared.data.tasks[0]!.approval).not.toBeNull();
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
        expect(prepared.data.tasks[0]!.approval).not.toBeNull();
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
        expect(prepared.data.tasks[0]!.approval).not.toBeNull();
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
        if (!planned.ok) throw Error(planned.code);
        expect(JSON.stringify(planned)).not.toContain('UNSELECTED_PRIVATE_BODY');
        if (planned.data.tasks[0]?.state === 'awaiting_approval')
          expect(planned.data.tasks[0].approval?.beforeContent).toBe('EXPLICIT_SELECTED_BODY');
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
        const composerContext = await f.request({ action: 'context' });
        if (!composerContext.ok) throw Error(composerContext.code);
        expect(composerContext.data.outbound?.payloadHash).toBe(snapshot.outbound!.payloadHash);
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
      expect(await f.request({ ...decision, payloadHash: 'b'.repeat(64) })).toMatchObject({
        ok: false,
        code: 'REVISION_CONFLICT',
      });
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
