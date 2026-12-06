/** 内部持久快照合同。只供可信宿主与存储worker使用，不接受模型/渲染进程提交快照。 */
import { z } from 'zod';
import {
  grantCreateSchema,
  taskCreateSchema,
  proposalSchema,
  taskStateSchema,
  stepStateSchema,
  eryaEventSchema,
  validNoteSequence,
  isEryaWriteTool,
  webApprovalSummarySchema,
  webHandoffSchema,
} from '../../shared/erya-contract';
import { bookmarkReceiptSchema } from '../bookmarks/approved-create';
const id = z.string().min(1).max(80);
const revision = z.number().int().positive();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const eryaPrincipalSchema = z
  .object({ kind: z.literal('erya-ui'), actorId: id, profileId: id, workspaceId: id, windowId: id })
  .strict();
export type EryaPrincipal = z.infer<typeof eryaPrincipalSchema>;
export const storedApprovalSchema = z
  .object({
    id,
    revision,
    decision: z.enum(['pending', 'approved', 'rejected']),
    expiresAt: z.number().int().nonnegative().nullable(),
    binding: digest,
    grantId: id,
    grantRevision: revision,
    consumed: z.boolean(),
    /** web 写审批的页面上下文绑定；非 web 审批保持缺失。 */
    contextDigest: digest.optional(),
    webContext: webApprovalSummarySchema.optional(),
  })
  .strict()
  .refine((approval) => !approval.contextDigest || !!approval.webContext);
export const storedStepSchema = z
  .object({
    id,
    proposal: proposalSchema,
    argsHash: digest,
    state: stepStateSchema,
    approval: storedApprovalSchema.optional(),
    operationId: z.string().uuid().optional(),
    receipt: bookmarkReceiptSchema.optional(),
  })
  .strict();
export const storedGrantSchema = grantCreateSchema
  .extend({
    id,
    owner: eryaPrincipalSchema,
    revision,
    used: z.number().int().nonnegative(),
    revoked: z.boolean(),
  })
  .strict();
export const storedTaskSchema = z
  .object({
    id,
    owner: eryaPrincipalSchema,
    input: taskCreateSchema,
    state: taskStateSchema,
    revision,
    planRevision: z.number().int().nonnegative(),
    steps: z
      .array(storedStepSchema)
      .max(8)
      .refine((steps) => validNoteSequence(steps.map((step) => step.proposal))),
    events: z.array(eryaEventSchema).max(512),
    calls: z.number().int().nonnegative(),
    modelCalls: z.number().int().nonnegative(),
    busy: z.boolean(),
    cancelled: z.boolean(),
    reasonCode: z.literal('handoff_required').optional(),
    handoff: webHandoffSchema.optional(),
    approvalHistory: z
      .array(z.object({ stepId: id, approval: storedApprovalSchema }).strict())
      .max(64)
      .optional(),
  })
  .strict();
export const runtimeStateSchema = z
  .object({
    version: z.literal(1),
    grants: z.array(storedGrantSchema).max(100),
    tasks: z.array(storedTaskSchema).max(100),
    ledger: z
      .array(
        z
          .object({
            key: digest,
            hash: digest,
            result: z.object({ kind: z.enum(['task', 'grant']), id }).strict(),
          })
          .strict(),
      )
      .max(1024),
  })
  .strict()
  .superRefine((state, ctx) => {
    const check = (ok: boolean) => {
      if (!ok) ctx.addIssue({ code: 'custom', message: 'invalid-runtime-state' });
    };
    check(new Set(state.grants.map((g) => g.id)).size === state.grants.length);
    check(new Set(state.tasks.map((t) => t.id)).size === state.tasks.length);
    check(new Set(state.ledger.map((e) => e.key)).size === state.ledger.length);
    for (const g of state.grants) check(g.used <= g.maxToolCalls);
    for (const t of state.tasks) {
      check(t.calls <= t.input.budget.maxToolCalls && t.modelCalls <= t.input.budget.maxModelCalls);
      check(
        t.reasonCode
          ? t.reasonCode === 'handoff_required' && t.state === 'paused' && !!t.handoff
          : !t.handoff,
      );
      check(new Set(t.steps.map((s) => s.id)).size === t.steps.length);
      check(
        t.state !== 'completed' ||
          (t.steps.length > 0 && t.steps.every((s) => s.state === 'succeeded')),
      );
      check(t.events.every((e, i) => e.taskId === t.id && e.sequence === i + 1));
      check(
        t.input.grantIds.every((id) =>
          state.grants.some(
            (g) => g.id === id && JSON.stringify(g.owner) === JSON.stringify(t.owner),
          ),
        ),
      );
      for (const s of t.steps) {
        check(!['running', 'verifying', 'outcome_unknown'].includes(s.state) || !!s.operationId);
        check(
          !s.receipt ||
            (s.receipt.operationId === s.operationId &&
              s.receipt.beforeRevision === s.proposal.arguments.resource.resourceRevision &&
              s.receipt.afterRevision !== s.receipt.beforeRevision),
        );
        check(!isEryaWriteTool(s.proposal.toolId) || s.state !== 'succeeded' || !!s.receipt);
      }
    }
    for (const e of state.ledger)
      check(
        e.result.kind === 'grant'
          ? state.grants.some((g) => g.id === e.result.id)
          : state.tasks.some((t) => t.id === e.result.id),
      );
  });
export type RuntimeState = z.infer<typeof runtimeStateSchema>;
export const sessionActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('session.load'),
      sessionId: z.string().uuid(),
      owner: eryaPrincipalSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('session.save'),
      sessionId: z.string().uuid(),
      owner: eryaPrincipalSchema,
      expectedRevision: z.number().int().nonnegative(),
      state: runtimeStateSchema,
    })
    .strict(),
]);
export type SessionAction = z.infer<typeof sessionActionSchema>;
export const sessionRecordSchema = z
  .object({ sessionId: z.string().uuid(), revision, state: runtimeStateSchema })
  .strict();
export type SessionRecord = z.infer<typeof sessionRecordSchema>;
export interface SessionPersistence {
  session(action: SessionAction): Promise<SessionRecord | null>;
}
