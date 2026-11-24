/** Node原生SQLite驱动用于离线升级集成测试，不依赖Electron的better-sqlite3 ABI。 */
import { createRequire } from 'node:module';
import type { UpgradeDatabaseFactory } from '../../src/main/storage/pi-upgrade-inspect';
const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
export const upgradeTestFactory: UpgradeDatabaseFactory = (path, readOnly) => {
  const db = new sqlite.DatabaseSync(path, { readOnly });
  return {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
    backup: (destination) => sqlite.backup(db, destination),
  };
};
