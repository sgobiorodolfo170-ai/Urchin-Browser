// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { EryaPrototypeRuntime, type EryaPrototypeDomains } from '../../src/main/erya/runtime';
import { FakeEryaModel } from '../../src/main/erya/fake-model';
import {
  proposalSchema,
  type EryaResourceRef,
  type EryaToolId,
} from '../../src/shared/erya-contract';

/** 首批只读工具的运行验收：正常读取、未授权/撤权、资源版本变化与结果契约。 */

const OWNER = {
  kind: 'erya-ui',
  actorId: 'actor',
  profileId: 'profile',
  workspaceId: 'workspace',
  windowId: 'window',
} as const;
const RANGE = { startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-31T23:59:59.000Z' };

const page = {
  resourceType: 'tab',
  resourceId: 'tab',
  scope: 'workspace',
  resourceRevision: 'nav-1',
} as const satisfies EryaResourceRef;
const note = {
  resourceType: 'note',
  resourceId: 'note',
  scope: 'profile',
  resourceRevision: 'note-1',
} as const satisfies EryaResourceRef;
const task = {
  resourceType: 'task-item',
  resourceId: 'task',
  scope: 'profile',
  resourceRevision: 'task-1',
} as const satisfies EryaResourceRef;
const sticky = {
  resourceType: 'sticky',
  resourceId: 'sticky',
  scope: 'profile',
  resourceRevision: 'sticky-1',
} as const satisfies EryaResourceRef;
const mailMessage = {
  resourceType: 'mail-message',
  resourceId: 'mail',
  scope: 'profile',
  resourceRevision: 'mail-1',
} as const satisfies EryaResourceRef;
const mailDraft = {
  resourceType: 'mail-draft',
  resourceId: 'draft',
  scope: 'profile',
  resourceRevision: 'draft-1',
} as const satisfies EryaResourceRef;
const calendar = {
  resourceType: 'calendar',
  resourceId: 'cal',
  scope: 'profile',
  resourceRevision: 'cal-1',
} as const satisfies EryaResourceRef;

const knownRefs: readonly EryaResourceRef[] = [
  page,
  note,
  task,
  sticky,
  mailMessage,
  mailDraft,
  calendar,
];

function createReadRuntime(script: unknown) {
  const versions = new Map([
    ['tab', 'nav-1'],
    ['note', 'note-1'],
    ['task', 'task-1'],
    ['sticky', 'sticky-1'],
    ['mail', 'mail-1'],
    ['draft', 'draft-1'],
    ['cal', 'cal-1'],
  ]);
  const reads: EryaToolId[] = [];
  let duringRead: (() => void) | undefined;
  let hang = false;
  const current = (ref: EryaResourceRef): EryaResourceRef => ({
    ...ref,
    resourceRevision: versions.get(ref.resourceId)!,
  });
  const respond = (toolId: EryaToolId, ref: EryaResourceRef, signal: AbortSignal) => {
    if (signal.aborted) return Promise.reject(Error('aborted'));
    reads.push(toolId);
    if (duringRead) {
      duringRead();
      duringRead = undefined;
    }
    if (hang) {
      hang = false;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
      });
    }
    return Promise.resolve({ resource: ref, text: `${toolId}: synthetic read` });
  };
  const domains: EryaPrototypeDomains = {
    resolve: (ref) => {
      const base = knownRefs.find(
        (item) => item.resourceType === ref.resourceType && item.resourceId === ref.resourceId,
      );
      return base
        ? {
            ref: current(base),
            profileId: OWNER.profileId,
            workspaceId: base.scope === 'workspace' ? OWNER.workspaceId : null,
          }
        : null;
    },
    readPage: (ref, signal) => respond('page.read', ref, signal),
    readNote: (args, signal) => respond('note.read', args.resource, signal),
    readTaskItem: (args, signal) => respond('task.read', args.resource, signal),
    readSticky: (args, signal) => respond('sticky.read', args.resource, signal),
    readMail: (proposal, signal) => respond(proposal.toolId, proposal.arguments.resource, signal),
    readCalendar: (proposal, signal) =>
      respond(proposal.toolId, proposal.arguments.resource, signal),
    createBookmark: () => Promise.reject(Error('unexpected write')),
    findBookmarkReceipt: () => Promise.resolve(null),
    verifyBookmark: () => Promise.resolve(false),
  };
  const runtime = new EryaPrototypeRuntime({
    resolveUi: () => OWNER,
    domains,
    model: new FakeEryaModel(script),
    now: () => 1000,
  });
  const ui = runtime.bindUi({});
  const envelope = (payload: unknown) => ({
    schemaVersion: 1,
    requestId: 'request',
    workspaceId: OWNER.workspaceId,
    payload,
  });
  const grant = (tools: EryaToolId[], resources: EryaResourceRef[]) =>
    runtime.createGrant(
      ui,
      envelope({
        level: 'L2',
        tools,
        resources,
        maxToolCalls: 8,
        expiresAt: 20000,
        idempotencyKey: 'grant',
      }),
    );
  const task = (grantId: string, ref: EryaResourceRef) =>
    runtime.createTask(
      ui,
      envelope({
        calendarRange: RANGE,
        goal: '只读运行验收',
        contextRefs: [ref],
        grantIds: [grantId],
        budget: { maxToolCalls: 8, maxModelCalls: 1 },
        idempotencyKey: 'task',
      }),
    );
  return {
    runtime,
    ui,
    domains,
    grant,
    task,
    reads: () => [...reads],
    bump: (resourceId: string) => versions.set(resourceId, `${versions.get(resourceId)}-next`),
    duringRead: (fn: () => void) => {
      duringRead = fn;
    },
    hangNextRead: () => {
      hang = true;
    },
  };
}

