import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  memorySnapshotSchema,
  memoryTextSchema,
  memorySelectionSchema,
} from '../../shared/erya-memory';
import type { DatabaseFacade } from '../storage/types';
/** 本地用户确认记忆。同步CAS提交；仅按可信UI明确选择读取，不执行自动提取或派生。 */
export class EryaMemoryStore {
  constructor(private readonly db: Pick<DatabaseFacade, 'get' | 'set'>) {}
  private key(workspaceId: string) {
    return 'erya.memory.v1.' + encodeURIComponent(z.string().min(1).max(80).parse(workspaceId));
  }
  read(workspaceId: string) {
    const raw = this.db.get<unknown>(this.key(workspaceId));
    return raw === null ? { revision: 0, items: [] } : memorySnapshotSchema.parse(raw);
  }
  select(workspaceId: string, raw: unknown) {
    const selection = memorySelectionSchema.parse(raw);
    const snapshot = this.read(workspaceId);
    if (snapshot.revision !== selection.revision) throw Error('REVISION_CONFLICT');
    return selection.ids.map((id) => {
      const item = snapshot.items.find((item) => item.id === id);
      if (!item) throw Error('REVISION_CONFLICT');
      return { id: item.id, content: item.content };
    });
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
