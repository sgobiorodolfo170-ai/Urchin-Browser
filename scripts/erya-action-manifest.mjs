/**
 * 二丫原子动作清单生成器（ALL-01 第 1 步：RPC 基线）
 *
 * 输入（真源，不在本脚本复述业务事实）：
 * - packages/ipc-contract/src/schemas/ipc-schema.ts：当前主 IPC 通道
 * - packages/ipc-contract/src/schemas/calendar.ts：日历专属合同通道
 * - docs/erya(二丫)/13-二丫全能力接入设计.md §2.2：160 条基线接入决定
 * - apps/desktop/src/main/erya/registry.ts：已登记二丫工具（当前均为 preview）
 *
 * 输出：
 * - docs/erya(二丫)/assets/action-manifest.json
 * - docs/erya(二丫)/assets/action-manifest-report.md
 *
 * 边界：本步只覆盖 RPC 面（主 IPC + 日历合同 + CUT-01 退役通道），
 * 不生成 NF 非 RPC、设置键、GenOffice Home/Editor、工作台动作；
 * 这些面在报告里列为 pending，不伪装成全量清单。
 *
 * 用法：node scripts/erya-action-manifest.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const IPC_SCHEMA = 'packages/ipc-contract/src/schemas/ipc-schema.ts';
const CALENDAR_SCHEMA = 'packages/ipc-contract/src/schemas/calendar.ts';
const DESIGN_DOC = 'docs/erya(二丫)/13-二丫全能力接入设计.md';
const REGISTRY = 'apps/desktop/src/main/erya/registry.ts';
const CHANGELOG = 'CHANGELOG.md';
const MANIFEST = 'docs/erya(二丫)/assets/action-manifest.json';
const REPORT = 'docs/erya(二丫)/assets/action-manifest-report.md';

/** 2026-12-05 相对设计文档 §2.2 新增的 32 个主 IPC 通道：ALL-01 首轮接入决定。 */
const NEW_CHANNEL_DECISIONS = {
  'tab.setPinned': {
    toolId: 'native.tab.setPinned',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '固定/取消固定标签；2026-12-05 新增通道，ALL-01 首轮决定',
  },
  'tab.setFrozen': {
    toolId: 'native.tab.setFrozen',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '冷冻/解冻标签；2026-12-05 新增通道，ALL-01 首轮决定',
  },
  'tab.moveToPane': {
    toolId: 'native.tab.moveToPane',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '同工作区内跨栏移动标签；2026-12-05 新增通道，ALL-01 首轮决定',
  },
  'tab.moveToWorkspace': {
    toolId: 'native.tab.moveToWorkspace',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '跨工作区移动标签且保留 webContents；无痕边界由主进程拒绝',
  },
  'tab.transferToPane': {
    toolId: 'native.tab.transferToPane',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '跨栏/跨工作区彻底移交（含 cookies 迁移）；2026-12-05 新增通道',
  },
  'tab.maintenance': {
    toolId: 'native.tab.maintenance',
    policy: 'H',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/tabs/register-handlers.ts',
    notes: '批量关闭/冷冻/解冻/释放；高风险管理动作',
  },
  'workspace.metrics': {
    toolId: 'native.workspace.metrics',
    policy: 'R',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '工作区内存/网络指标采样',
  },
  'workspace.icon.select': {
    toolId: 'native.workspace.icon.select',
    policy: 'W',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '选择并写入工作区图标文件',
  },
  'workspace.restoreTabs': {
    toolId: 'native.workspace.restoreTabs',
    policy: 'W',
    verificationTemplate: 'V-T',
    phase: 'E',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '懒恢复工作区待恢复标签',
  },
  'workspace.partitions.inspect': {
    toolId: 'native.workspace.partitions.inspect',
    policy: 'R',
    verificationTemplate: 'V-D',
    phase: 'F',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '分区维护只读检查',
  },
  'workspace.partitions.quarantine': {
    toolId: 'native.workspace.partitions.quarantine',
    policy: 'H',
    verificationTemplate: 'V-D',
    phase: 'F',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '隔离工作区分区；数据可恢复性要求高',
  },
  'workspace.partitions.restore': {
    toolId: 'native.workspace.partitions.restore',
    policy: 'H',
    verificationTemplate: 'V-D',
    phase: 'F',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '恢复被隔离分区',
  },
  'ui.splitLayout.get': {
    toolId: 'native.ui.splitLayout.get',
    policy: 'R',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '读取双栏布局状态',
  },
  'ui.splitLayout.set': {
    toolId: 'native.ui.splitLayout.set',
    policy: 'W',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '写入双栏布局状态',
  },
  'ui.sessionLayout.get': {
    toolId: 'native.ui.sessionLayout.get',
    policy: 'R',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '读取会话布局快照',
  },
  'ui.sessionLayout.set': {
    toolId: 'native.ui.sessionLayout.set',
    policy: 'W',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '写入会话布局快照',
  },
  'ui.pointer.centerInSidebar': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '内部指针移动协议，不注册模型工具',
  },
  'ui.statusbar.ball.menu': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '悬浮球原生菜单内部协议，不注册模型工具',
  },
  'ui.find.open': {
    toolId: 'native.ui.find.open',
    policy: 'N',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '打开页内查找',
  },
  'ui.find.query': {
    toolId: 'native.ui.find.query',
    policy: 'R',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '执行页内查找并返回命中信息',
  },
  'ui.find.close': {
    toolId: 'native.ui.find.close',
    policy: 'N',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '关闭页内查找',
  },
  'download.mediaState': {
    toolId: 'native.download.mediaState',
    policy: 'R',
    verificationTemplate: 'V-J',
    phase: 'E',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '媒体组件状态查询',
  },
  'download.installMedia': {
    toolId: 'native.download.installMedia',
    policy: 'H',
    verificationTemplate: 'V-S',
    phase: 'F',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '安装媒体下载组件（系统级安装）',
  },
  'download.close': {
    toolId: 'native.download.close',
    policy: 'N',
    verificationTemplate: 'V-J',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '关闭下载面板',
  },
  'download.open': {
    toolId: 'native.download.open',
    policy: 'N',
    verificationTemplate: 'V-J',
    phase: 'E',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '打开来源页的下载/资源面板',
  },
  'download.scan': {
    toolId: 'native.download.scan',
    policy: 'R',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '受控脚本探查页面资源，限量并带超时',
  },
  'download.preview': {
    toolId: 'native.download.preview',
    policy: 'R',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '资源缩略预览',
  },
  'download.start': {
    toolId: 'native.download.start',
    policy: 'W',
    verificationTemplate: 'V-J',
    phase: 'E',
    evidence: 'apps/desktop/src/main/downloads/resource-handlers.ts',
    notes: '批量下载所选资源（写文件）',
  },
  'backup.create': {
    toolId: 'native.backup.create',
    policy: 'W',
    verificationTemplate: 'V-F',
    phase: 'F',
    evidence: 'apps/desktop/src/main/backup/register-handlers.ts',
    notes: '创建本地备份文件',
  },
  'backup.restoreFromFile': {
    toolId: 'native.backup.restoreFromFile',
    policy: 'H',
    verificationTemplate: 'V-F',
    phase: 'F',
    evidence: 'apps/desktop/src/main/backup/register-handlers.ts',
    notes: '从文件恢复备份，覆盖前需确认',
  },
  'backup.restart': {
    toolId: 'native.backup.restart',
    policy: 'H',
    verificationTemplate: 'V-J',
    phase: 'F',
    evidence: 'apps/desktop/src/main/backup/register-handlers.ts',
    notes: '恢复后重启应用',
  },
  'mail.source.read': {
    toolId: 'native.mail.source.read',
    policy: 'R',
    verificationTemplate: 'V-M',
    phase: 'C',
    evidence: 'apps/desktop/src/main/mail/register-handlers.ts',
    notes: '读取原始邮件源码；外部内容按不可信数据处理',
  },
};

