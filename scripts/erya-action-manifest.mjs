/**
 * 二丫原子动作清单生成器（ALL-01 第 1 步：RPC 基线）
 *
 * 输入（真源，不在本脚本复述业务事实）：
 * - packages/ipc-contract/src/schemas/ipc-schema.ts：当前主 IPC 通道
 * - packages/ipc-contract/src/schemas/calendar.ts：日历专属合同通道
 * - docs/erya(二丫)/13-二丫全能力接入设计.md §2.2：160 条基线接入决定
 * - apps/desktop/src/main/erya/registry.ts：工具原型清单（访问类型、作用域）
 * - apps/desktop/src/shared/erya-tool-registry.ts：运行验收状态（VERIFIED_TOOLS）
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
const TOOL_REGISTRY = 'apps/desktop/src/shared/erya-tool-registry.ts';
const LAST_VERIFIED_AT = '2026-12-05';
const CHANGELOG = 'CHANGELOG.md';
const MANIFEST = 'docs/erya(二丫)/assets/action-manifest.json';
const REPORT = 'docs/erya(二丫)/assets/action-manifest-report.md';

/** 运行验收通过的工具；main() 从 shared 注册表解析后注入。 */
let verifiedToolIds = new Set();

/** 2026-12-05 相对设计文档 §2.2 新增的 32 个主 IPC 通道：ALL-01 首轮接入决定。 */
const NEW_CHANNEL_DECISIONS = {
  'file.resourceToken': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/files/register-handlers.ts',
    notes:
      '2026-12-09 安全修复新增：file-resource 协议令牌闸门（空 Referer 可被 referrerpolicy=no-referrer 绕过）；渲染层内部凭证，不注册模型工具',
  },
  'file.image.read': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/files/register-handlers.ts',
    notes:
      '2026-12-09 图片编辑器新增：受限大小（64MB）读本地图片为 base64，供渲染层非破坏性编辑；渲染层内部入口，不注册模型工具',
  },
  'file.image.write': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/files/register-handlers.ts',
    notes:
      '2026-12-09 图片编辑器新增：覆盖写回原图（UI 侧强制二次确认）；渲染层内部入口，不注册模型工具',
  },
  'file.image.saveAs': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/files/register-handlers.ts',
    notes:
      '2026-12-09 图片编辑器新增：另存为（主进程弹保存对话框）；渲染层内部入口，不注册模型工具',
  },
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
  'workspace.partitions.delete': {
    toolId: 'native.workspace.partitions.delete',
    policy: 'H',
    verificationTemplate: 'V-D',
    phase: 'F',
    evidence: 'apps/desktop/src/main/workspaces/register-handlers.ts',
    notes: '永久删除孤儿/隔离分区，不可恢复；UI 二次确认后才发起',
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
  'ui.statusbar.anchors': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '地址栏功能按钮锚点上报（弹窗跟随按钮下方）；内部协议，不注册模型工具',
  },
  'ui.workspace.maintenanceMenu': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-U',
    phase: 'E',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
    notes: '工作区图标右键原生菜单入口（动作走 tab.maintenance）；内部协议，不注册模型工具',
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
  'phone-link.start': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/phone-link/register-handlers.ts',
    notes:
      '2026-12-10 手机互传新增：左侧栏手机按钮起临时局域网 HTTP+WebSocket 服务并生成配对二维码；渲染层内部入口，不注册模型工具',
  },
  'phone-link.stop': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/phone-link/register-handlers.ts',
    notes: '2026-12-10 手机互传新增：关闭弹窗即停止局域网服务并断开手机连接',
  },
  'phone-link.status': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/phone-link/register-handlers.ts',
    notes: '2026-12-10 手机互传新增：读取互传会话快照（连接态 / 收发文件列表）',
  },
  'phone-link.pickFiles': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/phone-link/register-handlers.ts',
    notes: '2026-12-10 手机互传新增：系统文件选择器登记待发送给手机的文件（路径不出主进程）',
  },
  'phone-link.fileAction': {
    toolId: null,
    policy: 'I',
    verificationTemplate: 'V-F',
    phase: 'E',
    evidence: 'apps/desktop/src/main/phone-link/register-handlers.ts',
    notes: '2026-12-10 手机互传新增：按 id 打开 / 定位 / 移除收发文件；接收文件移除会删除磁盘副本',
  },
};

/** 已登记工具与设计表拟工具名不一致时的人工对应。 */
const REGISTERED_TOOL_ALIASES = {
  'N-mail.message.fetch': 'mail.read',
  'N-mail.message.send': 'mail.send',
  'N-page.extract': 'page.read',
  'N-bookmark.create': 'bookmark.create',
};

const PENDING_SURFACES = [];

const SETTINGS_SECTION_FILES = {
  GeneralSection: 'apps/desktop/src/renderer/settings/sections/GeneralSection.tsx',
  PrivacySection: 'apps/desktop/src/renderer/settings/sections/PrivacySection.tsx',
  DataSection: 'apps/desktop/src/renderer/settings/sections/DataSection.tsx',
  ClipperSection: 'apps/desktop/src/renderer/settings/sections/ClipperSection.tsx',
};

const SETTINGS_CONTRACT = 'apps/desktop/src/main/settings/settings-manager.ts';

const GENOFFICE_HOME_CONTRACT = 'apps/desktop/src/main/genoffice/home-handlers.ts';
const GENOFFICE_HOME_READ = new Set([
  'recents',
  'starred',
  'statPaths',
  'folderRoot',
  'folderRoots',
  'listFolder',
  'getLanguage',
  'getTheme',
  'getAiPanelPrefs',
  'getDefaultSaveDir',
  'getAppVersion',
  'searchFiles',
]);
const GENOFFICE_HOME_HIGH = new Set(['deleteFiles', 'deleteFolder']);
const GENOFFICE_HOME_HANDOFF = new Set([
  'browse',
  'pickDefaultSaveDir',
  'integrations.pickSkillDir',
]);
const GENOFFICE_HOME_NAV = new Set(['openPath', 'revealPath', 'openGitHubRepo']);
const GENOFFICE_HOME_SETTINGS = new Set([
  'getLanguage',
  'setLanguage',
  'getTheme',
  'setTheme',
  'getAiPanelPrefs',
  'setAiPanelPrefs',
  'getDefaultSaveDir',
  'pickDefaultSaveDir',
  'getAppVersion',
]);
const GENOFFICE_HOME_UI = new Set([
  'browse',
  'openPath',
  'revealPath',
  'openGitHubRepo',
  'integrations.copyText',
  'integrations.pickSkillDir',
]);

const GENOFFICE_PATHS = 'apps/desktop/src/main/genoffice/paths.ts';
const GENOFFICE_EDITOR_CONTRACT = 'apps/desktop/src/main/genoffice/integration.ts';
const GENOFFICE_EDITOR_OPERATIONS = ['readSelection', 'edit', 'save', 'export', 'undo'];
const GENOFFICE_EDITOR_NOTES = {
  markdown: 'Markdown 源码编辑器；读选/编辑/保存/导出/撤销需版本化适配与能力探测',
  pdf: 'PDF 按实际格式能力探测；不承诺文本编辑，批注/表单能力另行确认',
  html: 'HTML 源码/预览编辑器；读选/编辑/保存/导出/撤销需版本化适配',
  docs: '文档编辑器；不以 Home 可打开文档声称可编辑，需版本化供应商适配',
  slides: '演示编辑器；读选/编辑/保存/导出/撤销需版本化供应商适配',
  sheets: '表格编辑器；读选/编辑/保存/导出/撤销需版本化供应商适配',
};

