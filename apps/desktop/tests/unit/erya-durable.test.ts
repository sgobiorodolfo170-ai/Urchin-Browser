// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { eryaNativeDatabase, eryaSqlStore } from '../helpers/erya-native';
import { runMigrations, MIGRATIONS_MAIN } from '../../src/main/storage/migrations';
import { BookmarkManager } from '../../src/main/bookmarks/bookmark-manager';
import { SqliteBookmarkPersistence } from '../../src/main/bookmarks/sqlite-persistence';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
import { EryaJournalClient } from '../../src/main/erya/journal-client';
import { createEryaBookmarkDomain } from '../../src/main/erya/bookmark-domain';
import { EryaPrototypeRuntime } from '../../src/main/erya/runtime';
import { FakeEryaModel } from '../../src/main/erya/fake-model';
import type { OperationJournal, JournalOwner } from '../../src/main/erya/journal-contract';
import { webJournalRecordSchema } from '../../src/main/erya/web-journal-contract';
const owner: JournalOwner = {
  profileId: 'profile',
  workspaceId: 'workspace',
  actorId: 'actor',
  windowId: 'window',
};
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'erya-durable-'));
  const db = eryaNativeDatabase(join(root, 'main.db'));
  runMigrations(db, MIGRATIONS_MAIN);
  const persistence = new SqliteBookmarkPersistence(eryaSqlStore(db));
  const manager = new BookmarkManager(persistence);
  const folder = manager.create({ title: 'Test folder', type: 'folder' });
  const args = () => ({
    resource: {
      resourceType: 'bookmark-folder' as const,
      resourceId: folder.id,
      scope: 'profile' as const,
      resourceRevision: persistence.folderRevision(folder.id)!,
    },
    title: 'Synthetic reference',
    url: 'https://example.invalid/reference',
  });
  const input = (operationId = randomUUID()) => ({
    operationId,
    profileId: owner.profileId,
    workspaceId: owner.workspaceId,
    arguments: args(),
  });
  const store = new EryaJournalStore(eryaNativeDatabase(join(root, 'erya.db')), owner.profileId);
  const journal: OperationJournal = { request: (action) => Promise.resolve(store.handle(action)) };
  return {
    root,
    db,
    persistence,
    manager,
    folder,
    args,
    input,
    store,
    journal,
    cleanup: () => {
      store.close();
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function awaiting(s: ReturnType<typeof fixture>, journal = s.journal) {
  const domain = createEryaBookmarkDomain(s.manager, s.persistence, journal, owner);
  const args = s.args();
  let now = 1000;
  let active = true;
  const runtime = new EryaPrototypeRuntime({
    resolveUi: () => (active ? { ...owner, kind: 'erya-ui' } : null),
    now: () => now,
    domains: {
      resolve: (ref) => domain.resolveFolder(ref.resourceId),
      readPage: () => Promise.reject(Error('unused')),
      ...domain,
    },
    model: new FakeEryaModel({
      schemaVersion: 1,
      steps: [{ toolId: 'bookmark.create', toolVersion: 1, arguments: args }],
    }),
  });
  const ui = runtime.bindUi({});
  const request = (payload: unknown) => ({
    schemaVersion: 1,
    requestId: randomUUID(),
    workspaceId: owner.workspaceId,
    payload,
  });
  const g = runtime.createGrant(
    ui,
    request({
      level: 'L2',
      tools: ['bookmark.create'],
      resources: [args.resource],
      maxToolCalls: 1,
      expiresAt: 10000,
      idempotencyKey: 'grant',
    }),
  );
  let t = runtime.createTask(
    ui,
    request({
      goal: 'Save reference',
      contextRefs: [args.resource],
      grantIds: [g.grantId],
      budget: { maxToolCalls: 1, maxModelCalls: 1 },
      idempotencyKey: 'task',
    }),
  );
  t = await runtime.plan(ui, t.id, t.revision);
  t = await runtime.runNext(ui, t.id, t.revision);
  const approval = t.steps[0]!.approval!;
  t = runtime.decide(
    ui,
    request({
      approvalId: approval.id,
      expectedRevision: approval.revision,
      decision: 'approve',
      idempotencyKey: 'approve',
    }),
  );
  return {
    runtime,
    ui,
    t,
    domain,
    g,
    expire: () => {
      now = 20000;
    },
    destroy: () => {
      active = false;
    },
  };
}
describe('Erya durable domain boundary', () => {
  it('refuses to adopt a foreign database as a new Erya journal', () => {
    const s = fixture();
    try {
      expect(() => new EryaJournalStore(s.db, owner.profileId)).toThrow('PERMISSION_DENIED');
      expect(s.db.prepare("SELECT name FROM sqlite_master WHERE name='erya_meta'").all()).toEqual(
        [],
      );
    } finally {
      s.cleanup();
    }
  });
  it('requires atomic storage and never falls back to ordinary manager create', () => {
    const manager = new BookmarkManager();
    expect(() =>
      manager.createApproved({
        operationId: randomUUID(),
        profileId: owner.profileId,
        workspaceId: owner.workspaceId,
        arguments: {
          resource: {
            resourceType: 'bookmark-folder',
            scope: 'profile',
            resourceId: 'folder',
            resourceRevision: 'rev',
          },
          title: 'test',
          url: 'https://example.invalid',
        },
      }),
    ).toThrow('ATOMIC_BOOKMARK_STORAGE_REQUIRED');
    expect(manager.getCount()).toBe(0);
  });
  it('rejects unsafe URLs, forged receipts and altered actual contents', () => {
    const s = fixture();
    try {
      const input = s.input();
      expect(() =>
        s.manager.createApproved({
          ...input,
          arguments: { ...input.arguments, url: 'javascript:alert(1)' },
        }),
      ).toThrow();
      const receipt = s.manager.createApproved(input);
      expect(s.persistence.verify(input, { ...receipt, resourceId: 'forged' })).toBe(false);
      expect(s.persistence.verify(input, { ...receipt, extra: 'x' })).toBe(false);
      s.manager.update(receipt.resourceId, { title: 'manually changed' });
      expect(s.persistence.verify(input, receipt)).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it('scopes journal data, validates receipt transitions, and bounds pending reads and capacity', () => {
    const s = fixture();
    try {
      const input = s.input();
      const intent = {
        operationId: input.operationId,
        owner,
        requestHash: 'a'.repeat(64),
        resource: input.arguments.resource,
      };
      expect(s.store.handle({ action: 'get', owner, operationId: input.operationId })).toEqual([]);
      s.store.handle({ action: 'prepare', intent });
      expect(() =>
        s.store.handle({
          action: 'get',
          owner: { ...owner, actorId: 'other' },
          operationId: input.operationId,
        }),
      ).toThrow('PERMISSION_DENIED');
      expect(() =>
        s.store.handle({ action: 'pending', owner: { ...owner, profileId: 'other' }, limit: 1 }),
      ).toThrow('PERMISSION_DENIED');
      expect(() =>
        s.store.handle({
          action: 'commit',
          owner,
          operationId: randomUUID(),
          receipt: {
            operationId: randomUUID(),
            resourceId: 'x',
            beforeRevision: 'a',
            afterRevision: 'b',
          },
        }),
      ).toThrow('PERMISSION_DENIED');
      const receipt = s.manager.createApproved(input);
      expect(() =>
        s.store.handle({
          action: 'commit',
          owner,
          operationId: input.operationId,
          receipt: { ...receipt, operationId: randomUUID() },
        }),
      ).toThrow('VALIDATION');
      s.store.handle({ action: 'commit', owner, operationId: input.operationId, receipt });
      expect(
        s.store.handle({ action: 'commit', owner, operationId: input.operationId, receipt })[0]!
          .phase,
      ).toBe('committed');
      expect(() =>
        s.store.handle({
          action: 'commit',
          owner,
          operationId: input.operationId,
          receipt: { ...receipt, resourceId: 'other' },
        }),
      ).toThrow('IDEMPOTENCY_CONFLICT');
    } finally {
      s.cleanup();
    }
  });
  it('preserves pending metadata on journal capacity exhaustion', () => {
    const s = fixture();
    try {
      const db = eryaNativeDatabase(join(s.root, 'erya.db'));
      try {
        db.exec(
          "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<10000) INSERT INTO erya_operation_intents SELECT 'quota-'||x,'quota','{}' FROM n;",
        );
      } finally {
        db.close();
      }
      const input = s.input();
      expect(() =>
        s.store.handle({
          action: 'prepare',
          intent: {
            operationId: input.operationId,
            owner,
            requestHash: 'a'.repeat(64),
            resource: input.arguments.resource,
          },
        }),
      ).toThrow('BUDGET_EXCEEDED');
      expect(s.manager.getCount()).toBe(1);
    } finally {
      s.cleanup();
    }
  });
  it('rejects reopening a journal under another profile or future schema', () => {
    const s = fixture();
    try {
      const db = eryaNativeDatabase(join(s.root, 'erya.db'));
      try {
        expect(() => new EryaJournalStore(db, 'other-profile')).toThrow('PERMISSION_DENIED');
        db.exec('UPDATE erya_meta SET version=99');
        expect(() => new EryaJournalStore(db, owner.profileId)).toThrow('PERMISSION_DENIED');
      } finally {
        db.close();
      }
    } finally {
      s.cleanup();
    }
  });
  it('atomically creates a real SQL bookmark and receipt, updates manager and emits once', () => {
    const s = fixture();
    try {
      const input = s.input();
      let events = 0;
      s.manager.on('created', () => {
        events++;
      });
      const receipt = s.manager.createApproved(input);
      expect(s.manager.search('Synthetic')).toHaveLength(1);
      expect(s.persistence.verify(input, receipt)).toBe(true);
      expect(s.manager.createApproved(input)).toEqual(receipt);
      expect(events).toBe(1);
      expect(() =>
        s.manager.createApproved({ ...input, arguments: { ...input.arguments, title: 'changed' } }),
      ).toThrow('IDEMPOTENCY_CONFLICT');
      expect(() => s.manager.createApproved({ ...input, workspaceId: 'other' })).toThrow(
        'PERMISSION_DENIED',
      );
    } finally {
      s.cleanup();
    }
  });
  it.each(['create', 'update', 'move', 'delete', 'direct-sql'] as const)(
    'invalidates approval revision after ordinary %s mutation',
    (kind) => {
      const s = fixture();
      try {
        const input = s.input();
        if (kind === 'create') s.manager.create({ title: 'manual', parentId: s.folder.id });
        if (kind === 'update') s.manager.update(s.folder.id, { title: 'renamed' });
        if (kind === 'move') {
          const other = s.manager.create({ title: 'other' });
          s.manager.move(s.folder.id, other.id);
        }
        if (kind === 'delete') s.manager.delete(s.folder.id);
        if (kind === 'direct-sql')
          s.db.prepare('UPDATE bookmarks SET title=? WHERE id=?').run('external', s.folder.id);
        expect(() => s.manager.createApproved(input)).toThrow('REVISION_CONFLICT');
        expect(
          s.persistence.findReceipt(owner.profileId, owner.workspaceId, input.operationId),
        ).toBeNull();
      } finally {
        s.cleanup();
      }
    },
  );
  it('rolls back bookmark and revision when receipt insert fails, leaving memory unchanged', () => {
    const s = fixture();
    try {
      const input = s.input();
      const revision = s.persistence.folderRevision(s.folder.id);
      s.db.exec(
        "CREATE TRIGGER fail_receipt BEFORE INSERT ON bookmark_operations BEGIN SELECT RAISE(ABORT,'fault'); END;",
      );
      expect(() => s.manager.createApproved(input)).toThrow('fault');
      expect(s.persistence.folderRevision(s.folder.id)).toBe(revision);
      expect(s.manager.getCount()).toBe(1);
      expect(s.persistence.loadAll()).toHaveLength(1);
    } finally {
      s.cleanup();
    }
  });
  it('does not resurrect a deleted result when an operation is replayed, and verification fails', () => {
    const s = fixture();
    try {
      const input = s.input();
      const r = s.manager.createApproved(input);
      s.manager.delete(r.resourceId);
      expect(s.manager.createApproved(input)).toEqual(r);
      expect(s.persistence.verify(input, r)).toBe(false);
      expect(s.manager.getCount()).toBe(1);
    } finally {
      s.cleanup();
    }
  });
  it('retains receipts and revisions across independent SQL connections and restarts', () => {
    const s = fixture();
    try {
      const input = s.input();
      const receipt = s.manager.createApproved(input);
      const db = eryaNativeDatabase(join(s.root, 'main.db'));
      try {
        runMigrations(db, MIGRATIONS_MAIN);
        const p = new SqliteBookmarkPersistence(eryaSqlStore(db));
        expect(p.verify(input, receipt)).toBe(true);
        expect(p.createApproved(input).receipt).toEqual(receipt);
        expect(p.loadAll()).toHaveLength(2);
      } finally {
        db.close();
      }
    } finally {
      s.cleanup();
    }
  });
  it('executes an approved runtime plan against the real manager and persistent journal', async () => {
    const s = fixture();
    try {
      const { runtime, ui, t } = await awaiting(s);
      const done = await runtime.runNext(ui, t.id, t.revision);
      expect(done.state).toBe('completed');
      expect(s.manager.search('Synthetic')).toHaveLength(1);
      const records = s.db.prepare('SELECT * FROM bookmark_operations').all();
      expect(records).toHaveLength(1);
      expect(s.store.handle({ action: 'pending', owner, limit: 10 })).toEqual([]);
      const op = done.steps[0]!.operationId!;
      expect(s.store.handle({ action: 'get', owner, operationId: op })[0]!.phase).toBe('committed');
      expect(
        readFileSync(join(s.root, 'erya.db')).includes(Buffer.from('Synthetic reference')),
      ).toBe(false);
    } finally {
      s.cleanup();
    }
  });
  it.each(['expire', 'revoke', 'cancel', 'destroy', 'resource'] as const)(
    'rechecks %s after waiting for durable intent and before domain CAS',
    async (kind) => {
      const s = fixture();
      try {
        let release: () => void = () => {
          throw Error('not waiting');
        };
        const j: OperationJournal = {
          request: async (action) => {
            const result = s.store.handle(action);
            if (action.action === 'prepare')
              await new Promise<void>((r) => {
                release = r;
              });
            return result;
          },
        };
        const c = await awaiting(s, j);
        const running = c.runtime.runNext(c.ui, c.t.id, c.t.revision);
        if (kind === 'expire') c.expire();
        if (kind === 'revoke') c.runtime.revoke(c.ui, c.g.grantId, c.g.revision);
        if (kind === 'cancel')
          c.runtime.cancel(c.ui, c.t.id, c.runtime.snapshot(c.ui, c.t.id).revision);
        if (kind === 'destroy') c.destroy();
        if (kind === 'resource') s.manager.update(s.folder.id, { title: 'changed' });
        release();
        if (kind === 'destroy')
          await expect(running).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
        else expect((await running).state).toBe('paused');
        expect(s.manager.search('Synthetic')).toHaveLength(0);
      } finally {
        s.cleanup();
      }
    },
  );
  it('reconciles a committed bookmark after journal acknowledgement loss without a second create', async () => {
    const s = fixture();
    try {
      let fail = true;
      const j: OperationJournal = {
        request: (action) => {
          if (action.action === 'commit' && fail) {
            fail = false;
            return Promise.reject(Error('lost'));
          }
          return Promise.resolve(s.store.handle(action));
        },
      };
      const c = await awaiting(s, j);
      let t = await c.runtime.runNext(c.ui, c.t.id, c.t.revision);
      expect(t.state).toBe('paused');
      expect(s.manager.search('Synthetic')).toHaveLength(1);
      expect(s.store.handle({ action: 'pending', owner, limit: 10 })).toHaveLength(1);
      t = await c.runtime.reconcile(c.ui, t.id, t.revision);
      expect(t.state).toBe('completed');
      expect(s.manager.search('Synthetic')).toHaveLength(1);
    } finally {
      s.cleanup();
    }
  });
});
describe('Erya journal worker', () => {
  let root: string;
  let entry: string;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'erya-worker-'));
    entry = join(root, 'worker.mjs');
    await build({
      entryPoints: [resolve('tests/fixtures/erya/journal-worker.ts')],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      logLevel: 'silent',
    });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  it('rejects malformed worker responses and shuts down without retry', async () => {
    const w = new Worker(
      "const {parentPort}=require('node:worker_threads');parentPort.on('message',()=>parentPort.postMessage({ok:true,unexpected:'sql-or-secret'}));",
      { eval: true },
    );
    const c = new EryaJournalClient(w);
    await expect(c.request({ action: 'pending', owner, limit: 1 })).rejects.toThrow(
      'OUTCOME_UNKNOWN',
    );
    await c.close();
  });
  it('persists prepared intents through worker termination, scopes queries and never stores arguments', async () => {
    const path = join(root, 'worker.db');
    const intent = {
      operationId: randomUUID(),
      owner,
      requestHash: 'a'.repeat(64),
      resource: {
        resourceType: 'bookmark-folder' as const,
        resourceId: 'folder',
        scope: 'profile' as const,
        resourceRevision: 'rev',
      },
    };
    const w = new Worker(entry, { workerData: { path, profileId: owner.profileId } });
    const c = new EryaJournalClient(w);
    await c.request({ action: 'prepare', intent });
    await w.terminate();
    const next = new EryaJournalClient(
      new Worker(entry, { workerData: { path, profileId: owner.profileId } }),
    );
    try {
      expect((await next.request({ action: 'pending', owner, limit: 10 }))[0]!.operationId).toBe(
        intent.operationId,
      );
      await expect(
        next.request({
          action: 'get',
          owner: { ...owner, workspaceId: 'other' },
          operationId: intent.operationId,
        }),
      ).rejects.toThrow('PERMISSION_DENIED');
      await expect(
        next.request({ action: 'prepare', intent: { ...intent, requestHash: 'b'.repeat(64) } }),
      ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
      expect(await next.request({ action: 'prepare', intent })).toHaveLength(1);
    } finally {
      await next.close();
    }
  });
  it('persists web write receipts through worker termination and scopes owners', async () => {
    const path = join(root, 'web.db');
    const operationId = randomUUID();
    const intent = {
      operationId,
      owner,
      taskId: 'task-1',
      workspaceId: owner.workspaceId,
      toolId: 'web.click' as const,
      documentBefore: {
        tabId: 'tab-1',
        origin: 'https://example.invalid',
        frameRef: 'main' as const,
        documentRevision: 'rev-1',
      },
      targetDigest: 'd'.repeat(64),
      createdAt: Date.now(),
      expiresAt: Date.now() + 86400000,
    };
    const first = new EryaJournalClient(
      new Worker(entry, { workerData: { path, profileId: owner.profileId } }),
    );
    const prepared = await first.prepare(intent);
    expect(prepared.phase).toBe('prepared');
    const started = await first.markEffectStarted(operationId, owner);
    await first.commit(
      webJournalRecordSchema.parse({
        ...started,
        phase: 'committed',
        receipt: {
          operationId,
          resourceId: 'tab-1',
          beforeRevision: 'rev-1',
          afterRevision: 'w1-abcd',
        },
        status: 'applied',
        result: { status: 'applied' },
        updatedAt: started.updatedAt + 1,
      }),
    );
    await first.close();
    const next = new EryaJournalClient(
      new Worker(entry, { workerData: { path, profileId: owner.profileId } }),
    );
    try {
      const restored = await next.get(operationId, owner);
      expect(restored?.phase).toBe('committed');
      expect(restored?.receipt?.afterRevision).toBe('w1-abcd');
      await expect(next.get(operationId, { ...owner, windowId: 'other' })).rejects.toThrow(
        'PERMISSION_DENIED',
      );
      expect(await next.sweep(Date.now())).toEqual({ deleted: 0 });
      await expect(next.get(randomUUID(), owner)).resolves.toBeNull();
    } finally {
      await next.close();
    }
  });
  it('persists conversations through worker termination and restores the latest session', async () => {
    const path = join(root, 'conversations.db');
    const first = new EryaJournalClient(
      new Worker(entry, { workerData: { path, profileId: owner.profileId } }),
    );
    const id = randomUUID();
    await first.conversation({ action: 'conversation.create', owner, conversationId: id });
    const now = Date.now();
    await first.conversation({
      action: 'conversation.save',
      owner,
      conversationId: id,
      expectedRevision: 1,
      state: {
        id,
        title: '持久化会话',
        createdAt: now,
        updatedAt: now,
        messages: [
          {
            id: randomUUID(),
            prompt: '重启后保留',
            state: 'completed',
            response: '已保存',
            historyKey: 'legacy',
            clientMessageId: randomUUID(),
            requestHash: 'c'.repeat(64),
          },
        ],
      },
    });
    await first.close();
    const next = new EryaJournalClient(
      new Worker(entry, { workerData: { path, profileId: owner.profileId } }),
    );
    try {
      const restored = await next.conversation({
        action: 'conversation.ensure',
        owner,
        conversationId: randomUUID(),
      });
      expect(restored?.id).toBe(id);
      expect(restored?.state.messages[0]?.prompt).toBe('重启后保留');
      expect(await next.conversations({ action: 'conversation.list', owner })).toEqual([
        expect.objectContaining({ id, title: '持久化会话', messageCount: 1 }),
      ]);
    } finally {
      await next.close();
    }
  });
  it('fails closed on worker timeout and does not retry a mutation', async () => {
    const worker = new Worker('setInterval(()=>{},1000)', { eval: true });
    const c = new EryaJournalClient(worker, 30);
    await expect(c.request({ action: 'pending', owner, limit: 10 })).rejects.toThrow(
      'OUTCOME_UNKNOWN',
    );
    await expect(c.request({ action: 'pending', owner, limit: 10 })).rejects.toThrow('TOOL_FAILED');
    await c.close();
  });
});
