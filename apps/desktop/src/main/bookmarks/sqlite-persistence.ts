/** 书签唯一SQL写入端；二丫创建与模块回执在同一主库事务提交。 */
import { createHash, randomUUID } from 'node:crypto';
import type { Bookmark, BookmarkType } from './types';
import type { BookmarkPersistence } from './bookmark-manager';
import {
  approvedBookmarkSchema,
  bookmarkReceiptSchema,
  type ApprovedBookmarkCreate,
} from './approved-create';

export interface BookmarkSqlStore {
  transaction<T>(fn: () => T): T;
  query<T>(sql: string, ...params: readonly unknown[]): readonly T[];
  run(sql: string, ...params: readonly unknown[]): void;
}
interface Row {
  id: string;
  parent_id: string | null;
  url: string | null;
  title: string;
  favicon: string | null;
  type: BookmarkType;
  position: number;
  created_at: number;
  updated_at: number;
}
const fromRow = (r: Row): Bookmark => ({
  id: r.id,
  parentId: r.parent_id,
  url: r.url ?? undefined,
  title: r.title,
  favicon: r.favicon ?? undefined,
  type: r.type,
  position: r.position,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export function bookmarkRequestHash(input: ApprovedBookmarkCreate): string {
  const p = approvedBookmarkSchema.parse(input);
  return createHash('sha256')
    .update(
      JSON.stringify([
        p.profileId,
        p.workspaceId,
        p.arguments.resource,
        p.arguments.title,
        p.arguments.url,
      ]),
    )
    .digest('hex');
}
export class SqliteBookmarkPersistence implements BookmarkPersistence {
  constructor(private readonly store: BookmarkSqlStore) {}
  loadAll() {
    return this.store.query<Row>('SELECT * FROM bookmarks').map(fromRow);
  }
  upsert(b: Bookmark) {
    this.store.run(
      'INSERT INTO bookmarks (id,parent_id,url,title,favicon,type,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,url=excluded.url,title=excluded.title,favicon=excluded.favicon,type=excluded.type,position=excluded.position,updated_at=excluded.updated_at',
      b.id,
      b.parentId,
      b.url ?? null,
      b.title,
      b.favicon ?? null,
      b.type,
      b.position,
      b.createdAt,
      b.updatedAt,
    );
  }
  remove(id: string) {
    this.store.run('DELETE FROM bookmarks WHERE id=?', id);
  }
  folderRevision(folderId: string): string | null {
    if (!this.store.query<Row>("SELECT * FROM bookmarks WHERE id=? AND type='folder'", folderId)[0])
      return null;
    return (
      this.store.query<{ revision: string }>(
        'SELECT revision FROM bookmark_revision WHERE singleton=1',
      )[0]?.revision ?? null
    );
  }
  findReceipt(profileId: string, workspaceId: string, operationId: string) {
    const row = this.store.query<{ receipt_json: string; request_hash: string }>(
      'SELECT receipt_json,request_hash FROM bookmark_operations WHERE operation_id=? AND profile_id=? AND workspace_id=?',
      operationId,
      profileId,
      workspaceId,
    )[0];
    return row
      ? {
          receipt: bookmarkReceiptSchema.parse(JSON.parse(row.receipt_json)),
          requestHash: row.request_hash,
        }
      : null;
  }
  createApproved(raw: ApprovedBookmarkCreate) {
    const input = approvedBookmarkSchema.parse(raw);
    const digest = bookmarkRequestHash(input);
    return this.store.transaction(() => {
      const prior = this.findReceipt(input.profileId, input.workspaceId, input.operationId);
      if (prior) {
        if (prior.requestHash !== digest) throw new Error('IDEMPOTENCY_CONFLICT');
        return { receipt: prior.receipt, bookmark: null };
      }
      if (
        this.store.query(
          'SELECT operation_id FROM bookmark_operations WHERE operation_id=?',
          input.operationId,
        ).length
      )
        throw new Error('PERMISSION_DENIED');
      const args = input.arguments;
      const before = this.folderRevision(args.resource.resourceId);
      if (!before || before !== args.resource.resourceRevision)
        throw new Error('REVISION_CONFLICT');
      const position = this.store.query<{ position: number }>(
        'SELECT COALESCE(MAX(position),-1)+1 AS position FROM bookmarks WHERE parent_id=?',
        args.resource.resourceId,
      )[0]!.position;
      const now = Date.now();
      const bookmark: Bookmark = {
        id: randomUUID(),
        parentId: args.resource.resourceId,
        title: args.title,
        url: args.url,
        type: 'bookmark',
        position,
        createdAt: now,
        updatedAt: now,
      };
      this.upsert(bookmark);
      const after = this.folderRevision(args.resource.resourceId);
      if (!after || after === before) throw new Error('REVISION_CONFLICT');
      const receipt = bookmarkReceiptSchema.parse({
        operationId: input.operationId,
        resourceId: bookmark.id,
        beforeRevision: before,
        afterRevision: after,
      });
      this.store.run(
        'INSERT INTO bookmark_operations (operation_id,profile_id,workspace_id,request_hash,receipt_json) VALUES (?,?,?,?,?)',
        input.operationId,
        input.profileId,
        input.workspaceId,
        digest,
        JSON.stringify(receipt),
      );
      return { receipt, bookmark };
    });
  }
  verify(input: ApprovedBookmarkCreate, rawReceipt: unknown): boolean {
    const parsed = bookmarkReceiptSchema.safeParse(rawReceipt);
    if (!parsed.success) return false;
    const prior = this.findReceipt(input.profileId, input.workspaceId, input.operationId);
    if (
      prior?.requestHash !== bookmarkRequestHash(input) ||
      JSON.stringify(prior.receipt) !== JSON.stringify(parsed.data)
    )
      return false;
    const row = this.store.query<Row>(
      'SELECT * FROM bookmarks WHERE id=?',
      parsed.data.resourceId,
    )[0];
    return (
      !!row &&
      row.type === 'bookmark' &&
      row.parent_id === input.arguments.resource.resourceId &&
      row.title === input.arguments.title &&
      row.url === input.arguments.url
    );
  }
}