/** NF 首域（2026-12-05，ALL-01 第 2 步）：笔记本/笔记/任务/画布便签/邮件草稿。 */
const NF_ACTIONS = [
  // NF-NOTEBOOK
  nf(
    'NF-NOTEBOOK/list',
    'notebook',
    'list',
    'R',
    'V-D',
    'A/B/E',
    'notebook.list',
    null,
    'implemented',
    '只读笔记本列表；档案级资源',
  ),
  nf(
    'NF-NOTEBOOK/get',
    'notebook',
    'get',
    'R',
    'V-D',
    'A/B/E',
    'notebook.get',
    null,
    'implemented',
    '读取单个笔记本对象',
  ),
  nf(
    'NF-NOTEBOOK/create',
    'notebook',
    'create',
    'W',
    'V-D',
    'A/B/E',
    'notebook.create',
    'notebook.create',
    'implemented',
    '创建笔记本；已有二丫工具',
  ),
  nf(
    'NF-NOTEBOOK/rename',
    'notebook',
    'rename',
    'W',
    'V-D',
    'A/B/E',
    'notebook.rename',
    'notebook.rename',
    'implemented',
    '重命名笔记本；已有二丫工具',
  ),
  nf(
    'NF-NOTEBOOK/delete',
    'notebook',
    'delete',
    'H',
    'V-D',
    'E',
    'notebook.delete',
    null,
    'implemented',
    '删除前预览所属全部对象并设计恢复',
  ),
  nf(
    'NF-NOTEBOOK/select',
    'notebook',
    'select',
    'N',
    'V-U',
    'A/B/E',
    'native.notebook.select',
    null,
    'implemented',
    '切换当前笔记本；界面语义命令待补',
  ),
  // NF-NOTE
  nf(
    'NF-NOTE/list',
    'note',
    'list',
    'R',
    'V-D',
    'A/B/E',
    'note.list',
    null,
    'implemented',
    '只读笔记列表',
  ),
  nf(
    'NF-NOTE/get',
    'note',
    'get',
    'R',
    'V-D',
    'A/B/E',
    'note.read',
    'note.read',
    'implemented',
    '读取笔记；已有二丫工具',
  ),
  nf(
    'NF-NOTE/create',
    'note',
    'create',
    'W',
    'V-D',
    'A/B/E',
    'note.create',
    'note.create',
    'implemented',
    '创建笔记；已有二丫工具',
  ),
  nf(
    'NF-NOTE/update',
    'note',
    'update',
    'W',
    'V-D',
    'A/B/E',
    'note.update',
    'note.update',
    'implemented',
    '更新笔记并携带对象 revision；已有二丫工具',
  ),
  nf(
    'NF-NOTE/delete',
    'note',
    'delete',
    'H',
    'V-D',
    'E',
    'note.delete',
    null,
    'implemented',
    '删除笔记；不得覆盖整树',
  ),
  nf(
    'NF-NOTE/open',
    'note',
    'open',
    'N',
    'V-U',
    'E',
    'native.note.open',
    null,
    'implemented',
    '在编辑器中打开笔记',
  ),
  // NF-TASK
  nf(
    'NF-TASK/list',
    'task',
    'list',
    'R',
    'V-D',
    'B/E',
    'task.list',
    null,
    'implemented',
    '只读任务列表',
  ),
  nf(
    'NF-TASK/read',
    'task',
    'read',
    'R',
    'V-D',
    'B/E',
    'task.read',
    'task.read',
    'implemented',
    '读取单个任务；已有二丫工具',
  ),
  nf(
    'NF-TASK/create',
    'task',
    'create',
    'W',
    'V-D',
    'B/E',
    'task.create',
    'task.create',
    'implemented',
    '创建任务；既有字段不含截止日/优先级，不得伪造',
  ),
  nf(
    'NF-TASK/update',
    'task',
    'update',
    'W',
    'V-D',
    'B/E',
    'task.update',
    'task.update',
    'implemented',
    '更新任务；已有二丫工具',
  ),
  nf(
    'NF-TASK/setDone',
    'task',
    'setDone',
    'W',
    'V-D',
    'B/E',
    'task.complete',
    'task.complete',
    'implemented',
    '标记任务完成；已有二丫工具',
  ),
  nf(
    'NF-TASK/delete',
    'task',
    'delete',
    'H',
    'V-D',
    'E',
    'task.delete',
    null,
    'implemented',
    '删除任务；需逐次确认',
  ),
  // NF-CANVAS：文字便签已接入，其余按 E 批完整画布登记
  nf(
    'NF-CANVAS/readSelection',
    'canvas',
    'readSelection',
    'R',
    'V-D',
    'B',
    'sticky.read',
    'sticky.read',
    'implemented',
    '读取所选文字便签；已有二丫工具',
  ),
  nf(
    'NF-CANVAS/createSticky',
    'canvas',
    'createSticky',
    'W',
    'V-D',
    'B',
    'sticky.create',
    'sticky.create',
    'implemented',
    '创建文字便签；已有二丫工具',
  ),
  nf(
    'NF-CANVAS/updateText',
    'canvas',
    'updateText',
    'W',
    'V-D',
    'B',
    'sticky.update',
    'sticky.update',
    'implemented',
    '更新便签文字；已有二丫工具',
  ),
  nf(
    'NF-CANVAS/move',
    'canvas',
    'move',
    'W',
    'V-D',
    'B',
    'sticky.move',
    'sticky.move',
    'implemented',
    '移动便签；已有二丫工具',
  ),
  nf(
    'NF-CANVAS/layoutStickies',
    'canvas',
    'layoutStickies',
    'W',
    'V-D',
    'B',
    'sticky.layout',
    'sticky.layout',
    'implemented',
    '同画布 2–4 张便签原子批量布局；已有二丫工具',
  ),
  nf(
    'NF-CANVAS/resize',
    'canvas',
    'resize',
    'W',
    'V-D',
    'E',
    'sticky.resize',
    null,
    'planned',
    '完整画布 E 批；尺寸写入需版本化对象',
  ),
  nf(
    'NF-CANVAS/setColor',
    'canvas',
    'setColor',
    'W',
    'V-D',
    'E',
    'sticky.setColor',
    null,
    'planned',
    '完整画布 E 批',
  ),
  nf(
    'NF-CANVAS/setFontSize',
    'canvas',
    'setFontSize',
    'W',
    'V-D',
    'E',
    'sticky.setFontSize',
    null,
    'planned',
    '完整画布 E 批',
  ),
  nf(
    'NF-CANVAS/delete',
    'canvas',
    'delete',
    'H',
    'V-D',
    'E',
    'sticky.delete',
    null,
    'planned',
    '删除便签；需恢复设计',
  ),
  nf(
    'NF-CANVAS/importMedia',
    'canvas',
    'importMedia',
    'H',
    'V-F',
    'E',
    'canvas.importMedia',
    null,
    'planned',
    '媒体文件读取与画布写入分别授权',
  ),
  nf(
    'NF-CANVAS/moveMedia',
    'canvas',
    'moveMedia',
    'W',
    'V-D',
    'E',
    'canvas.moveMedia',
    null,
    'planned',
    '完整画布 E 批',
  ),
  nf(
    'NF-CANVAS/resizeMedia',
    'canvas',
    'resizeMedia',
    'W',
    'V-D',
    'E',
    'canvas.resizeMedia',
    null,
    'planned',
    '完整画布 E 批',
  ),
  nf(
    'NF-CANVAS/deleteMedia',
    'canvas',
    'deleteMedia',
    'H',
    'V-D',
    'E',
    'canvas.deleteMedia',
    null,
    'planned',
    '完整画布 E 批',
  ),
  nf(
    'NF-CANVAS/pan',
    'canvas',
    'pan',
    'N',
    'V-U',
    'E',
    'canvas.pan',
    null,
    'planned',
    '视口操作；不改业务对象',
  ),
  nf(
    'NF-CANVAS/zoom',
    'canvas',
    'zoom',
    'N',
    'V-U',
    'E',
    'canvas.zoom',
    null,
    'planned',
    '视口操作；不改业务对象',
  ),
  nf(
    'NF-CANVAS/resetViewport',
    'canvas',
    'resetViewport',
    'N',
    'V-U',
    'E',
    'canvas.resetViewport',
    null,
    'planned',
    '视口操作；不改业务对象',
  ),
  // NF-MAIL-DRAFT：设计表未列、registry 已登记的草稿工具
  nf(
    'NF-MAIL-DRAFT/get',
    'mail',
    'draft.get',
    'R',
    'V-M',
    'C',
    'mail.draft.get',
    'mail.draft.get',
    'implemented',
    '读取本地邮件草稿；已有二丫工具',
  ),
  nf(
    'NF-MAIL-DRAFT/create',
    'mail',
    'draft.create',
    'W',
    'V-M',
    'C',
    'mail.draft.create',
    'mail.draft.create',
    'implemented',
    '创建本地草稿；已有二丫工具',
  ),
  nf(
    'NF-MAIL-DRAFT/update',
    'mail',
    'draft.update',
    'W',
    'V-M',
    'C',
    'mail.draft.update',
    'mail.draft.update',
    'implemented',
    '更新本地草稿；已有二丫工具',
  ),
];

function nf(
  actionId,
  domain,
  operation,
  policy,
  verificationTemplate,
  phase,
  toolId,
  currentToolId,
  capabilityStatus,
  notes,
) {
  const contract = `apps/desktop/src/main/erya/${domain}-domain.ts`;
  const evidence =
    domain === 'canvas'
      ? 'apps/desktop/src/renderer/notebook/StickyCanvas.tsx'
      : domain === 'mail'
        ? 'apps/desktop/src/main/erya/mail-domain.ts'
        : domain === 'task'
          ? 'apps/desktop/src/renderer/notebook/NotesTasksPane.tsx'
          : domain === 'note'
            ? 'apps/desktop/src/renderer/notebook/NoteEditor.tsx'
            : 'apps/desktop/src/renderer/notebook/NotebookNav.tsx';
  return {
    actionId,
    domain,
    operation,
    policy,
    verificationTemplate,
    phase,
    toolId,
    currentToolId,
    capabilityStatus,
    notes,
    contract,
    evidence,
  };
}

const NF_REMAINING_SOURCES = {
  'note-ui': {
    contract: 'apps/desktop/src/renderer/notebook/NotebookView.tsx',
    evidence: 'apps/desktop/src/renderer/notebook/NotebookView.tsx',
  },
  layout: {
    contract: 'apps/desktop/src/main/bootstrap/handlers.ts',
    evidence: 'apps/desktop/src/renderer/App.tsx',
  },
  'page-ui': {
    contract: 'apps/desktop/src/main/bootstrap/handlers.ts',
    evidence: 'apps/desktop/src/renderer/App.tsx',
  },
  viewer: {
    contract: 'apps/desktop/src/renderer/files/FileViewer.tsx',
    evidence: 'apps/desktop/src/renderer/files/FileViewer.tsx',
  },
  system: {
    contract: 'apps/desktop/src/main/tray/tray-manager.ts',
    evidence: 'apps/desktop/src/main/lifecycle/cleanup.ts',
  },
  devtools: {
    contract: 'apps/desktop/src/main/devtools/install-shortcuts.ts',
    evidence: 'apps/desktop/src/main/devtools/install-shortcuts.ts',
  },
  extension: {
    contract: 'apps/desktop/src/main/extensions/extension-loader.ts',
    evidence: 'apps/desktop/src/main/extensions/extension-loader.ts',
  },
};

