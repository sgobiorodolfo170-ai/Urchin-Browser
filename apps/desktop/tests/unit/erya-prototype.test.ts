// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createEryaPrototype } from '../helpers/erya-prototype';
import { eryaEventSchema, modelPlanSchema } from '../../src/shared/erya-contract';

describe('Erya scoped approval prototype', () => {
  it('limits note creation to one final step before any effect', () => {
    const note = {
      toolId: 'note.create',
      toolVersion: 1,
      arguments: {
        resource: {
          resourceType: 'notebook',
          resourceId: 'nb',
          scope: 'profile',
          resourceRevision: 'a'.repeat(64),
        },
        title: 'note',
        content: 'body',
      },
    };
    const page = {
      toolId: 'page.read',
      toolVersion: 1,
      arguments: {
        resource: {
          resourceType: 'tab',
          resourceId: 'tab',
          scope: 'workspace',
          resourceRevision: 'nav-1',
        },
      },
    };
    expect(modelPlanSchema.safeParse({ schemaVersion: 1, steps: [note, note] }).success).toBe(
      false,
    );
    expect(modelPlanSchema.safeParse({ schemaVersion: 1, steps: [note, page] }).success).toBe(
      false,
    );
    expect(modelPlanSchema.safeParse({ schemaVersion: 1, steps: [page, note] }).success).toBe(true);
  });
  it('rejects oversized requests before storing authorization', () => {
    const s = createEryaPrototype();
    expect(() =>
      s.runtime.createGrant(s.ui, s.request({ idempotencyKey: 'x', extra: 'x'.repeat(65536) })),
    ).toThrow('VALIDATION');
  });
  it('stops an over-budget model plan before any domain call', async () => {
    const s = createEryaPrototype();
    const g = s.grant();
    let t = s.task([g.grantId], { budget: { maxToolCalls: 1, maxModelCalls: 1 } });
    t = await s.runtime.plan(s.ui, t.id, t.revision);
    expect(t.state).toBe('failed');
    expect(s.readCalls()).toBe(0);
    expect(s.calls()).toBe(0);
  });
  it('does not allow snapshot mutation to change the approved write', async () => {
    const s = createEryaPrototype();
    const { t, approval } = await s.awaiting();
    const proposal = t.steps[1]!.proposal;
    if (proposal.toolId !== 'bookmark.create') throw Error('wrong fixture');
    proposal.arguments.title = 'tampered client snapshot';
    const approved = s.approve(approval);
    await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(s.bookmarks.get('bookmark-1')!.title).toBe('Synthetic reference');
  });
  it('requires the domain final CAS when a resource changes after gateway preflight', async () => {
    const s = createEryaPrototype();
    const write = s.domains.createBookmark;
    s.domains.createBookmark = (...args) => {
      s.editFolder();
      return write(...args);
    };
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    const result = await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(result.state).toBe('paused');
    expect(s.calls()).toBe(0);
    expect(s.bookmarks.size).toBe(0);
  });
  it('does not accept a forged operation receipt as completion', async () => {
    const s = createEryaPrototype();
    const write = s.domains.createBookmark;
    s.domains.createBookmark = async (...args) => {
      const receipt = await write(...args);
      if (!receipt || typeof receipt !== 'object') throw Error('wrong fixture');
      return { ...receipt, operationId: '00000000-0000-4000-8000-000000000000' };
    };
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    const result = await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(result.state).toBe('paused');
    expect(s.calls()).toBe(1);
    expect((await s.runtime.reconcile(s.ui, t.id, result.revision)).state).toBe('completed');
  });
  it('propagates grant revocation into an in-flight read abort', async () => {
    const s = createEryaPrototype();
    let aborted = false;
    s.domains.readPage = (_ref, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(Error('aborted'));
          },
          { once: true },
        ),
      );
    const { t, g } = await s.ready();
    const running = s.runtime.runNext(s.ui, t.id, t.revision);
    s.runtime.revoke(s.ui, g.grantId, g.revision);
    expect((await running).state).toBe('paused');
    expect(aborted).toBe(true);
    expect(s.calls()).toBe(0);
  });
  it('reads a selected page, waits for explicit approval, writes once and verifies the actual bookmark', async () => {
    const s = createEryaPrototype();
    const { t, approval } = await s.awaiting();
    expect(t.state).toBe('awaiting_approval');
    expect(s.readCalls()).toBe(1);
    expect(s.calls()).toBe(0);
    const approved = s.approve(approval);
    const done = await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(done.state).toBe('completed');
    expect(s.bookmarks.get('bookmark-1')).toEqual({
      title: 'Synthetic reference',
      url: 'https://example.invalid/reference',
      folderId: 'folder',
    });
    expect(s.calls()).toBe(1);
    const events = s.runtime.events(s.ui, t.id);
    expect(events.every((event) => eryaEventSchema.safeParse(event).success)).toBe(true);
    expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i + 1));
    expect(JSON.stringify(events)).not.toContain('example.invalid');
    expect(JSON.stringify(events)).not.toContain('Synthetic reference');
    await expect(s.runtime.runNext(s.ui, t.id, done.revision)).rejects.toMatchObject({
      code: 'STATE',
    });
    expect(s.calls()).toBe(1);
  });
  it.each(['profile', 'workspace', 'window', 'actor', 'kind'] as const)(
    'rejects changed trusted %s identity',
    async (field) => {
      const s = createEryaPrototype();
      const { t } = await s.ready();
      s.senders.set(s.sender, { ...s.actor, [field]: 'foreign' });
      expect(() => s.runtime.snapshot(s.ui, t.id)).toThrow('PERMISSION_DENIED');
      expect(s.calls()).toBe(0);
    },
  );
  it('rejects invented UI handles and model-supplied principal fields', () => {
    const s = createEryaPrototype();
    expect(() => s.runtime.bindUi({ ...s.actor })).toThrow('PERMISSION_DENIED');
    expect(() => s.runtime.createGrant({}, s.request({}))).toThrow('PERMISSION_DENIED');
    expect(() => s.grant({ actorId: 'forged' })).toThrow('VALIDATION');
  });
  it('requires explicit profile-scoped folder permission rather than inferring workspace ownership', () => {
    const s = createEryaPrototype();
    expect(() => s.grant({ resources: [{ ...s.folder, scope: 'workspace' }] })).toThrow(
      'PERMISSION_DENIED',
    );
    expect(() => s.runtime.createGrant(s.ui, s.request({}, 'foreign'))).toThrow();
    expect(() => s.grant({ level: 'L1' })).toThrow('PERMISSION_DENIED');
  });
  it('rejects duplicate idempotency keys with changed requests and retains equal retries', () => {
    const s = createEryaPrototype();
    const g = s.grant();
    expect(s.grant()).toEqual(g);
    expect(() => s.grant({ maxToolCalls: 4 })).toThrow('IDEMPOTENCY_CONFLICT');
    const t = s.task([g.grantId]);
    expect(s.task([g.grantId]).id).toBe(t.id);
    expect(() => s.task([g.grantId], { goal: 'different' })).toThrow('IDEMPOTENCY_CONFLICT');
  });
  it.each(['expired', 'revoked', 'changed-resource', 'unapproved', 'stale-revision'] as const)(
    'prevents a write after %s',
    async (kind) => {
      const s = createEryaPrototype();
      const { t, g, approval } = await s.awaiting();
      let revision = t.revision;
      if (kind !== 'unapproved') revision = s.approve(approval).revision;
      if (kind === 'expired') s.advance(30000);
      if (kind === 'revoked') s.runtime.revoke(s.ui, g.grantId, g.revision);
      if (kind === 'changed-resource') s.editFolder();
      await expect(
        s.runtime.runNext(s.ui, t.id, kind === 'stale-revision' ? revision - 1 : revision),
      ).rejects.toBeDefined();
      expect(s.calls()).toBe(0);
    },
  );
  it('makes approval retries idempotent and rejects amended approval parameters', async () => {
    const s = createEryaPrototype();
    const { approval } = await s.awaiting();
    const first = s.approve(approval);
    expect(s.approve(approval)).toEqual(first);
    expect(() => s.approve(approval, { arguments: { title: 'tampered' } })).toThrow('VALIDATION');
  });
  it('does not write after the user rejects the approval', async () => {
    const s = createEryaPrototype();
    const { t, approval } = await s.awaiting();
    const rejected = s.approve(approval, { decision: 'reject' });
    expect(rejected.state).toBe('cancelled');
    await expect(s.runtime.runNext(s.ui, t.id, rejected.revision)).rejects.toBeDefined();
    expect(s.calls()).toBe(0);
  });
  it('does not dispatch two concurrent writes from one approval', async () => {
    const s = createEryaPrototype();
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    const first = s.runtime.runNext(s.ui, t.id, approved.revision);
    await expect(s.runtime.runNext(s.ui, t.id, approved.revision)).rejects.toBeDefined();
    expect((await first).state).toBe('completed');
    expect(s.calls()).toBe(1);
  });
  it('retains a committed but unacknowledged write and reconciles it without replay', async () => {
    const s = createEryaPrototype();
    const write = s.domains.createBookmark;
    s.domains.createBookmark = async (...args) => {
      await write(...args);
      throw Error('private transport failure');
    };
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    let result = await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(result.state).toBe('paused');
    expect(result.steps[1]!.state).toBe('outcome_unknown');
    expect(s.calls()).toBe(1);
    await expect(s.runtime.runNext(s.ui, t.id, result.revision)).rejects.toBeDefined();
    result = await s.runtime.reconcile(s.ui, t.id, result.revision);
    expect(result.state).toBe('completed');
    expect(s.calls()).toBe(1);
    expect(JSON.stringify(result)).not.toContain('private transport failure');
  });
  it('cannot complete when readback disagrees with the approved business result', async () => {
    const s = createEryaPrototype();
    s.domains.verifyBookmark = () => Promise.resolve(false);
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    let result = await s.runtime.runNext(s.ui, t.id, approved.revision);
    expect(result.state).toBe('paused');
    result = await s.runtime.reconcile(s.ui, t.id, result.revision);
    expect(result.state).toBe('paused');
    expect(s.calls()).toBe(1);
  });
  it('aborts an in-flight read and does not start a later write', async () => {
    const s = createEryaPrototype();
    s.domains.readPage = (_ref, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(Error('abort')), { once: true }),
      );
    const { t } = await s.ready();
    const running = s.runtime.runNext(s.ui, t.id, t.revision);
    const snapshot = s.runtime.snapshot(s.ui, t.id);
    s.runtime.cancel(s.ui, t.id, snapshot.revision);
    expect((await running).state).toBe('cancelled');
    expect(s.calls()).toBe(0);
  });
  it('records already committed work when cancellation races with a write', async () => {
    const s = createEryaPrototype();
    const write = s.domains.createBookmark;
    let release: () => void = () => {
      throw Error('write did not reach its commit point');
    };
    s.domains.createBookmark = async (...args) => {
      const receipt = await write(...args);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return receipt;
    };
    const { t, approval } = await s.awaiting();
    const approved = s.approve(approval);
    const running = s.runtime.runNext(s.ui, t.id, approved.revision);
    await Promise.resolve();
    const snapshot = s.runtime.snapshot(s.ui, t.id);
    s.runtime.cancel(s.ui, t.id, snapshot.revision);
    release();
    const done = await running;
    expect(done.state).toBe('cancelled');
    expect(done.steps[1]!.state).toBe('succeeded');
    expect(s.calls()).toBe(1);
  });
  it('discards a page result when navigation changes during extraction', async () => {
    const s = createEryaPrototype();
    const read = s.domains.readPage;
    s.domains.readPage = async (...args) => {
      const result = await read(...args);
      s.navigate();
      return result;
    };
    const { t } = await s.ready();
    expect((await s.runtime.runNext(s.ui, t.id, t.revision)).state).toBe('paused');
    expect(s.calls()).toBe(0);
  });
  it.each(['shell.run', 'bookmark.delete', 'erya.grants.create'])(
    'does not register model-proposed %s',
    async (toolId) => {
      const s = createEryaPrototype({
        schemaVersion: 1,
        steps: [{ toolId, toolVersion: 1, arguments: {} }],
      });
      const { t } = await s.ready();
      expect(t.state).toBe('failed');
      expect(s.calls()).toBe(0);
    },
  );
  it('rejects risk overrides, arbitrary protocols and additional model fields', () => {
    const s = createEryaPrototype();
    const step = {
      toolId: 'bookmark.create',
      toolVersion: 1,
      arguments: { resource: s.folder, title: 'x', url: 'javascript:alert(1)' },
    };
    expect(modelPlanSchema.safeParse({ schemaVersion: 1, steps: [step] }).success).toBe(false);
    expect(
      modelPlanSchema.safeParse({ schemaVersion: 1, steps: [{ ...step, risk: 'read' }] }).success,
    ).toBe(false);
  });
  it('reserves shared grant quota before asynchronous calls across tasks', async () => {
    const s = createEryaPrototype({
      schemaVersion: 1,
      steps: [
        {
          toolId: 'page.read',
          toolVersion: 1,
          arguments: {
            resource: {
              resourceType: 'tab',
              resourceId: 'tab',
              scope: 'workspace',
              resourceRevision: 'nav-1',
            },
          },
        },
      ],
    });
    const g = s.grant({ level: 'L1', tools: ['page.read'], resources: [s.page], maxToolCalls: 1 });
    let a = s.task([g.grantId]);
    let b = s.task([g.grantId], { idempotencyKey: 'second-task' });
    a = await s.runtime.plan(s.ui, a.id, a.revision);
    b = await s.runtime.plan(s.ui, b.id, b.revision);
    const first = s.runtime.runNext(s.ui, a.id, a.revision);
    await expect(s.runtime.runNext(s.ui, b.id, b.revision)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    await first;
    expect(s.readCalls()).toBe(1);
  });
});
