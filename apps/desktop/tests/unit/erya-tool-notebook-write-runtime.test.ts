// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { EryaPrototypeRuntime, type EryaPrototypeDomains } from '../../src/main/erya/runtime';
import { FakeEryaModel } from '../../src/main/erya/fake-model';
import {
  proposalSchema,
  type EryaResourceRef,
  type EryaToolId,
} from '../../src/shared/erya-contract';

/** 笔记本域写工具运行验收：审批、拒绝/撤权、版本变化、未知回执对账与取消。 */

const OWNER = {
  kind: 'erya-ui',
  actorId: 'actor',
  profileId: 'profile',
  workspaceId: 'workspace',
  windowId: 'window',
} as const;

const notebookCollection = {
  resourceType: 'notebook-collection',
  resourceId: 'notebooks',
  scope: 'profile',
  resourceRevision: 'collection-1',
} as const satisfies EryaResourceRef;
const notebookName = {
  resourceType: 'notebook-name',
  resourceId: 'nb',
  scope: 'profile',
  resourceRevision: 'nb-1',
} as const satisfies EryaResourceRef;
const notebook = {
  resourceType: 'notebook',
  resourceId: 'nb',
  scope: 'profile',
  resourceRevision: 'nb-1',
} as const satisfies EryaResourceRef;
const note = {
  resourceType: 'note',
  resourceId: 'note',
  scope: 'profile',
  resourceRevision: 'note-1',
} as const satisfies EryaResourceRef;
const taskList = {
  resourceType: 'task-list',
  resourceId: 'nb',
  scope: 'profile',
  resourceRevision: 'nb-1',
} as const satisfies EryaResourceRef;
const taskItem = {
  resourceType: 'task-item',
  resourceId: 'task',
  scope: 'profile',
  resourceRevision: 'task-1',
} as const satisfies EryaResourceRef;

const knownRefs: readonly EryaResourceRef[] = [
  notebookCollection,
  notebookName,
  notebook,
  note,
  taskList,
  taskItem,
];

type ProposalInput = z.input<typeof proposalSchema>;
const plan = (proposal: ProposalInput) => ({ schemaVersion: 1 as const, steps: [proposal] });

interface Receipt {
  operationId: string;
  resourceId: string;
  beforeRevision: string;
  afterRevision: string;
}

