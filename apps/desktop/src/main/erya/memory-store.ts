import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { memorySnapshotSchema, memoryTextSchema } from '../../shared/erya-memory';
import type { DatabaseFacade } from '../storage/types';
/** 本地用户确认记忆。同步CAS提交，不执行提取、派生或模型召回。 */
export class EryaMemoryStore {
  constructor(private readonly db: Pick<DatabaseFacade, 'get' | 'set'>) {}
  private key(workspaceId: string) {
    return 'erya.memory.v1.' + encodeURIComponent(z.string().min(1).max(80).parse(workspaceId));
  }
  read(workspaceId: string) {
    const raw = this.db.get<unknown>(this.key(workspaceId));
    return raw === null ? { revision: 0, items: [] } : memorySnapshotSchema.parse(raw);
  }
  change(
    workspaceId: string,
    expectedRevision: number,
    mutation: { content: string } | { id: string },
  ) {
    const snapshot = this.read(workspaceId);
    if (snapshot.revision !== expectedRevision) throw Error('REVISION_CONFLICT');
    if ('content' in mutation) {
      const content = memoryTextSchema.parse(mutation.content);
      if (snapshot.items.length >= 50) throw Error('BUDGET_EXCEEDED');
      if (snapshot.items.some((item) => item.content === content)) throw Error('STATE');
      snapshot.items.push({
        id: randomUUID(),
        content,
        confirmedAt: Date.now(),
        source: 'user-confirmed',
      });
    } else {
      if (!snapshot.items.some((item) => item.id === mutation.id)) throw Error('STATE');
      snapshot.items = snapshot.items.filter((item) => item.id !== mutation.id);
    }
    snapshot.revision++;
    const next = memorySnapshotSchema.parse(snapshot);
    this.db.set(this.key(workspaceId), next);
    return next;
  }
}
