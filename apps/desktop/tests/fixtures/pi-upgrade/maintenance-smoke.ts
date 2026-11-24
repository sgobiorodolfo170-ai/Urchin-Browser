/** 真实Electron主进程 + SQLite worker + DPAPI；只接受spec建立的独占临时档案。 */
import { app } from 'electron';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { ElectronPiUpgradeCrypto } from '../../../src/main/storage/pi-upgrade-electron-crypto';
import { runPiOfflineMaintenance } from '../../../src/main/storage/pi-upgrade-maintenance';
import {
  inspectPiUpgrade,
  loadPiUpgradeDatabaseFactory,
} from '../../../src/main/storage/pi-upgrade-inspect';
import {
  buildPiOwnershipEvidence,
  PI_HISTORY_PROOFS,
} from '../../../src/main/storage/pi-upgrade-provenance';
import { upgradeScope } from '../../../src/main/storage/pi-upgrade-files';
import { SecretStoreImpl } from '../../../src/main/storage/secret-store';
import { reviewPiSecretUpgrade } from '../../../src/main/storage/pi-upgrade-secret-execute';

const [root, sql, workerFile] = process.argv.slice(2);
if (!root || !sql || !workerFile) throw Error('synthetic arguments required');
const rel = relative(realpathSync(tmpdir()), realpathSync(root));
if (
  !rel ||
  rel.startsWith('..') ||
  isAbsolute(rel) ||
  lstatSync(root).isSymbolicLink() ||
  !basename(root).startsWith('urchin-upgrade-maintenance-') ||
  readdirSync(root).length
)
  throw Error('fresh isolated root required');
const roots = { userData: join(root, 'userData'), data: join(root, 'data') };
mkdirSync(join(roots.userData, 'pi'), { recursive: true });
mkdirSync(roots.data);
app.setName('UrchinOfflineMaintenanceFixture');
app.setPath('userData', roots.userData);
app.disableHardwareAcceleration();
async function run() {
  await app.whenReady();
  const crypto = new ElectronPiUpgradeCrypto();
  if (!(await crypto.isOsProtectionAvailable())) throw Error('windows-os-protection-unavailable');
  const factory = await loadPiUpgradeDatabaseFactory();
  const { default: Database } = await import('better-sqlite3');
  const main = new Database(join(roots.data, 'urchin.db'));
  const sourcePath = join(roots.userData, 'pi', 'ai.db');
  const source = new Database(sourcePath);
  try {
    main.exec(
      'CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)',
    );
    main
      .prepare('INSERT INTO settings VALUES (?,?,?)')
      .run('settings:ai.providerId', '"maintenance-fixture-provider"', 1);
    source.exec(readFileSync(sql!, 'utf8'));
    source.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL);INSERT INTO schema_migrations VALUES (1,1)',
    );
    source
      .prepare('INSERT INTO settings VALUES (?,?,?)')
      .run('settings:ai.model', '"maintenance-fixture-model"', 2);
    source
      .prepare('INSERT INTO settings VALUES (?,?,?)')
      .run(
        'provider_config:maintenance-fixture-provider',
        '{"baseUrl":"https://example.invalid/v1"}',
        3,
      );
  } finally {
    source.close();
    main.close();
  }
  const inspected = inspectPiUpgrade(roots, factory);
  if (!inspected.ok) throw Error('fixture-inspection-failed');
  const state = inspected.snapshots.piLegacy.state;
  if (state.state !== 'readable') throw Error('fixture-source-invalid');
  const base = {
    version: 1,
    verification: 'reviewed-export',
    reviewId: 'native-synthetic-maintenance',
    buildCommit: PI_HISTORY_PROOFS[1].commit,
    writer: 'pi-dialog',
    scopeDigest: upgradeScope(inspected.paths),
  };
  const mainProof = buildPiOwnershipEvidence(inspected, {
    ...base,
    location: 'main-settings',
    archiveDigest: inspected.mainFingerprint,
  });
  const dbProof = buildPiOwnershipEvidence(inspected, {
    ...base,
    location: 'pi-database-settings',
    archiveDigest: state.fingerprint,
  });
  if (!mainProof.ok || !dbProof.ok) throw Error('fixture-proof-failed');
  const oldSecrets = new SecretStoreImpl(join(roots.userData, 'pi'), crypto);
  await oldSecrets.set('settings/ai_apiKey', 'native-dpapi-synthetic-canary');
  const oldPath = join(roots.userData, 'pi', 'secrets', 'settings', 'ai_apiKey.enc');
  const original = readFileSync(oldPath);
  const attestation = {
    ...base,
    location: 'pi-secrets',
    archiveDigest: createHash('sha256').update(original).digest('hex'),
  };
  const secretReview = await reviewPiSecretUpgrade(roots, crypto, attestation);
  if (!secretReview.ok || secretReview.decision !== 're-encrypt')
    throw Error('fixture-secret-preflight-failed');
  const events: string[] = [];
  const result = await runPiOfflineMaintenance({
    workerFile: workerFile!,
    request: {
      action: 'execute',
      roots,
      ownershipEvidence: [...mainProof.evidence, ...dbProof.evidence],
    },
    credentials: { crypto, attestation, expectedReviewHash: secretReview.reviewHash },
    lifecycle: {
      pauseWrites: () => {
        events.push('paused');
        return Promise.resolve({
          finish: (outcome) => {
            events.push(outcome.status);
            return Promise.resolve();
          },
        });
      },
    },
  });
  if (result.status !== 'completed') throw Error(`maintenance-${result.code}`);
  const verified = inspectPiUpgrade(roots, factory);
  if (
    !verified.ok ||
    verified.snapshots.piTarget.legacyKeys.length ||
    JSON.stringify(verified.snapshots.piLegacy.state) !== JSON.stringify(state)
  )
    throw Error('fixture-data-verification-failed');
  if (
    (await oldSecrets.get('settings/pi_apiKey')) !== 'native-dpapi-synthetic-canary' ||
    !readFileSync(oldPath).equals(original) ||
    !existsSync(sourcePath)
  )
    throw Error('fixture-secret-verification-failed');
  if (events.join(',') !== 'paused,completed') throw Error('fixture-lifecycle-failed');
  console.log(
    JSON.stringify({
      status: 'completed',
      worker: true,
      osProtection: 'windows-dpapi',
      oldKeysRemoved: true,
      sourceRetained: true,
      credentialRoundtrip: true,
    }),
  );
}
void run()
  .then(() => app.exit(0))
  .catch(() => {
    console.error('isolated-maintenance-failed');
    app.exit(1);
  });
