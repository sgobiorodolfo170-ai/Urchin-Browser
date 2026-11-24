/** CUT-A 合成升级档案；只创建独占临时根，不读取真实用户路径。 */
import { createRequire } from 'node:module';
import type { DatabaseSync as SqliteDatabase } from 'node:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { URL as NodeURL } from 'node:url';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { MIGRATIONS_MAIN } from '../../src/main/storage/migrations';
import type { Migration } from '../../src/main/storage/types';

// Vite 5 的 builtin 列表尚不识别 node:sqlite；由 Node 原生加载，避免改应用构建配置。
const { DatabaseSync } = createRequire(import.meta.url)(
  'node:sqlite',
) as typeof import('node:sqlite');

const legacyMigrations: readonly Migration[] = [
  {
    version: 1,
    up: readFileSync(
      new NodeURL('../fixtures/pi-upgrade/legacy-pi-v1.sql', import.meta.url),
      'utf8',
    ),
  },
];

export type PiUpgradeScenario = 'legacy-only' | 'conflict' | 'unknown' | 'malformed-value';

export function createPiUpgradeFixture(scenario: PiUpgradeScenario) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-cut-a-')));
  const mainPath = join(root, 'data', 'urchin.db');
  const legacyPath = join(root, 'userData', 'pi', 'ai.db');
  const targetPath = join(root, 'userData', 'pi', 'pi.db');
  const connections: SqliteDatabase[] = [];
  const open = (path: string, migrations: readonly Migration[]) => {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    connections.push(db);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    db.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    for (const migration of migrations) {
      db.exec('BEGIN');
      db.exec(migration.up);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(migration.version, 1);
      db.exec('COMMIT');
    }
    return db;
  };
  const close = () => {
    for (const db of connections.splice(0)) db.close();
  };
  const cleanup = () => {
    close();
    // 删除前核对实际绝对路径；禁止复用任意外部路径作为夹具根。
    const actual = realpathSync(root);
    const withinTemp = relative(realpathSync(tmpdir()), actual);
    if (actual !== root || withinTemp.startsWith('..') || isAbsolute(withinTemp) || !withinTemp) {
      throw new Error('Fixture cleanup escaped temporary directory');
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    const main = open(mainPath, MIGRATIONS_MAIN);
    const legacy = open(legacyPath, legacyMigrations);
    const set = (db: SqliteDatabase, key: string, value: string) =>
      db.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)').run(key, value, 1);
    set(main, 'settings:ai.model', JSON.stringify('fixture-legacy-model'));
    set(main, 'settings:ai.providerId', JSON.stringify('fixture-provider'));
    set(main, 'settings:theme', JSON.stringify('dark'));
    set(legacy, 'settings:pi.model', JSON.stringify('fixture-existing-model'));
    set(
      legacy,
      'provider_config:fixture-provider',
      JSON.stringify({ baseUrl: 'http://127.0.0.1:9' }),
    );
    legacy
      .prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?)')
      .run('fixture-conversation', 'fixture-tab', 'fixture-provider', 1, 1, 'idle');
    legacy
      .prepare('INSERT INTO conversation_messages VALUES (?,?,?,?,?,?)')
      .run(
        'fixture-message',
        'fixture-conversation',
        'user',
        'synthetic migration canary',
        null,
        1,
      );
    if (scenario === 'conflict') {
      const target = open(targetPath, legacyMigrations);
      set(target, 'settings:pi.model', JSON.stringify('fixture-target-model'));
    }
    if (scenario === 'unknown')
      set(main, 'settings:ai.unowned', JSON.stringify({ canary: 'preserve' }));
    if (scenario === 'malformed-value') set(main, 'settings:ai.corrupt', '{invalid-json');
    return { root, mainPath, legacyPath, targetPath, main, legacy, close, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
