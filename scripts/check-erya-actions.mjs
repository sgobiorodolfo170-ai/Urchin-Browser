/**
 * 二丫原子动作清单检查器（ALL-01）
 *
 * 校验 docs/erya(二丫)/assets/action-manifest.json：
 * - 字段/枚举完整性，actionId 唯一
 * - 主 IPC 与日历合同通道全覆盖（当前 RPC 面）
 * - 退役通道不得再出现在当前合同
 * - 内部 I / 退役行不得注册模型工具
 * - 覆盖率统计与清单一致
 *
 * 默认模式：结构错误即失败；字段级细节（testId/前置后置等）待补齐只警告。
 * --final：ALL-01 出口门禁——仍有 pending 面、unknown 或未关联 testId 时失败。
 *
 * 用法：node scripts/check-erya-actions.mjs [--final]
 * 退出码：0 通过；1 失败。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'docs/erya(二丫)/assets/action-manifest.json';
const DESIGN_DOC = 'docs/erya(二丫)/13-二丫全能力接入设计.md';
const GENOFFICE_HANDLERS = 'apps/desktop/src/main/genoffice/home-handlers.ts';
const GENOFFICE_PATHS = 'apps/desktop/src/main/genoffice/paths.ts';
const GENOFFICE_EDITOR_OPERATIONS = ['readSelection', 'edit', 'save', 'export', 'undo'];
const IPC_SCHEMA = 'packages/ipc-contract/src/schemas/ipc-schema.ts';
const CALENDAR_SCHEMA = 'packages/ipc-contract/src/schemas/calendar.ts';

const FINAL = process.argv.includes('--final');

const POLICY = new Set(['R', 'N', 'W', 'H', 'I']);
const CALL_MODE = new Set(['auto', 'approval', 'handoff', 'internal']);
const CAPABILITY_STATUS = new Set([
  'unknown',
  'planned',
  'implemented',
  'verified',
  'unsupported',
  'deprecated',
]);
const TOOL_STATUS = new Set(['none', 'planned', 'preview', 'registered', 'verified']);
const COVERAGE = new Set(['included', 'excluded']);
const SOURCE_KIND = new Set(['rpc', 'rpc-contract', 'rpc-retired', 'non-rpc']);
const ORIGIN = new Set([
  'design-baseline',
  'new-2026-12-05',
  'retired',
  'design-nf',
  'design-settings',
  'design-genoffice-home',
  'design-genoffice-editor',
  'design-erya-input',
  'design-erya-bubble',
  'design-erya-settings',
  'design-erya-data',
  'design-workbench',
  'design-web',
]);
const RESOURCE_SCOPE = new Set(['profile', 'workspace', 'window', 'tab', 'unknown']);

const failures = [];
const warnings = [];
const fail = (message) => failures.push(message);
const warn = (message) => warnings.push(message);

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), 'utf8');
}

function parseChannels(source) {
  return [...source.matchAll(/^ {2}'([^']+)': \{/gm)].map((match) => match[1]);
}

function parseSettingsRows(source) {
  return [
    ...source.matchAll(/^\| NF-SETTINGS\/([a-zA-Z0-9.]+)\s*\| ([^|]+)\| ([^|]+)\| ([^|]+)\|/gm),
  ].map((match) => ({
    key: match[1].trim(),
    source: match[2].trim(),
    policy: match[3].trim().split('；')[0].trim(),
    phase: match[4].trim(),
  }));
}

function parseGenofficeHomeRows(source) {
  return [
    ...source.matchAll(
      /^\| NF-GENOFFICE-HOME\/([a-zA-Z0-9._]+)\s*\| ([^|]+)\| ([^|]+)\| ([^|]+)\|/gm,
    ),
  ].map((match) => ({
    method: match[1].trim(),
    judgment: match[2].trim(),
    decision: match[3].trim(),
    verify: match[4].trim(),
  }));
}

function parseGenofficeSourceMethods(source) {
  return [...source.matchAll(/case '([^']+)'/g)].map((match) => match[1]);
}

function parseGenofficeEditorKinds(source) {
  const block = source.match(/export const GENOFFICE_KINDS = \[([\s\S]*?)\] as const/);
  if (!block) return [];
  return [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

function requireString(action, field, index) {
  const value = action?.[field];
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`actions[${index}] 缺少非空字符串字段 ${field}（${action?.actionId ?? '无 actionId'}）`);
    return '';
  }
  return value;
}

function checkPath(action, field, index) {
  const value = requireString(action, field, index);
  if (!value) return;
  if (!existsSync(resolve(repoRoot, value))) {
    fail(`actions[${index}] ${field} 路径不存在: ${value}`);
  }
}

function main() {
  const manifestPath = resolve(repoRoot, MANIFEST);
  if (!existsSync(manifestPath)) {
    console.error(`[erya-actions-check] ❌ 清单不存在: ${MANIFEST}`);
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.schemaVersion !== 1) fail(`schemaVersion 应为 1，实际 ${manifest.schemaVersion}`);
  if (!Array.isArray(manifest.actions)) {
    console.error('[erya-actions-check] ❌ actions 不是数组');
    process.exit(1);
  }

  const mainChannels = new Set(parseChannels(read(IPC_SCHEMA)));
  const calendarChannels = new Set(parseChannels(read(CALENDAR_SCHEMA)));
  const seenActionIds = new Set();
  const seenChannels = new Map();
  const coveredMain = new Set();
  const coveredCalendar = new Set();

  manifest.actions.forEach((action, index) => {
    const actionId = requireString(action, 'actionId', index);
    if (actionId) {
      if (seenActionIds.has(actionId)) fail(`actionId 重复: ${actionId}`);
      seenActionIds.add(actionId);
    }

    for (const field of [
      'name',
      'domain',
      'sourceKind',
      'contract',
      'evidence',
      'decision',
      'policy',
      'verificationTemplate',
      'phase',
      'callMode',
      'capabilityStatus',
      'toolStatus',
      'coverage',
    ]) {
      requireString(action, field, index);
    }
    checkPath(action, 'contract', index);
    checkPath(action, 'evidence', index);
    if (action.testId && !action.testId.startsWith('planned:')) {
      if (!existsSync(resolve(repoRoot, action.testId))) {
        fail(`${actionId}: testId 测试文件不存在: ${action.testId}`);
      }
    }
    if (!['template-derived', 'complete'].includes(action.detailStatus)) {
      fail(`${actionId}: detailStatus 必须为 template-derived 或 complete`);
    }
    if (!['existing', 'planned', 'pending'].includes(action.testStatus)) {
      fail(`${actionId}: testStatus 非法 ${action.testStatus}`);
    }

    if (!SOURCE_KIND.has(action.sourceKind))
      fail(`${actionId}: sourceKind 非法 ${action.sourceKind}`);
    if (action.sourceKind === 'non-rpc') {
      if (action.channel !== null) fail(`${actionId}: non-rpc 行 channel 必须为 null`);
      requireString(action, 'operation', index);
    } else {
      requireString(action, 'channel', index);
    }
    if (!ORIGIN.has(action.origin)) fail(`${actionId}: origin 非法 ${action.origin}`);
    if (!POLICY.has(action.policy)) fail(`${actionId}: policy 非法 ${action.policy}`);
    if (!CALL_MODE.has(action.callMode)) fail(`${actionId}: callMode 非法 ${action.callMode}`);
    if (!CAPABILITY_STATUS.has(action.capabilityStatus)) {
      fail(`${actionId}: capabilityStatus 非法 ${action.capabilityStatus}`);
    }
    if (!TOOL_STATUS.has(action.toolStatus))
      fail(`${actionId}: toolStatus 非法 ${action.toolStatus}`);
    if (!COVERAGE.has(action.coverage)) fail(`${actionId}: coverage 非法 ${action.coverage}`);
    if (!RESOURCE_SCOPE.has(action.resourceScope)) {
      fail(`${actionId}: resourceScope 非法 ${action.resourceScope}`);
    }

    if (action.channel !== null) {
      const channelKey = `${action.contract}::${action.channel}`;
      if (seenChannels.has(channelKey)) {
        fail(
          `同一合同通道重复登记: ${channelKey}（${seenChannels.get(channelKey)} / ${actionId}）`,
        );
      }
      seenChannels.set(channelKey, actionId);
    }

    if (action.sourceKind === 'rpc') {
      if (!mainChannels.has(action.channel)) {
        fail(`${actionId}: sourceKind=rpc 但主 IPC 无通道 ${action.channel}`);
      } else if (action.capabilityStatus !== 'deprecated') {
        coveredMain.add(action.channel);
      }
    } else if (action.sourceKind === 'rpc-contract') {
      if (!calendarChannels.has(action.channel)) {
        fail(`${actionId}: sourceKind=rpc-contract 但日历合同无通道 ${action.channel}`);
      } else {
        coveredCalendar.add(action.channel);
      }
    } else if (action.sourceKind === 'rpc-retired') {
      if (mainChannels.has(action.channel) || calendarChannels.has(action.channel)) {
        fail(`${actionId}: 标记退役但通道仍存在于当前合同: ${action.channel}`);
      }
      if (action.capabilityStatus !== 'deprecated') {
        fail(`${actionId}: 退役行 capabilityStatus 必须为 deprecated`);
      }
    }

    if (action.policy === 'I') {
      if (action.callMode !== 'internal') fail(`${actionId}: 内部 I 行 callMode 必须为 internal`);
      if (action.toolId !== null) fail(`${actionId}: 内部 I 行不得注册 toolId`);
      if (action.coverage !== 'excluded') fail(`${actionId}: 内部 I 行必须排除出覆盖分母`);
    }
    if (action.capabilityStatus === 'deprecated') {
      if (action.coverage !== 'excluded') fail(`${actionId}: 退役行必须排除出覆盖分母`);
      if (!action.exclusionReason) fail(`${actionId}: 退役行必须写明 exclusionReason`);
      if (action.toolId !== null) fail(`${actionId}: 退役行不得保留 toolId`);
    }
    if (action.coverage === 'excluded' && !action.exclusionReason) {
      fail(`${actionId}: excluded 行必须写明 exclusionReason`);
    }
    if (action.coverage === 'included' && action.exclusionReason) {
      fail(`${actionId}: included 行不应有 exclusionReason`);
    }
    if (action.toolId === null) {
      if (action.toolStatus !== 'none') fail(`${actionId}: toolId=null 时 toolStatus 必须为 none`);
    } else if (action.toolStatus === 'none') {
      fail(`${actionId}: 有 toolId 时 toolStatus 不能为 none`);
    }
    if (action.currentToolId !== null) {
      if (!['preview', 'registered', 'verified'].includes(action.toolStatus)) {
        fail(`${actionId}: 有 currentToolId 时 toolStatus 必须为 preview/registered/verified`);
      }
      if (!action.toolId) fail(`${actionId}: 有 currentToolId 时必须有目标 toolId`);
    }
    if (action.capabilityStatus === 'verified') {
      if (!action.testId) fail(`${actionId}: verified 行必须有 testId`);
      if (!action.lastVerifiedAt) fail(`${actionId}: verified 行必须有 lastVerifiedAt`);
    }

    if (action.capabilityStatus === 'unknown') warn(`${actionId}: capabilityStatus 仍为 unknown`);
  });

  for (const channel of mainChannels) {
    if (!coveredMain.has(channel)) fail(`主 IPC 通道未登记接入决定: ${channel}`);
  }
  for (const channel of calendarChannels) {
    if (!coveredCalendar.has(channel)) fail(`日历合同通道未登记接入决定: ${channel}`);
  }

  // 可见设置键：23 个键 × read/update/reset，禁止表外 key。
  const settingsRows = parseSettingsRows(read(DESIGN_DOC));
  if (settingsRows.length !== 23) {
    fail(`设计文档 §2.4 可见设置键应为 23，实际 ${settingsRows.length}`);
  }
  const allowedSettingsIds = new Set();
  for (const row of settingsRows) {
    for (const operation of ['read', 'update', 'reset']) {
      const id = `NF-SETTINGS/${row.key}/${operation}`;
      allowedSettingsIds.add(id);
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`设置键 ${row.key} 缺少 ${operation} 动作`);
        continue;
      }
      const expectedPolicy = operation === 'read' ? 'R' : row.policy;
      if (action.policy !== expectedPolicy) {
        fail(`${id}: policy 应为 ${expectedPolicy}，实际 ${action.policy}`);
      }
      if (action.verificationTemplate !== 'V-S') {
        fail(`${id}: 核验模板应为 V-S，实际 ${action.verificationTemplate}`);
      }
      if (action.phase !== row.phase) {
        fail(`${id}: phase 应为 ${row.phase}，实际 ${action.phase}`);
      }
      if (action.sourceKind !== 'non-rpc') fail(`${id}: 设置键动作必须为 non-rpc`);
      if (!action.toolId) fail(`${id}: 设置键动作必须登记拟 toolId`);
    }
  }
  for (const action of manifest.actions.filter((item) =>
    item.actionId.startsWith('NF-SETTINGS/'),
  )) {
    if (!allowedSettingsIds.has(action.actionId)) {
      fail(`设置动作不在设计表 §2.4 已登记键内: ${action.actionId}`);
    }
  }

  // GenOffice Home：设计表 91 方法与源码 switch 必须一一对应，桩不得注册工具。
  const genofficeRows = parseGenofficeHomeRows(read(DESIGN_DOC));
  const sourceMethods = parseGenofficeSourceMethods(read(GENOFFICE_HANDLERS));
  if (genofficeRows.length !== 91) {
    fail(`设计文档 §2.5 GenOffice Home 方法应为 91，实际 ${genofficeRows.length}`);
  }
  const docMethodSet = new Set(genofficeRows.map((row) => row.method));
  const sourceMethodSet = new Set(sourceMethods);
  for (const method of sourceMethodSet) {
    if (!docMethodSet.has(method)) fail(`GenOffice Home 源码方法未登记到设计表: ${method}`);
  }
  for (const method of docMethodSet) {
    if (!sourceMethodSet.has(method)) fail(`GenOffice Home 设计方法已不在源码 switch: ${method}`);
  }
  const allowedGenofficeIds = new Set();
  let genofficeStubCount = 0;
  for (const row of genofficeRows) {
    const id = `NF-GENOFFICE-HOME/${row.method}`;
    allowedGenofficeIds.add(id);
    const action = manifest.actions.find((item) => item.actionId === id);
    if (!action) {
      fail(`GenOffice Home 方法缺少动作登记: ${row.method}`);
      continue;
    }
    const isStub = /桩|未实现|固定默认/.test(row.judgment);
    if (isStub) {
      genofficeStubCount += 1;
      if (action.policy !== 'I') fail(`${id}: 兼容桩 policy 必须为 I`);
      if (action.capabilityStatus !== 'unsupported') {
        fail(`${id}: 兼容桩 capabilityStatus 必须为 unsupported`);
      }
      if (action.coverage !== 'excluded') fail(`${id}: 兼容桩必须排除出覆盖分母`);
      if (action.toolId !== null) fail(`${id}: 兼容桩不得注册 toolId`);
      if (!action.exclusionReason) fail(`${id}: 兼容桩必须写明 exclusionReason`);
    } else {
      if (action.coverage !== 'included') fail(`${id}: 真实方法必须进入覆盖分母`);
      if (!action.toolId) fail(`${id}: 真实方法必须登记拟 toolId`);
      if (action.capabilityStatus !== 'implemented') {
        fail(`${id}: 真实方法 capabilityStatus 应为 implemented`);
      }
      if (action.verificationTemplate === '') fail(`${id}: 真实方法必须有核验模板`);
    }
    if (action.phase !== 'G') fail(`${id}: GenOffice Home 方法 phase 应为 G`);
  }
  for (const action of manifest.actions.filter((item) =>
    item.actionId.startsWith('NF-GENOFFICE-HOME/'),
  )) {
    if (!allowedGenofficeIds.has(action.actionId)) {
      fail(`GenOffice Home 动作不在设计表 §2.5 方法集合内: ${action.actionId}`);
    }
  }
  const genofficeRealCount = genofficeRows.length - genofficeStubCount;
  if (manifest.baseline?.genofficeHomeMethods !== genofficeRows.length) {
    fail('baseline.genofficeHomeMethods 与设计表方法数不一致');
  }
  if (manifest.baseline?.genofficeHomeStubs !== genofficeStubCount) {
    fail('baseline.genofficeHomeStubs 与设计表桩数量不一致');
  }
  if (manifest.baseline?.genofficeHomeReal !== genofficeRealCount) {
    fail('baseline.genofficeHomeReal 与设计表真实方法数不一致');
  }

  // GenOffice Editor：六编辑器 × 五操作，全部 planned，能力探测前不得标记可用。
  const editorKinds = parseGenofficeEditorKinds(read(GENOFFICE_PATHS));
  if (editorKinds.length !== 6) {
    fail(`GENOFFICE_KINDS 六编辑器应为 6，实际 ${editorKinds.length}`);
  }
  const allowedEditorIds = new Set();
  for (const kind of editorKinds) {
    for (const operation of GENOFFICE_EDITOR_OPERATIONS) {
      const id = `NF-GENOFFICE-EDITOR/${kind}/${operation}`;
      allowedEditorIds.add(id);
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`GenOffice Editor 缺少动作: ${id}`);
        continue;
      }
      const expectedPolicy = operation === 'readSelection' ? 'R' : 'W';
      if (action.policy !== expectedPolicy) {
        fail(`${id}: policy 应为 ${expectedPolicy}，实际 ${action.policy}`);
      }
      if (action.verificationTemplate !== 'V-F') {
        fail(`${id}: 核验模板应为 V-F，实际 ${action.verificationTemplate}`);
      }
      if (action.phase !== 'G') fail(`${id}: GenOffice Editor phase 应为 G`);
      if (action.capabilityStatus !== 'planned') {
        fail(`${id}: 能力探测前 capabilityStatus 必须为 planned`);
      }
      if (action.coverage !== 'included') fail(`${id}: planned 动作应保留在覆盖分母`);
      if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
      if (action.toolStatus !== 'planned') fail(`${id}: toolStatus 应为 planned`);
    }
  }
  for (const action of manifest.actions.filter((item) =>
    item.actionId.startsWith('NF-GENOFFICE-EDITOR/'),
  )) {
    if (!allowedEditorIds.has(action.actionId)) {
      fail(`GenOffice Editor 动作不在六编辑器矩阵内: ${action.actionId}`);
    }
  }
  if (manifest.baseline?.genofficeEditorKinds !== editorKinds.length) {
    fail('baseline.genofficeEditorKinds 与源码编辑器数不一致');
  }
  if (manifest.baseline?.genofficeEditorOperations !== GENOFFICE_EDITOR_OPERATIONS.length) {
    fail('baseline.genofficeEditorOperations 与操作数不一致');
  }
  if (
    manifest.baseline?.genofficeEditorActions !==
    editorKinds.length * GENOFFICE_EDITOR_OPERATIONS.length
  ) {
    fail('baseline.genofficeEditorActions 与矩阵动作数不一致');
  }

  // NF 其余领域：设计文档 §2.3 的七个父项必须逐动作落地。
  const NF_REMAINING_EXPECTED = {
    'NF-NOTE-UI': ['setMode', 'expandNotebook', 'resizePanes'],
    'NF-LAYOUT': [
      'openPanel',
      'closePanel',
      'resizeSidebar',
      'reorderSidebar',
      'setTheme',
      'expandStatusbar',
      'collapseStatusbar',
    ],
    'NF-PAGE-UI': [
      'copySelection',
      'pasteSelection',
      'findText',
      'zoomIn',
      'zoomOut',
      'resetZoom',
      'savePage',
      'scroll',
    ],
    'NF-VIEWER': [
      'openSibling',
      'playMedia',
      'pauseMedia',
      'seekMedia',
      'setVolume',
      'findInDocument',
      'openEditor',
      'save',
      'saveAs',
      'recoverDraft',
      'discardDraft',
    ],
    'NF-SYSTEM': [
      'minimizeToTray',
      'restoreFromTray',
      'quit',
      'changeDataDirectory',
      'importCookies',
    ],
    'NF-DEVTOOLS': ['openNative', 'closeNative', 'focusNative'],
    'NF-EXTENSION': ['list', 'load', 'unload', 'enable', 'disable'],
  };
  const allowedNfRemainingIds = new Set();
  let nfRemainingCount = 0;
  for (const [parent, operations] of Object.entries(NF_REMAINING_EXPECTED)) {
    for (const operation of operations) {
      const id = `${parent}/${operation}`;
      allowedNfRemainingIds.add(id);
      nfRemainingCount += 1;
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`NF 其余领域缺少动作: ${id}`);
        continue;
      }
      if (action.sourceKind !== 'non-rpc') fail(`${id}: 必须为 non-rpc`);
      if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
      if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
      if (action.capabilityStatus !== 'implemented') {
        fail(`${id}: 当前 UI/领域动作应标记 implemented`);
      }
      if (!action.phase) fail(`${id}: 必须登记阶段`);
    }
  }
  for (const action of manifest.actions) {
    if (
      !Object.keys(NF_REMAINING_EXPECTED).some((parent) => action.actionId.startsWith(`${parent}/`))
    ) {
      continue;
    }
    if (!allowedNfRemainingIds.has(action.actionId)) {
      fail(`NF 其余领域动作不在设计表 §2.3 集合内: ${action.actionId}`);
    }
  }
  const nfDomainActions = manifest.actions.filter((action) => action.origin === 'design-nf').length;
  if (manifest.baseline?.nfDomainActions !== nfDomainActions) {
    fail('baseline.nfDomainActions 与 design-nf 动作数不一致');
  }

  // NF-ERYA 输入/双气泡与 Pi/DSH 工作台：按设计增量逐动作核对。
  const ERYA_INPUT_EXPECTED = [
    'enterMode',
    'exitMode',
    'addContext',
    'removeContext',
    'addAttachment',
    'removeAttachment',
    'send',
    'openExpandedEditor',
  ];
  const ERYA_BUBBLE_ROLES = ['user', 'assistant'];
  const ERYA_BUBBLE_OPS = ['show', 'hide', 'move', 'resetPosition'];
  const WORKBENCH_EXPECTED = {
    pi: ['open', 'status', 'submitTask', 'getTask', 'cancelTask', 'collectResult'],
    dsh: ['open', 'status', 'submitTask', 'getTask', 'cancelTask', 'collectResult'],
  };
  const allowedEryaIds = new Set();
  for (const operation of ERYA_INPUT_EXPECTED) {
    const id = `NF-ERYA-INPUT/${operation}`;
    allowedEryaIds.add(id);
    const action = manifest.actions.find((item) => item.actionId === id);
    if (!action) {
      fail(`NF-ERYA 输入缺少动作: ${id}`);
      continue;
    }
    if (action.sourceKind !== 'non-rpc') fail(`${id}: 必须为 non-rpc`);
    if (action.phase !== 'A') fail(`${id}: ERYA 输入 phase 应为 A`);
    if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
    if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
    if (action.capabilityStatus !== 'implemented') {
      fail(`${id}: 当前输入动作应标记 implemented`);
    }
  }
  for (const role of ERYA_BUBBLE_ROLES) {
    for (const operation of ERYA_BUBBLE_OPS) {
      const id = `NF-ERYA-BUBBLE/${role}.${operation}`;
      allowedEryaIds.add(id);
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`NF-ERYA 双气泡缺少动作: ${id}`);
        continue;
      }
      if (action.phase !== 'A') fail(`${id}: 双气泡 phase 应为 A`);
      if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
      if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
      if (action.capabilityStatus !== 'implemented') {
        fail(`${id}: 当前气泡动作应标记 implemented`);
      }
    }
  }
  for (const operation of ['selectSession', 'restoreMessage']) {
    const id = `NF-ERYA-BUBBLE/${operation}`;
    allowedEryaIds.add(id);
    if (!manifest.actions.some((item) => item.actionId === id)) {
      fail(`NF-ERYA 双气泡缺少动作: ${id}`);
    }
  }
  for (const [kind, operations] of Object.entries(WORKBENCH_EXPECTED)) {
    for (const operation of operations) {
      const id = `NF-WORKBENCH/${kind}.${operation}`;
      allowedEryaIds.add(id);
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`工作台缺少动作: ${id}`);
        continue;
      }
      if (action.phase !== 'G') fail(`${id}: 工作台 phase 应为 G`);
      if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
      if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
      const expectedStatus = ['open', 'status'].includes(operation) ? 'implemented' : 'planned';
      if (action.capabilityStatus !== expectedStatus) {
        fail(`${id}: 能力状态应为 ${expectedStatus}`);
      }
    }
  }
  for (const action of manifest.actions) {
    if (
      !action.actionId.startsWith('NF-ERYA-INPUT/') &&
      !action.actionId.startsWith('NF-ERYA-BUBBLE/') &&
      !action.actionId.startsWith('NF-WORKBENCH/')
    ) {
      continue;
    }
    if (!allowedEryaIds.has(action.actionId)) {
      fail(`ERYA/工作台动作不在设计增量集合内: ${action.actionId}`);
    }
  }
  if (manifest.baseline?.eryaInputActions !== ERYA_INPUT_EXPECTED.length) {
    fail('baseline.eryaInputActions 与输入动作数不一致');
  }
  if (manifest.baseline?.eryaBubbleRoles !== ERYA_BUBBLE_ROLES.length) {
    fail('baseline.eryaBubbleRoles 与角色数不一致');
  }
  if (
    manifest.baseline?.eryaBubbleActions !==
    ERYA_BUBBLE_ROLES.length * ERYA_BUBBLE_OPS.length + 2
  ) {
    fail('baseline.eryaBubbleActions 与气泡动作数不一致');
  }
  if (manifest.baseline?.workbenchKinds !== Object.keys(WORKBENCH_EXPECTED).length) {
    fail('baseline.workbenchKinds 与工作台数不一致');
  }
  if (manifest.baseline?.workbenchActions !== Object.keys(WORKBENCH_EXPECTED).length * 6) {
    fail('baseline.workbenchActions 与工作台动作数不一致');
  }

  // NF-ERYA 设置/数据：双气泡字段、七个设置分区与数据管理逐动作核对。
  const ERYA_BUBBLE_SETTING_ROLES = ['user', 'assistant'];
  const ERYA_BUBBLE_SETTING_FIELDS = ['size', 'duration'];
  const ERYA_SETTINGS_SECTIONS = [
    'model',
    'permission',
    'memory',
    'task',
    'budget',
    'notification',
    'data',
  ];
  const ERYA_DATA_OPS = ['resolveRoot', 'usage', 'clearMessages', 'migrate', 'backup', 'restore'];
  const allowedEryaSettingsIds = new Set();
  for (const role of ERYA_BUBBLE_SETTING_ROLES) {
    for (const field of ERYA_BUBBLE_SETTING_FIELDS) {
      for (const operation of ['read', 'update', 'reset']) {
        const id = `NF-ERYA-SETTINGS/bubble.${role}.${field}.${operation}`;
        allowedEryaSettingsIds.add(id);
        const action = manifest.actions.find((item) => item.actionId === id);
        if (!action) {
          fail(`ERYA 气泡设置缺少动作: ${id}`);
          continue;
        }
        if (action.phase !== 'A') fail(`${id}: 设置动作 phase 应为 A`);
        if (action.capabilityStatus !== 'planned') fail(`${id}: 设置动作应为 planned`);
        if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
        if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
      }
    }
  }
  for (const section of ERYA_SETTINGS_SECTIONS) {
    for (const operation of ['read', 'update', 'reset']) {
      const id = `NF-ERYA-SETTINGS/${section}.${operation}`;
      allowedEryaSettingsIds.add(id);
      const action = manifest.actions.find((item) => item.actionId === id);
      if (!action) {
        fail(`ERYA 设置分区缺少动作: ${id}`);
        continue;
      }
      if (action.phase !== 'A') fail(`${id}: 设置动作 phase 应为 A`);
      if (action.capabilityStatus !== 'planned') fail(`${id}: 设置动作应为 planned`);
      if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
      if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
    }
  }
  for (const operation of ERYA_DATA_OPS) {
    const id = `NF-ERYA-DATA/${operation}`;
    allowedEryaSettingsIds.add(id);
    const action = manifest.actions.find((item) => item.actionId === id);
    if (!action) {
      fail(`ERYA 数据管理缺少动作: ${id}`);
      continue;
    }
    if (action.phase !== 'A') fail(`${id}: 数据动作 phase 应为 A`);
    if (action.capabilityStatus !== 'planned') fail(`${id}: 数据动作应为 planned`);
    if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
    if (!action.toolId) fail(`${id}: 必须登记拟 toolId`);
  }
  for (const action of manifest.actions) {
    if (
      !action.actionId.startsWith('NF-ERYA-SETTINGS/') &&
      !action.actionId.startsWith('NF-ERYA-DATA/')
    ) {
      continue;
    }
    if (!allowedEryaSettingsIds.has(action.actionId)) {
      fail(`ERYA 设置/数据动作不在设计增量集合内: ${action.actionId}`);
    }
  }
  if (
    manifest.baseline?.eryaSettingsActions !==
    ERYA_BUBBLE_SETTING_ROLES.length * ERYA_BUBBLE_SETTING_FIELDS.length * 3 +
      ERYA_SETTINGS_SECTIONS.length * 3
  ) {
    fail('baseline.eryaSettingsActions 与设置动作数不一致');
  }
  if (manifest.baseline?.eryaDataActions !== ERYA_DATA_OPS.length) {
    fail('baseline.eryaDataActions 与数据动作数不一致');
  }

  // WEB-01 只读观察 + WEB-02 写操作：动作集合、权限与回执必须与 F004 一致。
  const WEB_EXPECTED = {
    observe: { toolId: 'web.observe', policy: 'R' },
    locate: { toolId: 'web.locate', policy: 'R' },
    waitFor: { toolId: 'web.waitFor', policy: 'R' },
    click: { toolId: 'web.click', policy: 'W' },
    fill: { toolId: 'web.fill', policy: 'W' },
    select: { toolId: 'web.select', policy: 'W' },
    scroll: { toolId: 'web.scroll', policy: 'N' },
    handleDialog: { toolId: 'web.handleDialog', policy: 'W' },
    upload: { toolId: 'web.upload', policy: 'H' },
    expectDownload: { toolId: 'web.expectDownload', policy: 'W' },
    submitApproved: { toolId: 'web.submitApproved', policy: 'H' },
    verify: { toolId: 'web.verify', policy: 'R' },
    cdp: { toolId: 'web.cdp', policy: 'H' },
  };
  const allowedWebIds = new Set(
    Object.keys(WEB_EXPECTED).map((operation) => `NF-WEB/${operation}`),
  );
  for (const [operation, expected] of Object.entries(WEB_EXPECTED)) {
    const id = `NF-WEB/${operation}`;
    const action = manifest.actions.find((item) => item.actionId === id);
    if (!action) {
      fail(`WEB 缺少动作: ${id}`);
      continue;
    }
    if (action.sourceKind !== 'non-rpc') fail(`${id}: WEB 动作必须为 non-rpc`);
    if (action.policy !== expected.policy) fail(`${id}: policy 应为 ${expected.policy}`);
    const expectedCallMode = ['W', 'H'].includes(expected.policy) ? 'approval' : 'auto';
    if (action.callMode !== expectedCallMode) fail(`${id}: callMode 应为 ${expectedCallMode}`);
    if (action.phase !== 'W') fail(`${id}: WEB 动作 phase 应为 W`);
    if (action.toolId !== expected.toolId) fail(`${id}: toolId 应为 ${expected.toolId}`);
    if (action.coverage !== 'included') fail(`${id}: 必须进入覆盖分母`);
    if (action.verificationTemplate !== 'V-T') {
      fail(`${id}: 核验模板应为 V-T（文档 revision 复核由 WEB 专用前置/后置补充）`);
    }
    const write = ['W', 'H'].includes(expected.policy);
    if (action.receiptLookup !== write) {
      fail(`${id}: 写动作必须可查回执，读动作不得声称回执`);
    }
    if (write && action.cancelMode !== 'cooperative') {
      fail(`${id}: 写动作 cancelMode 应为 cooperative`);
    }
  }
  for (const action of manifest.actions) {
    if (!action.actionId.startsWith('NF-WEB/')) continue;
    if (!allowedWebIds.has(action.actionId)) {
      fail(`WEB 动作不在 WEB-01/WEB-02 集合内: ${action.actionId}`);
    }
  }
  if (manifest.baseline?.webActions !== Object.keys(WEB_EXPECTED).length) {
    fail('baseline.webActions 与 WEB 动作数不一致');
  }

  // 覆盖率统计必须与清单一致，防止手工修改后漂移。
  const included = manifest.actions.filter((action) => action.coverage === 'included');
  const computed = {
    totalRows: manifest.actions.length,
    included: included.length,
    excluded: manifest.actions.length - included.length,
    unknown: manifest.actions.filter((action) => action.capabilityStatus === 'unknown').length,
    verified: manifest.actions.filter((action) => action.capabilityStatus === 'verified').length,
    handoff: included.filter((action) => action.callMode === 'handoff').length,
    registeredTools: included.filter((action) => action.toolStatus === 'preview').length,
    plannedTools: included.filter((action) => action.toolStatus === 'planned').length,
    noTool: included.filter((action) => action.toolStatus === 'none').length,
    existingTests: included.filter((action) => action.testStatus === 'existing').length,
    plannedTests: included.filter((action) => action.testStatus === 'planned').length,
  };
  for (const [key, value] of Object.entries(computed)) {
    if (manifest.coverage?.[key] !== value) {
      fail(`coverage.${key} 统计漂移：清单 ${manifest.coverage?.[key]}，实际 ${value}`);
    }
  }

  const pendingSurfaces = manifest.scope?.pending ?? [];
  if (pendingSurfaces.length > 0) {
    warn(`仍有待展开面 ${pendingSurfaces.length} 项：${pendingSurfaces.join('；')}`);
  }
  const unmapped = manifest.scope?.unmappedRegisteredTools ?? [];
  if (unmapped.length > 0) {
    warn(`已登记工具尚未映射 actionId ${unmapped.length} 个：${unmapped.join(', ')}`);
  }
  const missingTestCount = included.filter((action) => !action.testId).length;
  if (missingTestCount > 0) {
    warn(`尚未关联 testId 的动作 ${missingTestCount} 个（ALL-01 出口前补齐）`);
  }
  if (computed.plannedTests > 0) {
    warn(`testId 为 planned 引用的动作 ${computed.plannedTests} 个（需在能力实现时补真实用例）`);
  }

  if (FINAL) {
    if (pendingSurfaces.length > 0) fail('--final：仍存在待展开面，未达到 ALL-01 出口条件');
    if (computed.unknown > 0) fail(`--final：仍有 unknown 动作 ${computed.unknown} 个`);
    const missingTest = included.filter((action) => !action.testId);
    if (missingTest.length > 0) {
      fail(`--final：仍有 ${missingTest.length} 个动作未关联 testId`);
    }
    const templateOnly = included.filter(
      (action) => action.detailStatus === 'template-only' || !action.detailStatus,
    );
    if (templateOnly.length > 0) {
      fail(`--final：仍有 ${templateOnly.length} 个动作未补齐字段级细节`);
    }
  }

  const summary =
    `[erya-actions-check] 清单 ${computed.totalRows} 行；` +
    `主 IPC ${coveredMain.size}/${mainChannels.size}；日历 ${coveredCalendar.size}/${calendarChannels.size}；` +
    `设置键 ${settingsRows.length}（动作 ${settingsRows.length * 3}）；` +
    `GenOffice Home ${genofficeRows.length}（真实 ${genofficeRealCount}/桩 ${genofficeStubCount}）；` +
    `GenOffice Editor ${editorKinds.length}×${GENOFFICE_EDITOR_OPERATIONS.length}=${editorKinds.length * GENOFFICE_EDITOR_OPERATIONS.length}；` +
    `NF 其余领域 ${nfRemainingCount}；` +
    `ERYA 输入 ${ERYA_INPUT_EXPECTED.length} / 气泡 ${ERYA_BUBBLE_ROLES.length * ERYA_BUBBLE_OPS.length + 2} / 工作台 ${Object.keys(WORKBENCH_EXPECTED).length * 6}；` +
    `ERYA 设置 ${ERYA_BUBBLE_SETTING_ROLES.length * ERYA_BUBBLE_SETTING_FIELDS.length * 3 + ERYA_SETTINGS_SECTIONS.length * 3} / 数据 ${ERYA_DATA_OPS.length}；` +
    `WEB ${Object.keys(WEB_EXPECTED).length}；` +
    `测试引用 ${computed.existingTests}/${computed.plannedTests}；` +
    `U=${computed.included}；已验收=${computed.verified}；preview工具=${computed.registeredTools}；unknown=${computed.unknown}`;

  for (const message of warnings) console.warn(`[erya-actions-check] ⚠ ${message}`);
  if (failures.length > 0) {
    console.error(summary);
    for (const message of failures) console.error(`[erya-actions-check] ❌ ${message}`);
    console.error(`[erya-actions-check] 失败 ${failures.length} 项`);
    process.exit(1);
  }
  console.log(`${summary} ✅${FINAL ? '（final）' : ''}`);
}

main();
