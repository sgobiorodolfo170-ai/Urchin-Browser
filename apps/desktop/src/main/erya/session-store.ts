import type { IDatabase } from '../storage/types';
import {
  sessionActionSchema,
  sessionRecordSchema,
  type SessionAction,
  type SessionRecord,
} from './state-contract';
/** worker内的CAS快照保存；同一事务保存任务、授权、审批、预算、事件和幂等引用。 */
export function handleEryaSession(
  db: IDatabase,
  profileId: string,
  raw: SessionAction,
): SessionRecord | null {
  const action = sessionActionSchema.parse(raw);
  if (action.owner.profileId !== profileId) throw Error('PERMISSION_DENIED');
  const ownerKey = JSON.stringify(action.owner);
  return db.transaction(() => {
    const row = db
      .prepare('SELECT owner_key,revision,state_json FROM erya_runtime_sessions WHERE session_id=?')
      .get(action.sessionId) as
      { owner_key: string; revision: number; state_json: string } | undefined;
    if (row && row.owner_key !== ownerKey) throw Error('PERMISSION_DENIED');
    if (action.action === 'session.load') {
      if (!row) return null;
      if (Buffer.byteLength(row.state_json) > 2 * 1024 * 1024) throw Error('BUDGET_EXCEEDED');
      const state: unknown = JSON.parse(row.state_json);
      const record = sessionRecordSchema.parse({
        sessionId: action.sessionId,
        revision: row.revision,
        state,
      });
      if (
        record.state.grants.some((g) => JSON.stringify(g.owner) !== ownerKey) ||
        record.state.tasks.some((t) => JSON.stringify(t.owner) !== ownerKey)
      )
        throw Error('PERMISSION_DENIED');
      return record;
    }
    if ((row?.revision ?? 0) !== action.expectedRevision) throw Error('REVISION_CONFLICT');
    if (
      action.state.grants.some((g) => JSON.stringify(g.owner) !== ownerKey) ||
      action.state.tasks.some((t) => JSON.stringify(t.owner) !== ownerKey)
    )
      throw Error('PERMISSION_DENIED');
    const json = JSON.stringify(action.state);
    if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw Error('BUDGET_EXCEEDED');
    if (
      !row &&
      (db.prepare('SELECT COUNT(*) AS count FROM erya_runtime_sessions').get() as { count: number })
        .count >= 100
    )
      throw Error('BUDGET_EXCEEDED');
    const revision = action.expectedRevision + 1;
    db.prepare(
      'INSERT INTO erya_runtime_sessions (session_id,owner_key,revision,state_json,lease_pid) VALUES (?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,state_json=excluded.state_json,lease_pid=excluded.lease_pid',
    ).run(action.sessionId, ownerKey, revision, json, process.pid);
    return { sessionId: action.sessionId, revision, state: action.state };
  })();
}