function createNotebookWriteRuntime(script: unknown) {
  const versions = new Map([
    ['notebooks', 'collection-1'],
    ['nb', 'nb-1'],
    ['note', 'note-1'],
    ['task', 'task-1'],
  ]);
  const writes: { toolId: EryaToolId; operationId: string }[] = [];
  const receipts = new Map<string, Receipt>();
  let commits = 0;
  let verifyCalls = 0;
  let forged = false;
  const current = (ref: EryaResourceRef): EryaResourceRef => ({
    ...ref,
    resourceRevision: versions.get(ref.resourceId)!,
  });
  const commit = (toolId: EryaToolId, resource: EryaResourceRef, operationId: string): Receipt => {
    writes.push({ toolId, operationId });
    commits++;
    const afterRevision = `commit-${commits}`;
    versions.set(resource.resourceId, afterRevision);
    const receipt: Receipt = {
      operationId,
      resourceId: `${toolId}-${commits}`,
      beforeRevision: resource.resourceRevision,
      afterRevision,
    };
    receipts.set(operationId, receipt);
    return forged ? { ...receipt, afterRevision: receipt.beforeRevision } : receipt;
  };
  const verify = (receipt: Receipt) => {
    verifyCalls++;
    return Promise.resolve(
      JSON.stringify(receipts.get(receipt.operationId)) === JSON.stringify(receipt),
    );
  };
  const domains: EryaPrototypeDomains = {
    resolve: (ref) => {
      const base = knownRefs.find(
        (item) => item.resourceType === ref.resourceType && item.resourceId === ref.resourceId,
      );
      return base ? { ref: current(base), profileId: OWNER.profileId, workspaceId: null } : null;
    },
    readPage: () => Promise.reject(Error('unexpected read')),
    createBookmark: () => Promise.reject(Error('unexpected write')),
    findBookmarkReceipt: () => Promise.resolve(null),
    verifyBookmark: () => Promise.resolve(false),
    writeNotebook: (proposal, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      return Promise.resolve(commit(proposal.toolId, proposal.arguments.resource, operationId));
    },
    findNotebookReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifyNotebook: verify,
    createNote: (args, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      const toolId = 'expectedSnapshotRevision' in args ? 'note.update' : 'note.create';
      return Promise.resolve(commit(toolId, args.resource, operationId));
    },
    findNoteReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifyNote: verify,
    createTaskItem: (args, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      const toolId =
        'done' in args
          ? 'task.complete'
          : 'expectedSnapshotRevision' in args
            ? 'task.update'
            : 'task.create';
      return Promise.resolve(commit(toolId, args.resource, operationId));
    },
    findTaskItemReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifyTaskItem: verify,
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
  const grant = (toolId: EryaToolId, ref: EryaResourceRef) =>
    runtime.createGrant(
      ui,
      envelope({
        level: 'L2',
        tools: [toolId],
        resources: [ref],
        maxToolCalls: 4,
        expiresAt: 20000,
        idempotencyKey: 'grant',
      }),
    );
  const task = (grantId: string, ref: EryaResourceRef) =>
    runtime.createTask(
      ui,
      envelope({
        goal: '笔记本域写运行验收',
        contextRefs: [ref],
        grantIds: [grantId],
        budget: { maxToolCalls: 4, maxModelCalls: 1 },
        idempotencyKey: 'task',
      }),
    );
  const decide = (approval: { id: string; revision: number }, decision: 'approve' | 'reject') =>
    runtime.decide(
      ui,
      envelope({
        approvalId: approval.id,
        expectedRevision: approval.revision,
        decision,
        idempotencyKey: `approval-${decision}`,
      }),
    );
  return {
    runtime,
    ui,
    grant,
    task,
    approve: (approval: { id: string; revision: number }) => decide(approval, 'approve'),
    reject: (approval: { id: string; revision: number }) => decide(approval, 'reject'),
    writes: () => [...writes],
    verifyCalls: () => verifyCalls,
    forgeNextReceipt: () => {
      forged = true;
    },
    bump: (resourceId: string) => versions.set(resourceId, `${versions.get(resourceId)}-next`),
  };
}

type Fixture = ReturnType<typeof createNotebookWriteRuntime>;

async function awaiting(
  s: Fixture,
  toolId: EryaToolId,
  ref: EryaResourceRef,
): Promise<{ grantId: string; revision: number; approval: { id: string; revision: number } }> {
  const grant = s.grant(toolId, ref);
  let current = s.task(grant.grantId, ref);
  current = await s.runtime.plan(s.ui, current.id, current.revision);
  expect(current.state).toBe('running');
  expect(s.writes()).toHaveLength(0);
  current = await s.runtime.runNext(s.ui, current.id, current.revision);
  expect(current.state).toBe('awaiting_approval');
  expect(s.writes()).toHaveLength(0);
  return {
    grantId: grant.grantId,
    revision: grant.revision,
    approval: current.steps[0]!.approval!,
  };
}

const writeCases: readonly {
  toolId: EryaToolId;
  ref: EryaResourceRef;
  proposal: ProposalInput;
}[] = [
  {
    toolId: 'notebook.create',
    ref: notebookCollection,
    proposal: {
      toolId: 'notebook.create',
      toolVersion: 1,
      arguments: { resource: notebookCollection, name: '合成笔记本' },
    },
  },
  {
    toolId: 'notebook.rename',
    ref: notebookName,
    proposal: {
      toolId: 'notebook.rename',
      toolVersion: 1,
      arguments: { resource: notebookName, name: '重命名笔记本' },
    },
  },
  {
    toolId: 'note.create',
    ref: notebook,
    proposal: {
      toolId: 'note.create',
      toolVersion: 1,
      arguments: { resource: notebook, title: '合成笔记', content: '正文' },
    },
  },
  {
    toolId: 'note.update',
    ref: note,
    proposal: {
      toolId: 'note.update',
      toolVersion: 1,
      arguments: {
        resource: note,
        notebookId: 'nb',
        expectedSnapshotRevision: 'a'.repeat(64),
        title: '合成笔记',
        content: '更新正文',
      },
    },
  },
  {
    toolId: 'task.create',
    ref: taskList,
    proposal: {
      toolId: 'task.create',
      toolVersion: 1,
      arguments: { resource: taskList, text: '合成任务' },
    },
  },
  {
    toolId: 'task.update',
    ref: taskItem,
    proposal: {
      toolId: 'task.update',
      toolVersion: 1,
      arguments: {
        resource: taskItem,
        notebookId: 'nb',
        expectedSnapshotRevision: 'b'.repeat(64),
        text: '更新任务',
      },
    },
  },
  {
    toolId: 'task.complete',
    ref: taskItem,
    proposal: {
      toolId: 'task.complete',
      toolVersion: 1,
      arguments: {
        resource: taskItem,
        notebookId: 'nb',
        expectedSnapshotRevision: 'b'.repeat(64),
        done: true,
      },
    },
  },
];

describe('笔记本域写工具运行验收', () => {
  for (const item of writeCases) {
    it(`${item.toolId}：审批前不写入，批准后执行一次并核验通过`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item.toolId, item.ref);
      const approved = s.approve(approval);
      expect(approved.state).toBe('running');
      const done = await s.runtime.runNext(s.ui, approved.id, approved.revision);
      expect(done.state).toBe('completed');
      expect(done.steps[0]!.state).toBe('succeeded');
      expect(s.writes()).toHaveLength(1);
      expect(s.writes()[0]!.toolId).toBe(item.toolId);
      expect(s.verifyCalls()).toBe(1);
      expect(done.steps[0]!.receipt).toBeDefined();
    });

    it(`${item.toolId}：拒绝审批后取消且不写入`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item.toolId, item.ref);
      const rejected = s.reject(approval);
      expect(rejected.state).toBe('cancelled');
      expect(rejected.steps[0]!.state).toBe('cancelled');
      expect(s.writes()).toHaveLength(0);
      await expect(s.runtime.runNext(s.ui, rejected.id, rejected.revision)).rejects.toMatchObject({
        code: 'STATE',
      });
    });

    it(`${item.toolId}：批准后撤权拒绝执行`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const { grantId, revision, approval } = await awaiting(s, item.toolId, item.ref);
      const approved = s.approve(approval);
      s.runtime.revoke(s.ui, grantId, revision);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：批准后资源版本变化拒绝执行`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item.toolId, item.ref);
      const approved = s.approve(approval);
      s.bump(item.ref.resourceId);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：回执缺失暂停并在对账后完成`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item.toolId, item.ref);
      s.forgeNextReceipt();
      const approved = s.approve(approval);
      let current = await s.runtime.runNext(s.ui, approved.id, approved.revision);
      expect(current.state).toBe('paused');
      expect(current.steps[0]!.state).toBe('outcome_unknown');
      expect(s.runtime.events(s.ui, current.id).at(-1)?.code).toBe('OUTCOME_UNKNOWN');
      current = await s.runtime.reconcile(s.ui, current.id, current.revision);
      expect(current.state).toBe('completed');
      expect(current.steps[0]!.state).toBe('succeeded');
      expect(s.verifyCalls()).toBe(1);
    });

    it(`${item.toolId}：取消后不再执行`, async () => {
      const s = createNotebookWriteRuntime(plan(item.proposal));
      const grant = s.grant(item.toolId, item.ref);
      let current = s.task(grant.grantId, item.ref);
      current = await s.runtime.plan(s.ui, current.id, current.revision);
      expect(current.state).toBe('running');
      current = s.runtime.cancel(s.ui, current.id, current.revision);
      expect(current.state).toBe('cancelled');
      await expect(s.runtime.runNext(s.ui, current.id, current.revision)).rejects.toMatchObject({
        code: 'STATE',
      });
      expect(s.writes()).toHaveLength(0);
    });
  }
});