/** NF 其余领域（2026-12-05，第 6 步）：界面/布局/查看器/系统/DevTools/扩展。 */
const NF_REMAINING_ACTIONS = [
  nfr(
    'NF-NOTE-UI/setMode',
    'note-ui',
    'setMode',
    'N',
    'V-U',
    'E',
    'native.noteUi.setMode',
    '笔记/任务模式切换；语义命令与回读',
  ),
  nfr(
    'NF-NOTE-UI/expandNotebook',
    'note-ui',
    'expandNotebook',
    'N',
    'V-U',
    'E',
    'native.noteUi.expandNotebook',
    '展开/收起笔记本面板',
  ),
  nfr(
    'NF-NOTE-UI/resizePanes',
    'note-ui',
    'resizePanes',
    'W',
    'V-U',
    'E',
    'native.noteUi.resizePanes',
    '拖拽分隔条调整面板宽度；写入布局',
  ),
  nfr(
    'NF-LAYOUT/openPanel',
    'layout',
    'openPanel',
    'N',
    'V-U',
    'E',
    'native.layout.openPanel',
    '打开面板；只改变目标窗口',
  ),
  nfr(
    'NF-LAYOUT/closePanel',
    'layout',
    'closePanel',
    'N',
    'V-U',
    'E',
    'native.layout.closePanel',
    '关闭面板；只改变目标窗口',
  ),
  nfr(
    'NF-LAYOUT/resizeSidebar',
    'layout',
    'resizeSidebar',
    'W',
    'V-U',
    'E',
    'native.layout.resizeSidebar',
    '调整侧栏宽度并回读',
  ),
  nfr(
    'NF-LAYOUT/reorderSidebar',
    'layout',
    'reorderSidebar',
    'W',
    'V-U',
    'E',
    'native.layout.reorderSidebar',
    '侧栏顺序变更；布局整树不走通用 settings.set',
  ),
  nfr(
    'NF-LAYOUT/setTheme',
    'layout',
    'setTheme',
    'W',
    'V-U',
    'E',
    'native.layout.setTheme',
    '主题切换；回读生效值',
  ),
  nfr(
    'NF-LAYOUT/expandStatusbar',
    'layout',
    'expandStatusbar',
    'N',
    'V-U',
    'E',
    'native.layout.expandStatusbar',
    '展开状态栏',
  ),
  nfr(
    'NF-LAYOUT/collapseStatusbar',
    'layout',
    'collapseStatusbar',
    'N',
    'V-U',
    'E',
    'native.layout.collapseStatusbar',
    '收起状态栏',
  ),
  nfr(
    'NF-PAGE-UI/copySelection',
    'page-ui',
    'copySelection',
    'W',
    'V-U',
    'E',
    'native.pageUi.copySelection',
    '复制选区到剪贴板；剪贴板写入需逐次确认',
  ),
  nfr(
    'NF-PAGE-UI/pasteSelection',
    'page-ui',
    'pasteSelection',
    'W',
    'V-U',
    'E',
    'native.pageUi.pasteSelection',
    '粘贴到页面；页面副作用单独授权',
  ),
  nfr(
    'NF-PAGE-UI/findText',
    'page-ui',
    'findText',
    'R',
    'V-U',
    'E',
    'native.pageUi.findText',
    '页内查找；只读命中信息',
  ),
  nfr(
    'NF-PAGE-UI/zoomIn',
    'page-ui',
    'zoomIn',
    'N',
    'V-U',
    'E',
    'native.pageUi.zoomIn',
    '页面放大',
  ),
  nfr(
    'NF-PAGE-UI/zoomOut',
    'page-ui',
    'zoomOut',
    'N',
    'V-U',
    'E',
    'native.pageUi.zoomOut',
    '页面缩小',
  ),
  nfr(
    'NF-PAGE-UI/resetZoom',
    'page-ui',
    'resetZoom',
    'N',
    'V-U',
    'E',
    'native.pageUi.resetZoom',
    '重置页面缩放',
  ),
  nfr(
    'NF-PAGE-UI/savePage',
    'page-ui',
    'savePage',
    'W',
    'V-F',
    'E',
    'native.pageUi.savePage',
    '保存页面到文件；写文件需审批',
  ),
  nfr(
    'NF-PAGE-UI/scroll',
    'page-ui',
    'scroll',
    'N',
    'V-U',
    'E',
    'native.pageUi.scroll',
    '页面滚动；可能触发加载',
  ),
  nfr(
    'NF-VIEWER/openSibling',
    'viewer',
    'openSibling',
    'N',
    'V-U',
    'E',
    'native.viewer.openSibling',
    '打开同目录相邻文件',
  ),
  nfr(
    'NF-VIEWER/playMedia',
    'viewer',
    'playMedia',
    'N',
    'V-U',
    'E',
    'native.viewer.playMedia',
    '播放内嵌媒体',
  ),
  nfr(
    'NF-VIEWER/pauseMedia',
    'viewer',
    'pauseMedia',
    'N',
    'V-U',
    'E',
    'native.viewer.pauseMedia',
    '暂停内嵌媒体',
  ),
  nfr(
    'NF-VIEWER/seekMedia',
    'viewer',
    'seekMedia',
    'N',
    'V-U',
    'E',
    'native.viewer.seekMedia',
    '媒体进度跳转',
  ),
  nfr(
    'NF-VIEWER/setVolume',
    'viewer',
    'setVolume',
    'N',
    'V-U',
    'E',
    'native.viewer.setVolume',
    '设置媒体音量',
  ),
  nfr(
    'NF-VIEWER/findInDocument',
    'viewer',
    'findInDocument',
    'R',
    'V-U',
    'E',
    'native.viewer.findInDocument',
    '文档内查找',
  ),
  nfr(
    'NF-VIEWER/openEditor',
    'viewer',
    'openEditor',
    'N',
    'V-U',
    'E',
    'native.viewer.openEditor',
    '从查看器打开编辑器',
  ),
  nfr(
    'NF-VIEWER/save',
    'viewer',
    'save',
    'W',
    'V-F',
    'E',
    'native.viewer.save',
    '保存当前文件；回读摘要',
  ),
  nfr(
    'NF-VIEWER/saveAs',
    'viewer',
    'saveAs',
    'W',
    'V-F',
    'E',
    'native.viewer.saveAs',
    '另存为；目标路径需确认',
  ),
  nfr(
    'NF-VIEWER/recoverDraft',
    'viewer',
    'recoverDraft',
    'W',
    'V-F',
    'E',
    'native.viewer.recoverDraft',
    '恢复草稿；回读内容版本',
  ),
  nfr(
    'NF-VIEWER/discardDraft',
    'viewer',
    'discardDraft',
    'H',
    'V-F',
    'E',
    'native.viewer.discardDraft',
    '丢弃草稿；需逐次确认',
  ),
  nfr(
    'NF-SYSTEM/minimizeToTray',
    'system',
    'minimizeToTray',
    'N',
    'V-S',
    'F',
    'native.system.minimizeToTray',
    '最小化到托盘',
  ),
  nfr(
    'NF-SYSTEM/restoreFromTray',
    'system',
    'restoreFromTray',
    'N',
    'V-S',
    'F',
    'native.system.restoreFromTray',
    '从托盘恢复',
  ),
  nfr(
    'NF-SYSTEM/quit',
    'system',
    'quit',
    'H',
    'V-S',
    'F',
    'native.system.quit',
    '退出应用；退出前保存任务与未写草稿',
  ),
  nfr(
    'NF-SYSTEM/changeDataDirectory',
    'system',
    'changeDataDirectory',
    'H',
    'V-S',
    'F',
    'native.system.changeDataDirectory',
    '切换数据目录；原生对话框交接',
    { callModeOverride: 'handoff' },
  ),
  nfr(
    'NF-SYSTEM/importCookies',
    'system',
    'importCookies',
    'H',
    'V-S',
    'F',
    'native.system.importCookies',
    '导入 cookies；原生对话框交接',
    { callModeOverride: 'handoff' },
  ),
  nfr(
    'NF-DEVTOOLS/openNative',
    'devtools',
    'openNative',
    'N',
    'V-U',
    'E',
    'native.devtools.openNative',
    '打开原生 DevTools；不获得 CDP 权限',
  ),
  nfr(
    'NF-DEVTOOLS/closeNative',
    'devtools',
    'closeNative',
    'N',
    'V-U',
    'E',
    'native.devtools.closeNative',
    '关闭原生 DevTools',
  ),
  nfr(
    'NF-DEVTOOLS/focusNative',
    'devtools',
    'focusNative',
    'N',
    'V-U',
    'E',
    'native.devtools.focusNative',
    '聚焦原生 DevTools 窗口',
  ),
  nfr(
    'NF-EXTENSION/list',
    'extension',
    'list',
    'R',
    'V-S',
    'F',
    'native.extension.list',
    '列出已加载扩展',
  ),
  nfr(
    'NF-EXTENSION/load',
    'extension',
    'load',
    'H',
    'V-S',
    'F',
    'native.extension.load',
    '从路径加载扩展；权限提升未提供',
  ),
  nfr(
    'NF-EXTENSION/unload',
    'extension',
    'unload',
    'H',
    'V-S',
    'F',
    'native.extension.unload',
    '卸载扩展',
  ),
  nfr(
    'NF-EXTENSION/enable',
    'extension',
    'enable',
    'H',
    'V-S',
    'F',
    'native.extension.enable',
    '启用扩展；权限提升未提供',
  ),
  nfr(
    'NF-EXTENSION/disable',
    'extension',
    'disable',
    'H',
    'V-S',
    'F',
    'native.extension.disable',
    '禁用扩展',
  ),
];

function nfr(
  actionId,
  domain,
  operation,
  policy,
  verificationTemplate,
  phase,
  toolId,
  notes,
  options = {},
) {
  const source = NF_REMAINING_SOURCES[domain];
  return {
    actionId,
    domain,
    operation,
    policy,
    verificationTemplate,
    phase,
    toolId,
    currentToolId: null,
    capabilityStatus: 'implemented',
    notes,
    contract: source.contract,
    evidence: source.evidence,
    callModeOverride: options.callModeOverride,
  };
}

