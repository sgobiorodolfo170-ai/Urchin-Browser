/**
 * 文档漂移检查（docs/事实登记表.md 的执行器）
 *
 * 背景：同一个规范事实在仓库里存在多个副本（覆盖率阶梯 7 处、卡点描述 3 处…），
 * 任何一次修改都会留下未同步的副本。本脚本把这些「不许漂移」的事实变成可执行检查，
 * 接入 CI 后，漂移会在 PR 阶段被拦下，而不是等到某天有人照着过期文档操作。
 *
 * 检查项（对应事实登记表 F1/F2/F3/F6 与文档分类口径）：
 *   R1 禁止出现错误命令 `pnpm test --coverage`（正确写法是 test:coverage）
 *   R2 禁止把 pre-commit 描述成含 `tsc --noEmit`（实际钩子只有 lint-staged）
 *   R3 覆盖率阶梯数值序列必须与唯一真源 docs/03-技术栈 §4.1 一致
 *   R4 CHANGELOG 版本行格式（build-version.mjs 靠表尾解析盖章版本）
 *   R7 文档索引完整性：docs/ 下每个 md 都被索引链接（零孤儿），索引每个相对链接目标存在（零死链）
 *   R5 禁止复述 verify 组成（真源 package.json scripts.verify，只查「verify + 链内 script 名并列」模式）
 *   R6 禁止复述决策计数（真源 decisions/决策索引.md 头部口径行，「核心决策 N 项 / 全项目 N 项」）
 *
 * 设计原则：
 * - 真源从 docs/03 §4.1 现场解析，不在本脚本里再抄一份数字（否则脚本自己就是第 8 个副本）
 * - 允许单点引用某个门槛值（如「v0.1 ≥60%」），只校验「成串出现」的阶梯序列
 * - 历史文档（CHANGELOG / ADR-008）豁免：它们记录的是当时的事实，不应回改
 *
 * 用法：node scripts/check-doc-drift.mjs [--json]
 * 退出码：0 通过；1 发现漂移
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 历史文档：记录当时的事实，允许与当前规范不同 */
const HISTORY_EXEMPT = new Set(['CHANGELOG.md', 'docs/decisions/ADR-008-v0.1范围与工期.md']);

/**
 * 规则手册：本表与脚本自身的文档必须能「引用」错误示例（否则无法说明规则是什么），
 * 因此豁免 R1-R3，但仍接受 R4（CHANGELOG 格式）检查。
 */
const RULEBOOK_EXEMPT = new Set(['docs/事实登记表.md']);

/**
 * 已知的历史版本号重复：v0.1.0-dev.65 有两个迭代条目（窗口尺寸记忆 / pi 左区重构）。
 * 修正需把其后约 57 行全部重编号，代价远大于收益，故登记豁免；
 * 新增重复一律视为错误（防止以后再出现「两个迭代共用一个版本号」）。
 */
const KNOWN_DUPLICATE_VERSIONS = new Set(['v0.1.0-dev.65']);

const TRUTH_SOURCE = 'docs/03-技术栈.md';
const INDEX_FILE = 'docs/文档索引.md';

/**
 * R7 豁免：
 * - 索引自身是「链接 collectors」，不需要链接自己
 * - SOP.md 被 .git/info/exclude 本地排除（不在版本控制、干净 clone 不可见），
 *   既不能进索引（否则 CI 死链），也不该被判孤儿；待用户决定入库或删除后再移除本豁免
 */
const R7_EXEMPT = new Set([INDEX_FILE, 'docs/SOP.md']);

const DECISION_INDEX = 'docs/decisions/决策索引.md';

/**
 * R5/R6 豁免（与 HISTORY_EXEMPT 同理：这些文件允许引用失真原文或记录历史口径）：
 * - AGENTS.md 工作流 #1 是 verify 组成的授权复述位（治理报告 P1-1 白名单），但 R6 仍检查它
 * - 事实登记表（规则手册自身）、治理报告（审计取证）、文档索引（版本史含 72→81 这类过渡）
 * - CHANGELOG 由 HISTORY_EXEMPT 覆盖
 */
