/** 只由隔离的driver spec运行，使用Electron Node模式的真实better-sqlite3。 */
import { readFileSync, mkdirSync, existsSync, realpathSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, isAbsolute, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { executePiUpgrade } from '../../../src/main/storage/pi-upgrade-execute';
import {
  loadPiUpgradeDatabaseFactory,
  upgradeHash,
} from '../../../src/main/storage/pi-upgrade-inspect';

const root = process.argv[2]!;
const sqlPath = process.argv[3]!;
if (!root || !sqlPath) throw new Error('isolated fixture arguments required');
const relativeRoot = relative(realpathSync(tmpdir()), realpathSync(root));
if (
  !relativeRoot ||
  relativeRoot.startsWith('..') ||
  isAbsolute(relativeRoot) ||
  lstatSync(root).isSymbolicLink() ||
  !basename(root).startsWith('urchin-upgrade-native-') ||
  readdirSync(root).length
)
  throw new Error('fresh isolated temporary root required');
const userData = join(root, 'userData');
const data = join(root, 'data');
mkdirSync(join(userData, 'pi'), { recursive: true });
mkdirSync(data);
const { default: Database } = await import('better-sqlite3');
const main = new Database(join(data, 'urchin.db'));
const legacyPath = join(userData, 'pi', 'ai.db');
const legacy = new Database(legacyPath);
try {
  main.exec(
    'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  main
    .prepare('INSERT INTO settings VALUES (?,?,?)')
    .run('settings:ai.providerId', '"native-fixture-provider"', 1);
  legacy.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  legacy.exec(readFileSync(sqlPath, 'utf8'));
  legacy.exec(
    'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  legacy.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(1, 1);
  legacy
    .prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?)')
    .run('fixture', null, 'fixture-provider', 1, 1, 'idle');
  legacy
    .prepare('INSERT INTO conversation_messages VALUES (?,?,?,?,?,?)')
    .run('fixture', 'fixture', 'user', 'WAL native canary', null, 1);
  const factory = await loadPiUpgradeDatabaseFactory();
  const options = {
    maintenance: 'offline' as const,
    ownershipEvidence: [
      {
        key: 'settings:ai.providerId',
        evidenceId: 'native-synthetic-v1',
        valueDigest: upgradeHash('"native-fixture-provider"'),
      },
    ],
  };
  const result = await executePiUpgrade({ userData, data }, factory, options);
  if (result.status !== 'completed') throw new Error(`native upgrade failed: ${result.code}`);
  const target = factory(join(userData, 'pi', 'pi.db'), true);
  try {
    const contents = target.prepare('SELECT content FROM conversation_messages').all() as {
      content: string;
    }[];
    const settings = target
      .prepare('SELECT value FROM settings WHERE key=?')
      .all('settings:pi.providerId') as { value: string }[];
    if (
      contents[0]?.content !== 'WAL native canary' ||
      settings[0]?.value !== '"native-fixture-provider"'
    )
      throw new Error('native roundtrip failed');
  } finally {
    target.close();
  }
  const repeated = await executePiUpgrade({ userData, data }, factory, options);
  if (repeated.status !== 'no-op' || !existsSync(legacyPath))
    throw new Error('native repeat failed');
  console.log(
    JSON.stringify({
      driver: 'better-sqlite3',
      status: result.status,
      repeat: repeated.status,
      sourcePreserved: true,
    }),
  );
} finally {
  legacy.close();
  main.close();
}
