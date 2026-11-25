/** Node内置SQLite运行真实SQL、事务和触发器；生产better-sqlite3另由Electron验收。 */
import { createRequire } from 'node:module';
import type { SQLInputValue } from 'node:sqlite';
import type { IDatabase } from '../../src/main/storage/types';
import type { BookmarkSqlStore } from '../../src/main/bookmarks/sqlite-persistence';
const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
export function eryaNativeDatabase(path: string): IDatabase {
  const db = new sqlite.DatabaseSync(path);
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
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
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
