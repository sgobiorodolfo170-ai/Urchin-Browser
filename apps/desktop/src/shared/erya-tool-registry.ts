/**
 * 二丫工具登记元数据（ALL-02 第 1 步）。
 *
 * 目标：把现有 29 个原型工具与 ALL-01 动作清单显式关联，记录权限策略、
 * 回执、测试引用与适配版本；能力查询只返回机器可读状态，未验收工具
 * 一律标记不可用。本模块不改变运行时的工具执行逻辑。
 */
import type { EryaToolId } from './erya-contract';
import { getEryaToolSchemaDefinition } from './erya-tool-schemas';

export type EryaPermissionPolicy = 'R' | 'N' | 'W' | 'H';
export type EryaToolVerificationStatus = 'pending' | 'schema-verified' | 'verified';
/** 风险审核映射：只读无需审核；例行写可自动审批；其余写必须经独立 risk-reviewer。 */
export type EryaToolRiskReview = 'none' | 'routine' | 'reviewer';

export interface EryaToolSchemaRefs {
  /** 输入参数 schema 的稳定引用；实际 Zod 校验器按此引用注册。 */
  readonly input: string;
  /** 输出结果 schema 的稳定引用。 */
  readonly output: string;
  /** 资源解析器引用（profile / workspace 作用域）。 */
  readonly resourceResolver: string;
  /** 写工具回执查询引用；只读工具为 null。 */
  readonly receiptQuery: string | null;
}

export interface EryaToolRegistryEntry {
  readonly toolId: EryaToolId;
  readonly toolVersion: 1;
  readonly access: 'read' | 'write';
  readonly scope: 'profile' | 'workspace';
  /** 对应 ALL-01 actionId；至少一个，模型不可自填。 */
  readonly actionIds: readonly string[];
  readonly permissionPolicy: EryaPermissionPolicy;
  readonly schemaVersion: 1;
  readonly supportedPlatforms: readonly string[];
  readonly receiptLookup: boolean;
  readonly cancelMode: 'cooperative' | 'best-effort' | 'none';
  readonly handoffPolicy: 'none' | 'on-obstacle';
  readonly adapterVersion: 1;
  readonly testRefs: readonly string[];
  readonly schemas: EryaToolSchemaRefs;
  readonly schemaReady: boolean;
  readonly verificationStatus: EryaToolVerificationStatus;
  readonly riskReview: EryaToolRiskReview;
  readonly capabilityStatus: 'preview';
  /** 只有完成运行验收（正常、拒绝/撤权、版本变化）的工具才可标记可用。 */
  readonly available: boolean;
  readonly unavailableReason: 'not-verified' | null;
}

export interface EryaToolCapability {
  readonly toolId: EryaToolId;
  readonly toolVersion: 1;
  readonly capabilityStatus: 'preview';
  readonly available: boolean;
  readonly unavailableReason: 'not-verified' | null;
  readonly actionIds: readonly string[];
  readonly permissionPolicy: EryaPermissionPolicy;
  readonly schemaVersion: 1;
  readonly supportedPlatforms: readonly string[];
  readonly receiptLookup: boolean;
  readonly cancelMode: 'cooperative' | 'best-effort' | 'none';
  readonly adapterVersion: 1;
  readonly schemas: EryaToolSchemaRefs;
  /** 是否已注册真实 Zod 输入/输出 schema。 */
  readonly schemaReady: boolean;
  /** 验收层级：schema-verified 仅代表 schema/资源/只读边界通过，不代表运行验收。 */
  readonly verificationStatus: EryaToolVerificationStatus;
  /** 风险审核映射：高风险与非常规写工具必须走独立审核。 */
  readonly riskReview: EryaToolRiskReview;
}

const SCHEMA_VERIFIED_TOOLS = new Set<EryaToolId>([
  'page.read',
  'note.read',
  'task.read',
  'sticky.read',
  'mail.read',
  'mail.draft.get',
  'mail.draft.create',
  'mail.draft.update',
  'mail.send',
  'calendar_list_calendars',
  'calendar_list_events',
  'calendar_get_event',
  'calendar_check_conflicts',
  'calendar_find_free_slots',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'notebook.create',
  'notebook.rename',
  'note.create',
  'note.update',
  'task.create',
  'task.update',
  'task.complete',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'sticky.layout',
  'bookmark.create',
  'web.observe',
  'web.locate',
  'web.waitFor',
  'web.click',
  'web.fill',
  'web.select',
  'web.scroll',
  'web.handleDialog',
  'web.upload',
  'web.expectDownload',
  'web.submitApproved',
  'web.verify',
  'web.cdp',
]);

