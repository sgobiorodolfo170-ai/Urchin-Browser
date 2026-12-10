import type { MailProposal, MailWrite } from './mail-domain';
/** 二丫受控执行核心：可信UI与模型提议分离，由宿主显式组装；默认无网络或产品入口。 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  approvalDecisionSchema,
  eryaRequestSchema,
  eryaEventSchema,
  grantCreateSchema,
  taskCreateSchema,
  resourceRefSchema,
  isEryaWriteTool,
  webClickResultSchema,
  webExpectDownloadResultSchema,
  webFillResultSchema,
  webHandleDialogResultSchema,
  webCdpResultSchema,
  webLocateResultSchema,
  webObserveResultSchema,
  webScrollResultSchema,
  webSelectResultSchema,
  webUploadResultSchema,
  webSubmitResultSchema,
  webVerifyResultSchema,
  webWaitForResultSchema,
  webHandoffSignalSchema,
  type EryaResourceRef,
  type EryaProposal,
  type EryaErrorCode,
  type EryaEvent,
  type WebApprovalSummary,
  type WebHandoff,
  type WebHandoffSignal,
} from '../../shared/erya-contract';
import { parseEryaModelPlan, toolDefinition } from './registry';
import { bookmarkReceiptSchema as receiptSchema } from '../bookmarks/approved-create';
import {
  eryaPrincipalSchema as principalSchema,
  runtimeStateSchema,
  type RuntimeState,
} from './state-contract';
import type { JournalOwner } from './owner-contract';
import type { WebJournalOutcome } from './web-journal-contract';

export type EryaPrincipal = z.infer<typeof principalSchema>;
export interface EryaResource {
  ref: EryaResourceRef;
  profileId: string;
  workspaceId: string | null;
  windowId?: string;
}
export type EryaReceipt = z.infer<typeof receiptSchema>;
type CanvasWrite = Extract<
  EryaProposal,
  { toolId: 'sticky.create' | 'sticky.update' | 'sticky.move' | 'sticky.layout' }
>;
const isCanvasWrite = (p: EryaProposal): p is CanvasWrite =>
  ['sticky.create', 'sticky.update', 'sticky.move', 'sticky.layout'].includes(p.toolId);
const isMail = (p: EryaProposal): p is MailProposal => p.toolId.startsWith('mail.');
const isMailWrite = (p: EryaProposal): p is MailWrite => isMail(p) && isEryaWriteTool(p.toolId);
export type CalendarProposal = Extract<
  EryaProposal,
  {
    toolId:
      | 'calendar_list_calendars'
      | 'calendar_list_events'
      | 'calendar_get_event'
      | 'calendar_check_conflicts'
      | 'calendar_find_free_slots'
      | 'calendar_create_event'
      | 'calendar_update_event'
      | 'calendar_delete_event';
  }
>;
export type CalendarWrite = Extract<
  EryaProposal,
  { toolId: 'calendar_create_event' | 'calendar_update_event' | 'calendar_delete_event' }
>;
const isCalendar = (p: EryaProposal): p is CalendarProposal => p.toolId.startsWith('calendar_');
const isCalendarWrite = (p: EryaProposal): p is CalendarWrite =>
  isCalendar(p) && isEryaWriteTool(p.toolId);
type NotebookWrite = Extract<EryaProposal, { toolId: 'notebook.create' | 'notebook.rename' }>;
const isNotebookWrite = (p: EryaProposal): p is NotebookWrite =>
  p.toolId === 'notebook.create' || p.toolId === 'notebook.rename';
export type WebWriteProposal = Extract<
  EryaProposal,
  {
    toolId:
      | 'web.click'
      | 'web.fill'
      | 'web.select'
      | 'web.handleDialog'
      | 'web.upload'
      | 'web.expectDownload'
      | 'web.submitApproved'
      | 'web.cdp';
  }
>;
const isWebWrite = (p: EryaProposal): p is WebWriteProposal =>
  p.toolId.startsWith('web.') && isEryaWriteTool(p.toolId);
export interface EryaPrototypeDomains {
  readMail?(proposal: MailProposal, signal: AbortSignal): Promise<unknown>;
  writeMail?(
    proposal: MailWrite,
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findMailReceipt?(operationId: string, proposal: MailWrite): Promise<unknown>;
  verifyMail?(receipt: EryaReceipt, proposal: MailWrite): Promise<boolean>;

  readCalendar?(
    proposal: CalendarProposal,
    signal: AbortSignal,
    range: { startAt: string; endAt: string },
  ): Promise<unknown>;
  writeCalendar?(
    proposal: CalendarWrite,
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
    range: { startAt: string; endAt: string },
  ): Promise<unknown>;
  findCalendarReceipt?(operationId: string, proposal: CalendarWrite): Promise<unknown>;
  verifyCalendar?(receipt: EryaReceipt, proposal: CalendarWrite): Promise<boolean>;

  writeNotebook?(
    proposal: NotebookWrite,
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findNotebookReceipt?(operationId: string, proposal: NotebookWrite): Promise<unknown>;
  verifyNotebook?(receipt: EryaReceipt, proposal: NotebookWrite): Promise<boolean>;

  readSticky?(
    args: Extract<EryaProposal, { toolId: 'sticky.read' }>['arguments'],
    signal: AbortSignal,
  ): Promise<unknown>;
  writeSticky?(
    args: CanvasWrite['arguments'],
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findStickyReceipt?(operationId: string, args: CanvasWrite['arguments']): Promise<unknown>;
  verifySticky?(receipt: EryaReceipt, args: CanvasWrite['arguments']): Promise<boolean>;
  createTaskItem?(
    args: Extract<
      EryaProposal,
      { toolId: 'task.create' | 'task.update' | 'task.complete' }
    >['arguments'],
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findTaskItemReceipt?(
    operationId: string,
    args: Extract<
      EryaProposal,
      { toolId: 'task.create' | 'task.update' | 'task.complete' }
    >['arguments'],
  ): Promise<unknown>;
  verifyTaskItem?(
    receipt: EryaReceipt,
    args: Extract<
      EryaProposal,
      { toolId: 'task.create' | 'task.update' | 'task.complete' }
    >['arguments'],
  ): Promise<boolean>;
  readTaskItem?(
    args: Extract<EryaProposal, { toolId: 'task.read' }>['arguments'],
    signal: AbortSignal,
  ): Promise<unknown>;
  readNote?(
    args: Extract<EryaProposal, { toolId: 'note.read' }>['arguments'],
    signal: AbortSignal,
  ): Promise<unknown>;
  createNote?(
    args: Extract<EryaProposal, { toolId: 'note.create' | 'note.update' }>['arguments'],
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findNoteReceipt?(
    operationId: string,
    args: Extract<EryaProposal, { toolId: 'note.create' | 'note.update' }>['arguments'],
  ): Promise<unknown>;
  verifyNote?(
    receipt: EryaReceipt,
    args: Extract<EryaProposal, { toolId: 'note.create' | 'note.update' }>['arguments'],
  ): Promise<boolean>;
  resolve(ref: EryaResourceRef): EryaResource | null;
  readPage(ref: EryaResourceRef, signal: AbortSignal): Promise<unknown>;
  observeWeb?(
    args: Extract<EryaProposal, { toolId: 'web.observe' }>['arguments'],
    context: {
      taskId: string;
      workspaceId: string;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<unknown>;
  locateWeb?(
    args: Extract<EryaProposal, { toolId: 'web.locate' }>['arguments'],
    context: {
      taskId: string;
      workspaceId: string;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<unknown>;
  waitWeb?(
    args: Extract<EryaProposal, { toolId: 'web.waitFor' }>['arguments'],
    context: {
      taskId: string;
      workspaceId: string;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<unknown>;
  scrollWeb?(
    args: Extract<EryaProposal, { toolId: 'web.scroll' }>['arguments'],
    context: {
      taskId: string;
      workspaceId: string;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<unknown>;
  verifyWebPage?(
    args: Extract<EryaProposal, { toolId: 'web.verify' }>['arguments'],
    context: {
      taskId: string;
      workspaceId: string;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<unknown>;
  /** 审批前只读解析 web 写目标；不产生效果，不调用 authorize。 */
  approvalContext?(
    proposal: WebWriteProposal,
    context: {
      taskId: string;
      workspaceId: string;
      owner: EryaPrincipal;
      signal: AbortSignal;
      deadline: number | null;
    },
  ): Promise<{ contextDigest: string; webContext: WebApprovalSummary }>;
  writeWeb?(
    proposal: WebWriteProposal,
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
    context: {
      taskId: string;
      workspaceId: string;
      deadline: number | null;
      expectedContextDigest?: string;
      owner?: JournalOwner;
    },
  ): Promise<unknown>;
  findWebReceipt?(operationId: string): Promise<unknown>;
  findWebOutcome?(operationId: string, owner: JournalOwner): Promise<WebJournalOutcome>;
  verifyWeb?(receipt: EryaReceipt, proposal: WebWriteProposal): Promise<boolean>;
  /** 适配器必须在同一临界区执行CAS、业务写入及operationId回执。 */
  createBookmark(
    args: Extract<EryaProposal, { toolId: 'bookmark.create' }>['arguments'],
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
  ): Promise<unknown>;
  findBookmarkReceipt(operationId: string): Promise<unknown>;
  verifyBookmark(
    receipt: EryaReceipt,
    args: Extract<EryaProposal, { toolId: 'bookmark.create' }>['arguments'],
  ): Promise<boolean>;
}
export interface EryaPrototypeModel {
  mode: 'synthetic-local' | 'network-json';
  plan(
    input: {
      goal: string;
      contextRefs: EryaResourceRef[];
      modelRevision?: string;
      canvasMode?: 'summary' | 'layout';
      workflowArtifacts?: { noteId: string; taskId: string };
      calendarRange?: { startAt: string; endAt: string };
    },
    signal: AbortSignal,
    authorize?: () => void,
  ): Promise<unknown>;
}
export class EryaFault extends Error {
  constructor(
    readonly code: EryaErrorCode,
    /** 仅 web 接管：宿主检测到的只读信号；不来自模型或页面文字。 */
    readonly handoff?: WebHandoffSignal,
  ) {
    super(code);
    this.name = 'EryaFault';
  }
}
function fail(code: EryaErrorCode): never {
  throw new EryaFault(code);
}
const copy = <T>(value: T): T => structuredClone(value);
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
type Grant = z.infer<typeof grantCreateSchema> & {
  id: string;
  owner: EryaPrincipal;
  revision: number;
  used: number;
  revoked: boolean;
};
export interface Approval {
  id: string;
  revision: number;
  decision: 'pending' | 'approved' | 'rejected';
  expiresAt: number | null;
  binding: string;
  grantId: string;
  grantRevision: number;
  consumed: boolean;
  /** web 写审批的页面上下文摘要与绑定值；非 web 审批不设置。 */
  contextDigest?: string;
  webContext?: WebApprovalSummary;
}
export interface Step {
  id: string;
  proposal: EryaProposal;
  argsHash: string;
  state:
    'prepared' | 'running' | 'verifying' | 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
  approval?: Approval;
  operationId?: string;
  receipt?: EryaReceipt;
}
interface Task {
  id: string;
  owner: EryaPrincipal;
  input: z.infer<typeof taskCreateSchema>;
  state:
    | 'draft'
    | 'planning'
    | 'awaiting_approval'
    | 'running'
    | 'verifying'
    | 'paused'
    | 'completed'
    | 'cancelled'
    | 'failed';
  revision: number;
  planRevision: number;
  steps: Step[];
  events: EryaEvent[];
  calls: number;
  modelCalls: number;
  busy: boolean;
  cancelled: boolean;
  controller?: AbortController;
  approvalHistory?: { stepId: string; approval: Approval }[];
  /** handoff_required 不是第十种状态：始终与 state=paused 同时出现。 */
  reasonCode?: 'handoff_required';
  handoff?: WebHandoff;
}
type Handle = object;

