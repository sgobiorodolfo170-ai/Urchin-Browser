/** 只由二丫存储worker持有连接；独立日志及CAS任务快照，不能替代目标模块原子回执。 */
import type { IDatabase } from '../storage/types';
import { handleEryaSession } from './session-store';
import type { SessionAction } from './state-contract';
import type { RecoveryAction } from './recovery-contract';
import { recoverEryaSession } from './recovery-store';
import { handleEryaConversation } from './conversation-store';
import type { ConversationAction } from './conversation-contract';
import {
  journalActionSchema,
  journalOwnerSchema,
  journalRecordSchema,
  type JournalAction,
  type JournalOwner,
  type JournalRecord,
} from './journal-contract';
import {
  WEB_RECEIPT_MAX_ROWS,
  WEB_RECEIPT_SWEEP_LIMIT,
  WEB_RECEIPT_TTL_MS,
  webJournalActionSchema,
  webJournalRecordSchema,
  type WebJournalAction,
  type WebJournalRecord,
} from './web-journal-contract';
const ownerKey = (owner: JournalOwner) => JSON.stringify(journalOwnerSchema.parse(owner));
export class EryaJournalStore {
  private readonly eligible = new Set<string>();
  constructor(
    private readonly db: IDatabase,
    private readonly profileId: string,
    private readonly recoveryOptions?: { isProcessAlive: (pid: number) => boolean },
  ) {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    if (
      tables.some(
        (table) =>
          ![
            'erya_meta',
            'erya_operation_intents',
            'erya_runtime_sessions',
            'erya_session_claims',
            'erya_conversations',
            'erya_web_receipts',
          ].includes(table.name),
      )
    )
      throw Error('PERMISSION_DENIED');
    if (
      tables.some((table) => table.name === 'erya_operation_intents') &&
      !tables.some((table) => table.name === 'erya_meta')
    )
      throw Error('PERMISSION_DENIED');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    if ((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys !== 1)
      throw Error('TOOL_FAILED');
    db.exec(`CREATE TABLE IF NOT EXISTS erya_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL, profile_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS erya_operation_intents (operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,record_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS erya_intents_owner ON erya_operation_intents(owner_key,json_extract(record_json,'$.phase'));`);
    db.transaction(() => {
      const metadata = db
        .prepare('SELECT version,profile_id FROM erya_meta WHERE singleton=1')
        .get() as { version: number; profile_id: string } | undefined;
      if (
        metadata &&
        (![1, 2, 3, 4, 5].includes(metadata.version) || metadata.profile_id !== profileId)
      )
        throw Error('PERMISSION_DENIED');
      if (!metadata) {
        const size = db.prepare('SELECT COUNT(*) AS count FROM erya_operation_intents').get() as {
          count: number;
        };
        if (size.count !== 0) throw Error('PERMISSION_DENIED');
        db.prepare('INSERT INTO erya_meta VALUES (1,1,?)').run(profileId);
      }
      db.exec(
        'CREATE TABLE IF NOT EXISTS erya_runtime_sessions (session_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,revision INTEGER NOT NULL,state_json TEXT NOT NULL)',
      );
      db.exec(
        'CREATE TABLE IF NOT EXISTS erya_session_claims (id INTEGER PRIMARY KEY,session_id TEXT NOT NULL,from_owner TEXT NOT NULL,to_owner TEXT NOT NULL,claimed_at INTEGER NOT NULL)',
      );
      db.exec(
        'CREATE TABLE IF NOT EXISTS erya_conversations (conversation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,revision INTEGER NOT NULL,summary_json TEXT NOT NULL,state_json TEXT NOT NULL)',
      );
      db.exec(
        'CREATE INDEX IF NOT EXISTS erya_conversations_owner ON erya_conversations(owner_key,revision)',
      );
      db.exec(
        `CREATE TABLE IF NOT EXISTS erya_web_receipts (operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,task_id TEXT NOT NULL,phase TEXT NOT NULL,record_json TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS erya_web_receipts_owner ON erya_web_receipts(owner_key,updated_at);
         CREATE INDEX IF NOT EXISTS erya_web_receipts_task ON erya_web_receipts(task_id);`,
      );
      if (
        !(db.prepare('PRAGMA table_info(erya_runtime_sessions)').all() as { name: string }[]).some(
          (c) => c.name === 'lease_pid',
        )
      )
        db.exec('ALTER TABLE erya_runtime_sessions ADD COLUMN lease_pid INTEGER');
      db.prepare('UPDATE erya_meta SET version=5 WHERE singleton=1').run();
    })();
    this.webSweep(Date.now());
    for (const row of db
      .prepare('SELECT session_id FROM erya_runtime_sessions LIMIT 100')
      .all() as { session_id: string }[])
      this.eligible.add(row.session_id);
  }
  session(action: SessionAction) {
    const result = handleEryaSession(this.db, this.profileId, action);
    if (result) this.eligible.delete(action.sessionId);
    return result;
  }
  recovery(action: RecoveryAction) {
    const result = recoverEryaSession(
      this.db,
      this.profileId,
      this.eligible,
      action,
      this.recoveryOptions?.isProcessAlive,
    );
    if (result.claimed) this.eligible.delete(result.claimed.sessionId);
    return result;
  }
  conversation(action: ConversationAction) {
    return handleEryaConversation(this.db, this.profileId, action);
  }
  private get(operationId: string, owner: JournalOwner): JournalRecord | null {
    const row = this.db
      .prepare('SELECT owner_key,record_json FROM erya_operation_intents WHERE operation_id=?')
      .get(operationId) as { owner_key: string; record_json: string } | undefined;
    if (!row) return null;
    if (row.owner_key !== ownerKey(owner)) throw Error('PERMISSION_DENIED');
    const result = journalRecordSchema.parse(JSON.parse(row.record_json));
    if (ownerKey(result.owner) !== ownerKey(owner) || result.operationId !== operationId)
      throw Error('PERMISSION_DENIED');
    return result;
  }
  handle(raw: JournalAction): JournalRecord[] {
    const action = journalActionSchema.parse(raw);
    if (action.action === 'close') return [];
    const owner = action.action === 'prepare' ? action.intent.owner : action.owner;
    if (owner.profileId !== this.profileId) throw Error('PERMISSION_DENIED');
    if (action.action === 'pending') {
      return this.db
        .prepare(
          "SELECT record_json FROM erya_operation_intents WHERE owner_key=? AND json_extract(record_json,'$.phase')='prepared' ORDER BY rowid LIMIT ?",
        )
        .all(ownerKey(owner), action.limit)
        .map((row) =>
          journalRecordSchema.parse(JSON.parse((row as { record_json: string }).record_json)),
        )
        .map((row) => {
          if (ownerKey(row.owner) !== ownerKey(owner) || row.phase !== 'prepared')
            throw Error('PERMISSION_DENIED');
          return row;
        });
    }
    return this.db.transaction(() => {
      const operationId =
        action.action === 'prepare' ? action.intent.operationId : action.operationId;
      const prior = this.get(operationId, owner);
      if (action.action === 'get') return prior ? [prior] : [];
      if (action.action === 'prepare') {
        if (prior) {
          if (
            prior.requestHash !== action.intent.requestHash ||
            JSON.stringify(prior.resource) !== JSON.stringify(action.intent.resource)
          )
            throw Error('IDEMPOTENCY_CONFLICT');
          return [prior];
        }
        const size = this.db
          .prepare('SELECT COUNT(*) AS count FROM erya_operation_intents')
          .get() as { count: number };
        if (size.count >= 10000) throw Error('BUDGET_EXCEEDED');
        const record: JournalRecord = { ...action.intent, phase: 'prepared', receipt: null };
        this.db
          .prepare('INSERT INTO erya_operation_intents VALUES (?,?,?)')
          .run(operationId, ownerKey(owner), JSON.stringify(record));
        return [record];
      }
      if (!prior) throw Error('PERMISSION_DENIED');
      if (
        action.receipt.operationId !== operationId ||
        action.receipt.beforeRevision !== prior.resource.resourceRevision ||
        action.receipt.afterRevision === action.receipt.beforeRevision
      )
        throw Error('VALIDATION');
      if (prior.receipt && JSON.stringify(prior.receipt) !== JSON.stringify(action.receipt))
        throw Error('IDEMPOTENCY_CONFLICT');
      const record: JournalRecord = { ...prior, phase: 'committed', receipt: action.receipt };
      this.db
        .prepare('UPDATE erya_operation_intents SET record_json=? WHERE operation_id=?')
        .run(JSON.stringify(record), operationId);
      return [record];
    })();
  }
  web(action: WebJournalAction): WebJournalRecord | { deleted: number } | null {
    const parsed = webJournalActionSchema.parse(action);
    if (parsed.action === 'web.sweep') return this.webSweep(parsed.now);
    const owner =
      parsed.action === 'web.commit'
        ? parsed.record.owner
        : parsed.action === 'web.prepare'
          ? parsed.intent.owner
          : parsed.owner;
    if (owner.profileId !== this.profileId) throw Error('PERMISSION_DENIED');
    if (parsed.action === 'web.get') return this.webGetRecord(parsed.operationId, parsed.owner);
    if (parsed.action === 'web.prepare') {
      return this.db.transaction(() => {
        const intent = parsed.intent;
        const prior = this.webGetRecord(intent.operationId, intent.owner);
        if (prior) {
          if (
            prior.taskId !== intent.taskId ||
            prior.toolId !== intent.toolId ||
            JSON.stringify(prior.documentBefore) !== JSON.stringify(intent.documentBefore)
          )
            throw Error('IDEMPOTENCY_CONFLICT');
          return prior;
        }
        this.webSweep(intent.createdAt);
        const size = this.db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as {
          count: number;
        };
        if (size.count >= WEB_RECEIPT_MAX_ROWS) throw Error('BUDGET_EXCEEDED');
        const record = webJournalRecordSchema.parse({
          v: 1,
          operationId: intent.operationId,
          owner: intent.owner,
          taskId: intent.taskId,
          workspaceId: intent.workspaceId,
          toolId: intent.toolId,
          phase: 'prepared',
          effectStarted: false,
          receipt: null,
          status: 'unknown',
          documentBefore: intent.documentBefore,
          targetDigest: intent.targetDigest,
          ...(intent.record ? { record: intent.record } : {}),
          ...(intent.submitter ? { submitter: intent.submitter } : {}),
          ...(intent.fill ? { fill: intent.fill } : {}),
          ...(intent.select ? { select: intent.select } : {}),
          ...(intent.dialog ? { dialog: intent.dialog } : {}),
          ...(intent.submit ? { submit: intent.submit } : {}),
          createdAt: intent.createdAt,
          updatedAt: intent.createdAt,
          expiresAt: intent.expiresAt,
        });
        this.webStore(record);
        return record;
      })();
    }
    return this.db.transaction(() => {
      if (parsed.action === 'web.effectStarted') {
        const prior = this.webGetRecord(parsed.operationId, parsed.owner);
        if (!prior) throw Error('PERMISSION_DENIED');
        if (prior.phase !== 'prepared') return prior;
        const next = webJournalRecordSchema.parse({
          ...prior,
          effectStarted: true,
          updatedAt: Math.max(prior.updatedAt, Date.now()),
        });
        this.webStore(next);
        return next;
      }
      if (parsed.action === 'web.abort') {
        const prior = this.webGetRecord(parsed.operationId, parsed.owner);
        if (!prior) throw Error('PERMISSION_DENIED');
        if (prior.phase !== 'prepared') return prior;
        const now = Date.now();
        const next = webJournalRecordSchema.parse({
          ...prior,
          phase: 'aborted',
          effectStarted: false,
          errorCode: parsed.reason,
          updatedAt: now,
          expiresAt: now + WEB_RECEIPT_TTL_MS,
        });
        this.webStore(next);
        return next;
      }
      if (parsed.action !== 'web.commit') throw Error('VALIDATION');
      const record = parsed.record;
      const prior = this.webGetRecord(record.operationId, record.owner);
      if (!prior) throw Error('PERMISSION_DENIED');
      if (prior.phase === 'committed') {
        if (
          JSON.stringify(prior.receipt) === JSON.stringify(record.receipt) &&
          JSON.stringify(prior.result) === JSON.stringify(record.result)
        )
          return prior;
        throw Error('IDEMPOTENCY_CONFLICT');
      }
      if (prior.phase !== 'prepared' || record.phase !== 'committed' || !record.effectStarted)
        throw Error('STATE');
      if (
        record.receipt?.beforeRevision !== prior.documentBefore.documentRevision ||
        record.receipt?.afterRevision === record.receipt?.beforeRevision
      )
        throw Error('VALIDATION');
      const now = Date.now();
      const next = webJournalRecordSchema.parse({
        ...record,
        createdAt: prior.createdAt,
        updatedAt: now,
        expiresAt: now + WEB_RECEIPT_TTL_MS,
      });
      this.webStore(next);
      this.webSweep(now);
      return next;
    })();
  }
  private webGetRecord(operationId: string, owner: JournalOwner): WebJournalRecord | null {
    const row = this.db
      .prepare('SELECT owner_key,record_json FROM erya_web_receipts WHERE operation_id=?')
      .get(operationId) as { owner_key: string; record_json: string } | undefined;
    if (!row) return null;
    if (row.owner_key !== ownerKey(owner)) throw Error('PERMISSION_DENIED');
    const record = webJournalRecordSchema.parse(JSON.parse(row.record_json));
    if (ownerKey(record.owner) !== ownerKey(owner) || record.operationId !== operationId)
      throw Error('PERMISSION_DENIED');
    return record;
  }
  private webStore(record: WebJournalRecord) {
    const json = JSON.stringify(webJournalRecordSchema.parse(record));
    if (Buffer.byteLength(json, 'utf8') > 16384) throw Error('BUDGET_EXCEEDED');
    this.db
      .prepare(
        'INSERT OR REPLACE INTO erya_web_receipts (operation_id,owner_key,task_id,phase,record_json,created_at,updated_at,expires_at) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(
        record.operationId,
        ownerKey(record.owner),
        record.taskId,
        record.phase,
        json,
        record.createdAt,
        record.updatedAt,
        record.expiresAt,
      );
  }
  private webSweep(now: number): { deleted: number } {
    const before = this.db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as {
      count: number;
    };
    this.db.prepare('DELETE FROM erya_web_receipts WHERE expires_at <= ?').run(now);
    let current = this.db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as {
      count: number;
    };
    const excess = current.count - WEB_RECEIPT_MAX_ROWS;
    if (excess > 0)
      this.db
        .prepare(
          "DELETE FROM erya_web_receipts WHERE operation_id IN (SELECT operation_id FROM erya_web_receipts WHERE phase IN ('committed','aborted') ORDER BY updated_at ASC LIMIT ?)",
        )
        .run(Math.min(WEB_RECEIPT_SWEEP_LIMIT, excess));
    current = this.db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as {
      count: number;
    };
    return { deleted: Math.max(0, before.count - current.count) };
  }
  close() {
    this.db.close();
  }
}