const plan = (proposal: ProposalInput) => ({ schemaVersion: 1 as const, steps: [proposal] });

type ProposalInput = z.input<typeof proposalSchema>;

const readCases: readonly {
  toolId: EryaToolId;
  ref: EryaResourceRef;
  proposal: ProposalInput;
}[] = [
  {
    toolId: 'page.read',
    ref: page,
    proposal: { toolId: 'page.read', toolVersion: 1, arguments: { resource: page } },
  },
  {
    toolId: 'note.read',
    ref: note,
    proposal: {
      toolId: 'note.read',
      toolVersion: 1,
      arguments: { resource: note, notebookId: 'nb' },
    },
  },
  {
    toolId: 'task.read',
    ref: task,
    proposal: {
      toolId: 'task.read',
      toolVersion: 1,
      arguments: { resource: task, notebookId: 'nb' },
    },
  },
  {
    toolId: 'sticky.read',
    ref: sticky,
    proposal: {
      toolId: 'sticky.read',
      toolVersion: 1,
      arguments: { resource: sticky, notebookId: 'nb' },
    },
  },
  {
    toolId: 'mail.read',
    ref: mailMessage,
    proposal: { toolId: 'mail.read', toolVersion: 1, arguments: { resource: mailMessage } },
  },
  {
    toolId: 'mail.draft.get',
    ref: mailDraft,
    proposal: { toolId: 'mail.draft.get', toolVersion: 1, arguments: { resource: mailDraft } },
  },
  {
    toolId: 'calendar_list_calendars',
    ref: calendar,
    proposal: {
      toolId: 'calendar_list_calendars',
      toolVersion: 1,
      arguments: { resource: calendar, request: {} },
    },
  },
  {
    toolId: 'calendar_list_events',
    ref: calendar,
    proposal: {
      toolId: 'calendar_list_events',
      toolVersion: 1,
      arguments: {
        resource: calendar,
        request: { startAt: '2026-12-05T00:00:00.000Z', endAt: '2026-12-06T00:00:00.000Z' },
      },
    },
  },
  {
    toolId: 'calendar_get_event',
    ref: calendar,
    proposal: {
      toolId: 'calendar_get_event',
      toolVersion: 1,
      arguments: { resource: calendar, request: { eventId: 'event-1' } },
    },
  },
  {
    toolId: 'calendar_check_conflicts',
    ref: calendar,
    proposal: {
      toolId: 'calendar_check_conflicts',
      toolVersion: 1,
      arguments: {
        resource: calendar,
        request: {
          event: {
            calendarId: 'cal',
            title: 'Synthetic meeting',
            timeZone: 'UTC',
            startAt: '2026-12-05T09:00:00.000Z',
            endAt: '2026-12-05T10:00:00.000Z',
          },
        },
      },
    },
  },
  {
    toolId: 'calendar_find_free_slots',
    ref: calendar,
    proposal: {
      toolId: 'calendar_find_free_slots',
      toolVersion: 1,
      arguments: {
        resource: calendar,
        request: {
          startAt: '2026-12-05T00:00:00.000Z',
          endAt: '2026-12-06T00:00:00.000Z',
          durationMinutes: 30,
        },
      },
    },
  },
];

