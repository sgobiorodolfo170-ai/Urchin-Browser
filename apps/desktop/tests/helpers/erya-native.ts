/** Node内置SQLite运行真实SQL、事务和触发器；生产better-sqlite3另由Electron验收。 */
import { createRequire } from 'node:module';
import type { SQLInputValue } from 'node:sqlite';
import type { IDatabase } from '../../src/main/storage/types';
import type { BookmarkSqlStore } from '../../src/main/bookmarks/sqlite-persistence';
const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
export function eryaNativeDatabase(path: string): IDatabase {
  const db = new sqlite.DatabaseSync(path);
  let depth = 0;
  return {
    prepare(sql) {
      const s = db.prepare(sql);
      return {
        all: (...p) => s.all(...(p as SQLInputValue[])),
        get: (...p) => s.get(...(p as SQLInputValue[])),
        run: (...p) => {
          const result = s.run(...(p as SQLInputValue[]));
          return { ...result, changes: Number(result.changes) };
        },
      };
    },
    exec: (sql) => db.exec(sql),
    pragma: (sql) => db.prepare('PRAGMA ' + sql).all(),
    close: () => db.close(),
    transaction: (fn) => () => {
      const level = depth++;
      db.exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT erya_test_${level}`);
      try {
        const result = fn();
        db.exec(level === 0 ? 'COMMIT' : `RELEASE erya_test_${level}`);
        return result;
      } catch (error) {
        db.exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO erya_test_${level}`);
        if (level !== 0) db.exec(`RELEASE erya_test_${level}`);
        throw error;
      } finally {
        depth--;
      }
    },
  };
}
export function eryaSqlStore(db: IDatabase): BookmarkSqlStore {
  return {
    transaction: (fn) => db.transaction(fn)(),
    query: <T>(sql: string, ...p: readonly unknown[]) => db.prepare(sql).all(...p) as T[],
    run: (sql, ...p) => {
      db.prepare(sql).run(...p);
    },
  };
}