const ERYA_INPUT_ACTIONS = [
  eryaI(
    'enterMode',
    'N',
    'V-U',
    'native.eryaInput.enterMode',
    '进入地址栏二丫模式；导航与二丫隔离',
  ),
  eryaI('exitMode', 'N', 'V-U', 'native.eryaInput.exitMode', '退出二丫模式回到地址模式'),
  eryaI('addContext', 'R', 'V-U', 'native.eryaInput.addContext', '添加当前页面/选区上下文'),
  eryaI('removeContext', 'N', 'V-U', 'native.eryaInput.removeContext', '移除上下文条目'),
  eryaI(
    'addAttachment',
    'R',
    'V-F',
    'native.eryaInput.addAttachment',
    '选择附件；文件读取单独授权',
  ),
  eryaI('removeAttachment', 'N', 'V-U', 'native.eryaInput.removeAttachment', '移除附件'),
  eryaI('send', 'W', 'V-D', 'native.eryaInput.send', '发送消息；防重与逐次外发确认'),
  eryaI(
    'openExpandedEditor',
    'N',
    'V-U',
    'native.eryaInput.openExpandedEditor',
    '打开长文编辑/展开编辑器',
  ),
];

function eryaI(operation, policy, verificationTemplate, toolId, notes) {
  return {
    actionId: `NF-ERYA-INPUT/${operation}`,
    domain: 'erya-input',
    operation,
    policy,
    verificationTemplate,
    phase: 'A',
    toolId,
    currentToolId: null,
    capabilityStatus: 'implemented',
    notes,
    contract: 'apps/desktop/src/renderer/omnibox/omnibox.tsx',
    evidence: 'apps/desktop/src/renderer/omnibox/omnibox.tsx',
  };
}

const ERYA_BUBBLE_ROLES = ['user', 'assistant'];
const ERYA_BUBBLE_ACTIONS = [
  ...ERYA_BUBBLE_ROLES.flatMap((role) =>
    ['show', 'hide', 'move', 'resetPosition'].map((operation) =>
      eryaB(
        `${role}.${operation}`,
        policyForBubble(operation),
        `native.eryaBubble.${role}.${operation}`,
      ),
    ),
  ),
  eryaB('selectSession', 'N', 'native.eryaBubble.selectSession'),
  eryaB('restoreMessage', 'R', 'native.eryaBubble.restoreMessage'),
];

function policyForBubble(operation) {
  return operation === 'resetPosition' ? 'W' : 'N';
}

function eryaB(operation, policy, toolId) {
  return {
    actionId: `NF-ERYA-BUBBLE/${operation}`,
    domain: 'erya-bubble',
    operation,
    policy,
    verificationTemplate: 'V-U',
    phase: 'A',
    toolId,
    currentToolId: null,
    capabilityStatus: 'implemented',
    notes: '每角色独立显隐/位置；可见区/DPI/多窗口 CAS；视图变化不改变任务',
    contract: 'apps/desktop/src/renderer/erya/bubble-app.tsx',
    evidence: 'apps/desktop/src/renderer/erya/bubble-app.tsx',
  };
}

const WORKBENCH_KINDS = ['pi', 'dsh'];
const WORKBENCH_OPERATIONS = [
  { operation: 'open', policy: 'N', verificationTemplate: 'V-D', status: 'implemented' },
  { operation: 'status', policy: 'R', verificationTemplate: 'V-D', status: 'implemented' },
  { operation: 'submitTask', policy: 'W', verificationTemplate: 'V-J', status: 'planned' },
  { operation: 'getTask', policy: 'R', verificationTemplate: 'V-J', status: 'planned' },
  { operation: 'cancelTask', policy: 'W', verificationTemplate: 'V-J', status: 'planned' },
  { operation: 'collectResult', policy: 'R', verificationTemplate: 'V-J', status: 'planned' },
];
const WORKBENCH_ACTIONS = WORKBENCH_KINDS.flatMap((kind) =>
  WORKBENCH_OPERATIONS.map((spec) => ({
    actionId: `NF-WORKBENCH/${kind}.${spec.operation}`,
    domain: 'workbench',
    operation: `${kind}.${spec.operation}`,
    policy: spec.policy,
    verificationTemplate: spec.verificationTemplate,
    phase: 'G',
    toolId: `native.workbench.${kind}.${spec.operation}`,
    currentToolId: null,
    capabilityStatus: spec.status,
    notes: '生命周期已有基础；任务提交/读取/取消/结果协议需新增；不从聊天文本猜成功',
    contract: 'apps/desktop/src/main/bootstrap/handlers.ts',
    evidence: 'apps/desktop/src/main/bootstrap/handlers.ts',
  })),
);

const ERYA_SETTINGS_CONTRACT = 'apps/desktop/src/main/erya/preview-bootstrap.ts';
const ERYA_DATA_CONTRACT = 'apps/desktop/src/main/erya/session-store.ts';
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
const ERYA_SETTINGS_SECTION_NOTES = {
  model: '模型与凭据管理；秘密不走通用设置写',
  permission: '权限/外发四档管理；Grant 与票据不走通用设置写',
  memory: '记忆与容量管理；删除/恢复走独立台账',
  task: '消息/任务管理；任务状态不通过设置写入',
  budget: '预算与调用上限；变更需可见',
  notification: '通知开关与渠道',
  data: '数据与恢复管理；高风险变更需专门审批',
};
const ERYA_DATA_OPERATIONS = [
  {
    operation: 'resolveRoot',
    policy: 'R',
    verificationTemplate: 'V-F',
    notes: '解析二丫数据根目录',
  },
  { operation: 'usage', policy: 'R', verificationTemplate: 'V-F', notes: '查看二丫数据占用' },
  {
    operation: 'clearMessages',
    policy: 'H',
    verificationTemplate: 'V-D',
    notes: '清理二丫消息；需专门审批',
  },
  {
    operation: 'migrate',
    policy: 'H',
    verificationTemplate: 'V-D',
    notes: '迁移二丫数据；档案隔离与恢复点',
  },
  {
    operation: 'backup',
    policy: 'W',
    verificationTemplate: 'V-F',
    notes: '备份二丫数据；回读摘要',
  },
  {
    operation: 'restore',
    policy: 'H',
    verificationTemplate: 'V-D',
    notes: '恢复二丫数据；覆盖前确认',
  },
];

const ERYA_SETTINGS_ACTIONS = [
  ...ERYA_BUBBLE_SETTING_ROLES.flatMap((role) =>
    ERYA_BUBBLE_SETTING_FIELDS.flatMap((field) =>
      ['read', 'update', 'reset'].map((operation) => ({
        actionId: `NF-ERYA-SETTINGS/bubble.${role}.${field}.${operation}`,
        operation: `bubble.${role}.${field}.${operation}`,
        policy: operation === 'read' ? 'R' : 'W',
        toolId: `erya.settings.bubble.${role}.${field}.${operation}`,
        notes: '每个角色的气泡尺寸/停留时长；按角色独立，可见区/DPI 校验',
      })),
    ),
  ),
  ...ERYA_SETTINGS_SECTIONS.flatMap((section) =>
    ['read', 'update', 'reset'].map((operation) => ({
      actionId: `NF-ERYA-SETTINGS/${section}.${operation}`,
      operation: `${section}.${operation}`,
      policy:
        operation === 'read' ? 'R' : section === 'permission' || section === 'data' ? 'H' : 'W',
      toolId: `erya.settings.${section}.${operation}`,
      notes: ERYA_SETTINGS_SECTION_NOTES[section],
    })),
  ),
];

const ERYA_DATA_ACTIONS = ERYA_DATA_OPERATIONS.map((spec) => ({
  actionId: `NF-ERYA-DATA/${spec.operation}`,
  operation: spec.operation,
  policy: spec.policy,
  verificationTemplate: spec.verificationTemplate,
  toolId: `erya.data.${spec.operation}`,
  notes: spec.notes,
}));