const R5_EXEMPT = new Set([
  'AGENTS.md',
  'docs/事实登记表.md',
  'docs/文档治理报告-2026-11-11.md',
  INDEX_FILE,
]);
const R6_EXEMPT = new Set([
  DECISION_INDEX, // 真源自身（头部口径行含逐步累加的历史值）
  'docs/事实登记表.md',
  'docs/文档治理报告-2026-11-11.md',
  INDEX_FILE,
]);

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 收集待检文件：docs/**\/*.md + 根目录 md + CI 工作流（yml 里也会复述命令） */
function collectFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.md')) out.push(p);
    }
  };
  walk(join(repoRoot, 'docs'));
  for (const name of ['AGENTS.md', 'README.md', 'RELEASE_NOTES.md', 'CHANGELOG.md']) {
    try {
      statSync(join(repoRoot, name));
      out.push(join(repoRoot, name));
    } catch {
      /* 文件不存在则跳过 */
    }
  }
  // CI 工作流：注释里同样会复述卡点命令，属同源漂移面
  try {
    const wf = join(repoRoot, '.github/workflows');
    for (const name of readdirSync(wf)) {
      if (name.endsWith('.yml') || name.endsWith('.yaml')) out.push(join(wf, name));
    }
  } catch {
    /* 无 workflows 目录则跳过 */
  }
  return out.map((p) => relative(repoRoot, p).replace(/\\/g, '/'));
}

/**
 * 从唯一真源解析覆盖率阶梯（§4.1 表格里「整体单元覆盖率」那一行的 ≥NN% 序列）。
 * 只取该行，避免把同节下方的「实测记录」表格混进来。
 * 解析失败直接抛错——真源都读不出来时，宁可不检查也不能误判通过。
 */
function readCanonicalLadder() {
  const text = readFileSync(join(repoRoot, TRUTH_SOURCE), 'utf8');
  const row = text.match(/^\|\s*整体单元覆盖率\s*\|.*$/m);
  if (!row) throw new Error(`无法在 ${TRUTH_SOURCE} 定位 §4.1「整体单元覆盖率」行`);
  const nums = [...row[0].matchAll(/≥(\d+)%/g)].map((m) => Number(m[1]));
  if (nums.length < 3) throw new Error(`§4.1 阶梯解析结果异常：${nums.join(',')}`);
  return nums;
}

const violations = [];
const push = (rule, file, line, detail) => violations.push({ rule, file, line, detail });

function checkFile(file, canonical) {
  if (HISTORY_EXEMPT.has(file)) return;
  if (RULEBOOK_EXEMPT.has(file)) return;
  const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
  /** 当前是否处在「表头含 3 个以上版本标签」的表格里——阶梯通常写成表格，
   *  版本标签在表头行、数值在数据行，必须跨行记住上下文 */
  let inVersionTable = false;

  lines.forEach((text, i) => {
    const lineNo = i + 1;
    const isTableRow = text.trimStart().startsWith('|');
    const labels = (text.match(/v0\.[1-5]|v1\.0/g) || []).length;

    if (!isTableRow) inVersionTable = false;
    if (isTableRow && labels >= 3) inVersionTable = true;

    // R1：错误命令（test --coverage 不是仓库里存在的 script）
    if (/pnpm\s+test\s+--coverage/.test(text)) {
      push('R1', file, lineNo, '命令不存在，应写作 `pnpm test:coverage`');
    }

    // R2：pre-commit 描述与实际钩子不符
    const mentionsHook = /pre-commit|precommit|提交时/i.test(text);
    if (mentionsHook && /tsc\s+--noEmit/.test(text)) {
      push('R2', file, lineNo, 'pre-commit 实际只跑 lint-staged（ESLint+Prettier），不含 tsc');
    }

    // R3：成串出现的覆盖率阶梯必须与真源一致
    // 触发条件：本行自带 3 个以上版本标签，或本行属于「版本表头」所在的表格
    // —— 这样只校验阶梯陈述，不会误判分层目标表（如「工具类 ≥95% / v0.1 ≥90%」）
    const seq = [...text.matchAll(/≥(\d+)%/g)].map((m) => Number(m[1]));
    const ladderContext = labels >= 3 || (isTableRow && inVersionTable);
    if (ladderContext && seq.length >= 3) {
      const startsRight = seq[0] === canonical[0];
      const endsRight = seq.at(-1) === canonical.at(-1);
      const monotonic = seq.every((v, idx) => idx === 0 || v >= seq[idx - 1]);
      const allKnown = seq.every((v) => canonical.includes(v));
      if (!startsRight || !endsRight || !monotonic || !allKnown) {
        push(
          'R3',
          file,
          lineNo,
          `阶梯序列 [${seq.join(',')}] 与真源 [${canonical.join(',')}] 不一致`,
        );
      }
    }
  });
}

