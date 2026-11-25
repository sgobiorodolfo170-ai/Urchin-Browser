// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEryaPrototype } from '../helpers/erya-prototype';
import { eryaNativeDatabase } from '../helpers/erya-native';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
import { EryaDurableSession } from '../../src/main/erya/durable-session';
import { FakeEryaModel } from '../../src/main/erya/fake-model';
import { runtimeStateSchema, type SessionPersistence } from '../../src/main/erya/state-contract';
async function fixture() {
  const s = createEryaPrototype();
  const root = mkdtempSync(join(tmpdir(), 'erya-session-'));
  const store = new EryaJournalStore(eryaNativeDatabase(join(root, 'erya.db')), s.actor.profileId);
  const port: SessionPersistence = {
    session: (a) => Promise.resolve().then(() => store.session(a)),
  };
  const model = new FakeEryaModel({
    schemaVersion: 1,
    steps: [
      { toolId: 'page.read', toolVersion: 1, arguments: { resource: s.page } },
      {
        toolId: 'bookmark.create',
        toolVersion: 1,
        arguments: {
          resource: s.folder,
          title: 'Synthetic reference',
          url: 'https://example.invalid/reference',
        },
      },
    ],
  });
  const deps = {
    resolveUi: (sender: unknown) => s.senders.get(sender as object),
    domains: s.domains,
    model,
    now: () => 1000,
  };
  const session = await EryaDurableSession.open(port, s.actor, deps);
  const ui = session.runtime.bindUi(s.sender);
  const grantPayload = (key = 'grant') => ({
    level: 'L2',
    tools: ['page.read', 'bookmark.create'],
    resources: [s.page, s.folder],
    maxToolCalls: 8,
    expiresAt: 10000,
    idempotencyKey: key,
  });
  const taskPayload = (grantId: string) => ({
    goal: 'Save reference',
    contextRefs: [s.page, s.folder],
    grantIds: [grantId],
    budget: { maxToolCalls: 4, maxModelCalls: 2 },
    idempotencyKey: 'task',
  });
  const saved = () =>
    store.session({ action: 'session.load', owner: s.actor, sessionId: session.sessionId })!;
  const ready = async () => {
    const g = await session.command((r) => r.createGrant(ui, s.request(grantPayload())));
    let t = await session.command((r) => r.createTask(ui, s.request(taskPayload(g.grantId))));
    t = await session.command((r) => r.plan(ui, t.id, t.revision));
    t = await session.command((r) => r.runNext(ui, t.id, t.revision));
    t = await session.command((r) => r.runNext(ui, t.id, t.revision));
    return { t, g };
  };
  return {
    s,
    store,
    port,
    deps,
    session,
    ui,
    grantPayload,
    taskPayload,
    saved,
    ready,
    cleanup: () => {
      session.runtime.abortAll();
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
describe('Erya durable task session', () => {
  it.each(['revoke', 'cancel'] as const)(
    'persists %s while a checkpoint is pending and prevents the read dispatch',
    async (kind) => {
      const f = await fixture();
      try {
        let release!: () => void;
        let entered!: () => void;
        const waiting = new Promise<void>((r) => {
          entered = r;
        });
        let held = false;
        const port: SessionPersistence = {
          session: async (action) => {
            if (
              !held &&
              action.action === 'session.save' &&
              action.state.tasks.some((t) => t.steps.some((s) => s.state === 'running'))
            ) {
              held = true;
              entered();
              await new Promise<void>((r) => {
                release = r;
              });
            }
            return f.port.session(action);
          },
        };
        const s = await EryaDurableSession.open(port, f.s.actor, f.deps);
        const ui = s.runtime.bindUi(f.s.sender);
        const g = await s.command((r) => r.createGrant(ui, f.s.request(f.grantPayload())));
        let t = await s.command((r) => r.createTask(ui, f.s.request(f.taskPayload(g.grantId))));
        t = await s.command((r) => r.plan(ui, t.id, t.revision));
        const running = s.command((r) => r.runNext(ui, t.id, t.revision));
        await waiting;
        const control = s.control((r) =>
          kind === 'revoke'
            ? r.revoke(ui, g.grantId, g.revision)
            : r.cancel(ui, t.id, r.snapshot(ui, t.id).revision),
        );
        release();
        await control;
        await running;
        expect(f.s.readCalls()).toBe(0);
        expect(f.s.calls()).toBe(0);
        const saved = f.store.session({
          action: 'session.load',
          owner: f.s.actor,
          sessionId: s.sessionId,
        })!;
        if (kind === 'revoke') expect(saved.state.grants[0]!.revoked).toBe(true);
        else expect(saved.state.tasks[0]!.cancelled).toBe(true);
      } finally {
        f.cleanup();
      }
    },
  );
  it('transactionally upgrades a version 1 journal without adopting Pi data', async () => {
    const f = await fixture();
    try {
      const input = eryaNativeDatabase(':memory:');
      try {
        input.exec(
          "CREATE TABLE erya_meta (singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL,profile_id TEXT NOT NULL);INSERT INTO erya_meta VALUES(1,1,'profile');CREATE TABLE erya_operation_intents(operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,record_json TEXT NOT NULL);",
        );
        const journal = new EryaJournalStore(input, 'profile');
        expect(input.prepare('SELECT version FROM erya_meta').get()).toEqual({ version: 3 });
        expect(
          journal.session({ action: 'session.load', owner: f.s.actor, sessionId: randomUUID() }),
        ).toBeNull();
      } finally {
        input.close();
      }
    } finally {
      f.cleanup();
    }
  });
  it('persists tasks, grants, decisions, events, budget and compact idempotency references', async () => {
    const f = await fixture();
    try {
      const { t } = await f.ready();
      const approval = t.steps[1]!.approval!;
      let state = f.saved().state;
      expect(state.tasks[0]!.state).toBe('awaiting_approval');
      expect(state.tasks[0]!.modelCalls).toBe(1);
      expect(state.ledger).toHaveLength(2);
      const approved = await f.session.command((r) =>
        r.decide(
          f.ui,
          f.s.request({
            approvalId: approval.id,
            expectedRevision: approval.revision,
            decision: 'approve',
            idempotencyKey: 'approve',
          }),
        ),
      );
      const write = f.s.domains.createBookmark;
      f.s.domains.createBookmark = (...args) => {
        const step = f.saved().state.tasks[0]!.steps[1]!;
        expect(step.state).toBe('running');
        expect(step.operationId).toBe(args[1]);
        expect(step.approval!.consumed).toBe(true);
        return write(...args);
      };
      const done = await f.session.command((r) => r.runNext(f.ui, t.id, approved.revision));
      expect(done.state).toBe('completed');
      state = f.saved().state;
      expect(state.tasks[0]!.state).toBe('completed');
      expect(state.tasks[0]!.busy).toBe(false);
      expect(state.tasks[0]!.events.map((e) => e.sequence)).toEqual(
        state.tasks[0]!.events.map((_, i) => i + 1),
      );
      expect(JSON.stringify(state)).not.toContain('AbortController');
      expect(state.ledger[2]!.result).toEqual({ kind: 'task', id: t.id });
    } finally {
      f.cleanup();
    }
  });
  it('recovers paused, revokes old grants and requires a new approval before writing', async () => {
    const f = await fixture();
    try {
      const { t, g } = await f.ready();
      const old = t.steps[1]!.approval!;
      const recovered = await EryaDurableSession.open(
        f.port,
        f.s.actor,
        f.deps,
        f.session.sessionId,
      );
      const ui = recovered.runtime.bindUi(f.s.sender);
      let current = recovered.runtime.snapshot(ui, t.id);
      expect(current.state).toBe('paused');
      expect(recovered.runtime.exportState().grants[0]!.revoked).toBe(true);
      await expect(
        recovered.command((r) => r.runNext(ui, t.id, current.revision)),
      ).rejects.toMatchObject({ code: 'STATE' });
      await expect(
        recovered.command((r) =>
          r.decide(
            ui,
            f.s.request({
              approvalId: old.id,
              expectedRevision: old.revision,
              decision: 'approve',
              idempotencyKey: 'old',
            }),
          ),
        ),
      ).rejects.toThrow();
      await expect(
        recovered.command((r) => r.resume(ui, t.id, current.revision, [g.grantId])),
      ).rejects.toThrow('PERMISSION_DENIED');
      const fresh = await recovered.command((r) =>
        r.createGrant(ui, f.s.request(f.grantPayload('fresh'))),
      );
      current = await recovered.command((r) =>
        r.resume(ui, t.id, current.revision, [fresh.grantId]),
      );
      current = await recovered.command((r) => r.runNext(ui, t.id, current.revision));
      expect(current.state).toBe('awaiting_approval');
      expect(f.s.calls()).toBe(0);
      expect(recovered.runtime.exportState().tasks[0]!.approvalHistory).toHaveLength(1);
      const ticket = current.steps[1]!.approval!;
      current = await recovered.command((r) =>
        r.decide(
          ui,
          f.s.request({
            approvalId: ticket.id,
            expectedRevision: ticket.revision,
            decision: 'approve',
            idempotencyKey: 'fresh-approval',
          }),
        ),
      );
      expect((await recovered.command((r) => r.runNext(ui, t.id, current.revision))).state).toBe(
        'completed',
      );
      expect(f.s.calls()).toBe(1);
    } finally {
      f.cleanup();
    }
  });
  it('recovers a persisted in-flight write as unknown and reconciles without replay', async () => {
    const f = await fixture();
    try {
      const { t } = await f.ready();
      const approval = t.steps[1]!.approval!;
      const approved = await f.session.command((r) =>
        r.decide(
          f.ui,
          f.s.request({
            approvalId: approval.id,
            expectedRevision: approval.revision,
            decision: 'approve',
            idempotencyKey: 'approve',
          }),
        ),
      );
      const write = f.s.domains.createBookmark;
      let arrived!: () => void;
      const entered = new Promise<void>((r) => {
        arrived = r;
      });
      f.s.domains.createBookmark = async (...args) => {
        await write(...args);
        arrived();
        return new Promise(() => {
          /* 模拟宿主已退出，领域响应不再返回。 */
        });
      };
      void f.session.command((r) => r.runNext(f.ui, t.id, approved.revision));
      await entered;
      expect(f.saved().state.tasks[0]!.busy).toBe(true);
      const recovered = await EryaDurableSession.open(
        f.port,
        f.s.actor,
        f.deps,
        f.session.sessionId,
      );
      const ui = recovered.runtime.bindUi(f.s.sender);
      const current = recovered.runtime.snapshot(ui, t.id);
      expect(current.steps[1]!.state).toBe('outcome_unknown');
      await expect(
        recovered.command((r) => r.resume(ui, t.id, current.revision, [current.id])),
      ).rejects.toThrow('STATE');
      expect((await recovered.command((r) => r.reconcile(ui, t.id, current.revision))).state).toBe(
        'completed',
      );
      expect(f.s.calls()).toBe(1);
    } finally {
      f.cleanup();
    }
  });
  it.each(['planning', 'tool'] as const)(
    'prevents %s effects after checkpoint failure and refuses memory fallback',
    async (phase) => {
      const f = await fixture();
      try {
        let fail = false;
        const port: SessionPersistence = {
          session: (a) => {
            if (
              fail &&
              a.action === 'session.save' &&
              (phase === 'planning'
                ? a.state.tasks.some((t) => t.state === 'planning')
                : a.state.tasks.some((t) => t.steps.some((s) => s.state === 'running')))
            )
              return Promise.reject(Error('private disk path'));
            return f.port.session(a);
          },
        };
        const s = await EryaDurableSession.open(port, f.s.actor, f.deps);
        const ui = s.runtime.bindUi(f.s.sender);
        const g = await s.command((r) => r.createGrant(ui, f.s.request(f.grantPayload())));
        let t = await s.command((r) => r.createTask(ui, f.s.request(f.taskPayload(g.grantId))));
        if (phase === 'tool') t = await s.command((r) => r.plan(ui, t.id, t.revision));
        fail = true;
        await expect(
          s.command((r) =>
            phase === 'planning' ? r.plan(ui, t.id, t.revision) : r.runNext(ui, t.id, t.revision),
          ),
        ).rejects.toThrow('OUTCOME_UNKNOWN');
        expect(f.s.readCalls()).toBe(0);
        expect(f.s.calls()).toBe(0);
        await expect(s.command((r) => r.snapshot(ui, t.id))).rejects.toThrow('OUTCOME_UNKNOWN');
      } finally {
        f.cleanup();
      }
    },
  );
  it('keeps shared store CAS conflicts from executing stale instances', async () => {
    const f = await fixture();
    try {
      await EryaDurableSession.open(f.port, f.s.actor, f.deps, f.session.sessionId);
      await expect(
        f.session.command((r) => r.createGrant(f.ui, f.s.request(f.grantPayload()))),
      ).rejects.toThrow('OUTCOME_UNKNOWN');
      expect(f.s.calls()).toBe(0);
    } finally {
      f.cleanup();
    }
  });
  it.each(['actorId', 'profileId', 'workspaceId', 'windowId'] as const)(
    'denies persisted session access by changed %s',
    async (field) => {
      const f = await fixture();
      try {
        await expect(
          EryaDurableSession.open(
            f.port,
            { ...f.s.actor, [field]: 'other' },
            f.deps,
            f.session.sessionId,
          ),
        ).rejects.toThrow('PERMISSION_DENIED');
      } finally {
        f.cleanup();
      }
    },
  );
  it('round trips idempotent task IDs while rejecting altered requests after recovery', async () => {
    const f = await fixture();
    try {
      const { t, g } = await f.ready();
      const s = await EryaDurableSession.open(f.port, f.s.actor, f.deps, f.session.sessionId);
      const ui = s.runtime.bindUi(f.s.sender);
      const same = await s.command((r) => r.createTask(ui, f.s.request(f.taskPayload(g.grantId))));
      expect(same.id).toBe(t.id);
      expect(same.state).toBe('paused');
      await expect(
        s.command((r) =>
          r.createTask(ui, f.s.request({ ...f.taskPayload(g.grantId), goal: 'changed' })),
        ),
      ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    } finally {
      f.cleanup();
    }
  });
  it('rejects malformed snapshots and never upgrades a future journal schema', async () => {
    const f = await fixture();
    try {
      const { t } = await f.ready();
      const state = f.saved().state;
      expect(
        runtimeStateSchema.safeParse({ ...state, tasks: [{ ...state.tasks[0], calls: 99 }] })
          .success,
      ).toBe(false);
      expect(
        runtimeStateSchema.safeParse({
          ...state,
          tasks: [
            {
              ...state.tasks[0],
              id: t.id,
              events: [{ ...state.tasks[0]!.events[0], sequence: 100 }],
            },
          ],
        }).success,
      ).toBe(false);
      expect(() =>
        f.store.session({
          action: 'session.save',
          owner: f.s.actor,
          sessionId: randomUUID(),
          expectedRevision: 1,
          state,
        }),
      ).toThrow('REVISION_CONFLICT');
      expect(() =>
        f.store.session({
          action: 'session.save',
          owner: { ...f.s.actor, actorId: 'foreign' },
          sessionId: randomUUID(),
          expectedRevision: 0,
          state,
        }),
      ).toThrow('PERMISSION_DENIED');
    } finally {
      f.cleanup();
    }
  });
});