/** WEB-01 只读观察（F003）与 WEB-02 写操作（F004）。 */
const WEB_READ_DETAILS = {
  preconditions: [
    '目标网页存在且 profile/workspace/window/tab 可解析',
    '主 frame 文档 revision 与观察租约有效',
  ],
  postconditions: ['文档 revision 未变化', '输出经契约校验并标注截断/能力缺口'],
  cancelMode: 'cooperative',
  compensation: 'none',
  receiptLookup: false,
};
const WEB_SCROLL_DETAILS = {
  preconditions: [
    '目标网页存在且 profile/workspace/window/tab 可解析',
    '主 frame 文档 revision 与观察租约有效',
    '可选容器引用可解析且属于当前文档',
  ],
  postconditions: ['只回读滚动位置与边界，不点击、不提交、不导航', '文档 revision 未变化'],
  cancelMode: 'none',
  compensation: 'none',
  receiptLookup: false,
};
const WEB_WRITE_DETAILS = {
  preconditions: [
    '目标网页存在且 profile/workspace/window/tab 可解析',
    '主 frame 文档 revision、capture 与 ElementRef 有效',
    '已取得 L2 grant，且审批绑定目标/参数摘要',
    '执行前复检元素可见/可用且未被页面替换',
  ],
  postconditions: [
    '返回 applied/navigated/opened_tab/dialog_open/download_started/blocked/unknown',
    'operationId 回执写入宿主 journal，可按 operationId 查询',
    '导航/新标签/弹窗后旧 capture 与 ElementRef 明确失效',
    '未产生效果的 blocked 不记为 outcome_unknown；已产生效果但无法证明才记 unknown',
  ],
  cancelMode: 'cooperative',
  compensation: 'none',
  receiptLookup: true,
};
const WEB_WRITE_TEST = 'apps/desktop/tests/unit/erya-web-write-tools.test.ts';
const WEB_ACTIONS = [
  {
    actionId: 'NF-WEB/observe',
    operation: 'observe',
    toolId: 'web.observe',
    policy: 'R',
    notes: '限量语义树与元素引用；不含秘密；截断与能力缺口显式标注',
    details: WEB_READ_DETAILS,
  },
  {
    actionId: 'NF-WEB/locate',
    operation: 'locate',
    toolId: 'web.locate',
    policy: 'R',
    notes: '唯一才返回 ElementRef；多义返回 AMBIGUOUS，不默认取第一个',
    details: WEB_READ_DETAILS,
  },
  {
    actionId: 'NF-WEB/waitFor',
    operation: 'waitFor',
    toolId: 'web.waitFor',
    policy: 'R',
    notes: '条件白名单 + timeoutMs + 任务 deadline；超时返回 timed_out 与证据',
    details: WEB_READ_DETAILS,
  },
  {
    actionId: 'NF-WEB/click',
    operation: 'click',
    toolId: 'web.click',
    policy: 'W',
    notes: 'ElementRef 复检后单步点击；提交/支付/删除语义升 H，不自动追随新标签',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/fill',
    operation: 'fill',
    toolId: 'web.fill',
    policy: 'W',
    notes: '仅 replace 文本；宿主回读比对，敏感字段拒绝并交用户',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/select',
    operation: 'select',
    toolId: 'web.select',
    policy: 'W',
    notes: '单选 select 按 value/label 选择；回读当前选中项',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/scroll',
    operation: 'scroll',
    toolId: 'web.scroll',
    policy: 'N',
    notes: '有界滚动；不点击、不提交、不导航；不要求写审批',
    details: WEB_SCROLL_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/handleDialog',
    operation: 'handleDialog',
    toolId: 'web.handleDialog',
    policy: 'W',
    notes: '只处理宿主签发的当前弹窗；prompt/系统权限弹窗交用户',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/upload',
    operation: 'upload',
    toolId: 'web.upload',
    policy: 'H',
    notes: '用户在原生选择器选文件；不上传路径、不自动提交',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/expectDownload',
    operation: 'expectDownload',
    toolId: 'web.expectDownload',
    policy: 'W',
    notes: '明确触发后由 DownloadManager 核实际记录；不执行下载内容',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/submitApproved',
    operation: 'submitApproved',
    toolId: 'web.submitApproved',
    policy: 'H',
    notes: 'form digest + H 人工确认；超时 outcome_unknown，禁止自动重试',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/verify',
    operation: 'verify',
    toolId: 'web.verify',
    policy: 'R',
    notes: 'URL/element/text 三类声明式判据；网络响应不单独证明业务完成',
    details: WEB_READ_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
  {
    actionId: 'NF-WEB/cdp',
    operation: 'cdp',
    toolId: 'web.cdp',
    policy: 'H',
    notes: '通用 CDP method+params；仅当前授权 tab、H 逐次人工确认、响应脱敏、禁止自动批准',
    details: WEB_WRITE_DETAILS,
    testFile: WEB_WRITE_TEST,
  },
].map((spec) => ({
  ...spec,
  domain: 'web',
  verificationTemplate: 'V-T',
  phase: 'W',
  capabilityStatus: 'planned',
  currentToolId: spec.toolId,
  contract: 'apps/desktop/src/main/erya/web-automation.ts',
  evidence: 'docs/erya(二丫)/13-二丫全能力接入设计.md',
}));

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
  notebook: 'profile',
  note: 'profile',
  task: 'profile',
  canvas: 'profile',
  'note-ui': 'window',
  layout: 'window',
  'page-ui': 'workspace',
  viewer: 'workspace',
  system: 'profile',
  devtools: 'workspace',
  extension: 'profile',
  web: 'workspace',
};

const DETAILS_BY_VERIFICATION = {
  'V-T': {
    preconditions: ['目标窗口/工作区/标签存在且身份可解析', '导航或销毁前检查未保存内容'],
    postconditions: ['管理器回读顺序/归属/URL 或窗口状态'],
    cancelMode: 'best-effort',
    compensation: 'none',
    receiptLookup: false,
  },
  'V-D': {
    preconditions: ['对象 ID、实际 profile/workspace 范围与 revision 有效'],
    postconditions: ['回读目标字段与数量', '版本冲突拒绝'],
    cancelMode: 'cooperative',
    compensation: '按操作键对账，不盲重试',
    receiptLookup: true,
  },
  'V-F': {
    preconditions: ['受控 fileRef/真实路径/内容版本与锁检查'],
    postconditions: ['回读摘要/格式/路径/大小'],
    cancelMode: 'cooperative',
    compensation: '临时文件原子落地',
    receiptLookup: true,
  },
  'V-J': {
    preconditions: ['jobId、来源范围、提供方与预算'],
    postconditions: ['回读任务状态与实际产物'],
    cancelMode: 'requested/cancelled',
    compensation: '按 jobId 查询，不重复提交',
    receiptLookup: true,
  },
  'V-S': {
    preconditions: ['允许键/类型/旧值与 revision 明确'],
    postconditions: ['回读生效值，必要时检测重启后值'],
    cancelMode: 'none',
    compensation: '回滚需新版本校验',
    receiptLookup: false,
  },
  'V-U': {
    preconditions: ['可信窗口/面板、用户意图与视图 revision'],
    postconditions: ['主进程或可信 UI 回执与状态回读'],
    cancelMode: 'none',
    compensation: 'none',
    receiptLookup: false,
  },
  'V-M': {
    preconditions: ['原合同稳定身份、账号/日历、版本与时区'],
    postconditions: ['按合同回读目标字段'],
    cancelMode: 'cooperative',
    compensation: '按合同与操作键',
    receiptLookup: true,
  },
};

const TEST_FILE_BY_DOMAIN = {
  tab: 'apps/desktop/tests/unit/tab-manager.test.ts',
  window: 'apps/desktop/tests/unit/window-manager.test.ts',
  workspace: 'apps/desktop/tests/unit/workspace-register-handlers.test.ts',
  history: 'apps/desktop/tests/unit/history-register-handlers.test.ts',
  bookmark: 'apps/desktop/tests/unit/bookmark-register-handlers.test.ts',
  settings: 'apps/desktop/tests/unit/settings-register-handlers.test.ts',
  ui: 'apps/desktop/tests/unit/layout-dedupe.test.ts',
  download: 'apps/desktop/tests/unit/download-register-handlers.test.ts',
  import: 'apps/desktop/tests/unit/import-register-handlers.test.ts',
  backup: 'apps/desktop/tests/unit/backup-create-roundtrip.test.ts',
  dialog: 'apps/desktop/tests/unit/file-handlers.test.ts',
  file: 'apps/desktop/tests/unit/file-handlers.test.ts',
  editor: 'apps/desktop/tests/unit/editor-handlers.test.ts',
  'file-association': 'apps/desktop/tests/unit/file-association-handlers.test.ts',
  pihost: 'apps/desktop/tests/unit/pi-web-host-register-handlers.test.ts',
  dsh: 'apps/desktop/tests/unit/deepseek-harness-register-handlers.test.ts',
  screenshot: 'apps/desktop/tests/unit/capture-overlay.test.ts',
  clipper: 'apps/desktop/tests/e2e/clipper.spec.ts',
  page: 'apps/desktop/tests/unit/page-context-ipc-handlers.test.ts',
  translate: 'apps/desktop/tests/e2e/translate.spec.ts',
  mail: 'apps/desktop/tests/unit/mail-manager.test.ts',
  update: 'apps/desktop/tests/unit/update-register-handlers.test.ts',
  runtime: 'apps/desktop/tests/unit/runtime-portable-node.test.ts',
  logs: 'apps/desktop/tests/unit/startup-log.test.ts',
  calendar: 'apps/desktop/tests/unit/calendar.test.ts',
  notebook: 'apps/desktop/tests/unit/notebook-domain.test.ts',
  note: 'apps/desktop/tests/unit/note-editor.test.tsx',
  task: 'apps/desktop/tests/unit/notebook-domain.test.ts',
  canvas: 'apps/desktop/tests/unit/sticky-canvas.test.tsx',
  'note-ui': 'apps/desktop/tests/unit/notebook-view.test.tsx',
  layout: 'apps/desktop/tests/unit/layout-noop.test.ts',
  'page-ui': 'apps/desktop/tests/unit/zoom-control.test.ts',
  viewer: 'apps/desktop/tests/unit/file-viewer.test.tsx',
  system: 'apps/desktop/tests/unit/lifecycle-cleanup.test.ts',
  devtools: 'apps/desktop/tests/unit/devtools-shortcuts.test.ts',
  extension: 'apps/desktop/tests/unit/extension-loader.test.ts',
  'genoffice-home': 'apps/desktop/tests/unit/genoffice-home-handlers.test.ts',
  'genoffice-editor': 'apps/desktop/tests/e2e/genoffice-editors.spec.ts',
  'erya-input': 'apps/desktop/tests/unit/erya-omnibox.test.tsx',
  'erya-bubble': 'apps/desktop/tests/unit/erya-bubble.test.tsx',
  'erya-settings': 'apps/desktop/tests/unit/erya-settings.test.tsx',
  'erya-data': 'apps/desktop/tests/unit/erya-session.test.ts',
  web: 'apps/desktop/tests/unit/erya-web-tools.test.ts',
  'phone-link': 'apps/desktop/tests/unit/phone-link-server.test.ts',
};

function testFileFor(domain, operation) {
  if (domain === 'workbench') {
    return operation?.startsWith('dsh.')
      ? 'apps/desktop/tests/unit/deepseek-harness-register-handlers.test.ts'
      : 'apps/desktop/tests/unit/pi-web-host-register-handlers.test.ts';
  }
  return TEST_FILE_BY_DOMAIN[domain];
}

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

/** 设计文档 §2.4 可见设置键表：23 行。 */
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

/** 设计文档 §2.5 GenOffice Home 方法表：91 行。 */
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

