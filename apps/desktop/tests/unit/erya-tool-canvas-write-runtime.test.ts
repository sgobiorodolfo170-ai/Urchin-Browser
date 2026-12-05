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

/** 便签与书签写工具运行验收：审批、拒绝/撤权、版本变化、未知回执对账与取消。 */

const OWNER = {
  kind: 'erya-ui',
  actorId: 'actor',
  profileId: 'profile',
  workspaceId: 'workspace',
  windowId: 'window',
} as const;

const canvas = {
  resourceType: 'canvas',
  resourceId: 'nb',
  scope: 'profile',
  resourceRevision: 'canvas-1',
} as const satisfies EryaResourceRef;
const stickyOne = {
  resourceType: 'sticky',
  resourceId: 's1',
  scope: 'profile',
  resourceRevision: 'sticky-1',
} as const satisfies EryaResourceRef;
const stickyTwo = {
  resourceType: 'sticky',
  resourceId: 's2',
  scope: 'profile',
  resourceRevision: 'sticky-2',
} as const satisfies EryaResourceRef;
const folder = {
  resourceType: 'bookmark-folder',
  resourceId: 'folder',
  scope: 'profile',
  resourceRevision: 'folder-1',
} as const satisfies EryaResourceRef;

const knownRefs: readonly EryaResourceRef[] = [canvas, stickyOne, stickyTwo, folder];

type ProposalInput = z.input<typeof proposalSchema>;
const plan = (proposal: ProposalInput) => ({ schemaVersion: 1 as const, steps: [proposal] });

interface Receipt {
  operationId: string;
  resourceId: string;
  beforeRevision: string;
  afterRevision: string;
}

function createCanvasWriteRuntime(script: unknown) {
  const versions = new Map([
    ['nb', 'canvas-1'],
    ['s1', 'sticky-1'],
    ['s2', 'sticky-2'],
    ['folder', 'folder-1'],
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
    createBookmark: (args, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      return Promise.resolve(commit('bookmark.create', args.resource, operationId));
    },
    findBookmarkReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifyBookmark: verify,
    writeSticky: (args, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      const toolId =
        'items' in args
          ? 'sticky.layout'
          : 'text' in args
            ? 'expectedSnapshotRevision' in args
              ? 'sticky.update'
              : 'sticky.create'
            : 'sticky.move';
      return Promise.resolve(commit(toolId, args.resource, operationId));
    },
    findStickyReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifySticky: verify,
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
  const grant = (toolId: EryaToolId) =>
    runtime.createGrant(
      ui,
      envelope({
        level: 'L2',
        tools: [toolId],
        resources: [...knownRefs],
        maxToolCalls: 4,
        expiresAt: 20000,
        idempotencyKey: 'grant',
      }),
    );
  const task = (grantId: string, refs: EryaResourceRef[], canvasMode?: 'layout') =>
    runtime.createTask(
      ui,
      envelope({
        ...(canvasMode ? { canvasMode } : {}),
        goal: '便签与书签写运行验收',
        contextRefs: refs,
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

type Fixture = ReturnType<typeof createCanvasWriteRuntime>;

interface WriteCase {
  toolId: EryaToolId;
  ref: EryaResourceRef;
  refs: EryaResourceRef[];
  canvasMode?: 'layout';
  proposal: ProposalInput;
}

async function awaiting(
  s: Fixture,
  item: WriteCase,
): Promise<{ grantId: string; revision: number; approval: { id: string; revision: number } }> {
  const grant = s.grant(item.toolId);
  let current = s.task(grant.grantId, item.refs, item.canvasMode);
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

const writeCases: readonly WriteCase[] = [
  {
    toolId: 'sticky.create',
    ref: canvas,
    refs: [canvas],
    proposal: {
      toolId: 'sticky.create',
      toolVersion: 1,
      arguments: {
        resource: canvas,
        text: '新便签',
        x: 40,
        y: 40,
        width: 240,
        height: 160,
        color: 'amber',
      },
    },
  },
  {
    toolId: 'sticky.update',
    ref: stickyOne,
    refs: [stickyOne],
    proposal: {
      toolId: 'sticky.update',
      toolVersion: 1,
      arguments: {
        resource: stickyOne,
        notebookId: 'nb',
        expectedSnapshotRevision: 'a'.repeat(64),
        text: '更新文本',
      },
    },
  },
  {
    toolId: 'sticky.move',
    ref: stickyOne,
    refs: [stickyOne],
    proposal: {
      toolId: 'sticky.move',
      toolVersion: 1,
      arguments: {
        resource: stickyOne,
        notebookId: 'nb',
        expectedSnapshotRevision: 'a'.repeat(64),
        x: 100,
        y: 120,
      },
    },
  },
  {
    toolId: 'sticky.layout',
    ref: canvas,
    refs: [canvas, stickyOne, stickyTwo],
    canvasMode: 'layout',
    proposal: {
      toolId: 'sticky.layout',
      toolVersion: 1,
      arguments: {
        resource: canvas,
        items: [
          { resource: stickyOne, x: 80, y: 80 },
          { resource: stickyTwo, x: 420, y: 80 },
        ],
      },
    },
  },
  {
    toolId: 'bookmark.create',
    ref: folder,
    refs: [folder],
    proposal: {
      toolId: 'bookmark.create',
      toolVersion: 1,
      arguments: {
        resource: folder,
        title: '合成书签',
        url: 'https://example.invalid/synthetic',
      },
    },
  },
];

describe('便签与书签写工具运行验收', () => {
  for (const item of writeCases) {
    it(`${item.toolId}：审批前不写入，批准后执行一次并核验通过`, async () => {
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item);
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
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item);
      const rejected = s.reject(approval);
      expect(rejected.state).toBe('cancelled');
      expect(rejected.steps[0]!.state).toBe('cancelled');
      expect(s.writes()).toHaveLength(0);
      await expect(s.runtime.runNext(s.ui, rejected.id, rejected.revision)).rejects.toMatchObject({
        code: 'STATE',
      });
    });

    it(`${item.toolId}：批准后撤权拒绝执行`, async () => {
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const { grantId, revision, approval } = await awaiting(s, item);
      const approved = s.approve(approval);
      s.runtime.revoke(s.ui, grantId, revision);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：批准后资源版本变化拒绝执行`, async () => {
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item);
      const approved = s.approve(approval);
      s.bump(item.ref.resourceId);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：回执缺失暂停并在对账后完成`, async () => {
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item);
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
      const s = createCanvasWriteRuntime(plan(item.proposal));
      const grant = s.grant(item.toolId);
      let current = s.task(grant.grantId, item.refs, item.canvasMode);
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
