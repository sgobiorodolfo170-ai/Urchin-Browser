import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const registryPath = join(repoRoot, 'apps/desktop/src/shared/shortcut-help.json');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));

const violations = [];
const ids = new Set();
for (const item of registry) {
  if (!item.id || !item.scope || !item.keys || !item.desc) {
    violations.push(`${item.id || '(unknown)'}: id/scope/keys/desc 不能为空`);
  }
  if (ids.has(item.id)) violations.push(`${item.id}: id 重复`);
  ids.add(item.id);
  if (!Array.isArray(item.sources) || item.sources.length === 0) {
    violations.push(`${item.id}: 至少需要一个源码锚点`);
    continue;
  }
  for (const source of item.sources) {
    const path = join(repoRoot, source.file);
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      violations.push(`${item.id}: 源码文件不存在 ${source.file}`);
      continue;
    }
    if (!text.includes(source.anchor)) {
      violations.push(`${item.id}: 源码锚点已漂移 ${source.file} → ${source.anchor}`);
    }
  }
}

const classifier = readFileSync(
  join(repoRoot, 'apps/desktop/src/shared/browser-shortcuts.ts'),
  'utf8',
);
const actions = new Set([...classifier.matchAll(/type:\s*'([^']+)'/g)].map((match) => match[1]));
actions.add('find');
for (const action of actions) {
  if (!registry.some((item) => item.browserAction === action)) {
    violations.push(`browser-shortcuts: 动作 ${action} 未登记到帮助清单`);
  }
}
for (const item of registry) {
  if (item.browserAction && !actions.has(item.browserAction)) {
    violations.push(`${item.id}: browserAction ${item.browserAction} 已不存在`);
  }
  if (item.browserAction && (!item.input || item.expected === undefined)) {
    violations.push(`${item.id}: 浏览器动作缺少 input/expected 回归样本`);
  }
}

if (violations.length > 0) {
  console.error(`[shortcut-help] ❌ ${violations.length} 项问题：`);
  for (const violation of violations) console.error(`  - ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`[shortcut-help] ✅ ${registry.length} 项快捷键与源码锚点一致`);
}