/** `GENOFFICE_KINDS` 是六编辑器的源码真源。 */
function parseGenofficeEditorKinds(source) {
  const block = source.match(/export const GENOFFICE_KINDS = \[([\s\S]*?)\] as const/);
  if (!block) return [];
  return [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

/** registry.ts 的工具 ID：字面量 + `...([...] as const)` 数组。 */
function parseRegisteredTools(source) {
  const tools = new Set();
  for (const match of source.matchAll(/toolId:\s*'([^']+)'/g)) tools.add(match[1]);
  for (const match of source.matchAll(/\.\.\.\(\s*\[([\s\S]*?)\]\s*as const\s*\)/g)) {
    for (const item of match[1].matchAll(/'([^']+)'/g)) {
      // 同一数组可能同时含工具 ID 与 access 值（read/write）；只收工具 ID 形状。
      if (/^[a-z][a-zA-Z0-9]*(?:[._][a-zA-Z0-9]+)+$/.test(item[1])) tools.add(item[1]);
    }
  }
  return tools;
}

/** shared/erya-tool-registry.ts 中完成运行验收的工具（单一真源）。 */
function parseVerifiedTools(source) {
  const block = source.match(/const VERIFIED_TOOLS = new Set<EryaToolId>\(\[([\s\S]*?)\]\);/);
  return new Set(block ? [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]) : []);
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

function buildActions({
  mainChannels,
  calendarChannels,
  designRows,
  settingsRows,
  genofficeHomeRows,
  genofficeEditorKinds,
  registeredTools,
}) {
  const mainSet = new Set(mainChannels);
  const calendarSet = new Set(calendarChannels);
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

  for (const spec of NF_ACTIONS) {
    actions.push(
      makeAction({
        actionId: spec.actionId,
        channel: null,
        operation: spec.operation,
        domain: spec.domain,
        decision: spec.toolId,
        policy: spec.policy,
        verificationTemplate: spec.verificationTemplate,
        phase: spec.phase,
        sourceKind: 'non-rpc',
        contract: spec.contract,
        evidence: spec.evidence,
        notes: spec.notes,
        origin: 'design-nf',
        toolId: spec.toolId,
        currentToolId: spec.currentToolId,
        status: spec.capabilityStatus,
      }),
    );
  }

  for (const spec of NF_REMAINING_ACTIONS) {
    actions.push(
      makeAction({
        actionId: spec.actionId,
        channel: null,
        operation: spec.operation,
        domain: spec.domain,
        decision: spec.toolId,
        policy: spec.policy,
        verificationTemplate: spec.verificationTemplate,
        phase: spec.phase,
        sourceKind: 'non-rpc',
        contract: spec.contract,
        evidence: spec.evidence,
        notes: spec.notes,
        origin: 'design-nf',
        toolId: spec.toolId,
        currentToolId: spec.currentToolId,
        status: spec.capabilityStatus,
        callModeOverride: spec.callModeOverride,
      }),
    );
  }

  for (const spec of WEB_ACTIONS) {
    actions.push(
      makeAction({
        actionId: spec.actionId,
        channel: null,
        operation: spec.operation,
        domain: spec.domain,
        decision: spec.toolId,
        policy: spec.policy,
        verificationTemplate: spec.verificationTemplate,
        phase: spec.phase,
        sourceKind: 'non-rpc',
        contract: spec.contract,
        evidence: spec.evidence,
        notes: spec.notes,
        origin: 'design-web',
        toolId: spec.toolId,
        currentToolId: spec.currentToolId,
        status: spec.capabilityStatus,
        detailsOverride: spec.details,
        testFileOverride: spec.testFile,
      }),
    );
  }

  const eryaAndWorkbenchActions = [
    ...ERYA_INPUT_ACTIONS.map((spec) => ({ spec, origin: 'design-erya-input' })),
    ...ERYA_BUBBLE_ACTIONS.map((spec) => ({ spec, origin: 'design-erya-bubble' })),
    ...WORKBENCH_ACTIONS.map((spec) => ({ spec, origin: 'design-workbench' })),
  ];
  for (const { spec, origin } of eryaAndWorkbenchActions) {
    actions.push(
      makeAction({
        actionId: spec.actionId,
        channel: null,
        operation: spec.operation,
        domain: spec.domain,
        decision: spec.toolId,
        policy: spec.policy,
        verificationTemplate: spec.verificationTemplate,
        phase: spec.phase,
        sourceKind: 'non-rpc',
        contract: spec.contract,
        evidence: spec.evidence,
        notes: spec.notes,
        origin,
        toolId: spec.toolId,
        currentToolId: spec.currentToolId,
        status: spec.capabilityStatus,
      }),
    );
  }

  const eryaSettingsData = [
    ...ERYA_SETTINGS_ACTIONS.map((spec) => ({ spec, origin: 'design-erya-settings' })),
    ...ERYA_DATA_ACTIONS.map((spec) => ({ spec, origin: 'design-erya-data' })),
  ];
  for (const { spec, origin } of eryaSettingsData) {
    const isData = spec.actionId.startsWith('NF-ERYA-DATA/');
    const isBubble = spec.actionId.includes('bubble.');
    const contract = isData ? ERYA_DATA_CONTRACT : ERYA_SETTINGS_CONTRACT;
    actions.push(
      makeAction({
        actionId: spec.actionId,
        channel: null,
        operation: spec.operation,
        domain: isData ? 'erya-data' : 'erya-settings',
        decision: spec.toolId,
        policy: spec.policy,
        verificationTemplate: isData ? spec.verificationTemplate : 'V-S',
        phase: 'A',
        sourceKind: 'non-rpc',
        contract,
        evidence: isBubble ? 'apps/desktop/src/renderer/erya/bubble-app.tsx' : contract,
        notes: spec.notes,
        origin,
        toolId: spec.toolId,
        currentToolId: null,
        status: 'planned',
      }),
    );
  }

  for (const row of settingsRows) {
    const variants = [
      {
        suffix: 'read',
        policy: 'R',
        toolId: 'browser.settings.readAllowed',
        notes: '只读已登记键',
      },
      {
        suffix: 'update',
        policy: row.policy,
        toolId: 'browser.settings.updateAllowed',
        notes: '仅接受已登记键、类型与值域',
      },
      {
        suffix: 'reset',
        policy: row.policy,
        toolId: 'browser.settings.resetAllowed',
        notes: '恢复当前版本默认值并保持其他键不变',
      },
    ];
    for (const variant of variants) {
      actions.push(
        makeAction({
          actionId: `NF-SETTINGS/${row.key}/${variant.suffix}`,
          channel: null,
          operation: `${row.key}.${variant.suffix}`,
          domain: 'settings',
          decision: variant.toolId,
          policy: variant.policy,
          verificationTemplate: 'V-S',
          phase: row.phase,
          sourceKind: 'non-rpc',
          contract: SETTINGS_CONTRACT,
          evidence: SETTINGS_SECTION_FILES[row.source] ?? SETTINGS_CONTRACT,
          notes: `${row.key}；字段来源 ${row.source}；${variant.notes}；禁止表外任意 key`,
          origin: 'design-settings',
          toolId: variant.toolId,
          currentToolId: null,
          status: 'implemented',
        }),
      );
    }
  }

  for (const row of genofficeHomeRows) {
    const isStub = /桩|未实现|固定默认/.test(row.judgment);
    const policy = isStub
      ? 'I'
      : GENOFFICE_HOME_READ.has(row.method)
        ? 'R'
        : GENOFFICE_HOME_HIGH.has(row.method)
          ? 'H'
          : GENOFFICE_HOME_NAV.has(row.method)
            ? 'N'
            : 'W';
    const verificationTemplate = isStub
      ? 'V-U'
      : GENOFFICE_HOME_SETTINGS.has(row.method)
        ? 'V-S'
        : GENOFFICE_HOME_UI.has(row.method)
          ? 'V-U'
          : 'V-F';
    actions.push(
      makeAction({
        actionId: `NF-GENOFFICE-HOME/${row.method}`,
        channel: null,
        operation: row.method,
        domain: 'genoffice-home',
        decision: isStub ? '内部/兼容桩；不注册模型工具' : `genoffice.${row.method}`,
        policy,
        verificationTemplate,
        phase: 'G',
        sourceKind: 'non-rpc',
        contract: GENOFFICE_HOME_CONTRACT,
        evidence: GENOFFICE_HOME_CONTRACT,
        notes: `${row.judgment}；${row.decision}；设计文档 13 §2.5`,
        origin: 'design-genoffice-home',
        toolId: isStub ? null : `genoffice.${row.method}`,
        currentToolId: null,
        status: isStub ? 'unsupported' : 'implemented',
        callModeOverride: isStub
          ? 'internal'
          : GENOFFICE_HOME_HANDOFF.has(row.method)
            ? 'handoff'
            : undefined,
        exclusionReasonOverride: isStub
          ? 'GenOffice Home 兼容桩/未实现，按设计 §2.5 不注册执行工具'
          : undefined,
      }),
    );
  }

  for (const kind of genofficeEditorKinds) {
    for (const operation of GENOFFICE_EDITOR_OPERATIONS) {
      const policy = operation === 'readSelection' ? 'R' : 'W';
      actions.push(
        makeAction({
          actionId: `NF-GENOFFICE-EDITOR/${kind}/${operation}`,
          channel: null,
          operation: `${kind}.${operation}`,
          domain: 'genoffice-editor',
          decision: `genoffice.${kind}.${operation}`,
          policy,
          verificationTemplate: 'V-F',
          phase: 'G',
          sourceKind: 'non-rpc',
          contract: GENOFFICE_EDITOR_CONTRACT,
          evidence: `vendor/genoffice/apps/${kind}/src/renderer/App.tsx`,
          notes: `${GENOFFICE_EDITOR_NOTES[kind] ?? '六编辑器能力探测待做'}；设计文档 13 §2.3 NF-GENOFFICE-EDITOR`,
          origin: 'design-genoffice-editor',
          toolId: `genoffice.${kind}.${operation}`,
          currentToolId: null,
          status: 'planned',
        }),
      );
    }
  }

  // 稳定输出：actionId 排序
  actions.sort((a, b) => a.actionId.localeCompare(b.actionId));
  return { actions, coveredMain, coveredCalendar };
}

function makeAction({
  actionId,
  channel,
  operation,
  domain,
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
  callModeOverride,
  exclusionReasonOverride,
  detailsOverride,
  testFileOverride,
}) {
  const callMode = callModeOverride ?? callModeFor(policy, decision, status);
  const excluded = status === 'deprecated' || policy === 'I';
  const verified = currentToolId !== null && verifiedToolIds.has(currentToolId);
  const exclusionReason =
    exclusionReasonOverride ??
    (status === 'deprecated'
      ? 'CUT-01 退役通道，不再作为模型工具候选'
      : policy === 'I'
        ? '内部协议/兼容入口，不注册模型工具'
        : null);
  const actionDomain = channel ? domainOf(channel) : domain;
  const details =
    detailsOverride ??
    DETAILS_BY_VERIFICATION[verificationTemplate] ??
    DETAILS_BY_VERIFICATION['V-U'];
  const testFile = testFileOverride ?? testFileFor(actionDomain, operation);
  return {
    actionId,
    name: channel ?? operation,
    domain: actionDomain,
    sourceKind,
    contract,
    channel: channel ?? null,
    operation: operation ?? null,
    evidence,
    decision,
    origin,
    policy,
    verificationTemplate,
    phase,
    callMode,
    capabilityStatus: verified ? 'verified' : status,
    toolId,
    currentToolId,
    toolStatus: verified ? 'verified' : currentToolId ? 'preview' : toolId ? 'planned' : 'none',
    resourceScope: RESOURCE_SCOPE[actionDomain] ?? 'unknown',
    coverage: excluded ? 'excluded' : 'included',
    exclusionReason,
    detailStatus: 'template-derived',
    preconditions: details.preconditions,
    postconditions: details.postconditions,
    cancelMode: details.cancelMode,
    compensation: details.compensation,
    receiptLookup: details.receiptLookup,
    testId: testFile ?? `planned:${actionId}`,
    testStatus: testFile ? 'existing' : 'planned',
    lastVerifiedAt: verified ? LAST_VERIFIED_AT : null,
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

function renderNfTable(rows) {
  if (rows.length === 0) return '（无）\n';
  const header =
    '| actionId | 操作 | 策略 | 能力状态 | toolId | 阶段 |\n| --- | --- | --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map(
        (row) =>
          `| ${row.actionId} | ${row.operation} | ${row.policy} | ${row.capabilityStatus} | ${row.toolId ?? '—'} | ${row.phase} |`,
      )
      .join('\n') +
    '\n'
  );
}

function renderSettingsTable(rows) {
  if (rows.length === 0) return '（无）\n';
  const header =
    '| 设置键 | 字段来源 | read | update/reset | 阶段 |\n| --- | --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map((row) => `| ${row.key} | ${row.source} | R | ${row.policy} | ${row.phase} |`)
      .join('\n') +
    '\n'
  );
}

