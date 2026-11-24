/** 只由隔离的driver spec运行，使用Electron Node模式的真实better-sqlite3。 */
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
  readdirSync,
  lstatSync,
} from 'node:fs';
import { join, relative, isAbsolute, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { executePiUpgrade } from '../../../src/main/storage/pi-upgrade-execute';
import {
  reviewPiUpgradeRecovery,
  recoverPiUpgrade,
} from '../../../src/main/storage/pi-upgrade-recovery';
import {
  reviewPiInPlaceRollback,
  restorePiInPlaceUpgrade,
} from '../../../src/main/storage/pi-upgrade-in-place';
import {
  loadPiUpgradeDatabaseFactory,
  upgradeHash,
} from '../../../src/main/storage/pi-upgrade-inspect';

const root = process.argv[2]!;
const sqlPath = process.argv[3]!;
const mode = process.argv[4] ?? 'normal';
if (!['normal', 'crash-worker', 'recover-worker'].includes(mode))
  throw new Error('unknown fixture mode');
if (!root || !sqlPath) throw new Error('isolated fixture arguments required');
const relativeRoot = relative(realpathSync(tmpdir()), realpathSync(root));
if (
  !relativeRoot ||
  relativeRoot.startsWith('..') ||
  isAbsolute(relativeRoot) ||
  lstatSync(root).isSymbolicLink() ||
  !basename(root).startsWith('urchin-upgrade-native-') ||
  (mode !== 'recover-worker' && readdirSync(root).length)
)
  throw new Error('fresh isolated temporary root required');
const userData = join(root, 'userData');
const data = join(root, 'data');
const baseOptions = {
  maintenance: 'offline' as const,
  ownershipEvidence: [
    {
      key: 'settings:ai.providerId',
      evidenceId: 'native-synthetic-v1',
      valueDigest: upgradeHash('"native-fixture-provider"'),
    },
  ],
};
if (mode === 'recover-worker') {
  if (readFileSync(join(root, 'synthetic-marker'), 'utf8') !== 'cut-b-native-v1')
    throw new Error('fixture marker missing');
  const factory = await loadPiUpgradeDatabaseFactory();
  const review = reviewPiUpgradeRecovery({ userData, data }, factory);
  if (!review.ok || !review.actions.includes('archive-dead-lock'))
    throw new Error('dead process review failed');
  const recovered = recoverPiUpgrade({ userData, data }, factory, {
    maintenance: 'offline',
    action: 'archive-dead-lock',
    expectedReviewHash: review.reviewHash,
  });
  if (!recovered.ok) throw new Error('lock recovery failed');
  const executed = await executePiUpgrade({ userData, data }, factory, baseOptions);
  if (executed.status !== 'completed')
    throw new Error(`hard-exit recovery failed: ${executed.code}`);
  console.log(JSON.stringify({ recovery: 'completed', lockArchived: true }));
  process.exit(0);
}
writeFileSync(join(root, 'synthetic-marker'), 'cut-b-native-v1');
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
    ...(mode === 'crash-worker'
      ? {
          afterPhase: (phase: string) => {
            if (phase === 'prepared') process.exit(73);
          },
        }
      : {}),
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
  const inPlaceUser = join(root, 'in-place', 'userData');
  const inPlaceData = join(root, 'in-place', 'data');
  mkdirSync(join(inPlaceUser, 'pi'), { recursive: true });
  mkdirSync(inPlaceData);
  const inPlaceTarget = join(inPlaceUser, 'pi', 'pi.db');
  const origin = factory(legacyPath, true);
  try {
    await origin.backup(inPlaceTarget);
  } finally {
    origin.close();
  }
  const inPlaceMain = new Database(join(inPlaceData, 'urchin.db'));
  try {
    inPlaceMain.exec(
      'CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)',
    );
    inPlaceMain
      .prepare('INSERT INTO settings VALUES (?,?,?)')
      .run('settings:ai.providerId', '"native-fixture-provider"', 1);
  } finally {
    inPlaceMain.close();
  }
  const inPlaceRoots = { userData: inPlaceUser, data: inPlaceData };
  const upgraded = await executePiUpgrade(inPlaceRoots, factory, baseOptions);
  if (upgraded.status !== 'completed') throw new Error(`native in-place failed: ${upgraded.code}`);
  const rollback = reviewPiInPlaceRollback(inPlaceRoots, factory);
  if (!rollback.ok) throw new Error('native rollback review failed');
  const restored = await restorePiInPlaceUpgrade(inPlaceRoots, factory, {
    maintenance: 'offline',
    expectedReviewHash: rollback.reviewHash,
  });
  if (restored.status !== 'completed') throw new Error(`native rollback failed: ${restored.code}`);
  console.log(
    JSON.stringify({
      driver: 'better-sqlite3',
      status: result.status,
      repeat: repeated.status,
      sourcePreserved: true,
      inPlace: upgraded.status,
      rollback: restored.status,
    }),
  );
} finally {
  legacy.close();
  main.close();
}
