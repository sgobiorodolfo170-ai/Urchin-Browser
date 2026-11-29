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
        (![1, 2, 3, 4].includes(metadata.version) || metadata.profile_id !== profileId)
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
      if (
        !(db.prepare('PRAGMA table_info(erya_runtime_sessions)').all() as { name: string }[]).some(
          (c) => c.name === 'lease_pid',
        )
      )
        db.exec('ALTER TABLE erya_runtime_sessions ADD COLUMN lease_pid INTEGER');
      db.prepare('UPDATE erya_meta SET version=4 WHERE singleton=1').run();
    })();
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
  close() {
    this.db.close();
  }
}