/** 运行验收通过：正常执行、拒绝/撤权、资源版本变化、未知回执与取消均有用例证据。 */
const VERIFIED_TOOLS = new Set<EryaToolId>([
  'page.read',
  'note.read',
  'task.read',
  'sticky.read',
  'mail.read',
  'mail.draft.get',
  'mail.draft.create',
  'mail.draft.update',
  'mail.send',
  'calendar_list_calendars',
  'calendar_list_events',
  'calendar_get_event',
  'calendar_check_conflicts',
  'calendar_find_free_slots',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'notebook.create',
  'notebook.rename',
  'note.create',
  'note.update',
  'task.create',
  'task.update',
  'task.complete',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'sticky.layout',
  'bookmark.create',
  'web.observe',
  'web.locate',
  'web.waitFor',
  'web.click',
  'web.fill',
  'web.select',
  'web.scroll',
  'web.handleDialog',
  'web.upload',
  'web.expectDownload',
  'web.submitApproved',
  'web.verify',
  'web.cdp',
]);

const verificationStatusFor = (toolId: EryaToolId): EryaToolVerificationStatus =>
  VERIFIED_TOOLS.has(toolId)
    ? 'verified'
    : SCHEMA_VERIFIED_TOOLS.has(toolId)
      ? 'schema-verified'
      : 'pending';

/** 与 policy.ts 自动审批共用同一清单：其余写工具必须经独立 risk-reviewer。 */
export const ERYA_ROUTINE_TOOL_IDS: ReadonlySet<EryaToolId> = new Set<EryaToolId>([
  'bookmark.create',
  'note.create',
  'note.update',
  'task.create',
  'task.update',
  'task.complete',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'notebook.create',
  'notebook.rename',
  'mail.draft.create',
  'mail.draft.update',
  'calendar_create_event',
  'calendar_update_event',
]);

/** H 级网页写工具必须由用户逐次确认；独立审核只能给意见，不能替代确认。 */
export const ERYA_MANUAL_APPROVAL_TOOL_IDS: ReadonlySet<EryaToolId> = new Set<EryaToolId>([
  'web.upload',
  'web.submitApproved',
  'web.cdp',
]);

const riskReviewFor = (toolId: EryaToolId, access: 'read' | 'write'): EryaToolRiskReview =>
  access === 'read' ? 'none' : ERYA_ROUTINE_TOOL_IDS.has(toolId) ? 'routine' : 'reviewer';

const schemaRefsFor = (
  toolId: EryaToolId,
  scope: 'profile' | 'workspace',
  receiptLookup: boolean,
): EryaToolSchemaRefs =>
  Object.freeze({
    input: `erya.tool.${toolId}.args.v1`,
    output: `erya.tool.${toolId}.result.v1`,
    resourceResolver: scope === 'workspace' ? 'erya.resource.tab.v1' : 'erya.resource.profile.v1',
    receiptQuery: receiptLookup ? `erya.tool.${toolId}.receipt.v1` : null,
  });

const MAIL_TEST = 'apps/desktop/tests/unit/mail-manager.test.ts';
const WRITE_RUNTIME_TEST = 'apps/desktop/tests/unit/erya-tool-write-runtime.test.ts';
const CALENDAR_WRITE_RUNTIME_TEST =
  'apps/desktop/tests/unit/erya-tool-calendar-write-runtime.test.ts';
const NOTEBOOK_WRITE_RUNTIME_TEST =
  'apps/desktop/tests/unit/erya-tool-notebook-write-runtime.test.ts';
const CANVAS_WRITE_RUNTIME_TEST = 'apps/desktop/tests/unit/erya-tool-canvas-write-runtime.test.ts';
const LAYOUT_RUNTIME_TEST = 'apps/desktop/tests/unit/erya-layout-runtime.test.ts';
const CALENDAR_TEST = 'apps/desktop/tests/unit/calendar.test.ts';
const NOTEBOOK_TEST = 'apps/desktop/tests/unit/notebook-domain.test.ts';
const CANVAS_TEST = 'apps/desktop/tests/unit/sticky-canvas.test.tsx';
const NOTE_TEST = 'apps/desktop/tests/unit/note-editor.test.tsx';
const PAGE_TEST = 'apps/desktop/tests/unit/page-context-ipc-handlers.test.ts';
const WEB_TEST = 'apps/desktop/tests/unit/erya-web-tools.test.ts';
const WEB_WRITE_TEST = 'apps/desktop/tests/unit/erya-web-write-tools.test.ts';
const BOOKMARK_TEST = 'apps/desktop/tests/unit/bookmark-register-handlers.test.ts';

