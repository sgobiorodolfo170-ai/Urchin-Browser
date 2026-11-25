/** CUT-01定向反查；不是动作manifest或动态可达性证明，不额外增加verify硬门禁。 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const retired = [
  'ai.agent.start',
  'ai.agent.abort',
  'ai.chat.start',
  'ai.chat.abort',
  'ai.screenshot',
  'ai.uploadFile',
  'ai.setWorkdir',
  'pi.providers',
  'provider.list',
  'provider.rescan',
  'provider.config.get',
  'provider.config.set',
  'ai.chat.port',
];
const failures = [];
function files(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(path, entry.name))
      : /\.(ts|tsx)$/.test(entry.name)
        ? [join(path, entry.name)]
        : [],
  );
}
for (const path of files(join(root, 'apps/desktop/src'))) {
  const text = readFileSync(path, 'utf8');
  for (const channel of retired)
    if (text.includes(`'${channel}'`) || text.includes(`"${channel}"`))
      failures.push(`${relative(root, path)}: ${channel}`);
  if (
    /\b(?:aiStore|MIGRATIONS_AI|registerAiHandlers|legacyPiKeysScan|migrateLegacyPiData|createHostFromUrchin)\b/.test(
      text,
    )
  )
    failures.push(`${relative(root, path)}: retired symbol`);
}
const schema = readFileSync(join(root, 'packages/ipc-contract/src/schemas/ipc-schema.ts'), 'utf8');
for (const channel of retired)
  if (schema.includes(`'${channel}':`)) failures.push(`IPC contract: ${channel}`);
for (const path of [
  'apps/desktop/src/main/ai',
  'apps/desktop/src/renderer/host-impl.ts',
  'packages/browser-host/package.json',
]) {
  // 空目录可能仍在本地，目录无源码即可；契约/适配文件必须不存在。
  const absolute = join(root, path);
  if (existsSync(absolute) && (path.endsWith('/ai') ? files(absolute).length > 0 : true))
    failures.push(`retired surface: ${path}`);
}
if (readFileSync(join(root, 'apps/desktop/src/preload/index.ts'), 'utf8').includes('onMessagePort'))
  failures.push('preload legacy MessagePort surface');
if (readFileSync(join(root, 'apps/desktop/package.json'), 'utf8').includes('@urchin/browser-host'))
  failures.push('retired host dependency');
if (failures.length) {
  console.error('[check:erya-cut] failed\n' + failures.join('\n'));
  process.exitCode = 1;
} else
  console.log(
    '[check:erya-cut] ok: 12 retired RPCs, legacy port/host and wildcard migrations absent; GenOffice colon protocols excluded',
  );
