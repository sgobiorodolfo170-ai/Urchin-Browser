#!/usr/bin/env node
/**
 * G22 硬门禁：跟踪文件的工作区换行符必须与 .gitattributes 的声明一致
 *
 * 起因（2026-12-02 实测）：本仓库 .gitattributes 声明 `* text=auto eol=lf`，
 * 但托管运行时 PortableGit 的系统级 `etc/gitconfig` 写死了 `core.autocrlf=true`
 * （用户级 ~/.gitconfig 未覆盖它，且该系统级文件随运行时下发，改不动）。
 * 后果不是「仓库内容错」——索引（i/）始终是 LF；错的是**工作区副本**：
 * 实测 10071 个跟踪文件里有 19 个 w/crlf、4 个 w/mixed，全部是历史工具写盘残留。
 *
 * 危害的两面：
 *   1. `prettier --check` 对命中的文件报格式错，看着像「刚写的内容格式错了」，
 *      实际只是换行残留——真正的代码问题被这层噪声掩盖；
 *   2. 更隐蔽的是写盘：用 edit_file / 脚本重写文件时会把原本 LF 的文件写成 CRLF，
 *      一次「只改三行」的编辑变成整文件 diff。
 *
 * 判定：`git ls-files --eol` 中，属性声明为 `eol=lf` 的文件工作区必须是 `w/lf`；
 * `w/crlf` 与 `w/mixed` 一律拦下。属性声明为 `eol=crlf` 的文件
 * （现为 vendor/pi 的 .bat/.ps1）**豁免**——那是 .gitattributes 有意为之，
 * 强行归一化会破坏 Windows 脚本的兼容性。
 *
 * 注意：本门禁只看工作区（w/），不看索引（i/）。索引侧由 git 的 clean 过滤器
 * 保证，真正会被工具写歪的只有工作区副本。
 *
 * 退出码：0 = 通过；1 = 存在与属性不符的工作区换行。
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 解析 `git ls-files --eol -z` 的输出。
 * 单条记录形如：`i/lf    w/crlf  attr/text=auto eol=lf \tpath`
 * 字段间是空格、路径前是 TAB、记录间是 NUL——所以按 NUL 切再按首个 TAB 切，
 * 不能按空白切（否则含空格的文件名会被劈成两半）。
 */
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
    // attr 段本身可能含空格（如 `attr/text eol=crlf`），所以取 attr/ 起的全部字段再拼接
    const attrStart = fields.findIndex((f) => f.startsWith('attr/'));
    const attr = attrStart === -1 ? '' : fields.slice(attrStart).join(' ').slice('attr/'.length);
    records.push({ path, worktree, attr });
  }
  return records;
}

/** 该文件在 .gitattributes 中是否被显式声明为 CRLF（属有意保留，不参与本门禁） */
function declaredCrlf(attr) {
  return /(^|\s)eol=crlf(\s|$)/.test(attr);
}

let raw;
try {
  raw = execFileSync('git', ['ls-files', '--eol', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (error) {
  console.error('[check:eol] 无法执行 `git ls-files --eol`（需要 git 在 PATH 中）：');
  console.error(`  ${error.message}`);
  process.exit(1);
}

const records = parseEolRecords(raw);
const offenders = records.filter(
  (r) => !declaredCrlf(r.attr) && (r.worktree === 'w/crlf' || r.worktree === 'w/mixed'),
);

if (offenders.length > 0) {
  console.error(
    `[check:eol] ${offenders.length} 个跟踪文件的工作区换行符与 .gitattributes 不符（要求 LF）：`,
  );
  for (const r of offenders.slice(0, 50)) {
    console.error(`  - ${r.worktree.padEnd(8)} ${r.path}`);
  }
  if (offenders.length > 50) console.error(`  ... 其余 ${offenders.length - 50} 个略`);
  console.error(
    [
      '',
      '[check:eol] 修法（只改换行，不动内容）：见 docs/开发避坑清单.md §一 第 1 条，',
      '  核心是把 CRLF 折成 LF 后就地写回，不要用 prettier --write 整文件重排。',
      '[check:eol] 若某类文件确实需要 CRLF，请在 .gitattributes 显式声明 `eol=crlf`，本门禁会自动豁免。',
    ].join('\n'),
  );
  process.exit(1);
}

const crlfKept = records.filter((r) => declaredCrlf(r.attr)).length;
console.log(
  `[check:eol] ok（${records.length} 个跟踪文件，无 CRLF/mixed 残留；${crlfKept} 个 eol=crlf 声明豁免）`,
);