describe('首批只读工具运行验收', () => {
  for (const item of readCases) {
    it(`${item.toolId}：正常读取完成并校验结果资源`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant([item.toolId], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      expect(current.state).toBe('running');
      current = await s.runtime.runNext(s.ui, current.id, current.revision);
      expect(current.state).toBe('completed');
      expect(current.steps[0]!.state).toBe('succeeded');
      expect(s.reads()).toEqual([item.toolId]);
      expect(s.runtime.events(s.ui, current.id).at(-1)?.type).toBe('step.verified');
    });

    it(`${item.toolId}：未授权工具在计划阶段被拒绝`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant(['mail.send'], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      expect(current.state).toBe('failed');
      expect(s.reads()).toEqual([]);
      expect(s.runtime.events(s.ui, current.id).at(-1)?.code).toBe('PERMISSION_DENIED');
    });

    it(`${item.toolId}：撤权后拒绝执行读取`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant([item.toolId], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      expect(current.state).toBe('running');
      s.runtime.revoke(s.ui, grant.grantId, grant.revision);
      await expect(s.runtime.runNext(s.ui, current.id, current.revision)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      expect(s.reads()).toEqual([]);
    });

    it(`${item.toolId}：执行前资源版本变化被拒绝`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant([item.toolId], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      s.bump(item.ref.resourceId);
      await expect(s.runtime.runNext(s.ui, current.id, current.revision)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      expect(s.reads()).toEqual([]);
    });

    it(`${item.toolId}：读取期间资源版本变化不落成功`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant([item.toolId], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      s.duringRead(() => s.bump(item.ref.resourceId));
      current = await s.runtime.runNext(s.ui, current.id, current.revision);
      expect(current.state).toBe('paused');
      expect(current.steps[0]!.state).toBe('failed');
      expect(s.reads()).toEqual([item.toolId]);
      expect(s.runtime.events(s.ui, current.id).at(-1)?.code).toBe('REVISION_CONFLICT');
    });

    it(`${item.toolId}：读取中取消`, async () => {
      const s = createReadRuntime(plan(item.proposal));
      const grant = s.grant([item.toolId], [item.ref]);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      s.hangNextRead();
      const running = s.runtime.runNext(s.ui, current.id, current.revision);
      await vi.waitFor(() => expect(s.reads()).toEqual([item.toolId]));
      const live = s.runtime.snapshot(s.ui, current.id);
      const cancelled = s.runtime.cancel(s.ui, current.id, live.revision);
      expect(cancelled.state).toBe('cancelled');
      const result = await running;
      expect(result.state).toBe('cancelled');
      expect(result.steps[0]!.state).toBe('cancelled');
    });
  }

  it('page.read：结果资源与所选对象不一致时按工具失败处理', async () => {
    const s = createReadRuntime(plan(readCases[0]!.proposal));
    s.domains.readPage = () => Promise.resolve({ resource: note, text: 'forged' });
    const grant = s.grant(['page.read'], [page]);
    let current = s.task(grant.grantId, page);
    current = await s.runtime.plan(s.ui, current.id, current.revision);
    current = await s.runtime.runNext(s.ui, current.id, current.revision);
    expect(current.state).toBe('paused');
    expect(current.steps[0]!.state).toBe('failed');
    expect(s.runtime.events(s.ui, current.id).at(-1)?.code).toBe('TOOL_FAILED');
  });

  it('page.read：超长读取结果按工具失败处理', async () => {
    const s = createReadRuntime(plan(readCases[0]!.proposal));
    const read = s.domains.readPage;
    s.domains.readPage = async (ref, signal) => ({
      ...((await read(ref, signal)) as { resource: EryaResourceRef }),
      text: 'x'.repeat(16001),
    });
    const grant = s.grant(['page.read'], [page]);
    let current = s.task(grant.grantId, page);
    current = await s.runtime.plan(s.ui, current.id, current.revision);
    current = await s.runtime.runNext(s.ui, current.id, current.revision);
    expect(current.state).toBe('paused');
    expect(current.steps[0]!.state).toBe('failed');
    expect(s.runtime.events(s.ui, current.id).at(-1)?.code).toBe('TOOL_FAILED');
  });
});