/**
 * R4：CHANGELOG 版本行格式（AGENTS.md §四：版本号 + 日期 + 摘要）
 *
 * CHANGELOG 在 R1-R3 里是豁免的（历史记录不该回改），但它的**格式**必须始终可解析——
 * 因为 `scripts/build-version.mjs` 靠解析表尾最后一行来盖章版本号，格式一乱打包就失败。
 */
function checkChangelog() {
  const file = 'CHANGELOG.md';
  let lines;
  try {
    lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
  } catch {
    return; // 没有 CHANGELOG 时不检查
  }
  const seen = new Map();
  lines.forEach((text, i) => {
    if (!/^\|\s*v\d/.test(text)) return;
    const m = text.match(/^\|\s*(v\d+\.\d+\.\d+(?:-dev\.\d+)?)\s*\|\s*(\d{4}-\d{2}-\d{2})\s*\|/);
    if (!m) {
      push('R4', file, i + 1, '版本行格式应为 `| vX.Y.Z[-dev.NNN] | YYYY-MM-DD | 摘要 |`');
      return;
    }
    const [, version, date] = m;
    if (seen.has(version)) {
      if (!KNOWN_DUPLICATE_VERSIONS.has(version)) {
        push('R4', file, i + 1, `版本号重复：${version}（首次出现在第 ${seen.get(version)} 行）`);
      }
    } else {
      seen.set(version, i + 1);
    }
    if (Number.isNaN(Date.parse(date))) push('R4', file, i + 1, `日期非法：${date}`);
  });
}

/**
 * R7：索引完整性（治理规范 §7「文档索引是一切集合/结构变更的唯一真源」的机器判定出口）
 *
 * - 零死链：索引里每个相对链接解析后必须存在（目录链接也允许，如 `./contracts/`）
 * - 零孤儿：docs/ 下每个 md 必须被索引至少链接一次（索引自身与本地排除文件豁免）
 * 不解析站外链接 / mailto / 纯锚点；`[text](<path with spaces>)` 尖括号形式一并支持。
 */
function checkIndexCompleteness() {
  let indexText;
  try {
    indexText = readFileSync(join(repoRoot, INDEX_FILE), 'utf8');
  } catch {
    push('R7', INDEX_FILE, 0, '索引文件不存在，无法校验完整性');
    return;
  }

  const linked = new Set();
  indexText.split('\n').forEach((text, i) => {
    const lineNo = i + 1;
    for (const m of text.matchAll(/\]\((?:<([^>]+)>|([^)]+))\)/g)) {
      const raw = m[1] ?? m[2];
      if (!raw) continue;
      const target = raw.split('#')[0];
      if (!target || /^(?:https?:|mailto:)/i.test(target)) continue;
      if (!target.startsWith('./') && !target.startsWith('../')) continue;
      const absolute = resolve(repoRoot, 'docs', target);
      linked.add(absolute);
      if (!existsSync(absolute)) {
        push('R7', INDEX_FILE, lineNo, `死链：${target}`);
      }
    }
  });

  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.md')) {
        const rel = relative(repoRoot, p).replace(/\\/g, '/');
        if (R7_EXEMPT.has(rel)) continue;
        if (!linked.has(p)) push('R7', INDEX_FILE, 0, `孤儿文档：${rel}（未被索引链接）`);
      }
    }
  };
  walk(join(repoRoot, 'docs'));
}

/**
 * R5：verify 组成复述检测（F6「代码即真源」的机器判定出口）。
 * 链内 script 名从 package.json scripts.verify 现场解析，脚本不存副本。
 * 只判「verify 后紧跟括号内 ≥2 个链内 script 名并列（+ / 、 , 连接）」的组成陈述模式，
 * 避免把「pnpm verify 全链（组成真源：package.json）」这类正确引用误报。
 */
