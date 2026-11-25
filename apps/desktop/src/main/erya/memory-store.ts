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
  constructor(
    private readonly db: Pick<DatabaseFacade, 'get' | 'set'>,
    private readonly now: () => number = () => Date.now(),
  ) {}
  private key(workspaceId: string) {
    return 'erya.memory.v1.' + encodeURIComponent(z.string().min(1).max(80).parse(workspaceId));
  }
  read(workspaceId: string) {
    const raw = this.db.get<unknown>(this.key(workspaceId));
    const snapshot = raw === null ? { revision: 0, items: [] } : memorySnapshotSchema.parse(raw);
    for (const item of snapshot.items) {
      if (item.expiresAt != null) item.expired = item.expiresAt <= this.now();
    }
    return snapshot;
  }
  select(workspaceId: string, raw: unknown) {
    const selection = memorySelectionSchema.parse(raw);
    const snapshot = this.read(workspaceId);
    if (snapshot.revision !== selection.revision) throw Error('REVISION_CONFLICT');
    return selection.ids.map((id) => {
      const item = snapshot.items.find((item) => item.id === id);
      if (!item || (item.expiresAt != null && item.expiresAt <= this.now()))
        throw Error('REVISION_CONFLICT');
      return { id: item.id, content: item.content };
    });
  }
  change(
    workspaceId: string,
    expectedRevision: number,
    mutation: { content: string; id?: string; expiresAt?: number | null } | { id: string },
  ) {
    const snapshot = this.read(workspaceId);
    if (snapshot.revision !== expectedRevision) throw Error('REVISION_CONFLICT');
    if ('content' in mutation) {
      const content = memoryTextSchema.parse(mutation.content);
      const previous = mutation.id
        ? snapshot.items.find((item) => item.id === mutation.id)
        : undefined;
      if (mutation.id && !previous) throw Error('STATE');
      if (!previous && snapshot.items.length >= 50) throw Error('BUDGET_EXCEEDED');
      if (snapshot.items.some((item) => item.id !== previous?.id && item.content === content))
        throw Error('STATE');
      const expiresAt = z
        .number()
        .int()
        .max(Number.MAX_SAFE_INTEGER)
        .nullable()
        .parse(mutation.expiresAt ?? null);
      if (expiresAt !== null && expiresAt <= this.now()) throw Error('STATE');
      if (previous) snapshot.items = snapshot.items.filter((item) => item.id !== previous.id);
      snapshot.items.push({
        id: randomUUID(),
        content,
        confirmedAt: this.now(),
        source: 'user-confirmed',
        ...(mutation.expiresAt !== undefined ? { expiresAt } : {}),
        ...(previous ? { supersedesId: previous.id } : {}),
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
