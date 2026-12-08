#!/usr/bin/env node
/**
 * 项目概览看板同步器（docs/architecture/architecture.html）
 *
 * 背景：`architecture.html` 既是架构实装图（进程模型 / IPC 通道 / 关键链路 / 技术栈 / 文档偏差
 * 五个页签），也是项目概览看板（阻塞与下一步、项目说明、文档入口、架构、开发环境、构建测试发布、
 * 规范约定、关键决策、路线里程碑、待办、风险与偏差、最近提交、版本记录、维护方式）。
 *
 * 本脚本**只重写页面里两个由 HTML 注释包裹的自动标记区**，页面其余部分（CSS / 页签 / 容器 /
 * 渲染脚本）保持人工维护：
 *
 *   <!-- AUTO:app-js -->        … app.js 原样内联（架构图数据 + 渲染逻辑的唯一真源） … <!-- /AUTO:app-js -->
 *   <!-- AUTO:overview-data --> … <script type="application/json" id="overview-data"> 采集结果 … <!-- /AUTO:overview-data -->
 *
 * 之所以把 app.js 内联而不是 <script src>：页面必须单文件离线可读；内联由脚本机械完成，
 * 消除了「app.js 与页面内联副本两份数据互相漂移」的历史偏差（G-19）。
 *
 * 设计原则（对齐 AGENTS.md）：
 * 1. 真源采集，禁止手写死数据——每个板块都从仓库文件 / git 命令现场解析；
 *    源文档没写的字段（负责人、优先级）一律标注「未指定 / 未标注」并说明来源缺失，绝不编造。
 * 2. 幂等——`meta.generatedAt` 只在数据实际变化时刷新；数据不变则两个标记区字节完全一致。
 * 3. 单一真源——覆盖率阶梯取 docs/03-技术栈 §4.1，决策计数取决策索引头部口径行，
 *    脚本内不复制任何数值副本。
 * 4. 离线可读——单文件、无外链资源；数据以 JSON 内嵌，由页面内的人工维护脚本渲染。
 *
 * 用法：
 *   node scripts/sync-project-overview.mjs            # 采集并重写 architecture.html 的两个标记区
 *   node scripts/sync-project-overview.mjs --check    # 校验标记区是否与当前源一致（不一致退出码 1）
 *   node scripts/sync-project-overview.mjs --json     # 只打印采集结果（不写文件）
 *
 * 退出码：0 成功 / 一致；1 发现漂移；2 采集失败。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = 'docs/architecture/architecture.html';
const APP_JS = 'docs/architecture/app.js';
const GENERATOR = 'scripts/sync-project-overview.mjs';
const DATA_SCRIPT_ID = 'overview-data';
const REGION_APP_JS = 'app-js';
const REGION_OVERVIEW_DATA = 'overview-data';

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

const cache = new Map();
function memo(key, fn) {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
}

function read(rel) {
  const abs = join(repoRoot, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

function readJson(rel) {
  const text = read(rel);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

/** 某路径最近一次提交的日期（YYYY-MM-DD）；git 不可用时返回「未知」 */
function gitLastDate(rel) {
  return memo(`date:${rel}`, () => {
    const out = git(['log', '-1', '--date=short', '--format=%ad', '--', rel]);
    const d = (out ?? '').trim();
    return d || '未知';
  });
}

/** 工作区中已修改/新增/删除的源文件（限定在数据源路径内，避免无关噪音） */
function gitDirty(paths) {
  // core.quotepath=false：非 ASCII 路径（中文文档名）按原样输出，否则 git 会八进制转义。
  const out = git(['-c', 'core.quotepath=false', 'status', '--porcelain', '--', ...paths]);
  if (out === null) return [];
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const body = line.slice(3).trim();
      const arrow = body.indexOf(' -> ');
      const picked = arrow >= 0 ? body.slice(arrow + 4) : body;
      return picked.replace(/^"(.*)"$/, '$1').replace(/\\/g, '/');
    });
}

function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

/** 去掉 Markdown 装饰（链接取文字、去粗体/删除线/行内代码），用于展示 */
function clean(text) {
  return String(text ?? '')
    .replace(/\[([^\]]*)\]\((?:<[^>]+>|[^)]+)\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/~~([^~]*)~~/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 拆分 Markdown 表格行：忽略反引号内与转义的竖线 */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const isTableLine = (line) => line.trim().startsWith('|');
const isSeparator = (line) => /^\|[\s:|-]+\|?\s*$/.test(line.trim()) && line.includes('-');

/** 解析文本中的所有 Markdown 表格 */
function parseTables(text) {
  const lines = String(text ?? '').split('\n');
  const tables = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!isTableLine(lines[i]) || !isSeparator(lines[i + 1] ?? '')) continue;
    const headers = splitRow(lines[i]).map(clean);
    const rows = [];
    let j = i + 2;
    while (j < lines.length && isTableLine(lines[j])) {
      rows.push({ cells: splitRow(lines[j]), line: j + 1 });
      j += 1;
    }
    tables.push({ headers, rows, startLine: i + 1 });
    i = j - 1;
  }
  return tables;
}

/**
 * 取某个标题下的正文（到同级或更高级标题为止）。
 * heading 传标题文本片段即可（如 '九、质量护栏'）。
 */