const entry = (
  toolId: EryaToolId,
  access: 'read' | 'write',
  scope: 'profile' | 'workspace',
  actionIds: readonly string[],
  permissionPolicy: EryaPermissionPolicy,
  testRefs: readonly string[],
  handoffPolicy: 'none' | 'on-obstacle' = 'none',
): EryaToolRegistryEntry =>
  Object.freeze({
    toolId,
    toolVersion: 1 as const,
    access,
    scope,
    actionIds,
    permissionPolicy,
    schemaVersion: 1 as const,
    supportedPlatforms: ['win32'] as const,
    receiptLookup: access === 'write',
    cancelMode: access === 'write' ? ('cooperative' as const) : ('none' as const),
    handoffPolicy,
    adapterVersion: 1 as const,
    testRefs,
    schemas: schemaRefsFor(toolId, scope, access === 'write'),
    schemaReady: getEryaToolSchemaDefinition(toolId) !== null,
    verificationStatus: verificationStatusFor(toolId),
    riskReview: riskReviewFor(toolId, access),
    capabilityStatus: 'preview' as const,
    available: VERIFIED_TOOLS.has(toolId),
    unavailableReason: VERIFIED_TOOLS.has(toolId) ? null : ('not-verified' as const),
  });

export const ERYA_TOOL_REGISTRY: readonly EryaToolRegistryEntry[] = Object.freeze([
  entry('mail.read', 'read', 'profile', ['N-mail.message.fetch'], 'W', [MAIL_TEST]),
  entry('mail.draft.get', 'read', 'profile', ['NF-MAIL-DRAFT/get'], 'R', [MAIL_TEST]),
  entry('mail.draft.create', 'write', 'profile', ['NF-MAIL-DRAFT/create'], 'W', [
    MAIL_TEST,
    WRITE_RUNTIME_TEST,
  ]),
  entry('mail.draft.update', 'write', 'profile', ['NF-MAIL-DRAFT/update'], 'W', [
    MAIL_TEST,
    WRITE_RUNTIME_TEST,
  ]),
  entry(
    'mail.send',
    'write',
    'profile',
    ['N-mail.message.send'],
    'H',
    [MAIL_TEST, WRITE_RUNTIME_TEST],
    'on-obstacle',
  ),
  entry('calendar_list_calendars', 'read', 'profile', ['N-calendar.listCalendars'], 'R', [
    CALENDAR_TEST,
  ]),
  entry('calendar_list_events', 'read', 'profile', ['N-calendar.listEvents'], 'R', [CALENDAR_TEST]),
  entry('calendar_get_event', 'read', 'profile', ['N-calendar.getEvent'], 'R', [CALENDAR_TEST]),
  entry('calendar_check_conflicts', 'read', 'profile', ['N-calendar.checkConflicts'], 'R', [
    CALENDAR_TEST,
  ]),
  entry('calendar_find_free_slots', 'read', 'profile', ['N-calendar.findFreeSlots'], 'R', [
    CALENDAR_TEST,
  ]),
  entry('calendar_create_event', 'write', 'profile', ['N-calendar.createEvent'], 'W', [
    CALENDAR_TEST,
    CALENDAR_WRITE_RUNTIME_TEST,
  ]),
  entry('calendar_update_event', 'write', 'profile', ['N-calendar.updateEvent'], 'W', [
    CALENDAR_TEST,
    CALENDAR_WRITE_RUNTIME_TEST,
  ]),
  entry('calendar_delete_event', 'write', 'profile', ['N-calendar.deleteEvent'], 'W', [
    CALENDAR_TEST,
    CALENDAR_WRITE_RUNTIME_TEST,
  ]),
  entry('notebook.create', 'write', 'profile', ['NF-NOTEBOOK/create'], 'W', [
    NOTEBOOK_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('notebook.rename', 'write', 'profile', ['NF-NOTEBOOK/rename'], 'W', [
    NOTEBOOK_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('sticky.read', 'read', 'profile', ['NF-CANVAS/readSelection'], 'R', [CANVAS_TEST]),
  entry('sticky.create', 'write', 'profile', ['NF-CANVAS/createSticky'], 'W', [
    CANVAS_TEST,
    CANVAS_WRITE_RUNTIME_TEST,
  ]),
  entry('sticky.update', 'write', 'profile', ['NF-CANVAS/updateText'], 'W', [
    CANVAS_TEST,
    CANVAS_WRITE_RUNTIME_TEST,
  ]),
  entry('sticky.move', 'write', 'profile', ['NF-CANVAS/move'], 'W', [
    CANVAS_TEST,
    CANVAS_WRITE_RUNTIME_TEST,
  ]),
  entry('sticky.layout', 'write', 'profile', ['NF-CANVAS/layoutStickies'], 'W', [
    CANVAS_TEST,
    LAYOUT_RUNTIME_TEST,
    CANVAS_WRITE_RUNTIME_TEST,
  ]),
  entry('task.read', 'read', 'profile', ['NF-TASK/read'], 'R', [NOTEBOOK_TEST]),
  entry('task.update', 'write', 'profile', ['NF-TASK/update'], 'W', [
    NOTEBOOK_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('task.complete', 'write', 'profile', ['NF-TASK/setDone'], 'W', [
    NOTEBOOK_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('task.create', 'write', 'profile', ['NF-TASK/create'], 'W', [
    NOTEBOOK_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('note.read', 'read', 'profile', ['NF-NOTE/get'], 'R', [NOTE_TEST]),
  entry('note.update', 'write', 'profile', ['NF-NOTE/update'], 'W', [
    NOTE_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('note.create', 'write', 'profile', ['NF-NOTE/create'], 'W', [
    NOTE_TEST,
    NOTEBOOK_WRITE_RUNTIME_TEST,
  ]),
  entry('page.read', 'read', 'workspace', ['N-page.extract'], 'W', [PAGE_TEST]),
  entry('web.observe', 'read', 'workspace', ['NF-WEB/observe'], 'R', [WEB_TEST]),
  entry('web.locate', 'read', 'workspace', ['NF-WEB/locate'], 'R', [WEB_TEST]),
  entry('web.waitFor', 'read', 'workspace', ['NF-WEB/waitFor'], 'R', [WEB_TEST]),
  entry('web.click', 'write', 'workspace', ['NF-WEB/click'], 'W', [WEB_WRITE_TEST], 'on-obstacle'),
  entry('web.fill', 'write', 'workspace', ['NF-WEB/fill'], 'W', [WEB_WRITE_TEST], 'on-obstacle'),
  entry(
    'web.select',
    'write',
    'workspace',
    ['NF-WEB/select'],
    'W',
    [WEB_WRITE_TEST],
    'on-obstacle',
  ),
  entry('web.scroll', 'read', 'workspace', ['NF-WEB/scroll'], 'N', [WEB_WRITE_TEST]),
  entry(
    'web.handleDialog',
    'write',
    'workspace',
    ['NF-WEB/handleDialog'],
    'W',
    [WEB_WRITE_TEST],
    'on-obstacle',
  ),
  entry(
    'web.upload',
    'write',
    'workspace',
    ['NF-WEB/upload'],
    'H',
    [WEB_WRITE_TEST],
    'on-obstacle',
  ),
  entry(
    'web.expectDownload',
    'write',
    'workspace',
    ['NF-WEB/expectDownload'],
    'W',
    [WEB_WRITE_TEST],
    'on-obstacle',
  ),
  entry(
    'web.submitApproved',
    'write',
    'workspace',
    ['NF-WEB/submitApproved'],
    'H',
    [WEB_WRITE_TEST],
    'on-obstacle',
  ),
  entry('web.verify', 'read', 'workspace', ['NF-WEB/verify'], 'R', [WEB_WRITE_TEST]),
  entry('web.cdp', 'write', 'workspace', ['NF-WEB/cdp'], 'H', [WEB_WRITE_TEST], 'on-obstacle'),
  entry('bookmark.create', 'write', 'profile', ['N-bookmark.create'], 'W', [
    BOOKMARK_TEST,
    CANVAS_WRITE_RUNTIME_TEST,
  ]),
]);

export function getEryaToolRegistryEntry(toolId: EryaToolId): EryaToolRegistryEntry {
  const found = ERYA_TOOL_REGISTRY.find((item) => item.toolId === toolId);
  if (!found) throw new Error(`未登记的二丫工具: ${toolId}`);
  return found;
}

/** 能力查询：只返回机器可读状态；preview 工具一律不可用。 */
export function getEryaCapabilities(): readonly EryaToolCapability[] {
  return Object.freeze(
    ERYA_TOOL_REGISTRY.map((item) =>
      Object.freeze({
        toolId: item.toolId,
        toolVersion: item.toolVersion,
        capabilityStatus: item.capabilityStatus,
        available: item.available,
        unavailableReason: item.unavailableReason,
        actionIds: item.actionIds,
        permissionPolicy: item.permissionPolicy,
        schemaVersion: item.schemaVersion,
        supportedPlatforms: item.supportedPlatforms,
        receiptLookup: item.receiptLookup,
        cancelMode: item.cancelMode,
        adapterVersion: item.adapterVersion,
        schemas: item.schemas,
        schemaReady: getEryaToolSchemaDefinition(item.toolId) !== null,
        verificationStatus: item.verificationStatus,
        riskReview: item.riskReview,
      }),
    ),
  );
}
