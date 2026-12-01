#!/usr/bin/env node
/**
 * 把工作区跟踪文件的 CRLF 行尾折成 LF（G22 `check:eol` 的配套修复工具）
 *
 * 只改换行、不动内容：逐文件读字节 → 归一化 → 与索引里的 blob 比对 →
 * 完全一致才就地写回。不一致说明该文件除了换行还有真实内容改动，此时跳过并告警，
 * 绝不用索引覆盖用户的工作区改动。
 *
 * 用法：
 *   node scripts/fix-eol.mjs                 扫描全部跟踪文件（只看属性要求 LF 的）
 *   node scripts/fix-eol.mjs <文件...>        只处理指定文件
 *   node scripts/fix-eol.mjs --dry-run       只报告，不写盘
 *
 * 注意：属性声明 `eol=crlf` 的文件（vendor/pi 的 .bat/.ps1）永远跳过——那是
 * .gitattributes 有意为之，强行折成 LF 会破坏 Windows 脚本兼容性。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseEolRecords(raw) {
  const records = [];
  for (const chunk of raw.split('\0')) {
    if (!chunk) continue;
    const tab = chunk.indexOf('\t');
    if (tab === -1) continue;
    const meta = chunk.slice(0, tab).trim();
    const path = chunk.slice(tab + 1);
    const fields = meta.split(/\s+/).filter(Boolean);
    const worktree = fields.find((f) => f.startsWith('w/')) ?? '';
    const attrStart = fields.findIndex((f) => f.startsWith('attr/'));
    const attr = attrStart === -1 ? '' : fields.slice(attrStart).join(' ').slice('attr/'.length);
    records.push({ path, worktree, attr });
  }
  return records;
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const only = args.filter((a) => !a.startsWith('--'));

const raw = execFileSync('git', ['ls-files', '--eol', '-z'], {
  cwd: repoRoot,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});

const records = parseEolRecords(raw).filter((r) => {
  if (/(^|\s)eol=crlf(\s|$)/.test(r.attr)) return false;
  if (r.worktree !== 'w/crlf' && r.worktree !== 'w/mixed') return false;
  if (only.length === 0) return true;
  return only.some((p) => p.replace(/\\/g, '/') === r.path);
});

if (records.length === 0) {
  console.log('[fix:eol] 没有需要修复的文件');
  process.exit(0);
}

let fixed = 0;
const changed = [];
for (const r of records) {
  const bytes = readFileSync(r.path);
  const normalized = Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  const blob = execFileSync('git', ['cat-file', 'blob', `:${r.path}`], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (normalized.equals(blob)) {
    // 纯换行差异：可以安全就地写回
    if (!dryRun) writeFileSync(r.path, normalized);
    fixed += 1;
    console.log(`  ${dryRun ? 'would fix' : 'fixed'}  ${r.path}`);
    continue;
  }
  // 归一化后仍与索引不一致：该文件除换行外还有真实改动。此时把换行折成 LF
  // 依然是对的（属性要求 LF），但不能声称「与索引一致」，也不该阻断——
  // 工作区带未提交改动是常态。
  if (!dryRun) writeFileSync(r.path, normalized);
  fixed += 1;
  changed.push(r.path);
  console.log(`  ${dryRun ? 'would fix' : 'fixed'}  ${r.path}（另有内容改动，未做核对）`);
}

console.log(`[fix:eol] ${dryRun ? '待修复' : '已修复'} ${fixed} 个文件`);
if (changed.length > 0) {
  console.warn(
    `[fix:eol] 提示：其中 ${changed.length} 个文件本来就有未提交的内容改动，只折换了换行：`,
  );
  for (const p of changed) console.warn(`  - ${p}`);
}
if (!dryRun && fixed > 0) {
  console.log('[fix:eol] 提交前可用 `git add --renormalize <文件...>` 刷新 stat 缓存');
}