function sectionText(text, heading) {
  const lines = String(text ?? '').split('\n');
  const re = new RegExp(`^#{1,6}\\s+.*${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) return null;
  const startLevel = lines[start].match(/^(#+)/)[1].length;
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^(#{1,6})\s/);
    if (m && m[1].length <= startLevel) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

function extractLinks(line) {
  const out = [];
  for (const m of String(line).matchAll(/\[([^\]]*)\]\((?:<([^>]+)>|([^)]+))\)/g)) {
    const target = (m[2] ?? m[3] ?? '').split('#')[0].trim();
    if (!target) continue;
    out.push({ text: clean(m[1]), target });
  }
  return out;
}

/** 把「相对 docs/ 的链接」解析成仓库根相对路径；站外链接返回 null */
function resolveDocTarget(target) {
  if (/^(?:https?:|mailto:)/i.test(target)) return null;
  const normalized = target.replace(/\\/g, '/');
  const joined = posix.normalize(posix.join('docs', normalized));
  if (joined.startsWith('..')) return joined.replace(/^\.\.\//, '');
  return joined;
}

/** 数据来源渲染：仓库里真实存在的路径渲染成可点链接，其它（命令 / 说明）渲染成代码 */
function isRepoPath(value) {
  return typeof value === 'string' && value.length > 0 && existsSync(join(repoRoot, value));
}

/** 源文件清单：既用于「数据来源」展示，也用于内容指纹与未提交改动检测 */
const SOURCE_FILES = [
  'README.md',
  'AGENTS.md',
  'CHANGELOG.md',
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'apps/desktop/package.json',
  'apps/desktop/tests/e2e/manifest.json',
  'docs/文档索引.md',
  'docs/00-设计总览.md',
  'docs/01-愿景与定位.md',
  'docs/02-架构设计.md',
  'docs/03-技术栈.md',
  'docs/04-模块全景.md',
  'docs/05-路线图.md',
  'docs/备忘录.md',
  'docs/decisions/决策索引.md',
  'docs/decisions/ADR-012-发布通道与版本号治理.md',
  'docs/architecture/架构偏差清单.md',
  'docs/architecture/app.js',
];
const SOURCE_DIRS = ['docs/decisions'];

/* ------------------------------------------------------------------ *
 * 状态 / 优先级归一化
 * ------------------------------------------------------------------ */

const STATUS_RULES = [
  { re: /已完成|已交付|已闭合|已验收|已处置|已修复/, kind: 'ok', icon: '✅' },
  { re: /^✓/, kind: 'ok', icon: '✅' },
  { re: /待决策|需决策|待裁定|待用户/, kind: 'decide', icon: '⚠' },
  { re: /待样本|待前置|阻塞|卡住/, kind: 'block', icon: '⛔' },
  { re: /待实施|进行中|部分|待启动/, kind: 'warn', icon: '🟡' },
  {
    re: /待立项|未开始|未实现|未接线|未处置|未闭合|已退役|已废弃|已失效/,
    kind: 'todo',
    icon: '⬜',
  },
];

function statusInfo(status) {
  const s = String(status ?? '').trim();
  for (const rule of STATUS_RULES) {
    if (rule.re.test(s)) return { kind: rule.kind, icon: rule.icon, text: s || '未标注' };
  }
  return { kind: 'info', icon: 'ℹ', text: s || '未标注' };
}

/**
 * 优先级只做「源文档已标注 → P0/P1/P2」的显式映射，不做主观推断。
 * 源文档未标注严重度时返回 null，由渲染层显示「未标注」。
 */
const SEVERITY_TO_PRIORITY = { 高: 'P0', 中: 'P1', 低: 'P2' };

function todoPriority(title) {
  const m = String(title ?? '').match(/^\*\*(高|中|低)\*\*/);
  if (!m) return { priority: null, basis: '源文档（docs/备忘录.md）未标注严重度' };
  return {
    priority: SEVERITY_TO_PRIORITY[m[1]],
    basis: `源文档条目自带「${m[1]}」标记，映射规则 高→P0 / 中→P1 / 低→P2`,
  };
}

const OWNER_MISSING = '未指定';
const OWNER_NOTE = '源文档未登记负责人';

/* ------------------------------------------------------------------ *
 * 各板块采集
 * ------------------------------------------------------------------ */

function collectProject() {
  const readme = read('README.md') ?? '';
  const overview = read('docs/00-设计总览.md') ?? '';
  const vision = read('docs/01-愿景与定位.md') ?? '';

  const nameMatch = readme.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  // README 首个 <p align="center"> 是图标块，取不含 <img> 的那一段作为一句话定位
  const taglineMatch = [...readme.matchAll(/<p align="center">([\s\S]*?)<\/p>/gi)]
    .map((m) => m[1])
    .find((block) => !/<img/i.test(block));
  const statusMatch = readme.match(/\*\*当前状态\*\*：([^\n]+)/);

  const positioning = [];
  const overviewSection = sectionText(overview, '项目定位');
  for (const t of parseTables(overviewSection ?? '')) {
    for (const row of t.rows) {
      if (row.cells.length < 2) continue;
      positioning.push({ anchor: clean(row.cells[0]), value: clean(row.cells[1]) });
    }
  }

  const visionSection = sectionText(vision, '产品愿景') ?? '';
  const visionLead = (visionSection.split('\n').find((l) => l.startsWith('**')) ?? '').trim();

  const principles = [];
  const principleSection = sectionText(overview, '设计原则') ?? '';
  for (const line of principleSection.split('\n')) {
    const m = line.match(/^\d+\.\s+\*\*(.+?)\*\*(.*)$/);
    if (m) principles.push({ title: clean(m[1]), detail: clean(m[2]).replace(/^[:：]\s*/, '') });
  }

  const constraints = [];
  const constraintSection = sectionText(overview, '全局约束') ?? '';
  for (const line of constraintSection.split('\n')) {
    const m = line.match(/^-\s+\*\*(.+?)\*\*(.*)$/);
    if (m) constraints.push({ title: clean(m[1]), detail: clean(m[2]).replace(/^[:：]\s*/, '') });
  }

  return {
    name: nameMatch ? clean(nameMatch[1]) : '顽童浏览器（Urchin Browser）',
    tagline: taglineMatch ? clean(taglineMatch) : '',
    statusLine: statusMatch ? clean(statusMatch[1]) : '',
    vision: clean(visionLead),
    positioning,
    principles,
    constraints,
    sources: ['README.md', 'docs/00-设计总览.md', 'docs/01-愿景与定位.md'],
  };
}

function collectDocs() {
  const text = read('docs/文档索引.md') ?? '';
  const lines = text.split('\n');
  const sections = [];
  let inNav = false;
  let cur = null;

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.*)$/);
    if (h2) {
      inNav = h2[1].includes('文档导航');
      cur = null;
      continue;
    }
    const h3 = line.match(/^###\s+(.*)$/);
    if (h3) {
      if (!inNav) continue;
      cur = { title: clean(h3[1]), items: [] };
      sections.push(cur);
      continue;
    }
    if (!inNav || !cur) continue;
    // 只收表格行与列表行，避免把区块引用里的说明链接当成文档条目
    if (!/^\s*[|-]/.test(line)) continue;
    const links = extractLinks(line).filter((l) => resolveDocTarget(l.target));
    if (links.length === 0) continue;
    const desc = clean(line.replace(/\|/g, ' '));
    for (const l of links) {
      const path = resolveDocTarget(l.target);
      if (!path || path === 'docs/文档索引.md') continue;
      cur.items.push({ title: l.text || path, path, desc: truncate(desc, 200) });
    }
  }

  return {
    indexPath: 'docs/文档索引.md',
    sections: sections.filter((s) => s.items.length > 0),
    sources: ['docs/文档索引.md'],
  };
}

function collectArchitecture() {
  const arch = read('docs/02-架构设计.md') ?? '';
  const modules = read('docs/04-模块全景.md') ?? '';
  const deviationText = read('docs/architecture/架构偏差清单.md') ?? '';

  const headerNote = (arch.split('\n').find((l) => l.startsWith('> 实现现状')) ?? '').trim();

  const processes = [];
  const processSection = sectionText(arch, '进程类型清单') ?? '';
  for (const t of parseTables(processSection)) {
    for (const row of t.rows) {
      if (row.cells.length < 4) continue;
      processes.push({
        type: clean(row.cells[0]),
        count: clean(row.cells[1]),
        trigger: clean(row.cells[2]),
        impact: clean(row.cells[3]),
      });
    }
  }

  const keyPoints = [];
  const topologySection = sectionText(arch, '进程拓扑的关键设计') ?? '';
  for (const line of topologySection.split('\n')) {
    const m = line.match(/^-\s+\*\*(.+?)\*\*(.*)$/);
    if (m) keyPoints.push({ title: clean(m[1]), detail: clean(m[2]).replace(/^[:：]\s*/, '') });
  }

  const implNotes = [];
  for (const line of arch.split('\n')) {
    if (/^>\s*\*\*(实装偏差注记|2026-12-03 更新)/.test(line.trim())) {
      implNotes.push(clean(line.replace(/^>\s*/, '')));
    }
  }

  const moduleRows = [];
  const moduleSection = sectionText(modules, '模块清单') ?? '';
  for (const t of parseTables(moduleSection)) {
    for (const row of t.rows) {
      if (row.cells.length < 5) continue;
      moduleRows.push({
        id: clean(row.cells[0]),
        name: clean(row.cells[1]),
        process: clean(row.cells[2]),
        status: clean(row.cells[3]),
        duty: truncate(clean(row.cells[4]), 160),
      });
    }
  }

  // 偏差清单：摘要计数 + 逐条状态
  const deviations = [];
  const counts = { high: null, mid: null, low: null, total: null };
  for (const t of parseTables(deviationText)) {
    for (const row of t.rows) {
      const key = clean(row.cells[0]);
      const value = Number.parseInt(clean(row.cells[1] ?? ''), 10);
      if (key === '高' && Number.isFinite(value)) counts.high = value;
      if (key === '中' && Number.isFinite(value)) counts.mid = value;
      if (key === '低' && Number.isFinite(value)) counts.low = value;
    }
  }
  const totalMatch = deviationText.match(/\*\*共\s*(\d+)\s*条/);
  if (totalMatch) counts.total = Number(totalMatch[1]);

  let severity = '未分级';
  let current = null;
  for (const line of deviationText.split('\n')) {
    const h2 = line.match(/^##\s+(.*)$/);
    if (h2) {
      // 任何二级标题都会结束当前条目，避免把「复核过但没有偏差」等表格行挂到上一条
      const sev = h2[1].match(/^(高|中|低)[：:]/);
      severity = sev ? sev[1] : severity;
      current = null;
      continue;
    }
    const h3 = line.match(/^###\s+(G-\d+)\s*(.*)$/);
    if (h3) {
      current = {
        id: h3[1],
        title: clean(h3[2]),
        severity,
        doc: '',
        actual: '',
        advice: '',
        disposals: [],
      };
      deviations.push(current);
      continue;
    }
    if (!current || !isTableLine(line)) continue;
    const cells = splitRow(line);
    if (cells.length < 2) continue;
    const key = clean(cells[0]);
    const value = clean(cells[1]);
    if (key === '文档写的') current.doc = value;
    else if (key === '代码实际') current.actual = value;
    else if (key === '建议') current.advice = value;
    else if (key.startsWith('处置')) current.disposals.push(value);
  }

  for (const d of deviations) {
    const joined = d.disposals.join(' ');
    if (/本条闭合/.test(joined)) d.state = '已闭合';
    else if (/✅/.test(joined)) d.state = '部分处置（文档侧已对齐）';
    else if (joined) d.state = '已决策待实施';
    else d.state = '未处置';
    d.disposal = truncate(joined || d.advice || '', 200);
  }

  return {
    diagramPath: 'docs/architecture/architecture.html',
    deviationPath: 'docs/architecture/架构偏差清单.md',
    headerNote: clean(headerNote),
    processes,
    keyPoints,
    implNotes,
    modules: moduleRows,
    deviations: { counts, items: deviations },
    sources: [
      'docs/02-架构设计.md',
      'docs/04-模块全景.md',
      'docs/architecture/architecture.html',
      'docs/architecture/架构偏差清单.md',
    ],
  };
}

function collectTechStack() {
  const text = read('docs/03-技术栈.md') ?? '';

  const selections = [];
  const t1 = sectionText(text, '核心技术选型') ?? '';
  for (const t of parseTables(t1)) {
    for (const row of t.rows) {
      if (row.cells.length < 5) continue;
      selections.push({
        id: clean(row.cells[0]),
        category: clean(row.cells[1]),
        choice: clean(row.cells[2]),
        policy: clean(row.cells[3]),
        reason: truncate(clean(row.cells[4]), 160),
      });
    }
  }

  const aux = [];
  const t2 = sectionText(text, '辅助依赖') ?? '';
  for (const t of parseTables(t2)) {
    for (const row of t.rows) {
      if (row.cells.length < 4) continue;
      aux.push({
        category: clean(row.cells[0]),
        choice: clean(row.cells[1]),
        usage: truncate(clean(row.cells[2]), 140),
        necessity: clean(row.cells[3]),
      });
    }
  }

  const workspace = read('pnpm-workspace.yaml') ?? '';
  const workspacePackages = [...workspace.matchAll(/^\s*-\s*'?([^'\n#]+?)'?\s*$/gm)]
    .map((m) => m[1].trim())
    .filter(Boolean);

  return {
    selections,
    aux,
    workspacePackages,
    sources: [
      'docs/03-技术栈.md',
      'package.json',
      'apps/desktop/package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
    ],
  };
}

/** 解析 pnpm-lock.yaml 的 importers 段，取各 workspace 包的实际解析版本 */
const collectLockVersions = () =>
  memo('lockVersions', () => {
    const text = read('pnpm-lock.yaml');
    if (!text) return [];
    const lines = text.split('\n');
    const start = lines.findIndex((l) => l.trim() === 'importers:');
    if (start < 0) return [];

    const result = [];
    let importer = null;
    let dep = null;
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\S/.test(line) && line.trim() !== '') break; // 离开 importers 段
      const mImporter = line.match(/^ {2}([^ ].*):$/);
      if (mImporter) {
        importer = mImporter[1].replace(/^'(.*)'$/, '$1');
        dep = null;
        continue;
      }
      const mDep = line.match(/^ {6}(.+):$/);
      if (mDep) {
        dep = { importer, name: mDep[1].replace(/^'(.*)'$/, '$1'), specifier: '', version: '' };
        continue;
      }
      const mField = line.match(/^ {8}(specifier|version):\s*(.*)$/);
      if (mField && dep) {
        dep[mField[1]] = mField[2].trim();
        if (dep.specifier && dep.version) {
          result.push({
            importer: dep.importer,
            name: dep.name,
            specifier: dep.specifier,
            version: dep.version.replace(/\(.*$/, ''),
          });
          dep = null;
        }
      }
    }
    return result;
  });

/** 关注的关键依赖（用于技术栈页的「声明 vs 实测版本」对照） */
const KEY_DEPS = [
  { name: 'electron', label: 'Electron', importer: 'apps/desktop' },
  { name: 'react', label: 'React', importer: 'apps/desktop' },
  { name: 'typescript', label: 'TypeScript', importer: '.' },
  { name: 'vite', label: 'Vite', importer: 'apps/desktop' },
  { name: 'vitest', label: 'Vitest', importer: '.' },
  { name: '@playwright/test', label: 'Playwright', importer: 'apps/desktop' },
  { name: 'eslint', label: 'ESLint', importer: '.' },
  { name: 'prettier', label: 'Prettier', importer: '.' },
  { name: 'zod', label: 'zod', importer: 'apps/desktop' },
  { name: 'better-sqlite3', label: 'better-sqlite3', importer: 'apps/desktop' },
  { name: 'electron-builder', label: 'electron-builder', importer: 'apps/desktop' },
  { name: 'tailwindcss', label: 'Tailwind CSS', importer: 'apps/desktop' },
  { name: 'husky', label: 'Husky', importer: '.' },
  { name: 'lint-staged', label: 'lint-staged', importer: '.' },
  { name: '@commitlint/cli', label: 'commitlint', importer: '.' },
];

function collectEnv() {
  const pkg = readJson('package.json') ?? {};
  const keyDeps = [];
  const lockVersions = collectLockVersions();
  for (const dep of KEY_DEPS) {
    const hit = lockVersions.find((d) => d.importer === dep.importer && d.name === dep.name);
    keyDeps.push({
      label: dep.label,
      name: dep.name,
      importer: dep.importer === '.' ? '根 package.json' : `${dep.importer}/package.json`,
      specifier: hit ? hit.specifier : '未在 lockfile importers 中找到',
      version: hit ? hit.version : '未解析',
    });
  }

  return {
    engines: pkg.engines ?? {},
    packageManager: pkg.packageManager ?? '未声明',
    nodeRuntime: process.version,
    platform: `${process.platform} ${process.arch}`,
    keyDeps,
    sources: [
      'package.json',
      'pnpm-lock.yaml',
      'Node.js 运行时（process.version / process.platform）',
    ],
  };
}

const COMMAND_GROUPS = [
  {
    key: 'dev',
    title: '常用开发',
    match: (n) =>
      /^(dev|start|start:review|build|typecheck|lint|lint:fix|format|format:check|test|test:watch|test:coverage)$/.test(
        n,
      ),
  },
  { key: 'gate', title: '质量门禁', match: (n) => n === 'verify' || n.startsWith('check:') },
  { key: 'e2e', title: 'E2E', match: (n) => n === 'e2e' || n.startsWith('e2e:') },
  {
    key: 'release',
    title: '构建 / 打包 / 同步',
    match: (n) =>
      /^(package:win|genoffice:build|sync:dsh|fix:eol|clean-release)$/.test(n) ||
      n.startsWith('sync:'),
  },
  { key: 'tool', title: '其它工具脚本', match: () => true },
];

function collectCommands() {
  const root = readJson('package.json') ?? {};
  const desktop = readJson('apps/desktop/package.json') ?? {};

  const build = (scripts, origin) => {
    const groups = COMMAND_GROUPS.map((g) => ({ key: g.key, title: g.title, items: [] }));
    for (const [name, cmd] of Object.entries(scripts ?? {})) {
      const rule = COMMAND_GROUPS.find((g) => g.match(name)) ?? COMMAND_GROUPS.at(-1);
      const group = groups.find((g) => g.key === rule.key);
      group.items.push({ name, command: cmd, origin });
    }
    return groups.filter((g) => g.items.length > 0);
  };

  const manifest = readJson('apps/desktop/tests/e2e/manifest.json');
  const specs = Array.isArray(manifest?.specs) ? manifest.specs : [];
  const unitFiles = countUnitTests('apps/desktop/tests/unit');

  return {
    root: build(root.scripts, 'package.json'),
    desktop: build(desktop.scripts, 'apps/desktop/package.json'),
    tests: {
      unitFiles,
      e2eSpecs: specs.length,
      e2eCases: specs.reduce((sum, s) => sum + (Number(s.tests) || 0), 0),
      e2eManifestUpdated: manifest?.updated ?? '未标注',
    },
    sources: ['package.json', 'apps/desktop/package.json', 'apps/desktop/tests/e2e/manifest.json'],
  };
}

function countUnitTests(relDir) {
  const abs = join(repoRoot, relDir);
  if (!existsSync(abs)) return 0;
  let count = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.test\.tsx?$/.test(name)) count += 1;
    }
  };
  walk(abs);
  return count;
}

function collectConventions() {
  const agents = read('AGENTS.md') ?? '';
  const tech = read('docs/03-技术栈.md') ?? '';

  // §六 三步自审
  const selfReview = [];
  const reviewSection = sectionText(agents, '六、Code Review') ?? '';
  const reviewLines = reviewSection.split('\n');
  let step = null;
  for (const line of reviewLines) {
    const h3 = line.match(/^###\s+(第[一二三]步：.*)$/);
    if (h3) {
      step = { title: clean(h3[1]), points: [] };
      selfReview.push(step);
      continue;
    }
    if (step && /^-\s+/.test(line)) step.points.push(clean(line.replace(/^-\s+/, '')));
  }

  // 项目特化审查点：AGENTS.md 里是加粗行（不是标题），sectionText 取不到，这里按行兜底解析
  const specialPoints = [];
  const agentLines = agents.split('\n');
  const specialIdx = agentLines.findIndex((l) => /^\*\*项目特化审查点/.test(l.trim()));
  if (specialIdx >= 0) {
    for (let i = specialIdx + 1; i < agentLines.length; i += 1) {
      const line = agentLines[i];
      if (/^#{1,6}\s/.test(line)) break;
      const m = line.match(/^-\s+\*\*(.+?)\*\*(.*)$/);
      if (m)
        specialPoints.push({ title: clean(m[1]), detail: clean(m[2]).replace(/^[:：]\s*/, '') });
    }
  }

  // 覆盖率阶梯（唯一真源：docs/03-技术栈 §4.1）
  const ladder = [];
  const techLines = tech.split('\n');
  const rowIdx = techLines.findIndex((l) => l.includes('整体单元覆盖率') && isTableLine(l));
  if (rowIdx > 0) {
    let headerIdx = rowIdx - 1;
    while (headerIdx >= 0 && !/^\|\s*版本\s*\|/.test(techLines[headerIdx])) headerIdx -= 1;
    if (headerIdx >= 0) {
      const versions = [...techLines[headerIdx].matchAll(/v[\d.]+/g)].map((m) => m[0]);
      const values = [...techLines[rowIdx].matchAll(/≥(\d+)%(（[^）]*）)?/g)].map((m) => ({
        value: `${m[1]}%`,
        note: m[2] ? clean(m[2]) : '',
      }));
      versions.forEach((v, i) => {
        if (values[i]) ladder.push({ version: v, value: values[i].value, note: values[i].note });
      });
    }
  }

  // §九.4 硬门禁清单
  const gates = [];
  const gateSection = sectionText(agents, '4. 硬门禁清单') ?? '';
  for (const t of parseTables(gateSection)) {
    for (const row of t.rows) {
      const id = clean(row.cells[0] ?? '');
      if (!/^G\d+$/.test(id)) continue;
      gates.push({
        id,
        name: truncate(clean(row.cells[1] ?? ''), 120),
        how: truncate(clean(row.cells[2] ?? ''), 140),
        where: clean(row.cells[3] ?? ''),
        status: clean(row.cells[4] ?? ''),
      });
    }
  }

  // §五 提交与推送规则
  const commitRules = [];
  const commitSection = sectionText(agents, '五、自动化 Git 提交与版本号自增') ?? '';
  for (const line of commitSection.split('\n')) {
    const m = line.match(/^\d+\.\s+\*\*(.+?)\*\*(.*)$/);
    if (m) {
      commitRules.push({
        title: clean(m[1]),
        detail: truncate(clean(m[2]).replace(/^[:：]\s*/, ''), 220),
      });
    }
  }

  // 工作流约定
  const workflow = [];
  const workflowSection = sectionText(agents, '工作流约定') ?? '';
  for (const line of workflowSection.split('\n')) {
    const m = line.match(/^(\d+)\.\s+\*\*(.+?)\*\*(.*)$/);
    if (m) {
      workflow.push({
        no: Number(m[1]),
        title: clean(m[2]),
        detail: truncate(clean(m[3]).replace(/^[:：]\s*/, ''), 220),
      });
    }
  }

  return {
    selfReview,
    specialPoints,
    ladder,
    gates,
    commitRules,
    workflow,
    sources: ['AGENTS.md', 'docs/03-技术栈.md'],
  };
}

function collectDecisions() {
  const text = read('docs/decisions/决策索引.md') ?? '';

  const coreMatch = [...text.matchAll(/核心决策\s*(\d+)\s*项/g)].at(-1);
  const totalMatch = [...text.matchAll(/全项目(?:合计)?\s*(\d+)\s*项/g)].at(-1);

  const indexRows = new Map();
  const keySection = sectionText(text, '关键 ADR') ?? '';
  for (const t of parseTables(keySection)) {
    for (const row of t.rows) {
      const links = extractLinks(row.cells[0] ?? '');
      const idMatch = clean(row.cells[0] ?? '').match(/ADR-\d+/);
      if (!idMatch) continue;
      indexRows.set(idMatch[0], {
        id: idMatch[0],
        title: clean(row.cells[1] ?? ''),
        status: clean(row.cells[2] ?? ''),
        date: clean(row.cells[3] ?? ''),
        related: clean(row.cells[4] ?? ''),
        path: links[0] ? resolveDocTarget(links[0].target) : null,
      });
    }
  }

  const dir = join(repoRoot, 'docs/decisions');
  const adrs = [];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).sort()) {
      if (!/^ADR-.*\.md$/.test(name)) continue;
      const rel = `docs/decisions/${name}`;
      const body = read(rel) ?? '';
      const head = body.split('\n').find((l) => l.startsWith('# ')) ?? '';
      const statusLine = body.split('\n').find((l) => l.startsWith('> 状态')) ?? '';
      const id = name.match(/ADR-\d+/)[0];
      const indexed = indexRows.get(id);
      const dateMatch = statusLine.match(/决策日[:：]\s*(\d{4}-\d{2}-\d{2})/);
      adrs.push({
        id,
        file: name,
        path: rel,
        title: clean(head.replace(/^#\s*/, '')),
        status: indexed
          ? indexed.status
          : truncate(clean(statusLine.replace(/^>\s*状态[:：]\s*/, '')), 80),
        date: indexed ? indexed.date : (dateMatch?.[1] ?? ''),
        related: indexed ? indexed.related : '',
        inIndex: Boolean(indexed),
      });
    }
  }

  const notIndexed = adrs.filter((a) => !a.inIndex).map((a) => a.id);

  return {
    counts: {
      core: coreMatch ? Number(coreMatch[1]) : null,
      total: totalMatch ? Number(totalMatch[1]) : null,
    },
    adrs,
    notIndexed,
    sources: ['docs/decisions/决策索引.md', 'docs/decisions/ADR-*.md'],
  };
}

function collectRoadmap() {
  const text = read('docs/05-路线图.md') ?? '';

  const milestones = [];
  const mSection = sectionText(text, '完整里程碑表') ?? '';
  for (const t of parseTables(mSection)) {
    for (const row of t.rows) {
      if (row.cells.length < 4) continue;
      const version = clean(row.cells[0]);
      milestones.push({
        version,
        duration: clean(row.cells[1]),
        goal: clean(row.cells[2]),
        modules: truncate(clean(row.cells[3]), 160),
        delivered: /已交付/.test(row.cells[1]) || /已交付/.test(row.cells[0]),
      });
    }
  }

  const acceptance = [];
  const aSection = sectionText(text, '每版验收准则') ?? '';
  let cur = null;
  for (const line of aSection.split('\n')) {
    const h3 = line.match(/^###\s+(.*)$/);
    if (h3) {
      cur = { version: clean(h3[1]), note: '', items: [] };
      acceptance.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.trim().startsWith('>')) {
      cur.note = clean(line.replace(/^>\s*/, ''));
      continue;
    }
    const item = line.match(/^-\s+\[( |x|X)\]\s+(.*)$/);
    if (item) cur.items.push({ done: item[1].toLowerCase() === 'x', text: clean(item[2]) });
  }

  const risks = [];
  const rSection = sectionText(text, '风险登记册') ?? '';
  for (const t of parseTables(rSection)) {
    for (const row of t.rows) {
      if (row.cells.length < 4) continue;
      const probability = clean(row.cells[2]);
      risks.push({
        risk: truncate(clean(row.cells[0]), 160),
        affects: clean(row.cells[1]),
        probability,
        mitigation: truncate(clean(row.cells[3]), 200),
        priority: SEVERITY_TO_PRIORITY[probability] ?? null,
        priorityBasis:
          SEVERITY_TO_PRIORITY[probability] != null
            ? `源文档「概率」字段 = ${probability}，按 高→P0 / 中→P1 / 低→P2 映射`
            : '源文档未标注概率',
        // 05 §5 风险表没有状态列：只有显式写「已失效」的才标为失效，其余一律「跟踪中」，不做缓解判断
        status: /已失效/.test(row.cells[3]) ? '已失效' : '跟踪中',
        owner: OWNER_MISSING,
        ownerNote: OWNER_NOTE,
      });
    }
  }

  return { milestones, acceptance, risks, sources: ['docs/05-路线图.md'] };
}

function collectTodos() {
  const text = read('docs/备忘录.md') ?? '';
  const section = sectionText(text, '待办 / 滞留事项') ?? '';
  const todos = [];

  for (const t of parseTables(section)) {
    for (const row of t.rows) {
      if (row.cells.length < 6) continue;
      const [date, title, source, reason, restart, status] = row.cells;
      const { priority, basis } = todoPriority(title);
      const links = extractLinks(title).concat(extractLinks(source));
      todos.push({
        date: clean(date),
        title: truncate(clean(title), 240),
        titleRaw: truncate(title, 400),
        source: truncate(clean(source), 140),
        sourcePath: links[0] ? resolveDocTarget(links[0].target) : null,
        reason: truncate(clean(reason), 160),
        restart: truncate(clean(restart), 160),
        status: clean(status),
        priority,
        priorityBasis: basis,
        owner: OWNER_MISSING,
        ownerNote: OWNER_NOTE,
      });
    }
  }

  const open = todos.filter((t) => !/已完成/.test(t.status));
  const blockers = open.filter((t) => /待决策|待前置|待样本/.test(t.status) || t.priority === 'P0');
  const nextSteps = open
    .filter((t) => !blockers.includes(t))
    .sort((a, b) => (a.priority ?? 'P9').localeCompare(b.priority ?? 'P9'));

  return {
    items: todos,
    openCount: open.length,
    doneCount: todos.length - open.length,
    blockers,
    nextSteps,
    sources: ['docs/备忘录.md'],
  };
}

/**
 * 排除「仅刷新本页面」的提交：本页面自身的提交必然改变 HEAD 与提交列表，
 * 若纳入采集则每次提交页面后 `check:overview` 都会立即报漂移（自指循环）。
 * 因此提交列表与 HEAD 快照只统计页面以外的真实变更。
 */
const EXCLUDE_SELF = ['--', '.', `:(exclude)${OUTPUT}`];

function collectCommits() {
  const out = git([
    'log',
    '-20',
    '--date=short',
    '--pretty=format:%h%x1f%ad%x1f%s',
    ...EXCLUDE_SELF,
  ]);
  if (out === null) return { items: [], available: false, sources: ['git log -20 --date=short'] };
  const items = out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, date, subject] = line.split('\u001f');
      return { hash, date, subject: truncate(subject ?? '', 160) };
    });
  return {
    items,
    available: true,
    sources: ['git log -20 --date=short --pretty=format:%h|%ad|%s'],
  };
}

function collectVersions() {
  const text = read('CHANGELOG.md') ?? '';
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(
      /^\|\s*(v\d+\.\d+\.\d+(?:-dev\.\d+)?)\s*\|\s*(\d{4}-\d{2}-\d{2})\s*\|(.*)$/,
    );
    if (!m) continue;
    rows.push({ version: m[1], date: m[2], summary: truncate(clean(m[3]), 200) });
  }
  const latest = rows.at(-1) ?? null;
  const latestStable = [...rows].reverse().find((r) => !r.version.includes('-dev')) ?? null;

  const adr = read('docs/decisions/ADR-012-发布通道与版本号治理.md') ?? '';
  const adrTitle = clean(
    (adr.split('\n').find((l) => l.startsWith('# ')) ?? '').replace(/^#\s*/, ''),
  );

  const ruleSection = sectionText(read('docs/05-路线图.md') ?? '', '版本节奏的 SemVer 含义') ?? '';
  const rules = ruleSection
    .split('\n')
    .filter((l) => /^-\s+/.test(l))
    .map((l) => truncate(clean(l.replace(/^-\s+/, '')), 200));

  return {
    total: rows.length,
    latest,
    latestStable,
    recent: rows.slice(-12).reverse(),
    adrTitle,
    rules,
    sources: [
      'CHANGELOG.md',
      'docs/decisions/ADR-012-发布通道与版本号治理.md',
      'docs/05-路线图.md',
    ],
  };
}

function collectMaintenance() {
  return {
    target: OUTPUT,
    regions: [
      {
        name: `AUTO:${REGION_APP_JS}`,
        desc: `把 ${APP_JS} 原样内联进页面（架构图数据与渲染逻辑的唯一真源，消除双副本漂移）`,
      },
      {
        name: `AUTO:${REGION_OVERVIEW_DATA}`,
        desc: `把采集到的概览数据以 <script type="application/json" id="${DATA_SCRIPT_ID}"> 内嵌`,
      },
    ],
    commands: [
      {
        name: 'pnpm sync:overview',
        desc: `重新采集并重写 ${OUTPUT} 的两个自动标记区（幂等；数据无变化时字节不变）`,
      },
      {
        name: 'pnpm check:overview',
        desc: '校验两个标记区是否与当前源一致；不一致时打印差异摘要并以退出码 1 结束',
      },
    ],
    policy: [
      {
        title: '触发时机 · 由 Agent 自动判断',
        detail:
          '不做每日定时同步。Agent 在判断需要刷新时执行 pnpm sync:overview，随后用 pnpm check:overview 校验一致性。',
      },
      {
        title: '重要变动（刷新判据）',
        detail:
          '新增/删除模块、IPC 通道增减、进程模型或安全边界变化、技术栈版本变动、门禁清单或架构偏差条目变化、路线里程碑与待办/风险状态变化。',
      },
      {
        title: '长程任务收口完结后',
        detail:
          '一次跨多步骤的任务（代码 + 契约 + 测试 + 文档）完成并验证后刷新一次，确保页面与仓库真源一致。',
      },
    ],
    sources: [GENERATOR, 'package.json'],
  };
}

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */

function collectSections() {
  const sections = {
    project: collectProject(),
    docs: collectDocs(),
    architecture: collectArchitecture(),
    tech: collectTechStack(),
    env: collectEnv(),
    commands: collectCommands(),
    conventions: collectConventions(),
    decisions: collectDecisions(),
    roadmap: collectRoadmap(),
    todos: collectTodos(),
    commits: collectCommits(),
    versions: collectVersions(),
    maintenance: collectMaintenance(),
  };
  // 每个板块的「更新时间」随数据一起下发，页面渲染时直接使用（不再在生成期拼 HTML）
  for (const section of Object.values(sections)) {
    section.updatedAt = sectionUpdatedAt(section.sources ?? []);
  }
  return sections;
}

/** 统计某个目录下 git 已跟踪的 TS/TSX 源文件数与行数（页头「桌面源码」徽标的数据来源） */
function countTrackedSource(relDir) {
  const out = git(['ls-files', '--', relDir]);
  if (out === null) return null;
  let files = 0;
  let lines = 0;
  for (const rel of out.split('\n').filter(Boolean)) {
    if (!/\.tsx?$/.test(rel)) continue;
    const abs = join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    files += 1;
    const text = readFileSync(abs, 'utf8');
    const nl = (text.match(/\n/g) || []).length;
    lines += text.endsWith('\n') ? nl : nl + 1;
  }
  return { dir: relDir, files, lines };
}

/** 深度遍历采集结果，收集「仓库里真实存在的路径」，供页面区分可点链接与纯文本说明 */
function collectRepoPaths(value, out = new Set()) {
  if (typeof value === 'string') {
    if (!/^https?:/i.test(value) && isRepoPath(value)) out.add(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRepoPaths(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectRepoPaths(item, out);
  }
  return out;
}

function collectMeta() {
  const hash = createHash('sha256');
  for (const rel of SOURCE_FILES) {
    const text = read(rel);
    hash.update(rel);
    hash.update(text ?? '<missing>');
  }
  for (const dir of SOURCE_DIRS) {
    const abs = join(repoRoot, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs).sort()) {
      if (!name.endsWith('.md')) continue;
      const rel = `${dir}/${name}`;
      hash.update(rel);
      hash.update(read(rel) ?? '');
    }
  }

  const headRaw = git([
    'log',
    '-1',
    '--date=iso-strict',
    '--pretty=format:%h%x1f%ad%x1f%s',
    ...EXCLUDE_SELF,
  ]);
  const [headHash, headDate, headSubject] = (headRaw ?? '').trim().split('\u001f');

  return {
    snapshotAt: headDate || '未知',
    head: {
      hash: headHash || '未知',
      date: (headDate || '').slice(0, 10) || '未知',
      subject: truncate(headSubject || '', 120),
    },
    command: 'pnpm sync:overview',
    generator: GENERATOR,
    output: OUTPUT,
    appJs: APP_JS,
    regions: [`AUTO:${REGION_APP_JS}`, `AUTO:${REGION_OVERVIEW_DATA}`],
    desktopSource: countTrackedSource('apps/desktop/src'),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    sourcesDigest: `sha256:${hash.digest('hex').slice(0, 16)}`,
    dirtySources: gitDirty([...SOURCE_FILES, ...SOURCE_DIRS]),
  };
}

/** 每个板块的「更新时间」= 其数据源最近一次提交日期的最大值 */
function sectionUpdatedAt(sources) {
  const dates = sources
    .map((s) => gitLastDate(s))
    .filter((d) => d && d !== '未知')
    .sort();
  return dates.at(-1) ?? '未知';
}
/* ------------------------------------------------------------------ *
 * 自动标记区（脚本只重写这两个区域，页面其余部分人工维护）
 * ------------------------------------------------------------------ */

function regionMarkers(name) {
  return { open: `<!-- AUTO:${name} -->`, close: `<!-- /AUTO:${name} -->` };
}

function findRegion(html, name) {
  const { open, close } = regionMarkers(name);
  const start = html.indexOf(open);
  const end = html.indexOf(close);
  if (start < 0 || end < 0 || end < start) return null;
  return { open, close, start, end };
}

function replaceRegion(html, name, content) {
  const region = findRegion(html, name);
  if (!region) return null;
  return `${html.slice(0, region.start + region.open.length)}\n${content}\n${html.slice(region.end)}`;
}

function extractRegion(html, name) {
  const region = findRegion(html, name);
  if (!region) return null;
  return html.slice(region.start + region.open.length, region.end).trim();
}

/** AUTO:app-js —— app.js 原样内联（架构图数据与渲染逻辑的唯一真源） */
function buildAppJsRegion() {
  const src = read(APP_JS);
  if (src === null) throw new Error(`找不到 ${APP_JS}`);
  if (/<\/script/i.test(src)) throw new Error(`${APP_JS} 含 </script，无法安全内联进 HTML`);
  return `<script>\n${src.replace(/\s+$/, '')}\n</script>`;
}

/** AUTO:overview-data —— 采集结果以 JSON 内嵌（转义 < > & 与行分隔符，避免提前闭合 script） */
function buildOverviewDataRegion(payload) {
  const json = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<script type="application/json" id="${DATA_SCRIPT_ID}">${json}</script>`;
}

function readExistingPayload(html) {
  const region = extractRegion(html, REGION_OVERVIEW_DATA);
  if (region === null) return null;
  const m = region.match(
    new RegExp(`<script type="application/json" id="${DATA_SCRIPT_ID}">([\\s\\S]*?)</script>`),
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function diffSummary(prev, next, prefix = '') {
  const out = [];
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})]);
  for (const key of [...keys].sort()) {
    const a = prev?.[key];
    const b = next?.[key];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (isObj(a) && isObj(b)) {
      out.push(...diffSummary(a, b, `${prefix}${key}.`));
    } else if (Array.isArray(a) && Array.isArray(b)) {
      out.push(`${prefix}${key}：条目数 ${a.length} → ${b.length}`);
    } else {
      out.push(
        `${prefix}${key}：${JSON.stringify(a)?.slice(0, 60)} → ${JSON.stringify(b)?.slice(0, 60)}`,
      );
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 入口
 * ------------------------------------------------------------------ */

function main() {
  const args = new Set(process.argv.slice(2));
  const sections = collectSections();
  const meta = { ...collectMeta(), repoPaths: [...collectRepoPaths(sections)].sort() };

  const original = read(OUTPUT);

  if (args.has('--json')) {
    console.log(
      JSON.stringify(
        { meta: { ...meta, generatedAt: new Date().toISOString() }, sections },
        null,
        2,
      ),
    );
    return;
  }

  if (original === null) {
    console.error(`[overview] ❌ 找不到 ${OUTPUT}；页面本体由人工维护，脚本只重写其标记区`);
    process.exitCode = 2;
    return;
  }

  for (const name of [REGION_APP_JS, REGION_OVERVIEW_DATA]) {
    if (!findRegion(original, name)) {
      console.error(
        `[overview] ❌ ${OUTPUT} 缺少标记区 <!-- AUTO:${name} --> … <!-- /AUTO:${name} -->`,
      );
      process.exitCode = 2;
      return;
    }
  }

  const prev = readExistingPayload(original);
  const prevCore = prev
    ? { meta: { ...prev.meta, generatedAt: undefined }, sections: prev.sections }
    : null;
  const nextCore = { meta: { ...meta, generatedAt: undefined }, sections };
  const unchanged = prevCore !== null && JSON.stringify(prevCore) === JSON.stringify(nextCore);

  // generatedAt 只在数据实际变化时刷新，保证「数据不变 → 标记区字节不变」
  const generatedAt = unchanged ? prev.meta.generatedAt : new Date().toISOString();
  const payload = { meta: { ...meta, generatedAt }, sections };

  const appJsRegion = buildAppJsRegion();
  const dataRegion = buildOverviewDataRegion(payload);

  let next = replaceRegion(original, REGION_APP_JS, appJsRegion);
  next = replaceRegion(next, REGION_OVERVIEW_DATA, dataRegion);

  if (args.has('--check')) {
    if (prev === null) {
      console.error(
        `[overview] ❌ ${OUTPUT} 的 AUTO:${REGION_OVERVIEW_DATA} 缺失或无法解析；请先运行 pnpm sync:overview`,
      );
      process.exitCode = 1;
      return;
    }
    const appDiffers = extractRegion(original, REGION_APP_JS) !== appJsRegion;
    const dataDiffers = extractRegion(original, REGION_OVERVIEW_DATA) !== dataRegion;
    if (!appDiffers && !dataDiffers) {
      console.log(
        `[overview] ✅ ${OUTPUT} 两个自动标记区与当前源一致（源指纹 ${meta.sourcesDigest}）`,
      );
      return;
    }
    console.error(`[overview] ❌ ${OUTPUT} 与当前源不一致：`);
    if (appDiffers) {
      console.error(`  - AUTO:${REGION_APP_JS}：与 ${APP_JS} 当前内容不同（页面内联副本已过期）`);
    }
    if (dataDiffers) {
      const diffs = diffSummary(prevCore, nextCore);
      console.error(`  - AUTO:${REGION_OVERVIEW_DATA}：采集数据已变化（${diffs.length} 处）`);
      for (const d of diffs.slice(0, 40)) console.error(`      · ${d}`);
      if (diffs.length > 40) console.error(`      … 另有 ${diffs.length - 40} 处`);
    }
    console.error('修复方式：运行 pnpm sync:overview 重新同步。');
    process.exitCode = 1;
    return;
  }

  if (next === original) {
    console.log(`[overview] ✅ 无变化，${OUTPUT} 保持不变（源指纹 ${meta.sourcesDigest}）`);
    return;
  }

  writeFileSync(join(repoRoot, OUTPUT), next, 'utf8');
  console.log(
    `[overview] ✅ 已同步 ${OUTPUT}（${Buffer.byteLength(next, 'utf8')} 字节，源指纹 ${meta.sourcesDigest}${
      unchanged ? '，概览数据未变化（generatedAt 保持不变，仅重写标记区）' : ''
    }）`,
  );
}

try {
  main();
} catch (err) {
  console.error('[overview] ❌ 采集失败：', err);
  process.exitCode = 2;
}
