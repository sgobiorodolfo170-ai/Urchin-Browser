/** 内部入口，宿主提供真实数据根；没有公开路径参数或RPC注册。 */
import { parentPort, workerData } from 'node:worker_threads';
import { mkdirSync, lstatSync, existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { loadSqliteFactory } from '../storage/sqlite-factory';
import { EryaJournalStore } from './journal-store';
import { serveEryaJournal } from './journal-server';
async function start() {
  const input = z
    .object({ dataDir: z.string().min(1).max(4096), profileId: z.string().min(1).max(80) })
    .strict()
    .parse(workerData);
  const root = realpathSync(input.dataDir);
  const dir = join(root, 'erya');
  if (!existsSync(dir)) mkdirSync(dir);
  if (lstatSync(dir).isSymbolicLink() || realpathSync(dir) !== resolve(dir))
    throw Error('PERMISSION_DENIED');
  const path = join(dir, 'erya.db');
  for (const file of [path, path + '-wal', path + '-shm']) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1))
      throw Error('PERMISSION_DENIED');
  }
  const factory = await loadSqliteFactory();
  const db = factory(path);
  try {
    const store = new EryaJournalStore(db, input.profileId);
    if (!parentPort) throw Error('STATE');
    serveEryaJournal(parentPort, store);
  } catch {
    db.close();
    throw Error('TOOL_FAILED');
  }
}
void start().catch(() => {
  process.exitCode = 1;
  parentPort?.close();
});