export class EryaPrototypeRuntime {
  readonly mode = 'test-only';
  private readonly sessions = new WeakMap<Handle, { sender: unknown; owner: EryaPrincipal }>();
  private readonly grants = new Map<string, Grant>();
  private readonly tasks = new Map<string, Task>();
  private readonly ledger = new Map<string, { hash: string; value: unknown }>();
  constructor(
    private readonly deps: {
      resolveUi: (sender: unknown) => unknown;
      domains: EryaPrototypeDomains;
      model: EryaPrototypeModel;
      now: () => number;
      beforeEffect?: () => Promise<void>;
      policy?: {
        revision: () => string;
        check: (refs: EryaResourceRef[], proposal?: EryaProposal) => void;
        automatic: (proposal: EryaProposal, taskId: string) => Promise<boolean>;
        consume: () => void;
      };
    },
  ) {
    if (!['synthetic-local', 'network-json'].includes(deps.model.mode))
      fail('MODEL_CAPABILITY_UNSUPPORTED');
  }
  /** 宿主内部快照；不持久化sender、句柄、AbortController或模型对象。 */
  exportState(): RuntimeState {
    return runtimeStateSchema.parse({
      version: 1,
      grants: [...this.grants.values()],
      tasks: [...this.tasks.values()].map((task) => {
        const value = { ...task };
        delete value.controller;
        return value;
      }),
      ledger: [...this.ledger].map(([key, value]) => {
        const result = value.value as { grantId?: string; id?: string };
        return {
          key,
          hash: value.hash,
          result: result.grantId
            ? { kind: 'grant', id: result.grantId }
            : { kind: 'task', id: result.id },
        };
      }),
    });
  }
  restoreState(raw: unknown) {
    if (this.tasks.size || this.grants.size || this.ledger.size) fail('STATE');
    const state = runtimeStateSchema.parse(raw);
    for (const grant of state.grants)
      this.grants.set(grant.id, { ...grant, revoked: true, revision: grant.revision + 1 });
    for (const task of state.tasks) {
      for (const step of task.steps) {
        if (step.argsHash !== hash(step.proposal)) fail('VALIDATION');
        if (step.approval) {
          step.approval.consumed = true;
          step.approval.revision++;
        }
        if (['running', 'verifying'].includes(step.state))
          step.state = isEryaWriteTool(step.proposal.toolId) ? 'outcome_unknown' : 'failed';
      }
      task.busy = false;
      if (!['completed', 'cancelled', 'failed'].includes(task.state)) task.state = 'paused';
      this.tasks.set(task.id, task);
      this.event(task, 'task.state_changed', undefined, 'STATE');
    }
    for (const entry of state.ledger) {
      const value =
        entry.result.kind === 'grant'
          ? { grantId: entry.result.id, revision: this.grants.get(entry.result.id)!.revision }
          : this.view(this.tasks.get(entry.result.id)!);
      this.ledger.set(entry.key, { hash: entry.hash, value });
    }
  }
  abortAll() {
    for (const task of this.tasks.values()) {
      task.cancelled = true;
      task.controller?.abort();
    }
  }
  /** 宿主 recheck 仍有障碍：刷新原因/文档版本，保持 paused，不改变已发生效果。 */
  refreshHandoff(handle: Handle, id: string, revision: number, signal: WebHandoffSignal) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.reasonCode !== 'handoff_required' || !task.handoff) fail('STATE');
    task.handoff = {
      ...task.handoff,
      reason: signal.reason,
      message: signal.message,
      origin: signal.origin,
      tabId: signal.tabId,
      documentRevision: signal.documentRevision,
      expiresAt: this.deps.now() + 3600000,
    };
    task.state = 'paused';
    this.event(task, 'task.state_changed');
    return this.snapshot(handle, id);
  }
  /** 宿主 recheck 确认障碍解除：清除接管标记，仍保持 paused，必须重新授权/审批。 */
  releaseHandoff(handle: Handle, id: string, revision: number, handoffRef: string) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.reasonCode !== 'handoff_required' || task.handoff?.handoffRef !== handoffRef)
      fail('PERMISSION_DENIED');
    delete task.reasonCode;
    delete task.handoff;
    task.state = 'paused';
    this.event(task, 'task.state_changed');
    return this.snapshot(handle, id);
  }
  resume(handle: Handle, id: string, revision: number, grantIds: string[]) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (
      task.busy ||
      task.cancelled ||
      task.state !== 'paused' ||
      task.reasonCode === 'handoff_required' ||
      task.steps.some((s) => s.state === 'outcome_unknown')
    )
      fail('STATE');
    const checked = taskCreateSchema.parse({ ...task.input, grantIds });
    const old = task.input;
    task.input = checked;
    try {
      for (const ref of task.input.contextRefs) this.resource(task.owner, ref);
      for (const grantId of checked.grantIds) {
        const g = this.grants.get(grantId);
        if (!g) fail('PERMISSION_DENIED');
        this.sameOwner(task.owner, g.owner);
        this.grantStillValid(g);
      }
      for (const step of task.steps)
        if (step.state !== 'succeeded') {
          this.resource(task.owner, step.proposal.arguments.resource);
          this.grant(task, step.proposal);
        }
    } catch (error) {
      task.input = old;
      throw error;
    }
    for (const step of task.steps)
      if (step.state !== 'succeeded') {
        if (step.approval) {
          task.approvalHistory ??= [];
          task.approvalHistory.push({ stepId: step.id, approval: copy(step.approval) });
        }
        step.state = 'prepared';
        step.approval = undefined;
      }
    task.state = task.steps.length ? 'running' : 'draft';
    this.event(task, 'task.state_changed');
    return this.snapshot(handle, id);
  }
  bindUi(sender: unknown): Handle {
    const parsed = principalSchema.safeParse(this.deps.resolveUi(sender));
    if (!parsed.success) fail('PERMISSION_DENIED');
    const handle = Object.freeze({});
    this.sessions.set(handle, { sender, owner: parsed.data });
    return handle;
  }
  private actor(handle: Handle): EryaPrincipal {
    const session = this.sessions.get(handle);
    if (!session) fail('PERMISSION_DENIED');
    const current = principalSchema.safeParse(this.deps.resolveUi(session.sender));
    if (!current.success || hash(current.data) !== hash(session.owner)) fail('PERMISSION_DENIED');
    return current.data;
  }
  private request<T extends z.ZodTypeAny>(
    handle: Handle,
    raw: unknown,
    schema: T,
  ): { actor: EryaPrincipal; payload: z.infer<T> } {
    const actor = this.actor(handle);
    let checked: ReturnType<ReturnType<typeof eryaRequestSchema<T>>['safeParse']>;
    try {
      if (Buffer.byteLength(JSON.stringify(raw)) > 65536) fail('VALIDATION');
      checked = eryaRequestSchema(schema).safeParse(raw);
    } catch {
      fail('VALIDATION');
    }
    if (!checked.success) fail('VALIDATION');
    if (checked.data.workspaceId !== actor.workspaceId) fail('PERMISSION_DENIED');
    return { actor, payload: checked.data.payload };
  }
  private sameOwner(a: EryaPrincipal, b: EryaPrincipal) {
    if (hash(a) !== hash(b)) fail('PERMISSION_DENIED');
  }
  private resource(actor: EryaPrincipal, ref: EryaResourceRef) {
    const current = this.deps.domains.resolve(copy(ref));
    if (
      current?.profileId !== actor.profileId ||
      current.ref.resourceType !== ref.resourceType ||
      current.ref.resourceId !== ref.resourceId ||
      current.ref.scope !== ref.scope ||
      (current.windowId !== undefined && current.windowId !== actor.windowId) ||
      (ref.scope === 'workspace'
        ? current.workspaceId !== actor.workspaceId
        : current.workspaceId !== null)
    )
      fail('PERMISSION_DENIED');
    if (current.ref.resourceRevision !== ref.resourceRevision) fail('REVISION_CONFLICT');
  }
  private once<T>(
    actor: EryaPrincipal,
    kind: string,
    key: string,
    payload: unknown,
    action: () => T,
  ): T {
    const ledgerKey = hash([actor, kind, key]);
    const previous = this.ledger.get(ledgerKey);
    const digest = hash(payload);
    if (previous) {
      if (previous.hash !== digest) fail('IDEMPOTENCY_CONFLICT');
      return copy(previous.value as T);
    }
    if (this.ledger.size >= 1024) fail('BUDGET_EXCEEDED');
    const value = action();
    this.ledger.set(ledgerKey, { hash: digest, value: copy(value) });
    return value;
  }
  createGrant(handle: Handle, raw: unknown) {
    const { actor, payload } = this.request(handle, raw, grantCreateSchema);
    this.deps.policy?.check(payload.resources);
    return this.once(actor, 'grant', payload.idempotencyKey, payload, () => {
      if (
        this.grants.size >= 100 ||
        (payload.expiresAt === null
          ? !this.deps.policy
          : payload.expiresAt <= this.deps.now() || payload.expiresAt > this.deps.now() + 86400000)
      )
        fail('VALIDATION');
      for (const ref of payload.resources) this.resource(actor, ref);
      if (
        payload.level === 'L1' &&
        payload.tools.some((tool) => toolDefinition(tool).access === 'write')
      )
        fail('PERMISSION_DENIED');
      const grant: Grant = {
        ...payload,
        id: randomUUID(),
        owner: actor,
        revision: 1,
        used: 0,
        revoked: false,
      };
      this.grants.set(grant.id, grant);
      return { grantId: grant.id, revision: grant.revision };
    });
  }
  createTask(handle: Handle, raw: unknown) {
    const { actor, payload } = this.request(handle, raw, taskCreateSchema);
    return this.once(actor, 'task', payload.idempotencyKey, payload, () => {
      if (this.tasks.size >= 100) fail('BUDGET_EXCEEDED');
      for (const ref of payload.contextRefs) this.resource(actor, ref);
      for (const id of payload.grantIds) {
        const grant = this.grants.get(id);
        if (!grant) fail('PERMISSION_DENIED');
        this.sameOwner(actor, grant.owner);
        if (!this.grantActive(grant)) fail('PERMISSION_DENIED');
      }
      const task: Task = {
        id: randomUUID(),
        owner: actor,
        input: payload,
        state: 'draft',
        revision: 1,
        planRevision: 0,
        steps: [],
        events: [],
        calls: 0,
        modelCalls: 0,
        busy: false,
        cancelled: false,
      };
      this.tasks.set(task.id, task);
      return this.snapshot(handle, task.id);
    });
  }
  private task(handle: Handle, id: string) {
    const actor = this.actor(handle);
    const task = this.tasks.get(id);
    if (!task) fail('PERMISSION_DENIED');
    this.sameOwner(actor, task.owner);
    return task;
  }
  private revision(task: Task, revision: number) {
    if (task.revision !== revision) fail('REVISION_CONFLICT');
  }
  private event(task: Task, type: EryaEvent['type'], step?: Step, code?: EryaErrorCode) {
    task.revision++;
    task.events.push(
      eryaEventSchema.parse({
        schemaVersion: 1,
        taskId: task.id,
        sequence: task.events.length + 1,
        timestamp: this.deps.now(),
        type,
        state: task.state,
        ...(step ? { stepId: step.id } : {}),
        ...(code ? { code } : {}),
      }),
    );
  }
  /** handoff 不是任务状态：统一转 paused + reasonCode，并要求重新观察/审批后才能继续。 */
  private enterHandoff(task: Task, signal: WebHandoffSignal) {
    task.state = 'paused';
    task.reasonCode = 'handoff_required';
    task.handoff = {
      ...signal,
      handoffRef: randomUUID(),
      createdAt: this.deps.now(),
      expiresAt: this.deps.now() + 3600000,
      completedStepCount: task.steps.filter((step) => step.state === 'succeeded').length,
      resumeAllowed: true,
    };
    this.event(task, 'handoff.required');
  }
  private webHandoffOf(raw: unknown): WebHandoffSignal | undefined {
    if (!raw || typeof raw !== 'object' || !('handoff' in raw)) return undefined;
    const parsed = webHandoffSignalSchema.safeParse(raw.handoff);
    return parsed.success ? parsed.data : undefined;
  }
  snapshot(handle: Handle, id: string) {
    const task = this.task(handle, id);
    return this.view(task);
  }
  private view(task: Task) {
    return copy({
      id: task.id,
      state: task.state,
      revision: task.revision,
      planRevision: task.planRevision,
      calls: task.calls,
      cancelRequested: task.cancelled,
      steps: task.steps,
      latestSequence: task.events.length,
      ...(task.reasonCode ? { reasonCode: task.reasonCode } : {}),
      ...(task.handoff ? { handoff: task.handoff } : {}),
    });
  }
  events(handle: Handle, id: string, afterSequence = 0) {
    const task = this.task(handle, id);
    if (!Number.isInteger(afterSequence) || afterSequence < 0 || afterSequence > task.events.length)
      fail('VALIDATION');
    return copy(task.events.slice(afterSequence));
  }
  async plan(handle: Handle, id: string, revision: number) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.busy || task.state !== 'draft') fail('STATE');
    if (task.modelCalls >= task.input.budget.maxModelCalls) fail('BUDGET_EXCEEDED');
    task.modelCalls++;
    task.busy = true;
    task.controller = new AbortController();
    task.state = 'planning';
    this.event(task, 'task.state_changed');
    try {
      if (this.deps.beforeEffect) await this.deps.beforeEffect();
      this.task(handle, id);
      if (task.cancelled) fail('CANCELLED');
      this.deps.policy?.check(task.input.contextRefs);
      let proposals: EryaProposal[];
      if (task.input.presetPlan) {
        proposals = copy(task.input.presetPlan);
      } else {
        const raw = await this.deps.model.plan(
          copy({
            goal: task.input.goal,
            ...(task.input.workflowArtifacts
              ? { workflowArtifacts: task.input.workflowArtifacts }
              : {}),
            ...(task.input.calendarRange ? { calendarRange: task.input.calendarRange } : {}),
            contextRefs: task.input.contextRefs,
            ...(task.input.canvasMode ? { canvasMode: task.input.canvasMode } : {}),
            ...(task.input.modelRevision ? { modelRevision: task.input.modelRevision } : {}),
          }),
          task.controller.signal,
          () => {
            this.task(handle, id);
            if (task.cancelled || task.controller?.signal.aborted) fail('CANCELLED');
            for (const grantId of task.input.grantIds) {
              const current = this.grants.get(grantId);
              if (!current) fail('PERMISSION_DENIED');
              this.grantStillValid(current);
            }
            for (const ref of task.input.contextRefs) this.resource(task.owner, ref);
          },
        );
        try {
          proposals = parseEryaModelPlan(raw);
        } catch {
          fail('VALIDATION');
        }
      }
      this.task(handle, id);
      if (task.cancelled) fail('CANCELLED');
      if (proposals.length > task.input.budget.maxToolCalls) fail('BUDGET_EXCEEDED');
      for (const proposal of proposals) {
        this.resource(task.owner, proposal.arguments.resource);
        this.grant(task, proposal);
      }
      task.steps = proposals.map((proposal) => ({
        id: randomUUID(),
        proposal,
        argsHash: hash(proposal),
        state: 'prepared',
      }));
      task.planRevision++;
      task.state = 'running';
      this.event(task, 'task.state_changed');
    } catch (error) {
      task.state = task.cancelled ? 'cancelled' : 'failed';
      this.event(
        task,
        'task.state_changed',
        undefined,
        error instanceof EryaFault ? error.code : 'TOOL_FAILED',
      );
    } finally {
      task.busy = false;
      task.controller = undefined;
    }
    return this.snapshot(handle, id);
  }
  private grant(task: Task, proposal: EryaProposal): Grant {
    if (task.input.workflowId && isEryaWriteTool(proposal.toolId)) {
      const expected = task.input.contextRefs.some((ref) => ref.resourceType === 'notebook')
        ? 'note.create'
        : task.input.contextRefs.some((ref) => ref.resourceType === 'task-list')
          ? 'task.create'
          : 'calendar_create_event';
      if (proposal.toolId !== expected) fail('PERMISSION_DENIED');
      if (proposal.toolId === 'calendar_create_event') {
        const links = task.input.workflowArtifacts,
          source = task.input.mailSource;
        const allowed =
          links && source
            ? [
                { type: 'email', id: source.resourceId },
                { type: 'note', id: links.noteId },
                { type: 'task', id: links.taskId },
              ]
            : [];
        if (
          allowed.length !== 3 ||
          proposal.arguments.request.event.relations.length !== 3 ||
          !allowed.every((link) =>
            proposal.arguments.request.event.relations.some(
              (r) => r.type === link.type && r.id === link.id,
            ),
          )
        )
          fail('PERMISSION_DENIED');
      }
    }
    if (proposal.toolId === 'note.create' || proposal.toolId === 'task.create') {
      const source = proposal.arguments.mailSource;
      if (hash(source ?? null) !== hash(task.input.mailSource ?? null)) fail('PERMISSION_DENIED');
      if (source && !task.input.contextRefs.some((ref) => hash(ref) === hash(source)))
        fail('PERMISSION_DENIED');
    }
    if (
      task.input.mailSource &&
      proposal.toolId === 'calendar_create_event' &&
      !proposal.arguments.request.event.relations.some(
        (r) => r.type === 'email' && r.id === task.input.mailSource!.resourceId,
      )
    )
      fail('PERMISSION_DENIED');
    if (isCalendar(proposal)) {
      const req = proposal.arguments.request,
        range = task.input.calendarRange;
      if (!range) fail('PERMISSION_DENIED');
      if (
        'startAt' in req &&
        (Date.parse(req.startAt) < Date.parse(range.startAt) ||
          Date.parse(req.endAt) > Date.parse(range.endAt))
      )
        fail('PERMISSION_DENIED');
    }
    if (proposal.toolId === 'sticky.layout') {
      const selected = task.input.contextRefs.filter((ref) => ref.resourceType === 'sticky');
      if (
        task.input.canvasMode !== 'layout' ||
        hash(proposal.arguments.items.map((item) => item.resource)) !== hash(selected)
      )
        fail('PERMISSION_DENIED');
    }
    const grant = task.input.grantIds
      .map((id) => this.grants.get(id))
      .find(
        (g) =>
          g &&
          this.grantActive(g) &&
          g.used < g.maxToolCalls &&
          g.tools.includes(proposal.toolId) &&
          (toolDefinition(proposal.toolId).access === 'read' || g.level === 'L2') &&
          g.resources.some((ref) => hash(ref) === hash(proposal.arguments.resource)) &&
          (proposal.toolId !== 'sticky.layout' ||
            proposal.arguments.items.every((item) =>
              g.resources.some((ref) => hash(ref) === hash(item.resource)),
            )),
      );
    if (!grant) fail('PERMISSION_DENIED');
    this.sameOwner(task.owner, grant.owner);
    return grant;
  }
  private journalOwner(owner: EryaPrincipal): JournalOwner {
    return {
      profileId: owner.profileId,
      workspaceId: owner.workspaceId,
      actorId: owner.actorId,
      windowId: owner.windowId,
    };
  }
  private binding(task: Task, step: Step, grant: Grant, contextDigest?: string) {
    const parts: unknown[] = [
      task.id,
      step.id,
      task.owner,
      task.planRevision,
      step.argsHash,
      step.proposal.arguments.resource,
      grant.id,
      grant.revision,
      this.deps.policy?.revision(),
    ];
    if (isWebWrite(step.proposal)) {
      const digest = contextDigest ?? step.approval?.contextDigest;
      if (!digest) {
        // 旧测试域可以不提供 approvalContext；生产 web 写审批必须带 digest。
        if (this.deps.domains.approvalContext) fail('REVISION_CONFLICT');
      } else parts.push(digest);
    }
    return hash(parts);
  }
  decide(handle: Handle, raw: unknown) {
    const { actor, payload } = this.request(handle, raw, approvalDecisionSchema);
    return this.once(actor, 'approval', payload.idempotencyKey, payload, () => {
      const task = [...this.tasks.values()].find((t) =>
        t.steps.some((s) => s.approval?.id === payload.approvalId),
      );
      if (!task) fail('PERMISSION_DENIED');
      this.sameOwner(actor, task.owner);
      const step = task.steps.find((s) => s.approval?.id === payload.approvalId)!;
      const approval = step.approval!;
      if (approval.revision !== payload.expectedRevision) fail('REVISION_CONFLICT');
      if (approval.consumed || approval.decision !== 'pending' || task.cancelled || task.busy)
        fail('STATE');
      if (approval.expiresAt !== null && approval.expiresAt <= this.deps.now())
        fail('APPROVAL_EXPIRED');
      const grant = this.grant(task, step.proposal);
      this.resource(actor, step.proposal.arguments.resource);
      if (payload.decision === 'approve')
        for (const ref of task.input.contextRefs) this.resource(actor, ref);
      if (approval.binding !== this.binding(task, step, grant)) fail('REVISION_CONFLICT');
      approval.decision = payload.decision === 'approve' ? 'approved' : 'rejected';
      approval.revision++;
      if (payload.decision === 'reject') {
        task.cancelled = true;
        task.state = 'cancelled';
        step.state = 'cancelled';
      } else task.state = 'running';
      this.event(task, 'task.state_changed', step);
      return this.snapshot(handle, task.id);
    });
  }
  async runNext(handle: Handle, id: string, revision: number) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.busy || task.cancelled || !['running', 'awaiting_approval'].includes(task.state))
      fail('STATE');
    const step = task.steps.find((s) => s.state !== 'succeeded');
    if (!step) {
      task.state = 'completed';
      this.event(task, 'task.state_changed');
      return this.snapshot(handle, id);
    }
    if (step.state !== 'prepared') fail('STATE');
    this.resource(task.owner, step.proposal.arguments.resource);
    const grant = this.grant(task, step.proposal);
    try {
      this.deps.policy?.check(task.input.contextRefs, step.proposal);
    } catch (error) {
      task.state = task.cancelled ? 'cancelled' : 'failed';
      step.state = 'failed';
      this.event(task, 'task.state_changed', step, 'PERMISSION_DENIED');
      throw error;
    }
    if (task.calls >= task.input.budget.maxToolCalls) fail('BUDGET_EXCEEDED');
    if (toolDefinition(step.proposal.toolId).access === 'write') {
      for (const ref of task.input.contextRefs) this.resource(task.owner, ref);
      let webApproval: { contextDigest: string; webContext: WebApprovalSummary } | undefined;
      if (isWebWrite(step.proposal) && this.deps.domains.approvalContext) {
        task.busy = true;
        try {
          webApproval = await this.deps.domains.approvalContext(copy(step.proposal), {
            taskId: task.id,
            workspaceId: task.owner.workspaceId,
            owner: copy(task.owner),
            signal: new AbortController().signal,
            deadline:
              grant.expiresAt === null
                ? this.deps.now() + 3000
                : Math.min(grant.expiresAt, this.deps.now() + 3000),
          });
          this.task(handle, id);
          if (task.cancelled) fail('CANCELLED');
          this.resource(task.owner, step.proposal.arguments.resource);
          this.grantStillValid(grant);
        } catch (error) {
          task.state = task.cancelled ? 'cancelled' : 'paused';
          step.state = task.cancelled ? 'cancelled' : 'failed';
          this.event(
            task,
            'task.state_changed',
            step,
            error instanceof EryaFault ? error.code : 'TOOL_FAILED',
          );
          if (error instanceof EryaFault && error.handoff) this.enterHandoff(task, error.handoff);
          throw error;
        } finally {
          task.busy = false;
        }
      }
      if (!step.approval) {
        step.approval = {
          id: randomUUID(),
          revision: 1,
          decision: 'pending',
          binding: this.binding(task, step, grant, webApproval?.contextDigest),
          grantId: grant.id,
          grantRevision: grant.revision,
          expiresAt:
            grant.expiresAt === null ? null : Math.min(this.deps.now() + 600000, grant.expiresAt),
          consumed: false,
          ...(webApproval
            ? { contextDigest: webApproval.contextDigest, webContext: webApproval.webContext }
            : {}),
        };
        let automatic = false;
        try {
          automatic =
            !!this.deps.policy && (await this.deps.policy.automatic(copy(step.proposal), task.id));
        } catch (error) {
          task.state = task.cancelled ? 'cancelled' : 'failed';
          step.state = 'failed';
          step.approval.decision = 'rejected';
          this.event(task, 'task.state_changed', step, 'PERMISSION_DENIED');
          throw error;
        }
        if (this.deps.policy && automatic) {
          this.deps.policy.check(task.input.contextRefs, step.proposal);
          if (task.cancelled || step.approval.binding !== this.binding(task, step, grant))
            fail('REVISION_CONFLICT');
          step.approval.decision = 'approved';
        } else {
          task.state = 'awaiting_approval';
          this.event(task, 'approval.required', step);
          return this.snapshot(handle, id);
        }
      }
      const approval = step.approval;
      if (approval.expiresAt !== null && approval.expiresAt <= this.deps.now())
        fail('APPROVAL_EXPIRED');
      if (approval.decision !== 'approved' || approval.consumed) fail('APPROVAL_REQUIRED');
      if (
        approval.binding !== this.binding(task, step, grant) ||
        step.argsHash !== hash(step.proposal)
      )
        fail('REVISION_CONFLICT');
      approval.consumed = true;
      approval.revision++;
    }
    // 同步预留跨任务共享额度和审批，才进入异步领域调用；目标写入仍须做最终CAS。
    grant.used++;
    this.deps.policy?.consume();
    task.calls++;
    task.busy = true;
    task.state = 'running';
    step.state = 'running';
    step.operationId = randomUUID();
    task.controller = new AbortController();
    this.event(task, 'step.started', step);
    let effectStarted = false;
    let writeResult: unknown;
    try {
      if (this.deps.beforeEffect) await this.deps.beforeEffect();
      this.task(handle, id);
      if (task.cancelled || task.controller.signal.aborted) fail('CANCELLED');
      this.deps.policy?.check(task.input.contextRefs, step.proposal);
      this.grantStillValid(grant);
      this.resource(task.owner, step.proposal.arguments.resource);
      if (
        (isMail(step.proposal) && !isMailWrite(step.proposal)) ||
        (isCalendar(step.proposal) && !isCalendarWrite(step.proposal)) ||
        step.proposal.toolId === 'page.read' ||
        step.proposal.toolId === 'note.read' ||
        step.proposal.toolId === 'task.read' ||
        step.proposal.toolId === 'sticky.read' ||
        step.proposal.toolId === 'web.observe' ||
        step.proposal.toolId === 'web.locate' ||
        step.proposal.toolId === 'web.waitFor' ||
        step.proposal.toolId === 'web.scroll' ||
        step.proposal.toolId === 'web.verify'
      ) {
        const raw = isMail(step.proposal)
          ? await this.deps.domains.readMail?.(copy(step.proposal), task.controller.signal)
          : isCalendar(step.proposal)
            ? await this.deps.domains.readCalendar?.(
                copy(step.proposal),
                task.controller.signal,
                task.input.calendarRange!,
              )
            : step.proposal.toolId === 'page.read'
              ? await this.deps.domains.readPage(
                  copy(step.proposal.arguments.resource),
                  task.controller.signal,
                )
              : step.proposal.toolId === 'sticky.read'
                ? await this.deps.domains.readSticky?.(
                    copy(step.proposal.arguments),
                    task.controller.signal,
                  )
                : step.proposal.toolId === 'task.read'
                  ? await this.deps.domains.readTaskItem?.(
                      copy(step.proposal.arguments),
                      task.controller.signal,
                    )
                  : step.proposal.toolId === 'web.observe'
                    ? await this.deps.domains.observeWeb?.(copy(step.proposal.arguments), {
                        taskId: task.id,
                        workspaceId: task.owner.workspaceId,
                        signal: task.controller.signal,
                        deadline: grant.expiresAt,
                      })
                    : step.proposal.toolId === 'web.locate'
                      ? await this.deps.domains.locateWeb?.(copy(step.proposal.arguments), {
                          taskId: task.id,
                          workspaceId: task.owner.workspaceId,
                          signal: task.controller.signal,
                          deadline: grant.expiresAt,
                        })
                      : step.proposal.toolId === 'web.waitFor'
                        ? await this.deps.domains.waitWeb?.(copy(step.proposal.arguments), {
                            taskId: task.id,
                            workspaceId: task.owner.workspaceId,
                            signal: task.controller.signal,
                            deadline: grant.expiresAt,
                          })
                        : step.proposal.toolId === 'web.scroll'
                          ? await this.deps.domains.scrollWeb?.(copy(step.proposal.arguments), {
                              taskId: task.id,
                              workspaceId: task.owner.workspaceId,
                              signal: task.controller.signal,
                              deadline: grant.expiresAt,
                            })
                          : step.proposal.toolId === 'web.verify'
                            ? await this.deps.domains.verifyWebPage?.(
                                copy(step.proposal.arguments),
                                {
                                  taskId: task.id,
                                  workspaceId: task.owner.workspaceId,
                                  signal: task.controller.signal,
                                  deadline: grant.expiresAt,
                                },
                              )
                            : await this.deps.domains.readNote?.(
                                copy(step.proposal.arguments),
                                task.controller.signal,
                              );
        if (task.cancelled) fail('CANCELLED');
        this.task(handle, id);
        this.resource(task.owner, step.proposal.arguments.resource);
        this.grantStillValid(grant);
        for (const ref of task.input.contextRefs) this.resource(task.owner, ref);
        const result =
          step.proposal.toolId === 'web.observe'
            ? webObserveResultSchema.safeParse(raw)
            : step.proposal.toolId === 'web.locate'
              ? webLocateResultSchema.safeParse(raw)
              : step.proposal.toolId === 'web.waitFor'
                ? webWaitForResultSchema.safeParse(raw)
                : step.proposal.toolId === 'web.scroll'
                  ? webScrollResultSchema.safeParse(raw)
                  : step.proposal.toolId === 'web.verify'
                    ? webVerifyResultSchema.safeParse(raw)
                    : z
                        .object({ resource: resourceRefSchema, text: z.string().max(16000) })
                        .strict()
                        .safeParse(raw);
        if (
          !result.success ||
          hash(result.data.resource) !== hash(step.proposal.arguments.resource)
        )
          fail('TOOL_FAILED');
      } else {
        const authorize = () => {
          this.deps.policy?.check(task.input.contextRefs, step.proposal);
          this.task(handle, id);
          if (task.cancelled || task.controller?.signal.aborted) fail('CANCELLED');
          this.grantStillValid(grant);
          if (step.approval?.binding !== this.binding(task, step, grant)) fail('REVISION_CONFLICT');
          this.resource(task.owner, step.proposal.arguments.resource);
          for (const ref of task.input.contextRefs) this.resource(task.owner, ref);
          effectStarted = true;
        };
        const raw = isMailWrite(step.proposal)
          ? await this.deps.domains.writeMail?.(
              copy(step.proposal),
              step.operationId,
              task.controller.signal,
              authorize,
            )
          : isCalendarWrite(step.proposal)
            ? await this.deps.domains.writeCalendar?.(
                copy(step.proposal),
                step.operationId,
                task.controller.signal,
                authorize,
                task.input.calendarRange!,
              )
            : isNotebookWrite(step.proposal)
              ? await this.deps.domains.writeNotebook?.(
                  copy(step.proposal),
                  step.operationId,
                  task.controller.signal,
                  authorize,
                )
              : isCanvasWrite(step.proposal)
                ? await this.deps.domains.writeSticky?.(
                    copy(step.proposal.arguments),
                    step.operationId,
                    task.controller.signal,
                    authorize,
                  )
                : isWebWrite(step.proposal)
                  ? await this.deps.domains.writeWeb?.(
                      copy(step.proposal),
                      step.operationId,
                      task.controller.signal,
                      authorize,
                      {
                        taskId: task.id,
                        workspaceId: task.owner.workspaceId,
                        deadline: grant.expiresAt,
                        owner: this.journalOwner(task.owner),
                        ...(step.approval?.contextDigest
                          ? { expectedContextDigest: step.approval.contextDigest }
                          : {}),
                      },
                    )
                  : step.proposal.toolId === 'bookmark.create'
                    ? await this.deps.domains.createBookmark(
                        copy(step.proposal.arguments),
                        step.operationId,
                        task.controller.signal,
                        authorize,
                      )
                    : step.proposal.toolId === 'task.create' ||
                        step.proposal.toolId === 'task.update' ||
                        step.proposal.toolId === 'task.complete'
                      ? await this.deps.domains.createTaskItem?.(
                          copy(step.proposal.arguments),
                          step.operationId,
                          task.controller.signal,
                          authorize,
                        )
                      : step.proposal.toolId === 'note.create' ||
                          step.proposal.toolId === 'note.update'
                        ? await this.deps.domains.createNote?.(
                            copy(step.proposal.arguments),
                            step.operationId,
                            task.controller.signal,
                            authorize,
                          )
                        : fail('PERMISSION_DENIED');
        writeResult = raw;
        step.receipt = this.receipt(
          isWebWrite(step.proposal) ? this.webReceipt(raw, step) : raw,
          step,
        );
        task.state = 'verifying';
        step.state = 'verifying';
        this.event(task, 'task.state_changed', step);
        if ((await this.verifyWrite(step, copy(step.receipt))) !== true) fail('OUTCOME_UNKNOWN');
      }
      step.state = 'succeeded';
      task.state = task.cancelled
        ? 'cancelled'
        : task.steps.every((s) => s.state === 'succeeded')
          ? 'completed'
          : 'running';
      this.event(task, 'step.verified', step);
      const handoff = this.webHandoffOf(writeResult);
      if (handoff) this.enterHandoff(task, handoff);
    } catch (error) {
      if (isEryaWriteTool(step.proposal.toolId)) {
        if (step.proposal.toolId.startsWith('web.') && !effectStarted) {
          step.state = task.cancelled ? 'cancelled' : 'failed';
          task.state = task.cancelled ? 'cancelled' : 'paused';
          this.event(
            task,
            'task.state_changed',
            step,
            error instanceof EryaFault ? error.code : 'TOOL_FAILED',
          );
          if (error instanceof EryaFault && error.handoff) this.enterHandoff(task, error.handoff);
        } else {
          step.state = 'outcome_unknown';
          task.state = 'paused';
          this.event(task, 'step.outcome_unknown', step, 'OUTCOME_UNKNOWN');
        }
      } else {
        step.state = task.cancelled ? 'cancelled' : 'failed';
        task.state = task.cancelled ? 'cancelled' : 'paused';
        this.event(
          task,
          'task.state_changed',
          step,
          error instanceof EryaFault ? error.code : 'TOOL_FAILED',
        );
        if (error instanceof EryaFault && error.handoff) this.enterHandoff(task, error.handoff);
      }
    } finally {
      task.busy = false;
      task.controller = undefined;
    }
    return this.snapshot(handle, id);
  }
  /** Timeless grants require the live policy gateway; standalone grants keep their legacy TTL. */
  private grantActive(grant: Grant) {
    return (
      !grant.revoked &&
      (grant.expiresAt === null ? !!this.deps.policy : grant.expiresAt > this.deps.now())
    );
  }
  private grantStillValid(grant: Grant) {
    if (!this.grantActive(grant)) fail('PERMISSION_DENIED');
  }
  private receipt(raw: unknown, step: Step) {
    const parsed = receiptSchema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.operationId !== step.operationId ||
      parsed.data.afterRevision === parsed.data.beforeRevision ||
      parsed.data.beforeRevision !== step.proposal.arguments.resource.resourceRevision
    )
      fail('OUTCOME_UNKNOWN');
    return parsed.data;
  }
  private webReceipt(raw: unknown, step: Step) {
    if (step.proposal.toolId === 'web.cdp') {
      const parsed = webCdpResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.click') {
      const parsed = webClickResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.fill') {
      const parsed = webFillResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.select') {
      const parsed = webSelectResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.handleDialog') {
      const parsed = webHandleDialogResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.upload') {
      const parsed = webUploadResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.expectDownload') {
      const parsed = webExpectDownloadResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    if (step.proposal.toolId === 'web.submitApproved') {
      const parsed = webSubmitResultSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.receipt) fail('TOOL_FAILED');
      return parsed.data.receipt;
    }
    fail('TOOL_FAILED');
  }
  private verifyWrite(step: Step, receipt: EryaReceipt) {
    if (isWebWrite(step.proposal))
      return this.deps.domains.verifyWeb?.(receipt, copy(step.proposal)) ?? Promise.resolve(false);
    if (isMailWrite(step.proposal))
      return this.deps.domains.verifyMail?.(receipt, copy(step.proposal)) ?? Promise.resolve(false);
    if (isCalendarWrite(step.proposal))
      return (
        this.deps.domains.verifyCalendar?.(receipt, copy(step.proposal)) ?? Promise.resolve(false)
      );
    if (isNotebookWrite(step.proposal))
      return (
        this.deps.domains.verifyNotebook?.(receipt, copy(step.proposal)) ?? Promise.resolve(false)
      );
    if (isCanvasWrite(step.proposal))
      return (
        this.deps.domains.verifySticky?.(receipt, copy(step.proposal.arguments)) ??
        Promise.resolve(false)
      );
    if (
      step.proposal.toolId === 'task.create' ||
      step.proposal.toolId === 'task.update' ||
      step.proposal.toolId === 'task.complete'
    )
      return (
        this.deps.domains.verifyTaskItem?.(receipt, copy(step.proposal.arguments)) ??
        Promise.resolve(false)
      );
    if (step.proposal.toolId === 'bookmark.create')
      return this.deps.domains.verifyBookmark(receipt, copy(step.proposal.arguments));
    if (step.proposal.toolId === 'note.create' || step.proposal.toolId === 'note.update')
      return (
        this.deps.domains.verifyNote?.(receipt, copy(step.proposal.arguments)) ??
        Promise.resolve(false)
      );
    return Promise.resolve(false);
  }
  cancel(handle: Handle, id: string, revision: number) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.state === 'completed') fail('STATE');
    task.cancelled = true;
    task.controller?.abort();
    task.state = 'cancelled';
    delete task.reasonCode;
    delete task.handoff;
    this.event(task, 'task.state_changed');
    return this.snapshot(handle, id);
  }
  revoke(handle: Handle, id: string, revision: number) {
    const actor = this.actor(handle);
    const grant = this.grants.get(id);
    if (!grant) fail('PERMISSION_DENIED');
    this.sameOwner(actor, grant.owner);
    if (grant.revision !== revision) fail('REVISION_CONFLICT');
    grant.revoked = true;
    grant.revision++;
    for (const task of this.tasks.values())
      if (task.input.grantIds.includes(id)) task.controller?.abort();
    return { grantId: id, revision: grant.revision };
  }
  async reconcile(handle: Handle, id: string, revision: number) {
    const task = this.task(handle, id);
    this.revision(task, revision);
    if (task.busy) fail('STATE');
    const step = task.steps.find((s) => s.state === 'outcome_unknown');
    if (
      !step ||
      !isEryaWriteTool(step.proposal.toolId) ||
      step.proposal.toolId === 'page.read' ||
      step.proposal.toolId === 'note.read' ||
      step.proposal.toolId === 'task.read' ||
      step.proposal.toolId === 'sticky.read'
    )
      fail('STATE');
    task.busy = true;
    try {
      let raw: unknown;
      if (isWebWrite(step.proposal) && this.deps.domains.findWebOutcome) {
        const outcome = await this.deps.domains.findWebOutcome(
          step.operationId!,
          this.journalOwner(task.owner),
        );
        if (outcome.kind === 'not_started') {
          step.state = 'failed';
          task.state = 'paused';
          this.event(task, 'task.state_changed', step, 'TOOL_FAILED');
          return this.snapshot(handle, id);
        }
        if (outcome.kind !== 'committed') fail('OUTCOME_UNKNOWN');
        raw = outcome.receipt;
      } else
        raw = isMail(step.proposal)
          ? await this.deps.domains.findMailReceipt?.(
              step.operationId!,
              copy(step.proposal) as MailWrite,
            )
          : isCalendar(step.proposal)
            ? await this.deps.domains.findCalendarReceipt?.(
                step.operationId!,
                copy(step.proposal) as CalendarWrite,
              )
            : isNotebookWrite(step.proposal)
              ? await this.deps.domains.findNotebookReceipt?.(
                  step.operationId!,
                  copy(step.proposal),
                )
              : isCanvasWrite(step.proposal)
                ? await this.deps.domains.findStickyReceipt?.(
                    step.operationId!,
                    copy(step.proposal.arguments),
                  )
                : isWebWrite(step.proposal)
                  ? await this.deps.domains.findWebReceipt?.(step.operationId!)
                  : step.proposal.toolId === 'bookmark.create'
                    ? await this.deps.domains.findBookmarkReceipt(step.operationId!)
                    : step.proposal.toolId === 'task.create' ||
                        step.proposal.toolId === 'task.update' ||
                        step.proposal.toolId === 'task.complete'
                      ? await this.deps.domains.findTaskItemReceipt?.(
                          step.operationId!,
                          copy(step.proposal.arguments),
                        )
                      : step.proposal.toolId === 'note.create' ||
                          step.proposal.toolId === 'note.update'
                        ? await this.deps.domains.findNoteReceipt?.(
                            step.operationId!,
                            copy(step.proposal.arguments),
                          )
                        : fail('PERMISSION_DENIED');
      this.task(handle, id);
      const receipt = this.receipt(raw, step);
      if ((await this.verifyWrite(step, receipt)) !== true) fail('OUTCOME_UNKNOWN');
      step.receipt = receipt;
      step.state = 'succeeded';
      task.state = task.cancelled
        ? 'cancelled'
        : task.steps.every((s) => s.state === 'succeeded')
          ? 'completed'
          : 'running';
      this.event(task, 'step.verified', step);
    } catch {
      task.state = 'paused';
      this.event(task, 'step.outcome_unknown', step, 'OUTCOME_UNKNOWN');
    } finally {
      task.busy = false;
    }
    return this.snapshot(handle, id);
  }
}
