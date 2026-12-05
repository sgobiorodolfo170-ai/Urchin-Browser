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

/** 邮件写工具运行验收：审批、拒绝/撤权、版本变化、未知回执对账与取消。 */

const OWNER = {
  kind: 'erya-ui',
  actorId: 'actor',
  profileId: 'profile',
  workspaceId: 'workspace',
  windowId: 'window',
} as const;

const mailMessage = {
  resourceType: 'mail-message',
  resourceId: 'msg',
  scope: 'profile',
  resourceRevision: 'msg-1',
} as const satisfies EryaResourceRef;
const mailDraft = {
  resourceType: 'mail-draft',
  resourceId: 'draft',
  scope: 'profile',
  resourceRevision: 'draft-1',
} as const satisfies EryaResourceRef;
const knownRefs: readonly EryaResourceRef[] = [mailMessage, mailDraft];

const draftInput = {
  to: ['recipient@example.invalid'],
  subject: '合成主题',
  text: '合成正文',
};

type ProposalInput = z.input<typeof proposalSchema>;
const plan = (proposal: ProposalInput) => ({ schemaVersion: 1 as const, steps: [proposal] });

interface Receipt {
  operationId: string;
  resourceId: string;
  beforeRevision: string;
  afterRevision: string;
}

function createMailWriteRuntime(script: unknown) {
  const versions = new Map([
    ['msg', 'msg-1'],
    ['draft', 'draft-1'],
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
    writeMail: (proposal, operationId, signal, authorize) => {
      if (signal.aborted) return Promise.reject(Error('aborted'));
      authorize();
      const beforeRevision = proposal.arguments.resource.resourceRevision;
      writes.push({ toolId: proposal.toolId, operationId });
      commits++;
      const resourceId =
        proposal.toolId === 'mail.draft.create'
          ? `draft-${commits}`
          : proposal.arguments.resource.resourceId;
      const afterRevision = `commit-${commits}`;
      if (proposal.toolId !== 'mail.draft.create') versions.set('draft', afterRevision);
      const receipt: Receipt = { operationId, resourceId, beforeRevision, afterRevision };
      receipts.set(operationId, receipt);
      return Promise.resolve(forged ? { ...receipt, afterRevision: beforeRevision } : receipt);
    },
    findMailReceipt: (operationId) => Promise.resolve(receipts.get(operationId) ?? null),
    verifyMail: (receipt) => {
      verifyCalls++;
      return Promise.resolve(
        JSON.stringify(receipts.get(receipt.operationId)) === JSON.stringify(receipt),
      );
    },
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
  const task = (grantId: string, ref: EryaResourceRef) =>
    runtime.createTask(
      ui,
      envelope({
        goal: '邮件写运行验收',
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

type Fixture = ReturnType<typeof createMailWriteRuntime>;

async function awaiting(
  s: Fixture,
  toolId: EryaToolId,
  ref: EryaResourceRef,
): Promise<{ grantId: string; revision: number; approval: { id: string; revision: number } }> {
  const grant = s.grant(toolId);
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
    toolId: 'mail.draft.create',
    ref: mailMessage,
    proposal: {
      toolId: 'mail.draft.create',
      toolVersion: 1,
      arguments: { resource: mailMessage, draft: draftInput },
    },
  },
  {
    toolId: 'mail.draft.update',
    ref: mailDraft,
    proposal: {
      toolId: 'mail.draft.update',
      toolVersion: 1,
      arguments: { resource: mailDraft, draft: draftInput },
    },
  },
  {
    toolId: 'mail.send',
    ref: mailDraft,
    proposal: { toolId: 'mail.send', toolVersion: 1, arguments: { resource: mailDraft } },
  },
];

describe('邮件写工具运行验收', () => {
  for (const item of writeCases) {
    it(`${item.toolId}：审批前不写入，批准后执行一次并核验通过`, async () => {
      const s = createMailWriteRuntime(plan(item.proposal));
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
      const s = createMailWriteRuntime(plan(item.proposal));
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
      const s = createMailWriteRuntime(plan(item.proposal));
      const { grantId, revision, approval } = await awaiting(s, item.toolId, item.ref);
      const approved = s.approve(approval);
      s.runtime.revoke(s.ui, grantId, revision);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：批准后资源版本变化拒绝执行`, async () => {
      const s = createMailWriteRuntime(plan(item.proposal));
      const { approval } = await awaiting(s, item.toolId, item.ref);
      const approved = s.approve(approval);
      s.bump(item.ref.resourceId);
      await expect(s.runtime.runNext(s.ui, approved.id, approved.revision)).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      expect(s.writes()).toHaveLength(0);
    });

    it(`${item.toolId}：回执缺失暂停并在对账后完成`, async () => {
      const s = createMailWriteRuntime(plan(item.proposal));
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
      const s = createMailWriteRuntime(plan(item.proposal));
      const grant = s.grant(item.toolId);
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
