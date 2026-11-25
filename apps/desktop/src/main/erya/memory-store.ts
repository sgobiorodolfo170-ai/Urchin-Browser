import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  memorySnapshotSchema,
  memoryTextSchema,
  memorySelectionSchema,
  memoryBackupSchema,
} from '../../shared/erya-memory';
import type { EryaMemoryLedger } from './memory-ledger';
import type { DatabaseFacade } from '../storage/types';
/** 本地用户确认记忆。同步CAS提交；仅按可信UI明确选择读取，不执行自动提取或派生。 */
export class EryaMemoryStore {
  constructor(
    private readonly db: Pick<DatabaseFacade, 'get' | 'set'>,
    private readonly now: () => number = () => Date.now(),
    private readonly ledger?: EryaMemoryLedger,
  ) {}
  private key(workspaceId: string) {
    return 'erya.memory.v1.' + encodeURIComponent(z.string().min(1).max(80).parse(workspaceId));
  }
  read(workspaceId: string) {
    const raw = this.db.get<unknown>(this.key(workspaceId));
    const snapshot = raw === null ? { revision: 0, items: [] } : memorySnapshotSchema.parse(raw);
    if (this.ledger) {
      const guard = this.ledger.read(workspaceId);
      if (!guard && raw !== null) throw Error('STATE');
      if (guard) {
        if (snapshot.revision > guard.revision) throw Error('STATE');
        snapshot.revision = Math.max(snapshot.revision, guard.revision);
        snapshot.items = snapshot.items.filter((item) => !guard.retired.has(item.id));
      }
    }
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
    const retired: string[] = [];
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
      if (previous) retired.push(previous.id);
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
      retired.push(mutation.id);
    }
    snapshot.revision++;
    const next = memorySnapshotSchema.parse(snapshot);
    this.ledger?.append(
      workspaceId,
      next.revision,
      retired,
      this.db.get(this.key(workspaceId)) === null,
    );
    this.db.set(this.key(workspaceId), next);
    return next;
  }
  backup(workspaceId: string, profileId: string) {
    const snapshot = this.read(workspaceId),
      guard = this.ledger?.read(workspaceId);
    if (!guard) throw Error('STATE');
    return memoryBackupSchema.parse({
      version: 1,
      profileId,
      workspaceId,
      generation: guard.generation,
      createdAt: this.now(),
      snapshot,
    });
  }
  restore(workspaceId: string, expectedRevision: number, raw: unknown, profileId: string) {
    const backup = memoryBackupSchema.parse(raw),
      current = this.read(workspaceId),
      guard = this.ledger?.read(workspaceId);
    if (current.revision !== expectedRevision) throw Error('REVISION_CONFLICT');
    if (
      !guard ||
      backup.profileId !== profileId ||
      backup.workspaceId !== workspaceId ||
      backup.generation !== guard.generation
    )
      throw Error('STATE');
    const ids = new Set(backup.snapshot.items.map((item) => item.id));
    if (ids.size !== backup.snapshot.items.length) throw Error('STATE');
    const retired = current.items.filter((item) => !ids.has(item.id)).map((item) => item.id);
    const next = memorySnapshotSchema.parse({
      revision: Math.max(current.revision, backup.snapshot.revision) + 1,
      items: backup.snapshot.items.filter((item) => !guard.retired.has(item.id)),
    });
    this.ledger!.append(workspaceId, next.revision, retired, false);
    this.db.set(this.key(workspaceId), next);
    return this.read(workspaceId);
  }
  startFresh(workspaceId: string) {
    if (!this.ledger) throw Error('STATE');
    let blocked = false;
    try {
      this.read(workspaceId);
    } catch {
      blocked = true;
    }
    if (!blocked) throw Error('STATE');
    // 隔离重置只舍弃活动记忆，不重新信任旧备份；新generation阻断全部旧快照。
    const raw = this.db.get<unknown>(this.key(workspaceId));
    const parsed = memorySnapshotSchema.safeParse(raw);
    const revision = (parsed.success ? parsed.data.revision : 0) + 1;
    this.ledger.reset(
      workspaceId,
      revision,
      parsed.success ? parsed.data.items.map((item) => item.id) : [],
    );
    this.db.set(this.key(workspaceId), { revision, items: [] });
    return this.read(workspaceId);
  }
}
