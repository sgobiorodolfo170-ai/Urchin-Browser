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
import { EryaDurableSession } from '../../../src/main/erya/durable-session';
import { FakeEryaModel } from '../../../src/main/erya/fake-model';
async function run() {
  const [rootArg, workerPath, mode] = process.argv.slice(2);
  if (
    !rootArg ||
    !workerPath ||
    ![
      'prepare-crash',
      'commit-crash',
      'recover',
      'session-crash',
      'session-recover',
      'preview-seed',
    ].includes(mode ?? '')
  )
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
    profileId:
      mode === 'preview-seed' ? '00000000-0000-4000-8000-000000000099' : 'isolated-profile',
    workspaceId: mode === 'preview-seed' ? 'default' : 'workspace',
    actorId: 'actor',
    windowId: 'window',
  };
  const journal = EryaJournalClient.open(workerPath, root, owner.profileId);
  const domain = createEryaBookmarkDomain(manager, persistence, journal, owner);
  if (mode === 'session-crash' || mode === 'session-recover' || mode === 'preview-seed') {
    if (mode === 'preview-seed')
      db.prepare('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?)').run(
        'erya.profileId',
        JSON.stringify(owner.profileId),
        Date.now(),
      );
    const principal = { ...owner, kind: 'erya-ui' as const };
    const sessionId = '00000000-0000-4000-8000-000000000001';
    const prior = await journal.session({ action: 'session.load', owner: principal, sessionId });
    const folder =
      mode === 'session-crash' || mode === 'preview-seed'
        ? manager.create({ title: 'Synthetic folder', type: 'folder' })
        : null;
    const proposal = prior?.state.tasks[0]?.steps[0]?.proposal;
    const args = folder
      ? {
          resource: domain.resolveFolder(folder.id)!.ref,
          title: 'Synthetic reference',
          url: 'https://example.invalid/reference',
        }
      : proposal!.arguments;
    const session = await EryaDurableSession.open(
      journal,
      principal,
      {
        resolveUi: () => principal,
        now: () => Date.now(),
        model: new FakeEryaModel({
          schemaVersion: 1,
          steps: [{ toolId: 'bookmark.create', toolVersion: 1, arguments: args }],
        }),
        domains: {
          ...domain,
          resolve: (ref) => domain.resolveFolder(ref.resourceId),
          readPage: () => Promise.reject(Error('unused')),
          createBookmark: async (...values) => {
            const result = await domain.createBookmark(...values);
            if (mode === 'session-crash' || mode === 'preview-seed') {
              process.stdout.write(
                JSON.stringify({
                  phase: 'running',
                  bookmarks: manager.search('Synthetic reference').length,
                }) + '\n',
              );
              process.exit(0);
            }
            return result;
          },
        },
      },
      sessionId,
    );
    const ui = session.runtime.bindUi({});
    const request = (payload: unknown) => ({
      schemaVersion: 1,
      requestId: randomUUID(),
      workspaceId: owner.workspaceId,
      payload,
    });
    if (mode === 'session-crash' || mode === 'preview-seed') {
      const g = await session.command((r) =>
        r.createGrant(
          ui,
          request({
            level: 'L2',
            tools: ['bookmark.create'],
            resources: [args.resource],
            maxToolCalls: 1,
            expiresAt: Date.now() + 60000,
            idempotencyKey: 'grant',
          }),
        ),
      );
      let t = await session.command((r) =>
        r.createTask(
          ui,
          request({
            goal: 'Save reference',
            contextRefs: [args.resource],
            grantIds: [g.grantId],
            budget: { maxToolCalls: 1, maxModelCalls: 1 },
            idempotencyKey: 'task',
          }),
        ),
      );
      t = await session.command((r) => r.plan(ui, t.id, t.revision));
      t = await session.command((r) => r.runNext(ui, t.id, t.revision));
      const approval = t.steps[0]!.approval!;
      t = await session.command((r) =>
        r.decide(
          ui,
          request({
            approvalId: approval.id,
            expectedRevision: approval.revision,
            decision: 'approve',
            idempotencyKey: 'approve',
          }),
        ),
      );
      await session.command((r) => r.runNext(ui, t.id, t.revision));
      throw Error('fixture-did-not-exit');
    }
    const t = session.runtime.snapshot(ui, prior!.state.tasks[0]!.id);
    assert.equal(t.state, 'paused');
    assert.equal(t.steps[0]!.state, 'outcome_unknown');
    const done = await session.command((r) => r.reconcile(ui, t.id, t.revision));
    assert.equal(done.state, 'completed');
    const grantsRevoked = session.runtime.exportState().grants.every((g) => g.revoked);
    const bookmarkCount = manager.search('Synthetic reference').length;
    await journal.close();
    db.close();
    process.stdout.write(
      JSON.stringify({
        phase: done.state,
        bookmarks: bookmarkCount,
        grantsRevoked,
      }) + '\n',
    );
    return;
  }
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