/** 已登记工具与设计表拟工具名不一致时的人工对应。 */
const REGISTERED_TOOL_ALIASES = {
  'N-mail.message.fetch': 'mail.read',
  'N-mail.message.send': 'mail.send',
  'N-page.extract': 'page.read',
  'N-bookmark.create': 'bookmark.create',
};

const PENDING_SURFACES = [
  'NF 非 RPC 动作（笔记/任务/画布/查看器/系统/DevTools/扩展等）',
  '23 个可见设置键的 read/update/reset 子动作',
  'GenOffice Home 91 个方法',
  'GenOffice Editor 能力矩阵',
  'Pi / DSH 工作台任务协议',
  'NF-ERYA-INPUT / BUBBLE / SETTINGS / DATA 增量',
];

const RESOURCE_SCOPE = {
  tab: 'workspace',
  window: 'window',
  workspace: 'profile',
  history: 'profile',
  bookmark: 'profile',
  settings: 'profile',
  ui: 'profile',
  download: 'profile',
  import: 'profile',
  backup: 'profile',
  dialog: 'window',
  file: 'profile',
  editor: 'profile',
  'file-association': 'profile',
  pihost: 'profile',
  dsh: 'profile',
  screenshot: 'profile',
  clipper: 'profile',
  page: 'workspace',
  translate: 'workspace',
  mail: 'profile',
  update: 'profile',
  runtime: 'profile',
  logs: 'profile',
  calendar: 'profile',
};

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), 'utf8');
}

