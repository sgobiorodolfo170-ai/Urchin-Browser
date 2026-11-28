import { createHash, randomUUID } from 'node:crypto';
import {
  eryaPolicyConfigSchema,
  policyRefKey,
  samePolicyRef,
  samePolicyResource,
  type EryaPolicySnapshot,
  type EryaPolicyCatalog,
} from '../../shared/erya-policy';
import type { EryaResourceRef, EryaProposal } from '../../shared/erya-contract';
import { ERYA_PROTOTYPE_MANIFEST, toolDefinition } from './registry';
export function policyHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
const ROUTINE = new Set([
  'bookmark.create',
  'note.create',
  'note.update',
  'task.create',
  'task.update',
  'task.complete',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'notebook.create',
  'notebook.rename',
  'mail.draft.create',
  'mail.draft.update',
  'calendar_create_event',
  'calendar_update_event',
]);
export class EryaPolicy {
  private value: EryaPolicySnapshot;
  private taskKey?: string;
  constructor(
    endpoint: string | null,
    private readonly now = () => Date.now(),
  ) {
    this.value = {
      version: 1,
      revision: randomUUID(),
      config: {
        mode: 'chat',
        resources: [],
        allowOutbound: true,
        scope: 'session',
        durationMinutes: 15,
        preauthorizeBatch: false,
      },
      expiresAt: this.now() + 900000,
      used: false,
      modelCalls: 0,
      toolCalls: 0,
      providerEndpoint: endpoint,
      review: null,
    };
  }
  snapshot() {
    return structuredClone(this.value);
  }
  update(raw: unknown, revision: string, catalog: EryaPolicyCatalog, endpoint: string | null) {
    if (revision !== this.value.revision) throw Error('REVISION_CONFLICT');
    const config = eryaPolicyConfigSchema.parse(raw);
    if (new Set(config.resources.map(policyRefKey)).size !== config.resources.length)
      throw Error('VALIDATION');
    const rank = { chat: 0, read: 1, autonomous: 2, full: 3 };
    for (const ref of config.resources) {
      const fresh = catalog.some((c) => samePolicyRef(c.resource, ref));
      const retained = this.value.config.resources.some((r) => samePolicyResource(r, ref));
      if (!fresh && !(retained && rank[config.mode] <= rank[this.value.config.mode]))
        throw Error('REVISION_CONFLICT');
    }
    this.value = {
      version: 1,
      revision: randomUUID(),
      config,
      expiresAt: this.now() + config.durationMinutes * 60000,
      used: false,
      modelCalls: 0,
      toolCalls: 0,
      providerEndpoint: endpoint,
      review: null,
    };
    this.taskKey = undefined;
    return this.snapshot();
  }
  revision() {
    return this.value.revision;
  }
  begin(key: string) {
    if (this.value.config.mode === 'chat' && key !== this.taskKey) {
      this.value.expiresAt = this.now() + this.value.config.durationMinutes * 60000;
      this.value.modelCalls = 0;
      this.value.toolCalls = 0;
      this.taskKey = key;
    }
    if (this.now() >= this.value.expiresAt) throw Error('APPROVAL_EXPIRED');
    if (
      this.value.config.scope === 'task' &&
      this.taskKey &&
      this.taskKey !== key &&
      this.value.used &&
      this.value.config.mode !== 'chat'
    )
      throw Error('POLICY_EXPIRED');
    if (
      this.value.config.scope === 'task' &&
      this.taskKey &&
      this.taskKey !== key &&
      this.value.config.mode !== 'chat'
    )
      throw Error('STATE');
    this.taskKey ??= key;
  }
  finish() {
    if (this.value.config.scope === 'task') this.value.used = true;
  }
  check(refs: readonly EryaResourceRef[], write = false) {
    if (this.now() >= this.value.expiresAt) throw Error('APPROVAL_EXPIRED');
    const { mode, resources } = this.value.config;
    if (refs.length && (mode === 'chat' || (write && mode === 'read')))
      throw Error('PERMISSION_DENIED');
    for (const ref of refs)
      if (!resources.some((r) => samePolicyResource(r, ref))) throw Error('PERMISSION_DENIED');
  }
  outbound(endpoint: string, revision: string, consume = true) {
    if (revision !== this.revision()) throw Error('REVISION_CONFLICT');
    if (!this.value.config.allowOutbound) throw Error('OUTBOUND_DENIED');
    this.check([]);
    this.value.providerEndpoint ??= endpoint;
    if (this.value.providerEndpoint !== endpoint) throw Error('PROVIDER_CONFIRMATION_REQUIRED');
    if (this.value.modelCalls >= 8) throw Error('BUDGET_EXCEEDED');
    if (consume) this.value.modelCalls++;
  }
  tool(proposal: EryaProposal, refs: EryaResourceRef[]) {
    if (!ERYA_PROTOTYPE_MANIFEST.some((d) => d.toolId === proposal.toolId))
      throw Error('PERMISSION_DENIED');
    this.check(refs, toolDefinition(proposal.toolId).access === 'write');
    this.check([proposal.arguments.resource], toolDefinition(proposal.toolId).access === 'write');
    if (proposal.toolId === 'sticky.layout')
      this.check(
        proposal.arguments.items.map((item) => item.resource),
        true,
      );
    if (this.value.toolCalls >= 16) throw Error('BUDGET_EXCEEDED');
  }
  consumeTool() {
    if (++this.value.toolCalls > 16) throw Error('BUDGET_EXCEEDED');
  }
  async automatic(
    proposal: EryaProposal,
    review: (
      proposal: EryaProposal,
      hash: string,
    ) => Promise<{ decision: 'approve' | 'ask' | 'deny'; reason: string }>,
  ) {
    this.tool(proposal, [proposal.arguments.resource]);
    const revision = this.revision(),
      hash = policyHash({ proposal, revision });
    const recurring =
      (proposal.toolId === 'calendar_create_event' ||
        proposal.toolId === 'calendar_update_event') &&
      proposal.arguments.request.event.recurrence;
    if (ROUTINE.has(proposal.toolId) && !recurring) return true;
    if (
      proposal.toolId === 'sticky.layout' &&
      this.value.config.mode === 'full' &&
      this.value.config.preauthorizeBatch &&
      proposal.arguments.items.length <= 4
    )
      return true;
    const series =
      (proposal.toolId === 'calendar_update_event' ||
        proposal.toolId === 'calendar_delete_event') &&
      proposal.arguments.request.scope &&
      proposal.arguments.request.scope !== 'single';
    let result = await review(proposal, hash).catch(() => ({
      decision: 'ask' as const,
      reason: '审核服务不可用，请人工判断本次操作。',
    }));
    if ((recurring || series) && result.decision === 'approve')
      result = {
        decision: 'ask',
        reason: '重复日程或整个系列超出本轮单对象自动影响限额，请人工确认。',
      };
    if (revision !== this.revision()) throw Error('REVISION_CONFLICT');
    this.value.review = {
      ...result,
      reason: result.reason.slice(0, 500),
      toolId: proposal.toolId,
      hash,
    };
    if (result.decision === 'deny') throw Error('PERMISSION_DENIED');
    return result.decision === 'approve';
  }
  live(revision: string) {
    return revision === this.revision() && this.now() < this.value.expiresAt;
  }
}