function renderGenofficeHomeTable(rows, stubs) {
  const realRows = rows.filter((row) => row.capabilityStatus !== 'unsupported');
  const header = '| 方法 | 策略 | 核验 | toolId |\n| --- | --- | --- | --- |\n';
  const table =
    realRows.length === 0
      ? '（无真实方法）\n'
      : header +
        realRows
          .map(
            (row) =>
              `| ${row.operation} | ${row.policy} | ${row.verificationTemplate} | ${row.toolId ?? '—'} |`,
          )
          .join('\n') +
        '\n';
  const stubLine =
    stubs.length === 0
      ? '（无兼容桩）'
      : `兼容桩/未实现 ${stubs.length} 个（不注册工具、排除出分母）：${stubs
          .map((row) => row.operation)
          .join('、')}`;
  return `${table}\n${stubLine}\n`;
}

function renderGenofficeEditorTable(kinds, actions) {
  const header =
    `| 编辑器 | ${GENOFFICE_EDITOR_OPERATIONS.join(' | ')} |\n` +
    `| --- | ${GENOFFICE_EDITOR_OPERATIONS.map(() => '---').join(' | ')} |\n`;
  const rows = kinds.map((kind) => {
    const cells = GENOFFICE_EDITOR_OPERATIONS.map((operation) => {
      const action = actions.find(
        (item) => item.actionId === `NF-GENOFFICE-EDITOR/${kind}/${operation}`,
      );
      return action ? `${action.policy}·${action.capabilityStatus}` : '—';
    });
    return `| ${kind} | ${cells.join(' | ')} |`;
  });
  return header + rows.join('\n') + '\n';
}

function renderEryaInputTable(rows) {
  const header = '| actionId | 策略 | 核验 | toolId |\n| --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map(
        (row) =>
          `| ${row.actionId} | ${row.policy} | ${row.verificationTemplate} | ${row.toolId ?? '—'} |`,
      )
      .join('\n') +
    '\n'
  );
}

function renderEryaBubbleTable(rows) {
  const operations = ['show', 'hide', 'move', 'resetPosition'];
  const header =
    `| 角色 | ${operations.join(' | ')} |\n` +
    `| --- | ${operations.map(() => '---').join(' | ')} |\n`;
  const roleRows = ERYA_BUBBLE_ROLES.map((role) => {
    const cells = operations.map((operation) => {
      const action = rows.find((item) => item.actionId === `NF-ERYA-BUBBLE/${role}.${operation}`);
      return action ? `${action.policy}·${action.capabilityStatus}` : '—';
    });
    return `| ${role} | ${cells.join(' | ')} |`;
  });
  const globalRows = rows
    .filter((item) => !item.actionId.includes('.'))
    .map((item) => `- ${item.actionId}：${item.policy}·${item.capabilityStatus}`);
  return `${header}${roleRows.join('\n')}\n\n${globalRows.join('\n')}\n`;
}

function renderWorkbenchTable(rows, kinds, operations) {
  const header =
    `| 工作台 | ${operations.map((item) => item.operation).join(' | ')} |\n` +
    `| --- | ${operations.map(() => '---').join(' | ')} |\n`;
  const body = kinds.map((kind) => {
    const cells = operations.map((spec) => {
      const action = rows.find(
        (item) => item.actionId === `NF-WORKBENCH/${kind}.${spec.operation}`,
      );
      return action ? `${action.policy}·${action.capabilityStatus}` : '—';
    });
    return `| ${kind} | ${cells.join(' | ')} |`;
  });
  return `${header}${body.join('\n')}\n`;
}

function renderEryaSettingsTable(rows) {
  const header = '| actionId | 策略 | 核验 | toolId |\n| --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map(
        (row) =>
          `| ${row.actionId} | ${row.policy} | ${row.verificationTemplate} | ${row.toolId ?? '—'} |`,
      )
      .join('\n') +
    '\n'
  );
}

function renderEryaDataTable(rows) {
  const header = '| actionId | 策略 | 核验 | toolId |\n| --- | --- | --- | --- |\n';
  return (
    header +
    rows
      .map(
        (row) =>
          `| ${row.actionId} | ${row.policy} | ${row.verificationTemplate} | ${row.toolId ?? '—'} |`,
      )
      .join('\n') +
    '\n'
  );
}