function readVerifyChain() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const chain = pkg.scripts?.verify ?? '';
  const names = new Set([...chain.matchAll(/pnpm\s+([\w:.-]+)/g)].map((m) => m[1]));
  if (names.size < 2) throw new Error('无法从 package.json scripts.verify 解析链内 script 名');
  return names;
}

function checkVerifyComposition(chain) {
  const nameAlt = [...chain].map(escapeRegExp).join('|');
  const pairRe = new RegExp(`(?:${nameAlt})\\s*(?:\\+|/|、|,)\\s*(?:${nameAlt})`, 'g');
  for (const file of collectFiles()) {
    if (HISTORY_EXEMPT.has(file) || R5_EXEMPT.has(file)) continue;
    const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
    lines.forEach((text, i) => {
      if (/^\|\s*\d+\s*\|.*\d{4}-\d{2}-\d{2}/.test(text)) return; // 编号日志行（如打包核对记录）属历史留痕
      const m = text.match(/verify[^。；;\n]{0,40}?(?:（|：|:)([^）\n]{0,240})/i);
      if (!m) return;
      const pairs = m[1].match(pairRe) ?? [];
      if (pairs.length > 0) {
        push(
          'R5',
          file,
          i + 1,
          `复述 verify 组成（真源 package.json scripts.verify）：${pairs[0]}`,
        );
      }
    });
  }
}

/**
 * R6：决策计数复述检测。真源为 决策索引.md 头部口径行的最后一个「核心决策 N 项」与
 * 「全项目合计 N 项」；含 → 的版本史过渡表述豁免。
 */
function readDecisionCounts() {
  const text = readFileSync(join(repoRoot, DECISION_INDEX), 'utf8');
  const core = [...text.matchAll(/核心决策\s*(\d+)\s*项/g)].at(-1);
  const total = [...text.matchAll(/全项目(?:合计)?\s*(\d+)\s*项/g)].at(-1);
  if (!core || !total) throw new Error(`无法在 ${DECISION_INDEX} 解析计数口径行`);
  return { core: Number(core[1]), total: Number(total[1]) };
}

function checkDecisionCounts(counts) {
  for (const file of collectFiles()) {
    if (R6_EXEMPT.has(file)) continue;
    const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
    lines.forEach((text, i) => {
      if (text.includes('→')) return; // 版本史里的过渡表述，不是当前口径声明
      for (const [label, value] of [
        ['核心决策', counts.core],
        ['全项目', counts.total],
      ]) {
        const re = new RegExp(`${label}(?:合计)?\\s*(\\d+)\\s*项`, 'g');
        for (const m of text.matchAll(re)) {
          if (Number(m[1]) !== value) {
            push(
              'R6',
              file,
              i + 1,
              `${label} ${m[1]} 项与真源 ${value} 项不一致（真源：${DECISION_INDEX} 头部口径行）`,
            );
          }
        }
      }
    });
  }
}

function main() {
  const canonical = readCanonicalLadder();
  const chain = readVerifyChain();
  const counts = readDecisionCounts();
  const files = collectFiles();
  for (const f of files) checkFile(f, canonical);
  checkChangelog();
  checkIndexCompleteness();
  checkVerifyComposition(chain);
  checkDecisionCounts(counts);

  if (process.argv.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          canonical,
          verifyChain: [...chain],
          decisionCounts: counts,
          files: files.length,
          violations,
        },
        null,
        2,
      ),
    );
    process.exitCode = violations.length > 0 ? 1 : 0;
    return;
  }

  console.log(
    `[doc-drift] 真源 ${TRUTH_SOURCE} §4.1 阶梯：${canonical.map((n) => `≥${n}%`).join(' → ')}`,
  );
  console.log(
    `[doc-drift] 扫描 ${files.length} 个 markdown 文件（豁免 ${HISTORY_EXEMPT.size} 个历史文档）`,
  );

  if (violations.length === 0) {
    console.log('[doc-drift] ✅ 未发现漂移');
    return;
  }

  console.error(`\n[doc-drift] ❌ 发现 ${violations.length} 处漂移：\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  [${v.rule}] ${v.detail}`);
  }
  console.error('\n修复方式见 docs/事实登记表.md；如属历史记录，请加入脚本的 HISTORY_EXEMPT。');
  process.exitCode = 1;
}

main();
