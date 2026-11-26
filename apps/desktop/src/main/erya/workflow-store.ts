import { randomUUID } from 'node:crypto';
import { workflowSchema, workflowInputSchema, type EryaWorkflow } from '../../shared/erya-workflow';
import { mailHash } from '../mail/collaboration';
import type { MailCollaborationDb } from '../mail/collaboration';
import type { JournalOwner } from './journal-contract';
/** 三个独立审批任务的有界编排；只继续未核验步骤，不重建既成产物。 */
export class EryaWorkflowStore {
  constructor(private readonly db: MailCollaborationDb) {}
  list(owner: Pick<JournalOwner, 'profileId' | 'workspaceId'>) {
    return this.db
      .query<{ payload: string }>(
        "SELECT payload FROM erya_collaboration_workflows WHERE profile_id=? AND workspace_id=? ORDER BY (json_extract(payload,'$.status')='active') DESC,rowid DESC LIMIT 20",
        owner.profileId,
        owner.workspaceId,
      )
      .map((r) => workflowSchema.parse(JSON.parse(r.payload)));
  }
  get(owner: Pick<JournalOwner, 'profileId' | 'workspaceId'>, id: string) {
    const row = this.db.query<{ payload: string }>(
      'SELECT payload FROM erya_collaboration_workflows WHERE id=? AND profile_id=? AND workspace_id=?',
      id,
      owner.profileId,
      owner.workspaceId,
    )[0];
    if (!row) throw Error('PERMISSION_DENIED');
    return workflowSchema.parse(JSON.parse(row.payload));
  }
  create(owner: JournalOwner, raw: unknown) {
    const input = workflowInputSchema.parse(raw);
    return this.db.transaction(() => {
      const existing = this.db.query(
        'SELECT id FROM erya_collaboration_workflows WHERE id=?',
        input.idempotencyKey,
      );
      if (existing.length) {
        const old = this.get(owner, input.idempotencyKey);
        if (mailHash(old.input) !== mailHash(input)) throw Error('IDEMPOTENCY_CONFLICT');
        return old;
      }
      const counts = this.db.query<{ total: number; active: number }>(
        "SELECT COUNT(*) AS total,SUM(CASE WHEN json_extract(payload,'$.status')='active' THEN 1 ELSE 0 END) AS active FROM erya_collaboration_workflows WHERE profile_id=? AND workspace_id=?",
        owner.profileId,
        owner.workspaceId,
      )[0]!;
      if (counts.total >= 1000 || counts.active >= 20) throw Error('BUDGET_EXCEEDED');
      const value = workflowSchema.parse({
        id: input.idempotencyKey,
        revision: 1,
        input,
        index: 0,
        status: 'active',
        stages: ['note', 'task', 'calendar'].map((kind) => ({
          kind,
          key: randomUUID(),
          status: 'pending',
        })),
        notice: '待逐项准备笔记、任务与日程；每项独立外发和写入确认。',
      });
      this.db.run(
        'INSERT INTO erya_collaboration_workflows VALUES(?,?,?,?)',
        value.id,
        owner.profileId,
        owner.workspaceId,
        JSON.stringify(value),
      );
      return value;
    });
  }
  save(owner: JournalOwner, prior: EryaWorkflow, next: EryaWorkflow) {
    return this.db.transaction(() => {
      const current = this.get(owner, prior.id);
      if (current.revision !== prior.revision) throw Error('REVISION_CONFLICT');
      const checked = workflowSchema.parse({ ...next, revision: prior.revision + 1 });
      this.db.run(
        'UPDATE erya_collaboration_workflows SET payload=? WHERE id=?',
        JSON.stringify(checked),
        prior.id,
      );
      return checked;
    });
  }
}