function main() {
  const mainChannels = parseChannels(read(IPC_SCHEMA));
  const calendarChannels = parseChannels(read(CALENDAR_SCHEMA));
  const designRows = parseDesignRows(read(DESIGN_DOC));
  const settingsRows = parseSettingsRows(read(DESIGN_DOC));
  const genofficeHomeRows = parseGenofficeHomeRows(read(DESIGN_DOC));
  const genofficeEditorKinds = parseGenofficeEditorKinds(read(GENOFFICE_PATHS));
  const registeredTools = parseRegisteredTools(read(REGISTRY));
  verifiedToolIds = parseVerifiedTools(read(TOOL_REGISTRY));
  const appVersion = parseAppVersion(read(CHANGELOG));

  if (designRows.length !== 160) {
    throw new Error(`设计文档 §2.2 基线行应为 160，实际 ${designRows.length}`);
  }
  if (settingsRows.length !== 23) {
    throw new Error(`设计文档 §2.4 可见设置键应为 23，实际 ${settingsRows.length}`);
  }
  if (genofficeHomeRows.length !== 91) {
    throw new Error(`设计文档 §2.5 GenOffice Home 方法应为 91，实际 ${genofficeHomeRows.length}`);
  }
  if (genofficeEditorKinds.length !== 6) {
    throw new Error(`GENOFFICE_KINDS 六编辑器应为 6，实际 ${genofficeEditorKinds.length}`);
  }

  const { actions } = buildActions({
    mainChannels,
    calendarChannels,
    designRows,
    settingsRows,
    genofficeHomeRows,
    genofficeEditorKinds,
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
  const nfRows = actions.filter((action) => action.origin === 'design-nf');
  const settingsActions = actions.filter((action) => action.origin === 'design-settings');
  const genofficeHomeActions = actions.filter(
    (action) => action.origin === 'design-genoffice-home',
  );
  const genofficeHomeStubs = genofficeHomeActions.filter(
    (action) => action.capabilityStatus === 'unsupported',
  );
  const genofficeEditorActions = actions.filter(
    (action) => action.origin === 'design-genoffice-editor',
  );
  const eryaInputActions = actions.filter((action) => action.origin === 'design-erya-input');
  const eryaBubbleActions = actions.filter((action) => action.origin === 'design-erya-bubble');
  const workbenchActions = actions.filter((action) => action.origin === 'design-workbench');
  const eryaSettingsActions = actions.filter((action) => action.origin === 'design-erya-settings');
  const eryaDataActions = actions.filter((action) => action.origin === 'design-erya-data');
  const webActions = actions.filter((action) => action.origin === 'design-web');
  const webVerifiedCount = webActions.filter(
    (action) => action.capabilityStatus === 'verified',
  ).length;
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
      nfDomainActions: NF_ACTIONS.length + NF_REMAINING_ACTIONS.length,
      settingsKeys: settingsRows.length,
      settingsActions: settingsActions.length,
      genofficeHomeMethods: genofficeHomeRows.length,
      genofficeHomeReal: genofficeHomeActions.length - genofficeHomeStubs.length,
      genofficeHomeStubs: genofficeHomeStubs.length,
      genofficeEditorKinds: genofficeEditorKinds.length,
      genofficeEditorOperations: GENOFFICE_EDITOR_OPERATIONS.length,
      genofficeEditorActions: genofficeEditorActions.length,
      eryaInputActions: eryaInputActions.length,
      eryaBubbleRoles: ERYA_BUBBLE_ROLES.length,
      eryaBubbleActions: eryaBubbleActions.length,
      workbenchKinds: WORKBENCH_KINDS.length,
      workbenchOperations: WORKBENCH_OPERATIONS.length,
      workbenchActions: workbenchActions.length,
      eryaSettingsActions: eryaSettingsActions.length,
      eryaDataActions: eryaDataActions.length,
      webActions: webActions.length,
    },
    scope: {
      covered: [
        'rpc',
        'rpc-contract',
        'rpc-retired',
        'non-rpc',
        'settings',
        'genoffice-home',
        'genoffice-editor',
        'erya-input',
        'erya-bubble',
        'erya-settings',
        'erya-data',
        'workbench',
        'web',
      ],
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
      existingTests: included.filter((action) => action.testStatus === 'existing').length,
      plannedTests: included.filter((action) => action.testStatus === 'planned').length,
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
    '# 二丫原子动作清单 · 全登记面报告（ALL-01/ALL-02 收口）',
    '',
    '> 生成器：`scripts/erya-action-manifest.mjs`；清单：`action-manifest.json`。',
    `> 基线：${appVersion} · 主 IPC ${mainChannels.length} 通道 · 日历合同 ${calendarChannels.length} 通道 · 设计基线 ${designRows.length} 行 · NF 领域 ${NF_ACTIONS.length + NF_REMAINING_ACTIONS.length} 个动作 · 设置键 ${settingsRows.length} 个 · GenOffice Home ${genofficeHomeRows.length} 个方法 · 编辑器 ${genofficeEditorKinds.length} 个 · ERYA 输入 ${eryaInputActions.length} / 气泡 ${eryaBubbleActions.length} / 设置 ${eryaSettingsActions.length} / 数据 ${eryaDataActions.length} / 工作台 ${workbenchActions.length} / WEB ${webActions.length}。`,
    `> 本报告已覆盖当前清单全部已登记面；字段级细节与 testId 已补齐，${verifiedToolIds.size} 个已登记工具完成运行验收并按 verified 公布。`,
    '',
    '## 1. 覆盖概览',
    '',
    '| 指标 | 数值 | 说明 |',
    '| --- | --- | --- |',
    `| 清单总行 | ${actions.length} | 含退役通道 |`,
    `| U 分母候选 | ${included.length} | 排除内部 I 与退役通道 |`,
    `| 已登记工具 | ${manifest.coverage.registeredTools + manifest.coverage.verified} | registry.ts 当前 ${registeredTools.size} 个工具；其中已验收 ${manifest.coverage.verified}、preview ${manifest.coverage.registeredTools} |`,
    `| 计划工具 | ${manifest.coverage.plannedTools} | 有拟 toolId，尚未登记 |`,
    `| 无工具（含交接/受控分支） | ${manifest.coverage.noTool} | 需领域适配或人工接管 |`,
    `| 已验收 V | ${manifest.coverage.verified} | 已按逐动作运行验收通过；未验收工具不得公布可用 |`,
    `| 测试引用（现有/计划） | ${manifest.coverage.existingTests} / ${manifest.coverage.plannedTests} | 现有测试文件映射；未覆盖的标 planned |`,
    `| 仅人工交接 H | ${manifest.coverage.handoff} | 不计入自动覆盖 |`,
    `| unknown | ${manifest.coverage.unknown} | 当前清单已清零；字段级细节见下方限制 |`,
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
    '## 4. NF 领域动作（2026-12-05，第 2/6 步）',
    '',
    `覆盖笔记本/笔记/任务/画布便签/邮件草稿与界面/布局/页内操作/查看器/系统/DevTools/扩展，共 ${nfRows.length} 个动作；画布 resize/媒体/视口类按完整画布 E 批登记为 planned。`,
    '',
    renderNfTable(nfRows),
    '## 5. 可见设置键动作（2026-12-05，第 3 步）',
    '',
    `每个键派生 read/update/reset 三个动作，共 ${settingsActions.length} 个；reset 使用当前版本默认值并保持其他键不变，禁止表外任意 key。`,
    '',
    renderSettingsTable(settingsRows),
    '## 6. GenOffice Home 方法（2026-12-05，第 4 步）',
    '',
    `逐项对照 home-handlers.ts 的 switch：${genofficeHomeRows.length} 个方法，其中真实方法 ${genofficeHomeActions.length - genofficeHomeStubs.length} 个、兼容桩/未实现 ${genofficeHomeStubs.length} 个。桩不注册工具并排除出分母。`,
    '',
    renderGenofficeHomeTable(genofficeHomeActions, genofficeHomeStubs),
    '## 7. GenOffice Editor 六编辑器能力矩阵（2026-12-05，第 5 步）',
    '',
    `编辑器真源为 paths.ts 的 GENOFFICE_KINDS（${genofficeEditorKinds.length} 个）；每个编辑器登记 readSelection/edit/save/export/undo 五个动作，共 ${genofficeEditorActions.length} 个。当前全部为 planned，能力探测与版本化供应商适配在 G 批/FUT 专项完成，不能以 Home 可打开文档声称可编辑。`,
    '',
    renderGenofficeEditorTable(genofficeEditorKinds, genofficeEditorActions),
    '## 8. NF-ERYA 输入 / 双气泡与工作台协议（2026-12-05，第 7 步）',
    '',
    `输入区 ${eryaInputActions.length} 个动作（A 批）；双气泡 ${ERYA_BUBBLE_ROLES.length} 个角色 × show/hide/move/resetPosition + 选择会话/恢复消息，共 ${eryaBubbleActions.length} 个（A 批）；Pi/DSH 工作台 ${WORKBENCH_KINDS.length} 个 × ${WORKBENCH_OPERATIONS.length} 个操作，共 ${workbenchActions.length} 个（G 批，任务协议待新增）。`,
    '',
    '### 8.1 地址栏输入',
    '',
    renderEryaInputTable(eryaInputActions),
    '### 8.2 双气泡',
    '',
    renderEryaBubbleTable(eryaBubbleActions),
    '',
    '### 8.3 Pi / DSH 工作台',
    '',
    renderWorkbenchTable(workbenchActions, WORKBENCH_KINDS, WORKBENCH_OPERATIONS),
    '## 9. NF-ERYA 设置与数据（2026-12-05，第 8 步）',
    '',
    `双气泡尺寸/时长 ${ERYA_BUBBLE_SETTING_ROLES.length} 角色 × ${ERYA_BUBBLE_SETTING_FIELDS.length} 字段 × read/update/reset = ${ERYA_BUBBLE_SETTING_ROLES.length * ERYA_BUBBLE_SETTING_FIELDS.length * 3} 个；设置分区 ${ERYA_SETTINGS_SECTIONS.length} 个 × 3 = ${ERYA_SETTINGS_SECTIONS.length * 3} 个；数据管理 ${eryaDataActions.length} 个。全部 planned，秘密/Grant 不走通用设置写。`,
    '',
    '### 9.1 双气泡与设置分区',
    '',
    renderEryaSettingsTable(eryaSettingsActions),
    '',
    '### 9.2 数据管理',
    '',
    renderEryaDataTable(eryaDataActions),
    '## 10. 网页观察与写操作（WEB-01/WEB-02，F003/F004）',
    '',
    `observe/locate/waitFor + click/fill/select/scroll/handleDialog/upload/expectDownload/submitApproved/verify 共 ${webActions.length} 个动作；只读 R、滚动 N、写操作 W/H。当前已验收 ${webVerifiedCount}/${webActions.length}。`,
    '',
    renderNfTable(webActions),
    '## 11. 待展开面（不计入本报告分母）',
    '',
    ...(PENDING_SURFACES.length > 0 ? PENDING_SURFACES.map((item) => `- ${item}`) : ['（无）']),
    '',
    '## 12. 已登记工具映射缺口',
    '',
    `registry.ts 当前 ${registeredTools.size} 个工具中，未映射 actionId 的数量：${unmappedTools.length}。`,
    '',
    ...(unmappedTools.length > 0 ? unmappedTools.map((tool) => `- ${tool}`) : ['（无）']),
    '',
    '## 13. 当前限制（不能宣称 ALL-01 完成）',
    '',
    '- 前置/后置条件、取消/补偿与回执已按核验模板模板化补齐；逐动作定制仍需在实现验收时确认。',
    `- testId 已映射现有单测/E2E ${manifest.coverage.existingTests} 个；其余 ${manifest.coverage.plannedTests} 个为 planned 引用，需在能力实现时补真实用例。`,
    '- RPC 动作名暂用通道名，尚未做业务语义命名与别名归并。',
    '- 资源归属按领域默认值推导，需逐动作核验（尤其跨工作区/无痕边界）。',
    '- 检查脚本尚未接入 `pnpm verify` 硬门禁；本报告不提供 0/100 等猜测覆盖率。',
    '',
  ].join('\n');

  writeFileSync(resolve(repoRoot, REPORT), report);

  console.log(
    `[erya-actions] 生成 ${actions.length} 行动作（U=${included.length}，已验收=${manifest.coverage.verified}，preview工具=${manifest.coverage.registeredTools}，新增通道=${newChannelRows.length}，NF领域=${nfRows.length}，设置键动作=${settingsActions.length}，GenOfficeHome=${genofficeHomeActions.length}，GenOfficeEditor=${genofficeEditorActions.length}，ERYA输入=${eryaInputActions.length}，气泡=${eryaBubbleActions.length}，ERYA设置=${eryaSettingsActions.length}，ERYA数据=${eryaDataActions.length}，工作台=${workbenchActions.length}，WEB=${webActions.length}）`,
  );
  console.log(`[erya-actions] 输出 ${MANIFEST}`);
  console.log(`[erya-actions] 输出 ${REPORT}`);
  if (!existsSync(resolve(repoRoot, MANIFEST))) throw new Error('manifest 写入失败');
}

main();
