/** 仅允许认领worker启动时已有的退休会话；本次运行产生/打开的会话永不跨窗口接管。 */
import type { IDatabase } from '../storage/types';
import { isEryaWriteTool } from '../../shared/erya-contract';
import { eryaPrincipalSchema, runtimeStateSchema } from './state-contract';
import { journalRecordSchema } from './journal-contract';
import {
  recoveryActionSchema,
  type RecoveryAction,
  type RecoveryResult,
} from './recovery-contract';
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export function recoverEryaSession(
  db: IDatabase,
  profileId: string,
  eligible: Set<string>,
  raw: RecoveryAction,
  isProcessAlive: (pid: number) => boolean = alive,
): RecoveryResult {
  const action = recoveryActionSchema.parse(raw);
  if (action.owner.profileId !== profileId) throw Error('PERMISSION_DENIED');
  return db.transaction(() => {
    const rows = db
      .prepare(
        'SELECT session_id,owner_key,revision,state_json,lease_pid FROM erya_runtime_sessions ORDER BY rowid LIMIT 100',
      )
      .all() as {
      session_id: string;
      owner_key: string;
      revision: number;
      state_json: string;
      lease_pid: number | null;
    }[];
    const candidates: RecoveryResult['candidates'] = [];
    for (const row of rows) {
      if (!eligible.has(row.session_id)) continue;
      if (
        !row.lease_pid ||
        !Number.isSafeInteger(row.lease_pid) ||
        row.lease_pid < 1 ||
        isProcessAlive(row.lease_pid)
      )
        continue;
      const oldOwner = eryaPrincipalSchema.parse(JSON.parse(row.owner_key));
      if (oldOwner.profileId !== profileId || oldOwner.workspaceId !== action.owner.workspaceId)
        continue;
      if (Buffer.byteLength(row.state_json) > 2 * 1024 * 1024) throw Error('BUDGET_EXCEEDED');
      const state = runtimeStateSchema.parse(JSON.parse(row.state_json));
      const pendingCount = state.tasks.filter(
        (t) =>
          !['completed', 'cancelled', 'failed'].includes(t.state) ||
          t.steps.some((s) => s.state === 'outcome_unknown'),
      ).length;
      if (action.action === 'recovery.list') {
        if (pendingCount)
          candidates.push({ sessionId: row.session_id, revision: row.revision, pendingCount });
        continue;
      }
      if (row.session_id !== action.sessionId) continue;
      if (row.revision !== action.expectedRevision) throw Error('REVISION_CONFLICT');
      if (!pendingCount) throw Error('STATE');
      if (
        state.grants.some((g) => JSON.stringify(g.owner) !== JSON.stringify(oldOwner)) ||
        state.tasks.some((t) => JSON.stringify(t.owner) !== JSON.stringify(oldOwner))
      )
        throw Error('PERMISSION_DENIED');
      const owner4 = (owner: typeof oldOwner) => ({
        profileId: owner.profileId,
        workspaceId: owner.workspaceId,
        actorId: owner.actorId,
        windowId: owner.windowId,
      });
      for (const grant of state.grants) {
        grant.owner = action.owner;
        grant.revoked = true;
        grant.revision++;
      }
      for (const task of state.tasks) {
        task.owner = action.owner;
        task.busy = false;
        task.revision++;
        if (!['completed', 'cancelled', 'failed'].includes(task.state)) task.state = 'paused';
        for (const step of task.steps) {
          if (step.approval) {
            step.approval.consumed = true;
            step.approval.revision++;
          }
          if (['running', 'verifying'].includes(step.state))
            step.state = isEryaWriteTool(step.proposal.toolId) ? 'outcome_unknown' : 'failed';
          if (!step.operationId) continue;
          const op = db
            .prepare('SELECT record_json FROM erya_operation_intents WHERE operation_id=?')
            .get(step.operationId) as { record_json: string } | undefined;
          if (!op) continue;
          const record = journalRecordSchema.parse(JSON.parse(op.record_json));
          if (JSON.stringify(record.owner) !== JSON.stringify(owner4(oldOwner)))
            throw Error('PERMISSION_DENIED');
          record.owner = owner4(action.owner);
          db.prepare(
            'UPDATE erya_operation_intents SET owner_key=?,record_json=? WHERE operation_id=?',
          ).run(JSON.stringify(record.owner), JSON.stringify(record), step.operationId);
        }
      }
      const checked = runtimeStateSchema.parse(state),
        revision = row.revision + 1;
      db.prepare(
        'UPDATE erya_runtime_sessions SET owner_key=?,revision=?,state_json=?,lease_pid=? WHERE session_id=? AND revision=?',
      ).run(
        JSON.stringify(action.owner),
        revision,
        JSON.stringify(checked),
        process.pid,
        row.session_id,
        row.revision,
      );
      db.prepare(
        'INSERT INTO erya_session_claims (session_id,from_owner,to_owner,claimed_at) VALUES (?,?,?,?)',
      ).run(row.session_id, JSON.stringify(oldOwner), JSON.stringify(action.owner), Date.now());
      return { candidates: [], claimed: { sessionId: row.session_id, revision, state: checked } };
    }
    if (action.action === 'recovery.claim') throw Error('PERMISSION_DENIED');
    return { candidates, claimed: null };
  })();
}