/** 主 IPC 通道：只看 ipcSchema 顶层键（两空格缩进 + 引号）。 */
function parseChannels(source) {
  return [...source.matchAll(/^ {2}'([^']+)': \{/gm)].map((match) => match[1]);
}

/** 设计文档 §2.2 基线表：6 列，共 160 行。 */
function parseDesignRows(source) {
  return [
    ...source.matchAll(/^\| (N-[^ |]+)\s*\| `([^`]+)`\s*\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|/gm),
  ].map((match) => ({
    actionId: match[1].trim(),
    channel: match[2].trim(),
    decision: match[3].trim(),
    policy: match[4].trim(),
    verificationTemplate: match[5].trim(),
    phase: match[6].trim(),
  }));
}

/** registry.ts 的工具 ID：字面量 + `...([...] as const)` 数组。 */
function parseRegisteredTools(source) {
  const tools = new Set();
  for (const match of source.matchAll(/toolId:\s*'([^']+)'/g)) tools.add(match[1]);
  for (const match of source.matchAll(/\.\.\.\(\s*\[([\s\S]*?)\]\s*as const\s*\)/g)) {
    for (const item of match[1].matchAll(/'([^']+)'/g)) tools.add(item[1]);
  }
  return tools;
}

function parseAppVersion(source) {
  const rows = [...source.matchAll(/^\|\s*(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*\|/gm)];
  return rows.length > 0 ? rows[rows.length - 1][1] : 'unknown';
}

/** 设计表“拟工具或接入决定”列里，只有纯 ID 形态才作为 toolId。 */
function extractToolId(decision) {
  const first = decision.split(/[（(；;，,]/)[0].trim();
  return /^[a-z][a-zA-Z0-9_.-]*$/.test(first) ? first : null;
}

function callModeFor(policy, decision, status) {
  if (status === 'deprecated' || policy === 'I') return 'internal';
  if (policy === 'W') return 'approval';
  if (policy === 'H') return /接管|凭据|handoff/.test(decision) ? 'handoff' : 'approval';
  return 'auto';
}

function domainOf(channel) {
  return channel.split('.')[0];
}

function buildActions({ mainChannels, calendarChannels, designRows, registeredTools }) {
  const mainSet = new Set(mainChannels);
  const calendarSet = new Set(calendarChannels);
  const designByChannel = new Map(designRows.map((row) => [row.channel, row]));
  const actions = [];
  const coveredMain = new Set();
  const coveredCalendar = new Set();

  for (const row of designRows) {
    if (mainSet.has(row.channel)) {
      coveredMain.add(row.channel);
      const toolId = extractToolId(row.decision);
      const currentToolId = REGISTERED_TOOL_ALIASES[row.actionId] ?? null;
      actions.push(
        makeAction({
          ...row,
          sourceKind: 'rpc',
          contract: IPC_SCHEMA,
          decision: row.decision,
          evidence: DESIGN_DOC,
          notes: `设计文档 13 §2.2 基线行 ${row.actionId}`,
          origin: 'design-baseline',
          toolId,
          currentToolId: currentToolId ?? (toolId && registeredTools.has(toolId) ? toolId : null),
          status: 'implemented',
        }),
      );
      continue;
    }
    if (calendarSet.has(row.channel)) {
      coveredCalendar.add(row.channel);
      const toolId = extractToolId(row.decision);
      actions.push(
        makeAction({
          ...row,
          sourceKind: 'rpc-contract',
          contract: CALENDAR_SCHEMA,
          decision: row.decision,
          evidence: DESIGN_DOC,
          notes: `设计文档 13 §2.2 基线行 ${row.actionId}；通道现位于日历专属合同`,
          origin: 'design-baseline',
          toolId,
          currentToolId: toolId && registeredTools.has(toolId) ? toolId : null,
          status: 'implemented',
        }),
      );
      continue;
    }
    // 设计基线存在、当前主 IPC 与日历合同都不存在的通道：按 CUT-01 退役记录。
    actions.push(
      makeAction({
        ...row,
        sourceKind: 'rpc-retired',
        contract: IPC_SCHEMA,
        decision: row.decision,
        evidence: DESIGN_DOC,
        notes: `CUT-01 退役（2026-11-26 词法盘点）；原设计行 ${row.actionId}`,
        origin: 'retired',
        toolId: null,
        currentToolId: null,
        status: 'deprecated',
      }),
    );
  }

  for (const channel of mainChannels) {
    if (coveredMain.has(channel)) continue;
    const override = NEW_CHANNEL_DECISIONS[channel];
    if (!override) {
      throw new Error(`新增通道缺少 ALL-01 接入决定: ${channel}`);
    }
    const actionId = `N-${channel}`;
    actions.push(
      makeAction({
        actionId,
        channel,
        decision: override.toolId ?? '内部/兼容入口；不直接注册模型工具',
        policy: override.policy,
        verificationTemplate: override.verificationTemplate,
        phase: override.phase,
        sourceKind: 'rpc',
        contract: IPC_SCHEMA,
        evidence: override.evidence,
        notes: override.notes,
        origin: 'new-2026-12-05',
        toolId: override.toolId,
        currentToolId:
          override.toolId && registeredTools.has(override.toolId) ? override.toolId : null,
        status: 'implemented',
      }),
    );
  }

  for (const channel of calendarChannels) {
    if (coveredCalendar.has(channel)) continue;
    throw new Error(`日历通道缺少设计表接入决定: ${channel}`);
  }

  // 稳定输出：actionId 排序
  actions.sort((a, b) => a.actionId.localeCompare(b.actionId));
  return { actions, coveredMain, coveredCalendar };
}

function makeAction({
  actionId,
  channel,
  decision,
  policy,
  verificationTemplate,
  phase,
  sourceKind,
  contract,
  evidence,
  notes,
  origin,
  toolId,
  currentToolId,
  status,
}) {
  const callMode = callModeFor(policy, decision, status);
  const excluded = status === 'deprecated' || policy === 'I';
  const exclusionReason =
    status === 'deprecated'
      ? 'CUT-01 退役通道，不再作为模型工具候选'
      : policy === 'I'
        ? '内部协议/兼容入口，不注册模型工具'
        : null;
  return {
    actionId,
    name: channel,
    domain: domainOf(channel),
    sourceKind,
    contract,
    channel,
    evidence,
    decision,
    origin,
    policy,
    verificationTemplate,
    phase,
    callMode,
    capabilityStatus: status,
    toolId,
    currentToolId,
    toolStatus: currentToolId ? 'preview' : toolId ? 'planned' : 'none',
    resourceScope: RESOURCE_SCOPE[domainOf(channel)] ?? 'unknown',
    coverage: excluded ? 'excluded' : 'included',
    exclusionReason,
    detailStatus: 'template-only',
    preconditions: [],
    postconditions: [],
    cancelMode: 'unknown',
    compensation: 'unknown',
    receiptLookup: false,
    testId: null,
    testStatus: 'pending',
    lastVerifiedAt: null,
    notes,
  };
}

function countBy(items, key) {
  const out = {};
  for (const item of items) {
    const value = typeof key === 'function' ? key(item) : item[key];
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

function toSortedEntries(record) {
  return Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
}

function renderTable(rows) {
  if (rows.length === 0) return '（无）\n';
  const header =
    '| actionId | 通道 | 策略 | 调用模式 | toolId | 阶段 |\n| --- | --- | --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map(
        (row) =>
          `| ${row.actionId} | ${row.channel} | ${row.policy} | ${row.callMode} | ${row.toolId ?? '—'} | ${row.phase} |`,
      )
      .join('\n') +
    '\n'
  );
}

function main() {
  const mainChannels = parseChannels(read(IPC_SCHEMA));
  const calendarChannels = parseChannels(read(CALENDAR_SCHEMA));
  const designRows = parseDesignRows(read(DESIGN_DOC));
  const registeredTools = parseRegisteredTools(read(REGISTRY));
  const appVersion = parseAppVersion(read(CHANGELOG));

  if (designRows.length !== 160) {
    throw new Error(`设计文档 §2.2 基线行应为 160，实际 ${designRows.length}`);
  }

  const { actions } = buildActions({
    mainChannels,
    calendarChannels,
    designRows,
    registeredTools,
  });

  const mainCurrent = actions.filter(
    (action) => action.sourceKind === 'rpc' && action.capabilityStatus !== 'deprecated',
  );
  const calendarCurrent = actions.filter((action) => action.sourceKind === 'rpc-contract');
  if (mainCurrent.length !== mainChannels.length) {
    throw new Error(`主 IPC 覆盖不完整: ${mainCurrent.length}/${mainChannels.length}`);
  }
  if (calendarCurrent.length !== calendarChannels.length) {
    throw new Error(`日历合同覆盖不完整: ${calendarCurrent.length}/${calendarChannels.length}`);
  }

  const included = actions.filter((action) => action.coverage === 'included');
  const newChannelRows = actions.filter((action) => action.origin === 'new-2026-12-05');
  const unmappedTools = [...registeredTools]
    .filter((toolId) => !actions.some((action) => action.currentToolId === toolId))
    .sort();

  const manifest = {
    schemaVersion: 1,
    manifestVersion: '0.1.0',
    generatedBy: 'scripts/erya-action-manifest.mjs',
    baseline: {
      appVersion,
      platforms: ['win32'],
      platformNote: '首轮基线按 Win32 记录；其他平台待 availabilityProbe 验证',
      mainIpcChannels: mainChannels.length,
      calendarChannels: calendarChannels.length,
      designBaselineRows: designRows.length,
      designBaselineCommit: 'b9907202a68b4fb548169352aceb18ce25c79f9e',
    },
    scope: {
      covered: ['rpc', 'rpc-contract', 'rpc-retired'],
      pending: PENDING_SURFACES,
      unmappedRegisteredTools: unmappedTools,
    },
    statusMeaning: {
      implemented: '应用内动作已实现；不等于已注册为二丫工具或已验收',
      verified: '已按逐动作验收通过',
      unsupported: '明确不支持自动执行，需人工接管',
      deprecated: '已退役，不再作为工具候选',
    },
    coverage: {
      totalRows: actions.length,
      included: included.length,
      excluded: actions.length - included.length,
      unknown: actions.filter((action) => action.capabilityStatus === 'unknown').length,
      verified: actions.filter((action) => action.capabilityStatus === 'verified').length,
      handoff: included.filter((action) => action.callMode === 'handoff').length,
      registeredTools: included.filter((action) => action.toolStatus === 'preview').length,
      plannedTools: included.filter((action) => action.toolStatus === 'planned').length,
      noTool: included.filter((action) => action.toolStatus === 'none').length,
    },
    actions,
  };

  mkdirSync(resolve(repoRoot, dirname(MANIFEST)), { recursive: true });
  writeFileSync(resolve(repoRoot, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');

  const policyCounts = toSortedEntries(countBy(included, 'policy'));
  const phaseCounts = toSortedEntries(countBy(included, 'phase'));
  const statusCounts = toSortedEntries(countBy(actions, 'capabilityStatus'));
  const toolStatusCounts = toSortedEntries(countBy(included, 'toolStatus'));

  const report = [
    '# 二丫原子动作清单 · RPC 基线报告（ALL-01 第 1 步）',
    '',
    '> 生成器：`scripts/erya-action-manifest.mjs`；清单：`action-manifest.json`。',
    `> 基线：${appVersion} · 主 IPC ${mainChannels.length} 通道 · 日历合同 ${calendarChannels.length} 通道 · 设计基线 ${designRows.length} 行。`,
    '> 本报告只覆盖 RPC 面；NF 非 RPC、设置键、GenOffice、工作台尚未展开，不能当作全量覆盖。',
    '',
    '## 1. 覆盖概览',
    '',
    '| 指标 | 数值 | 说明 |',
    '| --- | --- | --- |',
    `| 清单总行 | ${actions.length} | 含退役通道 |`,
    `| U 分母候选 | ${included.length} | 排除内部 I 与退役通道 |`,
    `| 已登记工具（preview） | ${manifest.coverage.registeredTools} | registry.ts 当前 ${registeredTools.size} 个工具中已映射的动作 |`,
    `| 计划工具 | ${manifest.coverage.plannedTools} | 有拟 toolId，尚未登记 |`,
    `| 无工具（含交接/受控分支） | ${manifest.coverage.noTool} | 需领域适配或人工接管 |`,
    `| 已验收 V | ${manifest.coverage.verified} | 尚无逐动作验收，不发布覆盖率比例 |`,
    `| 仅人工交接 H | ${manifest.coverage.handoff} | 不计入自动覆盖 |`,
    `| unknown | ${manifest.coverage.unknown} | RPC 面已清零；字段级细节见下方限制 |`,
    '',
    '## 2. 分布',
    '',
    '| 维度 | 分布 |',
    '| --- | --- |',
    `| 策略 | ${policyCounts.map(([k, v]) => `${k}:${v}`).join(' · ')} |`,
    `| 阶段 | ${phaseCounts.map(([k, v]) => `${k}:${v}`).join(' · ')} |`,
    `| 能力状态 | ${statusCounts.map(([k, v]) => `${k}:${v}`).join(' · ')} |`,
    `| 工具状态 | ${toolStatusCounts.map(([k, v]) => `${k}:${v}`).join(' · ')} |`,
    '',
    '## 3. 2026-12-05 新增通道的首轮决定',
    '',
    '以下通道不在设计文档 §2.2 的 160 行基线内，按当前源码补齐接入决定；均尚未登记为二丫工具。',
    '',
    renderTable(newChannelRows),
    '## 4. 待展开面（不计入本报告分母）',
    '',
    ...PENDING_SURFACES.map((item) => `- ${item}`),
    '',
    '## 5. 已登记但尚未映射到 RPC 动作的工具',
    '',
    '这些工具属于 NF 领域动作或设计表未列的新工具，需在 ALL-01 后续步骤补齐 actionId：',
    '',
    ...(unmappedTools.length > 0 ? unmappedTools.map((tool) => `- ${tool}`) : ['（无）']),
    '',
    '## 6. 当前限制（不能宣称 ALL-01 完成）',
    '',
    '- 前置/后置条件、取消/补偿、回执查询、测试 ID 与最近验证记录仍为 `template-only`/`pending`。',
    '- 动作名暂用通道名，尚未做业务语义命名与别名归并。',
    '- 资源归属按领域默认值推导，需逐动作核验（尤其跨工作区/无痕边界）。',
    '- 检查脚本尚未接入 `pnpm verify` 硬门禁；本报告不提供 0/100 等猜测覆盖率。',
    '',
  ].join('\n');

  writeFileSync(resolve(repoRoot, REPORT), report);

  console.log(
    `[erya-actions] 生成 ${actions.length} 行动作（U=${included.length}，已登记工具=${manifest.coverage.registeredTools}，新增通道=${newChannelRows.length}）`,
  );
  console.log(`[erya-actions] 输出 ${MANIFEST}`);
  console.log(`[erya-actions] 输出 ${REPORT}`);
  if (!existsSync(resolve(repoRoot, MANIFEST))) throw new Error('manifest 写入失败');
}

main();
