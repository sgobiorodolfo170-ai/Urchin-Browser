/** 隔离Electron Node模式驱动；强制退出后只查回执，绝不重放业务写入。 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { loadSqliteFactory } from '../../../src/main/storage/sqlite-factory';
import { runMigrations, MIGRATIONS_MAIN } from '../../../src/main/storage/migrations';
import { BookmarkManager } from '../../../src/main/bookmarks/bookmark-manager';
import {
  SqliteBookmarkPersistence,
  bookmarkRequestHash,
} from '../../../src/main/bookmarks/sqlite-persistence';
import { EryaJournalClient } from '../../../src/main/erya/journal-client';
import { createEryaBookmarkDomain } from '../../../src/main/erya/bookmark-domain';
async function run() {
  const [rootArg, workerPath, mode] = process.argv.slice(2);
  if (!rootArg || !workerPath || !['prepare-crash', 'commit-crash', 'recover'].includes(mode ?? ''))
    throw Error('fixture-required');
  const root = realpathSync(rootArg);
  const within = relative(realpathSync(tmpdir()), root);
  if (!within || within.startsWith('..') || isAbsolute(within))
    throw Error('temporary-root-required');
  const factory = await loadSqliteFactory();
  const db = factory(join(root, 'urchin.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  runMigrations(db, MIGRATIONS_MAIN);
  const persistence = new SqliteBookmarkPersistence({
    transaction: (fn) => db.transaction(fn)(),
    query: <T>(sql: string, ...p: readonly unknown[]) => db.prepare(sql).all(...p) as T[],
    run: (sql, ...p) => {
      db.prepare(sql).run(...p);
    },
  });
  const manager = new BookmarkManager(persistence);
  const owner = {
    profileId: 'isolated-profile',
    workspaceId: 'workspace',
    actorId: 'actor',
    windowId: 'window',
  };
  const journal = EryaJournalClient.open(workerPath, root, owner.profileId);
  const domain = createEryaBookmarkDomain(manager, persistence, journal, owner);
  if (mode !== 'recover') {
    const folder = manager.create({ title: 'Synthetic folder', type: 'folder' });
    const args = {
      resource: domain.resolveFolder(folder.id)!.ref,
      title: 'Synthetic reference',
      url: 'https://example.invalid/reference',
    };
    const operationId = randomUUID();
    const input = {
      operationId,
      profileId: owner.profileId,
      workspaceId: owner.workspaceId,
      arguments: args,
    };
    await journal.request({
      action: 'prepare',
      intent: {
        operationId,
        owner,
        requestHash: bookmarkRequestHash(input),
        resource: args.resource,
      },
    });
    if (mode === 'commit-crash') manager.createApproved(input);
    process.stdout.write(
      JSON.stringify({
        phase: 'prepared',
        bookmarks: manager.search('Synthetic reference').length,
      }) + '\n',
    );
    // 故意不close主库/worker：模拟已提交事务之后宿主被终止。
    process.exit(0);
  }
  const pending = await journal.request({ action: 'pending', owner, limit: 10 });
  assert.equal(pending.length, 1);
  const intent = pending[0]!;
  const receipt = await domain.findBookmarkReceipt(intent.operationId);
  if (receipt) {
    const args = {
      resource: intent.resource,
      title: 'Synthetic reference',
      url: 'https://example.invalid/reference',
    };
    assert.equal(await domain.verifyBookmark(receipt, args), true);
    assert.deepEqual(await domain.findBookmarkReceipt(intent.operationId), receipt);
  }
  const record = (
    await journal.request({ action: 'get', owner, operationId: intent.operationId })
  )[0]!;
  const count = manager.search('Synthetic reference').length;
  assert.equal(count, receipt ? 1 : 0);
  await journal.close();
  db.close();
  process.stdout.write(
    JSON.stringify({ phase: record.phase, bookmarks: count, verified: !!receipt }) + '\n',
  );
}
void run().catch(() => {
  process.stderr.write('erya-native-fixture-failed\n');
  process.exit(1);
});
