import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import {
  journalRequestSchema,
  journalResponseSchema,
  type JournalAction,
  type JournalRecord,
  type OperationJournal,
  type JournalResponse,
} from './journal-contract';
import type { SessionAction, SessionPersistence } from './state-contract';
import type { RecoveryAction } from './recovery-contract';
import {
  conversationRecordSchema,
  type ConversationAction,
  type ConversationRecord,
  type ConversationSummary,
} from './conversation-contract';
import {
  webJournalRecordSchema,
  type WebJournalAction,
  type WebJournalIntent,
  type WebJournalPort,
  type WebJournalRecord,
} from './web-journal-contract';
import type { JournalOwner } from './owner-contract';
type Success = Extract<JournalResponse, { ok: true }>;
/** 有界请求/超时/退出即失败关闭；写入超时不自动重发。宿主必须在退出时close。 */
export class EryaJournalClient implements OperationJournal, SessionPersistence, WebJournalPort {
  private failed = false;
  private readonly pending = new Map<
    string,
    {
      resolve: (v: Success) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    private readonly worker: Worker,
    private readonly timeoutMs = 10000,
  ) {
    worker.on('message', (raw: unknown) => {
      const parsed = journalResponseSchema.safeParse(raw);
      if (!parsed.success) {
        this.fail();
        return;
      }
      const p = this.pending.get(parsed.data.id);
      if (!p) {
        this.fail();
        return;
      }
      this.pending.delete(parsed.data.id);
      clearTimeout(p.timer);
      if (parsed.data.ok) p.resolve(parsed.data);
      else p.reject(Error(parsed.data.code));
    });
    worker.on('error', () => this.fail());
    worker.on('exit', () => this.fail());
  }
  static open(workerPath: string, dataDir: string, profileId: string) {
    return new EryaJournalClient(new Worker(workerPath, { workerData: { dataDir, profileId } }));
  }
  private fail() {
    this.failed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('OUTCOME_UNKNOWN'));
    }
    this.pending.clear();
    void this.worker.terminate();
  }
  request(action: JournalAction): Promise<JournalRecord[]> {
    return this.exchange(action).then((result) => result.records);
  }
  async session(action: SessionAction) {
    const result = await this.exchange(action);
    if (
      result.session === undefined ||
      (result.session !== null && result.session.sessionId !== action.sessionId)
    ) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return result.session;
  }
  async recovery(action: RecoveryAction) {
    const result = await this.exchange(action);
    if (!result.recovery) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return result.recovery;
  }
  async conversations(
    action: Extract<ConversationAction, { action: 'conversation.list' }>,
  ): Promise<ConversationSummary[]> {
    const result = await this.exchange(action);
    if (!result.conversations) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return result.conversations.map((item) => ({ ...item }));
  }
  async prepare(intent: WebJournalIntent): Promise<WebJournalRecord> {
    const result = await this.exchange({ action: 'web.prepare', intent });
    if (!result.webRecord) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return webJournalRecordSchema.parse(result.webRecord);
  }
  async markEffectStarted(operationId: string, owner: JournalOwner): Promise<WebJournalRecord> {
    const result = await this.exchange({ action: 'web.effectStarted', operationId, owner });
    if (!result.webRecord) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return webJournalRecordSchema.parse(result.webRecord);
  }
  async commit(record: WebJournalRecord): Promise<WebJournalRecord> {
    const result = await this.exchange({ action: 'web.commit', record });
    if (!result.webRecord) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return webJournalRecordSchema.parse(result.webRecord);
  }
  async abort(operationId: string, owner: JournalOwner, reason: string): Promise<WebJournalRecord> {
    const result = await this.exchange({ action: 'web.abort', operationId, owner, reason });
    if (!result.webRecord) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return webJournalRecordSchema.parse(result.webRecord);
  }
  async get(operationId: string, owner: JournalOwner): Promise<WebJournalRecord | null> {
    const result = await this.exchange({ action: 'web.get', operationId, owner });
    if (result.webRecord === undefined) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return result.webRecord ? webJournalRecordSchema.parse(result.webRecord) : null;
  }
  async sweep(now: number): Promise<{ deleted: number }> {
    const result = await this.exchange({ action: 'web.sweep', now });
    if (result.webDeleted === undefined) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return { deleted: result.webDeleted };
  }
  async conversation(
    action: Exclude<ConversationAction, { action: 'conversation.list' }>,
  ): Promise<ConversationRecord | null> {
    const result = await this.exchange(action);
    if (result.conversation === undefined) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    if (
      result.conversation &&
      action.action !== 'conversation.ensure' &&
      result.conversation.id !== action.conversationId
    ) {
      this.fail();
      throw Error('OUTCOME_UNKNOWN');
    }
    return result.conversation ? conversationRecordSchema.parse(result.conversation) : null;
  }
  private exchange(
    action: JournalAction | SessionAction | RecoveryAction | ConversationAction | WebJournalAction,
  ): Promise<Success> {
    if (this.failed || this.pending.size >= 16) return Promise.reject(Error('TOOL_FAILED'));
    const request = journalRequestSchema.parse({ version: 1, id: randomUUID(), payload: action });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), this.timeoutMs);
      this.pending.set(request.id, { resolve, reject, timer });
      try {
        this.worker.postMessage(request);
      } catch {
        this.fail();
      }
    });
  }
  async close() {
    try {
      if (!this.failed) await this.request({ action: 'close' });
    } finally {
      this.fail();
      await this.worker.terminate();
    }
  }
}
