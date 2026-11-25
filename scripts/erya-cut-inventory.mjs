/** CUT-01 静态证据快照；不判定业务可达性，不扫描用户档案或供应商源码。 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.argv[2];
if (!output) throw new Error('Usage: node scripts/erya-cut-inventory.mjs <output.json>');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const paths = [
  ...new Set(
    git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
      .split('\0')
      .filter((path) => path && existsSync(resolve(root, path))),
  ),
].sort();
const rules = [
  ['dot-protocol', /\bai\.[A-Za-z][\w.]*/g],
  ['colon-vendor-protocol', /\bai:(?:[A-Za-z][\w-]*|\*)/g],
  ['host-api', /\b(?:AiApi|host\.ai|createHostFromUrchin)\b/g],
  ['storage', /\b(?:aiStore|MIGRATIONS_AI|ai\.db|settings\/ai_[\w]+|this\.ai)\b/g],
  ['removed-module', /(?:@urchin\/ai-extension|summary-agent|ai-extension)/g],
];
const findings = [];
let scannedFiles = 0;
for (const path of paths) {
  if (!/^(apps|packages|scripts|docs)\//.test(path)) continue;
  if (/^docs\/erya\(二丫\)\//.test(path) || path === 'scripts/erya-cut-inventory.mjs') continue;
  if (!/\.(?:ts|tsx|js|mjs|cjs|json|md|yml|yaml)$/.test(path)) continue;
  scannedFiles++;
  const area = path.startsWith('docs/')
    ? 'documentation'
    : /(?:\/tests\/|\.test\.|\.spec\.)/.test(path)
      ? 'test'
      : 'source-or-config';
  readFileSync(resolve(root, path), 'utf8')
    .split(/\r?\n/)
    .forEach((line, index) => {
      for (const [kind, pattern] of rules) {
        pattern.lastIndex = 0;
        const symbols = [...new Set([...line.matchAll(pattern)].map((m) => m[0]))];
        if (symbols.length) findings.push({ path, line: index + 1, area, kind, symbols });
      }
    });
}
const schema = readFileSync(
  resolve(root, 'packages/ipc-contract/src/schemas/ipc-schema.ts'),
  'utf8',
);
const start = schema.indexOf('export const ipcSchema');
if (start < 0) throw new Error('ipcSchema declaration not found');
const rpcBlock = schema.slice(start, schema.indexOf('} as const;', start));
const spreads = [...rpcBlock.matchAll(/^  \.\.\.(\w+)/gm)].map((m) => m[1]);
if (spreads.some((name) => name !== 'calendarChannels'))
  throw new Error('Unrecognized IPC spread; update extraction before using the delta');
const calendar = readFileSync(
  resolve(root, 'packages/ipc-contract/src/schemas/calendar.ts'),
  'utf8',
);
const calendarStart = calendar.indexOf('export const calendarChannels');
if (calendarStart < 0) throw new Error('calendarChannels declaration not found');
const blocks = [
  rpcBlock,
  ...(spreads.includes('calendarChannels')
    ? [calendar.slice(calendarStart, calendar.indexOf('} as const;', calendarStart))]
    : []),
];
const currentRpc = [
  ...new Set(blocks.flatMap((block) => [...block.matchAll(/^  '([^']+)'\s*:/gm)].map((m) => m[1]))),
].sort();
const design = readFileSync(resolve(root, 'docs/erya(二丫)/13-二丫全能力接入设计.md'), 'utf8');
const baselineRpc = [
  ...new Set([...design.matchAll(/^\| N-[^|]+\|\s*`([^`]+)`/gm)].map((m) => m[1])),
].sort();
if (!currentRpc.length || !baselineRpc.length) throw new Error('RPC extraction returned empty');
const result = {
  schemaVersion: 1,
  baselineCommit: git('rev-parse', 'HEAD'),
  sourceState: 'working-tree',
  scope:
    'Git tracked apps/packages/scripts/docs text; excludes erya design folder, scanner itself, vendor, generated and user data',
  limitations: [
    'Lexical matches include comments and unrelated domain names; each needs semantic review',
    'Dynamic concatenation and reachability require manual review',
    'RPC delta does not enumerate parameter branches or prove UI coverage',
  ],
  scannedFiles,
  findingCount: findings.length,
  findings,
  rpcDelta: {
    currentCount: currentRpc.length,
    documentedCount: baselineRpc.length,
    added: currentRpc.filter((c) => !baselineRpc.includes(c)),
    removed: baselineRpc.filter((c) => !currentRpc.includes(c)),
  },
};
writeFileSync(resolve(root, output), JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(
  JSON.stringify(
    { scannedFiles, findingCount: findings.length, rpcDelta: result.rpcDelta },
    null,
    2,
  ),
);
