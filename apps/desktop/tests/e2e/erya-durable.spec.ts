/** 真实Electron ABI + 生产worker构建产物；仅操作独立临时档案。 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
for (const mode of ['prepare-crash', 'commit-crash', 'session-crash'] as const) {
  test(`二丫真实SQL与worker ${mode}后只对账不重放`, async () => {
    const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'urchin-erya-native-')));
    const generatedParent = join(appPath, 'tmp');
    mkdirSync(generatedParent, { recursive: true });
    const generated = realpathSync(mkdtempSync(join(generatedParent, 'erya-native-')));
    try {
      const entry = join(generated, 'smoke.mjs');
      await build({
        entryPoints: [join(appPath, 'tests/fixtures/erya/native-smoke.ts')],
        outfile: entry,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'es2022',
        packages: 'external',
        logLevel: 'silent',
      });
      const executable = createRequire(import.meta.url)('electron') as string;
      const run = async (action: string) => {
        const { stdout } = await promisify(execFile)(
          executable,
          [entry, root, join(appPath, 'dist/main/erya-journal-worker.js'), action],
          {
            cwd: appPath,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', PLAYWRIGHT: '1' },
            windowsHide: true,
            timeout: 20000,
          },
        );
        return JSON.parse(stdout.trim()) as unknown;
      };
      if (mode === 'session-crash') {
        expect(await run(mode)).toEqual({ phase: 'running', bookmarks: 1 });
        expect(await run('session-recover')).toEqual({
          phase: 'completed',
          bookmarks: 1,
          grantsRevoked: true,
        });
      } else {
        expect(await run(mode)).toEqual({
          phase: 'prepared',
          bookmarks: mode === 'commit-crash' ? 1 : 0,
        });
        expect(await run('recover')).toEqual({
          phase: mode === 'commit-crash' ? 'committed' : 'prepared',
          bookmarks: mode === 'commit-crash' ? 1 : 0,
          verified: mode === 'commit-crash',
        });
      }
    } finally {
      rmSync(generated, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
}
