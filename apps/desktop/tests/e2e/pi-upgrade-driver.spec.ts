/** 离线存储集成：Electron只作为Node运行，不启动浏览器/安装版或访问日常档案。 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPiUpgradeFixture } from '../helpers/pi-upgrade-fixture';
import { PI_HISTORY_PROOFS } from '../../src/main/storage/pi-upgrade-provenance';
import { electron } from './helpers/electron-test';
import { waitForShellReady } from './helpers/status-bar';

test('CUT-B Electron原生驱动包含WAL备份且重复执行无副作用', async () => {
  test.setTimeout(120_000);
  const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-upgrade-native-')));
  const crashRoot = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-upgrade-native-')));
  const generatedParent = join(appPath, 'tmp');
  mkdirSync(generatedParent, { recursive: true });
  const generated = realpathSync(mkdtempSync(join(generatedParent, 'cut-b-native-')));
  try {
    const entry = join(generated, 'smoke.mjs');
    await build({
      entryPoints: [join(appPath, 'tests/fixtures/pi-upgrade/native-driver-smoke.ts')],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2022',
      packages: 'external',
      logLevel: 'silent',
    });
    const executable = createRequire(import.meta.url)('electron') as string;
    const { stdout } = await promisify(execFile)(
      executable,
      [entry, root, join(appPath, 'tests/fixtures/pi-upgrade/legacy-pi-v1.sql')],
      {
        cwd: appPath,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          NODE_OPTIONS: '',
          PLAYWRIGHT: '1',
          URCHIN_TEST_USER_DATA: join(root, 'userData'),
          URCHIN_TEST_DATA_DIR: join(root, 'data'),
        },
        windowsHide: true,
        timeout: 30_000,
      },
    );
    expect(JSON.parse(stdout.trim())).toEqual({
      driver: 'better-sqlite3',
      status: 'completed',
      repeat: 'no-op',
      sourcePreserved: true,
      inPlace: 'completed',
      rollback: 'completed',
    });
    const sql = join(appPath, 'tests/fixtures/pi-upgrade/legacy-pi-v1.sql');
    const childOptions = {
      cwd: appPath,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '',
        PLAYWRIGHT: '1',
        URCHIN_TEST_USER_DATA: join(crashRoot, 'userData'),
        URCHIN_TEST_DATA_DIR: join(crashRoot, 'data'),
      },
      windowsHide: true,
      timeout: 30_000,
    };
    await expect(
      promisify(execFile)(executable, [entry, crashRoot, sql, 'crash-worker'], childOptions),
    ).rejects.toMatchObject({ code: 73 });
    const recovery = await promisify(execFile)(
      executable,
      [entry, crashRoot, sql, 'recover-worker'],
      childOptions,
    );
    expect(JSON.parse(recovery.stdout.trim())).toEqual({
      recovery: 'completed',
      lockArchived: true,
    });
  } finally {
    for (const [path, parent] of [
      [root, realpathSync(tmpdir())],
      [crashRoot, realpathSync(tmpdir())],
      [generated, realpathSync(generatedParent)],
    ] as const) {
      const rel = relative(parent, realpathSync(path));
      // 删除前验证绝对路径边界，拒绝空根或越界目录。
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

test('CUT-B 隔离维护贯通普通配置转换、SQLite worker与Windows DPAPI', async () => {
  test.skip(process.platform !== 'win32', '本维护加密适配器仅开放Windows DPAPI');
  test.setTimeout(120000);
  const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-upgrade-maintenance-')));
  const generatedParent = join(appPath, 'tmp');
  mkdirSync(generatedParent, { recursive: true });
  const generated = realpathSync(mkdtempSync(join(generatedParent, 'cut-b-maintenance-')));
  try {
    const main = join(generated, 'main.cjs');
    const worker = join(generated, 'worker.cjs');
    for (const [entry, outfile] of [
      [join(appPath, 'tests/fixtures/pi-upgrade/maintenance-smoke.ts'), main],
      [join(appPath, 'src/main/storage/pi-upgrade-worker.ts'), worker],
    ])
      await build({
        entryPoints: [entry!],
        outfile: outfile!,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'es2022',
        packages: 'external',
        logLevel: 'silent',
      });
    const executable = createRequire(import.meta.url)('electron') as string;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_OPTIONS: '',
      PLAYWRIGHT: '1',
      URCHIN_TEST_USER_DATA: join(root, 'userData'),
      URCHIN_TEST_DATA_DIR: join(root, 'data'),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await promisify(execFile)(
      executable,
      [
        main,
        root,
        join(appPath, 'tests/fixtures/pi-upgrade/legacy-pi-v1.sql'),
        process.env.URCHIN_TEST_PI_UPGRADE_WORKER ?? worker,
      ],
      { cwd: appPath, env, windowsHide: true, timeout: 60000 },
    );
    expect(JSON.parse(result.stdout.trim())).toEqual({
      status: 'completed',
      worker: true,
      osProtection: 'windows-dpapi',
      oldKeysRemoved: true,
      sourceRetained: true,
      credentialRoundtrip: true,
    });
  } finally {
    for (const [path, parent] of [
      [root, realpathSync(tmpdir())],
      [generated, realpathSync(generatedParent)],
    ]) {
      const rel = relative(parent!, realpathSync(path!));
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      rmSync(path!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

test('CUT-B/C 显式复核升级并启用后，实际浏览器只写Pi新库且保留旧库', async () => {
  test.setTimeout(120000);
  const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const sample = createPiUpgradeFixture('legacy-only');
  sample.legacy
    .prepare('INSERT INTO settings VALUES (?,?,?)')
    .run('settings:ai.baseUrl', '"https://example.invalid/v1"', 2);
  sample.close();
  const roots = { userData: join(sample.root, 'userData'), data: join(sample.root, 'data') };
  writeFileSync(join(roots.userData, 'data-location.json'), JSON.stringify({ path: roots.data }));
  const executable = createRequire(import.meta.url)('electron') as string;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PLAYWRIGHT: '1',
    NODE_OPTIONS: '',
    URCHIN_TEST_USER_DATA: roots.userData,
    URCHIN_TEST_DATA_DIR: roots.data,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const command = async (mode: string, reviewHash?: string) => {
    const args = [
      '.',
      `--pi-maintenance=${mode}`,
      ...(reviewHash ? [`--pi-maintenance-review=${reviewHash}`] : []),
    ];
    let stdout: string;
    try {
      stdout = (
        await promisify(execFile)(executable, args, {
          cwd: appPath,
          env,
          windowsHide: true,
          timeout: 30000,
        })
      ).stdout;
    } catch (error) {
      stdout = (error as { stdout?: string }).stdout ?? '';
    }
    const line = stdout
      .split(/\r?\n/)
      .find((text) => text.startsWith('URCHIN_PI_MAINTENANCE_RESULT '));
    if (!line) throw Error('maintenance command returned no structured result');
    return JSON.parse(line.slice('URCHIN_PI_MAINTENANCE_RESULT '.length)) as {
      status: string;
      code: string;
      reviewHash?: string;
      inventory?: { scopeDigest: string; mainFingerprint: string; databases: { piLegacy: string } };
    };
  };
  try {
    const inventory = await command('inventory');
    expect(inventory.status).toBe('reviewed');
    if (!inventory.inventory) throw Error('inventory missing');
    expect(existsSync(sample.targetPath)).toBe(false);
    const base = {
      version: 1,
      verification: 'reviewed-export',
      reviewId: 'synthetic-cli-origin',
      buildCommit: PI_HISTORY_PROOFS[1].commit,
      writer: 'pi-dialog',
      scopeDigest: inventory.inventory.scopeDigest,
    };
    const stateDir = join(roots.userData, 'pi', '.cut01');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'reviewed-input.json'),
      JSON.stringify({
        version: 1,
        attestations: [
          {
            ...base,
            location: 'main-settings',
            archiveDigest: inventory.inventory.mainFingerprint,
          },
          {
            ...base,
            location: 'pi-database-settings',
            archiveDigest: inventory.inventory.databases.piLegacy,
          },
        ],
        secretAttestation: null,
      }),
    );
    const reviewed = await command('review');
    expect(reviewed.code).toBe('maintenance-ready');
    expect(reviewed.reviewHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await command('apply', '0'.repeat(64))).code).toBe('maintenance-review-changed');
    expect(existsSync(sample.targetPath)).toBe(false);
    expect((await command('apply', reviewed.reviewHash)).status).toBe('completed');
    expect(existsSync(join(stateDir, 'activation.json'))).toBe(true);
    const launchEnv = Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    const app = await electron.launch({
      cwd: appPath,
      args: ['.'],
      env: launchEnv,
      timeout: 30000,
    });
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      await waitForShellReady(page);
      await page.evaluate(async () => {
        const api = (
          window as unknown as {
            urchin: { invoke: (channel: string, payload: unknown) => Promise<unknown> };
          }
        ).urchin;
        await api.invoke('settings.set', { key: 'pi.model', value: 'post-upgrade-model' });
      });
    } finally {
      await app.close();
    }
    const { DatabaseSync } = createRequire(import.meta.url)(
      'node:sqlite',
    ) as typeof import('node:sqlite');
    const target = new DatabaseSync(sample.targetPath, { readOnly: true });
    const source = new DatabaseSync(sample.legacyPath, { readOnly: true });
    try {
      expect(
        target.prepare('SELECT value FROM settings WHERE key=?').get('settings:pi.model'),
      ).toEqual({ value: '"post-upgrade-model"' });
      expect(
        target.prepare('SELECT value FROM settings WHERE key=?').get('settings:ai.baseUrl'),
      ).toBeUndefined();
      expect(
        source.prepare('SELECT value FROM settings WHERE key=?').get('settings:pi.model'),
      ).toEqual({ value: '"fixture-existing-model"' });
      expect(
        source.prepare('SELECT value FROM settings WHERE key=?').get('settings:ai.baseUrl'),
      ).toEqual({ value: '"https://example.invalid/v1"' });
    } finally {
      target.close();
      source.close();
    }
  } finally {
    sample.cleanup();
  }
});
