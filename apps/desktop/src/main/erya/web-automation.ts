/**
 * WEB-01 网页只读观察服务（F003 第 3 步）。
 *
 * - 目标只由宿主按 tab 解析，不接受外部 webContentsId；
 * - 页面内只执行本文件内的固定窄脚本，运行在隔离世界，不开放 CDP/evaluate；
 * - 观察租约绑定 taskId + tab + 导航 revision，导航后旧 ElementRef 明确失效；
 * - 结果限量、截断并排除密码值/Cookie/storage。
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  webBlockedReasonSchema,
  webDialogSnapshotSchema,
  webDownloadSnapshotSchema,
  webGapKindSchema,
  webHandoffReasonSchema,
  webHandoffSignalSchema,
  webRoleSchema,
  webUploadFileSchema,
  webClickResultSchema,
  webExpectDownloadResultSchema,
  webFillResultSchema,
  webHandleDialogResultSchema,
  webCdpResultSchema,
  webSelectResultSchema,
  webUploadResultSchema,
  webSubmitResultSchema,
  type WebApprovalRiskReason,
  type WebApprovalSummary,
  type WebHandoffReason,
  type WebHandoffSignal,
  type EryaResourceRef,
  type EryaWebLocateArgs,
  type EryaWebLocateResult,
  type EryaWebClickArgs,
  type EryaWebClickResult,
  type EryaWebCdpArgs,
  type EryaWebCdpResult,
  type EryaWebExpectDownloadArgs,
  type EryaWebExpectDownloadResult,
  type EryaWebFillArgs,
  type EryaWebFillResult,
  type EryaWebHandleDialogArgs,
  type EryaWebHandleDialogResult,
  type EryaWebObserveArgs,
  type EryaWebObserveResult,
  type EryaWebScrollArgs,
  type EryaWebScrollResult,
  type EryaWebSelectArgs,
  type EryaWebSelectResult,
  type EryaWebSubmitArgs,
  type EryaWebSubmitResult,
  type EryaWebUploadArgs,
  type EryaWebUploadResult,
  type EryaWebVerifyArgs,
  type EryaWebVerifyResult,
  type EryaWebWaitForArgs,
  type EryaWebWaitForResult,
} from '../../shared/erya-contract';
import { canonical, EryaFault, type EryaReceipt, type WebWriteProposal } from './runtime';
import type { JournalOwner } from './owner-contract';
import {
  WEB_RECEIPT_TTL_MS,
  type WebJournalIntent,
  type WebJournalOutcome,
  type WebJournalPort,
  type WebJournalRecord,
} from './web-journal-contract';

export const WEB_FRAME_REF = 'main' as const;

/** 观察与等待上限必须与 shared/erya-contract 的 schema 保持一致。 */
export const WEB_MAX_NODES = 500;
export const WEB_DEFAULT_MAX_NODES = 200;
export const WEB_MAX_BYTES = 65536;
export const WEB_DEFAULT_MAX_BYTES = 24576;
export const WEB_NAME_MAX_LENGTH = 160;
export const WEB_WAIT_MAX_MS = 10000;
export const WEB_WAIT_POLL_MS = 100;
export const WEB_WAIT_MAX_PROBES = 100;

/** 观察租约：绑定任务与文档版本，导航、帧替换或跨任务一律失效。 */
export const WEB_CAPTURE_TTL_MS = 60000;
export const WEB_CAPTURE_MAX_LIFETIME_MS = 300000;
export const WEB_MAX_CAPTURES_PER_DOCUMENT = 8;
export const WEB_MAX_REFS_PER_CAPTURE = 500;
const WEB_MAX_CAPTURES = 32;
const WEB_OBSERVE_TIMEOUT_MS = 5000;
const WEB_ISOLATED_WORLD_ID = 1001;
const WEB_MAX_PATH_LENGTH = 4000;
export const WEB_LOCATE_MAX_MATCHES = 50;
/** 单次点击脚本与点击后效果观察的上限。 */
export const WEB_CLICK_SCRIPT_TIMEOUT_MS = 5000;
export const WEB_CLICK_SETTLE_MAX_MS = 1000;
const WEB_CLICK_POLL_MS = 50;
const WEB_JOURNAL_MAX = 256;
/** 弹窗等待与 beforeunload 关闭后的导航观察上限。 */
export const WEB_DIALOG_WATCH_MAX_MS = 8000;
export const WEB_DIALOG_SETTLE_MAX_MS = 1000;
/** 效果后接管检测上限；失败不伪造成功，下一次工具调用会重新检测。 */
export const WEB_HANDOFF_PROBE_TIMEOUT_MS = 2000;
const WEB_HANDOFF_MESSAGES: Record<WebHandoffReason, string> = {
  'login-required': '需要你登录后继续',
  'otp-required': '需要你输入一次性验证码',
  'captcha-required': '需要你完成人机验证',
  'payment-required': '需要你本人完成支付',
  'system-permission': '需要你授予系统权限',
  'session-expired': '登录状态已过期，需要你重新登录',
  unknown: '需要你接管网页后继续',
};
/** 上传文件数上限与下载轮询步长。 */
export const WEB_UPLOAD_MAX_FILES = 10;
const WEB_UPLOAD_MARKER_PREFIX = 'u-';
const WEB_DOWNLOAD_POLL_MS = 100;
/** 提交：表单字段/字节上限、有界等待与轮询步长。 */
export const WEB_SUBMIT_MAX_FIELDS = 50;
export const WEB_SUBMIT_MAX_BYTES = 16384;
export const WEB_SUBMIT_SETTLE_MAX_MS = 10000;
const WEB_SUBMIT_POLL_MS = 100;

export type WebObservedRole = z.infer<typeof webRoleSchema>;

/** 宿主解析出的真实页面目标；webContents 只在租约内部持有。 */
export interface WebPageTarget {
  readonly profileId: string;
  readonly workspaceId: string;
  readonly windowId: string;
  readonly tabId: string;
  readonly origin: string;
  readonly frameRef: typeof WEB_FRAME_REF;
  readonly documentRevision: string;
}

/** 只暴露执行固定脚本需要的最小 webContents 能力，便于单测替换。 */
export interface WebAutomationContents {
  executeJavaScriptInIsolatedWorld(
    worldId: number,
    scripts: readonly { code: string }[],
  ): Promise<unknown>;
}

export interface WebTargetSnapshot extends WebPageTarget {
  readonly resource: EryaResourceRef;
  readonly webContents: WebAutomationContents;
}

export interface WebTabSummary {
  readonly tabId: string;
  readonly origin: string;
}

/** 宿主签发的 JS 弹窗快照；dialogRef 只在会话内有效。 */
export type WebDialogSnapshot = z.infer<typeof webDialogSnapshotSchema>;
export type WebDownloadSnapshot = z.infer<typeof webDownloadSnapshotSchema>;

/** 弹窗监听句柄：ready 未就绪时调用方不得产生点击效果。 */
export interface WebDialogWatch {
  readonly event: Promise<WebDialogSnapshot | null>;
  readonly ready: Promise<boolean>;
  cancel(): void;
}

/** 宿主固定窄 CDP 适配器：只观察/处理当前弹窗，不向模型开放 CDP。 */
export interface WebDialogAdapter {
  watch(tabId: string, signal: AbortSignal): WebDialogWatch | null;
  /** 当前仍打开的弹窗；不可观察或已关闭返回 null。 */
  pending(tabId: string): WebDialogSnapshot | null;
  handle(tabId: string, dialogRef: string, decision: 'accept' | 'dismiss'): Promise<boolean>;
}

/** 原生选择器返回的文件；path 只在宿主内使用，不进模型与 journal。 */
export interface WebPickedFile {
  readonly name: string;
  readonly size: number;
  readonly path: string;
}

export interface WebUploadAdapter {
  /** 打开原生选择器；用户取消返回 null。 */
  pickFiles(): Promise<readonly WebPickedFile[] | null>;
  /** 用固定 CDP 把文件设置到带标记的 input[type=file]。 */
  setFiles(tabId: string, marker: string, files: readonly WebPickedFile[]): Promise<boolean>;
}

/** 既有 DownloadManager 的只读视图；不暴露保存路径。 */
export interface WebDownloadAdapter {
  list(): readonly WebDownloadSnapshot[];
}

/** 通用 CDP 通道：目标由宿主按授权 tab 绑定，模型只能指定 method 与 params。 */
export interface WebCdpAdapter {
  send(
    tabId: string,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown>;
}

export interface WebAutomationHost {
  profileId(): string;
  /** 返回 null 表示目标不存在、不是普通网页或协议不受支持。 */
  targetFor(tabId: string): WebTargetSnapshot | null;
  /** 同一窗口的普通网页标签，仅用于点击后关联新标签，不参与授权。 */
  tabsInWindow?(windowId: string): readonly WebTabSummary[];
  /** 弹窗通道缺失时按 unsupported-control 拒绝，不退回 DOM 脚本猜测。 */
  dialog?: WebDialogAdapter;
  upload?: WebUploadAdapter;
  downloads?: WebDownloadAdapter;
  cdp?: WebCdpAdapter;
  /** 宿主已拦截的系统权限请求；存在时该 tab 的 web 工具一律转 handoff。 */
  permissionHandoff?(tabId: string): WebHandoffReason | null;
  /** recheck 时清除旧的系统权限请求标记；页面 DOM 仍会重新检测。 */
  clearPermissionHandoff?(tabId: string): void;
}

/** 不透明元素引用的宿主侧记录；path 与 fingerprint 永不返回模型。 */
export interface WebElementRecord {
  readonly ref: string;
  readonly role: WebObservedRole;
  readonly name: string;
  readonly tag: string;
  readonly interactive: boolean;
  readonly disabled?: boolean;
  readonly checked?: 'true' | 'false' | 'mixed';
  readonly expanded?: boolean;
  readonly headingLevel?: number;
  readonly fingerprint: string;
  readonly path: string;
}

export interface WebCaptureLease {
  readonly captureId: string;
  readonly taskId: string;
  readonly target: WebPageTarget;
  readonly webContents: WebAutomationContents;
  readonly elements: Map<string, WebElementRecord>;
  readonly refsByPath: Map<string, string>;
  readonly createdAt: number;
  lastUsedAt: number;
}

export interface WebObserveContext {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly signal: AbortSignal;
  /** 任务总 deadline（通常取 grant 到期时间）；null 表示只受单次上限约束。 */
  readonly deadline: number | null;
}

export interface WebWriteContext extends WebObserveContext {
  readonly operationId: string;
  /** 复检通过、即将产生效果前由 runtime 注入；用于区分「未执行」与 outcome_unknown。 */
  readonly authorize: () => void;
  /** 审批期 contextDigest；存在时执行前必须复算一致。 */
  readonly expectedContextDigest?: string;
  /** 持久化 web journal 的 owner；生产 web 写必须提供。 */
  readonly owner?: JournalOwner;
}

/** 宿主审批摘要与绑定值；只用于可信 UI 与 binding，不返回模型。 */
export interface WebApprovalContext {
  readonly contextDigest: string;
  readonly webContext: WebApprovalSummary;
}

interface WebJournalBase {
  readonly receipt: EryaReceipt;
  readonly taskId: string;
  readonly workspaceId: string;
  readonly createdAt: number;
}
interface WebElementJournalBase extends WebJournalBase {
  readonly record: WebElementRecord;
}
interface WebClickJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.click';
  readonly result: EryaWebClickResult;
}
interface WebFillJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.fill';
  readonly result: EryaWebFillResult;
  /** 只存摘要，不存 fill 原文。 */
  readonly expectedHash: string;
  readonly expectedLength: number;
}
interface WebSelectJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.select';
  readonly result: EryaWebSelectResult;
  readonly expectedValue: string;
  readonly expectedLabel?: string;
}
interface WebDialogJournalEntry extends WebJournalBase {
  readonly toolId: 'web.handleDialog';
  readonly result: EryaWebHandleDialogResult;
  readonly dialog: WebDialogSnapshot;
  readonly decision: 'accept' | 'dismiss';
}
interface WebUploadJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.upload';
  readonly result: EryaWebUploadResult;
  readonly files: readonly { readonly name: string; readonly size: number }[];
}
interface WebDownloadJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.expectDownload';
  readonly result: EryaWebExpectDownloadResult;
  readonly download: WebDownloadSnapshot;
}
interface WebSubmitJournalEntry extends WebElementJournalBase {
  readonly toolId: 'web.submitApproved';
  readonly result: EryaWebSubmitResult;
  /** 只存摘要，不存字段值。 */
  readonly formDigest: string;
  readonly signature: string;
  readonly actionOrigin: string;
  readonly method: string;
  readonly enctype: string;
  readonly fieldCount: number;
  readonly submitter?: WebElementRecord;
}
interface WebCdpJournalEntry extends WebJournalBase {
  readonly toolId: 'web.cdp';
  readonly result: EryaWebCdpResult;
  readonly method: string;
}
type WebWriteJournalEntry =
  | WebClickJournalEntry
  | WebFillJournalEntry
  | WebSelectJournalEntry
  | WebDialogJournalEntry
  | WebUploadJournalEntry
  | WebDownloadJournalEntry
  | WebSubmitJournalEntry
  | WebCdpJournalEntry;

const rawDomNodeSchema = z
  .object({
    path: z.string().min(1).max(WEB_MAX_PATH_LENGTH),
    role: webRoleSchema,
    name: z.string().max(WEB_NAME_MAX_LENGTH),
    tag: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
    interactive: z.boolean(),
    disabled: z.boolean().optional(),
    checked: z.enum(['true', 'false', 'mixed']).optional(),
    expanded: z.boolean().optional(),
    headingLevel: z.number().int().min(1).max(6).optional(),
  })
  .strict();
type RawDomNode = z.infer<typeof rawDomNodeSchema>;

const rawObserveSchema = z
  .object({
    containerMissing: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    nodes: z.array(rawDomNodeSchema).max(WEB_MAX_NODES),
    truncated: z.boolean(),
    gaps: z
      .array(
        z.object({ kind: webGapKindSchema, count: z.number().int().min(0).max(10000) }).strict(),
      )
      .max(8),
  })
  .strict();

const rawLocateSchema = z
  .object({
    containerMissing: z.boolean().optional(),
    matchCount: z.number().int().min(0).max(WEB_LOCATE_MAX_MATCHES),
    capped: z.boolean(),
    matches: z.array(rawDomNodeSchema).max(WEB_LOCATE_MAX_MATCHES),
  })
  .strict()
  .refine((result) => result.matches.length === result.matchCount)
  .refine((result) => !result.capped || result.matchCount === WEB_LOCATE_MAX_MATCHES);

const rawWaitProbeSchema = z
  .object({
    containerMissing: z.boolean().optional(),
    readyState: z.enum(['loading', 'interactive', 'complete']),
    matchCount: z.number().int().min(0).max(WEB_LOCATE_MAX_MATCHES),
    visibleCount: z.number().int().min(0).max(WEB_LOCATE_MAX_MATCHES),
    enabledCount: z.number().int().min(0).max(WEB_LOCATE_MAX_MATCHES),
    first: rawDomNodeSchema.nullable(),
    gaps: z
      .array(
        z.object({ kind: webGapKindSchema, count: z.number().int().min(0).max(10000) }).strict(),
      )
      .max(8),
  })
  .strict();
type RawWaitProbe = z.infer<typeof rawWaitProbeSchema>;

const rawClickCheckedSchema = z.enum(['true', 'false', 'mixed']).nullable().optional();
const rawApprovalFormSchema = z
  .object({
    action: z.string().max(2048),
    method: z.string().max(16),
    enctype: z.string().max(64),
    fieldCount: z.number().int().min(0).max(WEB_SUBMIT_MAX_FIELDS),
    fieldNames: z.array(z.string().max(120)).max(20),
    sensitive: z.boolean().optional(),
  })
  .strict();
const rawApprovalFactsShape = {
  title: z.string().max(300).optional(),
  controlType: z.string().max(32).optional(),
  targetAttr: z.string().max(16).optional(),
  href: z.string().max(2048).optional(),
  accept: z.string().max(160).optional(),
  multiple: z.boolean().optional(),
  form: rawApprovalFormSchema.nullable().optional(),
};
interface RawApprovalFacts {
  title?: string;
  controlType?: string;
  targetAttr?: string;
  href?: string;
  accept?: string;
  multiple?: boolean;
  form?: z.infer<typeof rawApprovalFormSchema> | null;
}
const rawClickPreflightSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    checked: rawClickCheckedSchema,
    expanded: z.boolean().nullable().optional(),
    disabled: z.boolean().optional(),
    ...rawApprovalFactsShape,
  })
  .strict();
const rawClickSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    failed: z.boolean().optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    before: z
      .object({ checked: rawClickCheckedSchema, expanded: z.boolean().nullable().optional() })
      .strict()
      .optional(),
    after: z
      .object({ checked: rawClickCheckedSchema, expanded: z.boolean().nullable().optional() })
      .strict()
      .optional(),
    role: webRoleSchema.optional(),
    name: z.string().max(WEB_NAME_MAX_LENGTH).optional(),
    tag: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/)
      .optional(),
    checked: rawClickCheckedSchema,
    expanded: z.boolean().nullable().optional(),
    disabled: z.boolean().optional(),
    url: z.string().max(2048).optional(),
    readyState: z.enum(['loading', 'interactive', 'complete']).optional(),
  })
  .strict();

const rawFillPreflightSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    kind: z.enum(['input', 'textarea']).optional(),
    inputType: z.string().max(32).optional(),
    maxLength: z.number().int().min(-1).max(1000000).optional(),
    currentLength: z.number().int().min(0).max(1000000).optional(),
    ...rawApprovalFactsShape,
  })
  .strict();
const rawFillSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    failed: z.boolean().optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    value: z.string().max(2000).optional(),
    kind: z.enum(['input', 'textarea']).optional(),
    inputType: z.string().max(32).optional(),
    maxLength: z.number().int().min(-1).max(1000000).optional(),
  })
  .strict();
const rawFillStateSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    value: z.string().max(2000).optional(),
  })
  .strict();
const rawSelectPreflightSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    selectedIndex: z.number().int().min(-1).max(10000).optional(),
    optionCount: z.number().int().min(0).max(10000).optional(),
    selectedValue: z.string().max(200).optional(),
    selectedLabel: z.string().max(200).optional(),
    targetIndex: z.number().int().min(0).max(10000).optional(),
    targetValue: z.string().max(200).optional(),
    targetLabel: z.string().max(200).optional(),
    ...rawApprovalFactsShape,
  })
  .strict();
const rawSelectSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    failed: z.boolean().optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    selectedValue: z.string().max(200).optional(),
    selectedLabel: z.string().max(200).optional(),
    optionCount: z.number().int().min(0).max(10000).optional(),
  })
  .strict();
const rawSelectStateSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    selectedValue: z.string().max(200).optional(),
    selectedLabel: z.string().max(200).optional(),
    optionCount: z.number().int().min(0).max(10000).optional(),
  })
  .strict();
const rawScrollSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    scrollTop: z.number().int().min(0).max(10000000).optional(),
    scrollLeft: z.number().int().min(0).max(10000000).optional(),
    scrollHeight: z.number().int().min(0).max(10000000).optional(),
    scrollWidth: z.number().int().min(0).max(10000000).optional(),
    clientHeight: z.number().int().min(0).max(10000000).optional(),
    clientWidth: z.number().int().min(0).max(10000000).optional(),
    atTop: z.boolean().optional(),
    atBottom: z.boolean().optional(),
    atLeft: z.boolean().optional(),
    atRight: z.boolean().optional(),
  })
  .strict();

const rawUploadPreflightSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    ...rawApprovalFactsShape,
  })
  .strict();
const rawUploadMarkSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    multiple: z.boolean().optional(),
  })
  .strict();
const rawUploadStateSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    files: z.array(webUploadFileSchema).max(WEB_UPLOAD_MAX_FILES).optional(),
  })
  .strict();

const rawSubmitFieldSchema = z
  .object({
    name: z.string().min(1).max(120),
    type: z.string().min(1).max(32),
    valueHash: z.string().regex(/^[0-9a-f]{8}$/),
  })
  .strict();
const rawSubmitProbeSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    handoff: webHandoffReasonSchema.nullable().optional(),
    action: z.string().max(2048).optional(),
    method: z.string().max(16).optional(),
    enctype: z.string().max(64).optional(),
    fieldCount: z.number().int().min(0).max(WEB_SUBMIT_MAX_FIELDS).optional(),
    fields: z.array(rawSubmitFieldSchema).max(WEB_SUBMIT_MAX_FIELDS).optional(),
    signature: z
      .string()
      .regex(/^[0-9a-f]{8}$/)
      .optional(),
    submitter: z.boolean().optional(),
    title: z.string().max(300).optional(),
  })
  .strict();
const rawSubmitExecuteSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    changed: z.boolean().optional(),
    failed: z.boolean().optional(),
    connected: z.boolean().optional(),
  })
  .strict();
const rawSubmitStateSchema = z
  .object({
    missing: z.boolean().optional(),
    stale: z.boolean().optional(),
    blocked: webBlockedReasonSchema.optional(),
    ok: z.boolean().optional(),
    connected: z.boolean().optional(),
    disabled: z.boolean().optional(),
    signature: z
      .string()
      .regex(/^[0-9a-f]{8}$/)
      .optional(),
  })
  .strict();
const rawVerifyReadySchema = z
  .object({ readyState: z.enum(['loading', 'interactive', 'complete']) })
  .strict();
const rawVerifyUrlSchema = z
  .object({
    url: z.string().max(2048),
    readyState: z.enum(['loading', 'interactive', 'complete']),
  })
  .strict();
const rawVerifyTextSchema = z
  .object({
    found: z.boolean(),
    readyState: z.enum(['loading', 'interactive', 'complete']),
  })
  .strict();
const rawHandoffProbeSchema = z.object({ reason: webHandoffReasonSchema.nullable() }).strict();

/** observe 与 locate 共用的固定 DOM 语义助手，保证 role/name 判定一致。 */
function webDomPrelude(): string {
  return `  const ROLES = new Set(['button','link','textbox','searchbox','checkbox','radio','combobox','listbox','option','menuitem','menuitemcheckbox','menuitemradio','tab','switch','slider','spinbutton','heading','img','list','listitem','table','row','columnheader','rowheader','cell','dialog','alertdialog','navigation','main','form','article','region','status','alert','progressbar','separator','group','generic']);
  const INTERACTIVE = new Set(['button','link','textbox','searchbox','checkbox','radio','combobox','listbox','option','menuitem','menuitemcheckbox','menuitemradio','tab','switch','slider','spinbutton']);
  const TEXT_NAME = new Set(['button','link','option','menuitem','menuitemcheckbox','menuitemradio','tab','heading','cell','columnheader','rowheader','listitem','checkbox','radio','switch']);
  const IMPLICIT = {a:'link',button:'button',select:'combobox',textarea:'textbox',h1:'heading',h2:'heading',h3:'heading',h4:'heading',h5:'heading',h6:'heading',img:'img',ul:'list',ol:'list',li:'listitem',table:'table',tr:'row',td:'cell',nav:'navigation',main:'main',form:'form',article:'article',dialog:'dialog',summary:'button',progress:'progressbar',hr:'separator',fieldset:'group',details:'group',output:'status'};
  const INPUT_ROLES = {button:'button',submit:'button',reset:'button',checkbox:'checkbox',radio:'radio',range:'slider',number:'spinbutton',search:'searchbox',email:'textbox',tel:'textbox',url:'textbox',text:'textbox',password:'textbox',image:'button'};
  const view = document.defaultView || null;
  const norm = (value) => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
  const byId = (value) => {
    try { return document.getElementById(value); } catch (error) { return null; }
  };
  const roleOf = (el) => {
    const raw = el.getAttribute('role');
    if (raw) {
      const first = raw.trim().toLowerCase().split(/\\s+/)[0];
      if (first && ROLES.has(first)) return first;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'hidden') return null;
      return INPUT_ROLES[type] || 'textbox';
    }
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'th') return el.getAttribute('scope') === 'row' ? 'rowheader' : 'columnheader';
    return IMPLICIT[tag] || 'generic';
  };
  const nameOf = (el, role) => {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) return norm(label);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\\s+/).slice(0, 3).map(byId).map((node) => (node ? node.textContent : '')).join(' ');
      if (text.trim()) return norm(text);
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'img' || tag === 'area') {
      const alt = el.getAttribute('alt');
      if (alt && alt.trim()) return norm(alt);
    }
    const title = el.getAttribute('title');
    if (title && title.trim()) return norm(title);
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && role !== 'button') return '';
    if (TEXT_NAME.has(role)) return norm(el.textContent);
    return '';
  };
  const hiddenOf = (el) => {
    if (el.hidden) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    const tag = el.tagName.toLowerCase();
    if (tag === 'template') return true;
    if (tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') return true;
    if (typeof el.checkVisibility === 'function') {
      try { return !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); } catch (error) { /* 回退计算样式 */ }
    }
    if (!view || typeof view.getComputedStyle !== 'function') return false;
    const style = view.getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse';
  };
  const isVisible = (el) => {
    let current = el;
    let guard = 0;
    while (current && current.nodeType === 1 && guard < 64) {
      if (hiddenOf(current)) return false;
      const parent = current.parentElement;
      if (parent) { current = parent; guard += 1; continue; }
      const rootNode = typeof current.getRootNode === 'function' ? current.getRootNode() : null;
      if (rootNode && rootNode.host) { current = rootNode.host; guard += 1; continue; }
      break;
    }
    return true;
  };
  const checkedOf = (el, role) => {
    if (!['checkbox','radio','switch','menuitemcheckbox','menuitemradio'].includes(role)) return undefined;
    const aria = el.getAttribute('aria-checked');
    if (aria === 'true' || aria === 'false' || aria === 'mixed') return aria;
    return typeof el.checked === 'boolean' ? (el.checked ? 'true' : 'false') : undefined;
  };
  const expandedOf = (el) => {
    const aria = el.getAttribute('aria-expanded');
    return aria === 'true' ? true : aria === 'false' ? false : undefined;
  };
  const segmentOf = (el) => {
    const tag = el.tagName.toLowerCase();
    let index = 1;
    let sibling = el.previousElementSibling;
    while (sibling) {
      if (sibling.tagName === el.tagName) index += 1;
      sibling = sibling.previousElementSibling;
    }
    return tag + ':nth-of-type(' + index + ')';
  };
  const pathOf = (el) => {
    const parts = [];
    let current = el;
    let guard = 0;
    while (current && current.nodeType === 1 && guard < 200) {
      parts.unshift(segmentOf(current));
      const parent = current.parentElement;
      if (parent) { current = parent; guard += 1; continue; }
      const rootNode = typeof current.getRootNode === 'function' ? current.getRootNode() : null;
      if (rootNode && rootNode.host) { parts.unshift('>>>'); current = rootNode.host; guard += 1; continue; }
      break;
    }
    return parts.join(' ');
  };
  const resolvePath = (value) => {
    if (!value) return null;
    const scopes = String(value).split('>>>').map((scope) => scope.trim()).filter(Boolean);
    if (!scopes.length) return null;
    let scopeRoot = document;
    let found = null;
    for (const scope of scopes) {
      if (!scopeRoot) return null;
      try { found = scopeRoot.querySelector(scope); } catch (error) { return null; }
      if (!found) return null;
      scopeRoot = found.shadowRoot;
    }
    return found;
  };
  const nodeOf = (el, role, name) => {
    const interactiveRole = INTERACTIVE.has(role);
    const disabled = interactiveRole ? (el.disabled === true || el.getAttribute('aria-disabled') === 'true') : undefined;
    const path = pathOf(el);
    if (!path || path.length > ${WEB_MAX_PATH_LENGTH}) return null;
    const node = { path: path, role: role, name: name, tag: el.tagName.toLowerCase(), interactive: interactiveRole && !disabled };
    if (disabled !== undefined) node.disabled = disabled;
    const checked = checkedOf(el, role);
    if (checked !== undefined) node.checked = checked;
    const expanded = expandedOf(el);
    if (expanded !== undefined) node.expanded = expanded;
    if (role === 'heading') {
      const level = parseInt(el.tagName.charAt(1), 10);
      node.headingLevel = Number.isFinite(level) && level >= 1 && level <= 6 ? level : 2;
    }
    return node;
  };
  const pushChildren = (stack, el) => {
    const tag = el.tagName.toLowerCase();
    if (el.shadowRoot) {
      for (let index = el.shadowRoot.children.length - 1; index >= 0; index -= 1) stack.push(el.shadowRoot.children[index]);
      return;
    }
    if (tag === 'slot' && typeof el.assignedElements === 'function') {
      const assigned = el.assignedElements({ flatten: true });
      for (let index = assigned.length - 1; index >= 0; index -= 1) stack.push(assigned[index]);
      return;
    }
    for (let index = el.children.length - 1; index >= 0; index -= 1) stack.push(el.children[index]);
  };
  const collectByRole = (root, role, name, limit) => {
    const target = String(name).toLowerCase();
    const out = [];
    const stack = [root];
    let visits = 0;
    while (stack.length && out.length < limit) {
      if (visits >= 6000) break;
      const el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      visits += 1;
      if (el !== root && hiddenOf(el)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'iframe' || tag === 'frame' || tag === 'canvas') continue;
      const current = roleOf(el);
      if (el !== root && current === role) {
        const currentName = nameOf(el, current);
        if (currentName && currentName.toLowerCase() === target) out.push(el);
      }
      pushChildren(stack, el);
    }
    return out;
  };`;
}

/** 审批期只读事实：标题、控件类型、链接/表单目标；不读取字段值。 */
function webApprovalFacts(): string {
  return `  const approvalFactsOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input'
      ? String(el.getAttribute('type') || 'text').toLowerCase()
      : tag === 'button'
        ? String(el.type || 'submit').toLowerCase()
        : tag === 'select'
          ? (el.multiple === true ? 'select-multiple' : 'select-one')
          : tag;
    const href = (tag === 'a' || tag === 'area') ? String(el.href || '').slice(0, 2048) : '';
    const targetAttr = String(el.getAttribute('target') || '').slice(0, 16);
    const form = el.form && el.form.tagName && el.form.tagName.toLowerCase() === 'form' ? el.form : null;
    let formInfo = null;
    if (form) {
      const fieldNames = [];
      let fieldCount = 0;
      let sensitive = false;
      const controls = form.elements;
      for (let index = 0; index < controls.length; index += 1) {
        const control = controls[index];
        const controlTag = control && control.tagName ? control.tagName.toLowerCase() : '';
        if (controlTag !== 'input' && controlTag !== 'select' && controlTag !== 'textarea') continue;
        const fieldName = String(control.name || '').slice(0, 120);
        if (!fieldName) continue;
        fieldCount += 1;
        if (fieldNames.length < 20) fieldNames.push(fieldName);
        const controlType = controlTag === 'input'
          ? String(control.getAttribute('type') || 'text').toLowerCase()
          : controlTag;
        const auto = String(control.getAttribute('autocomplete') || '').toLowerCase();
        const hint = [control.getAttribute('name'), control.id, control.getAttribute('aria-label')].filter(Boolean).join(' ');
        if (controlType !== 'hidden' && (controlType === 'password' || /(^|\\s)(current-password|new-password|one-time-code|cc-number|cc-csc)(\\s|$)/.test(auto) || /(pass(word)?|pwd|otp|one.?time|cvv|cvc|card.?number|secret|token|credential)/i.test(hint))) sensitive = true;
      }
      formInfo = {
        action: String(form.action || location.href).slice(0, 2048),
        method: String(form.method || 'get').toLowerCase().slice(0, 16),
        enctype: String(form.enctype || 'application/x-www-form-urlencoded').slice(0, 64),
        fieldCount: Math.min(fieldCount, ${WEB_SUBMIT_MAX_FIELDS}),
        fieldNames: fieldNames,
        sensitive: sensitive,
      };
    }
    return {
      title: String(document.title || '').slice(0, 300),
      controlType: String(type || '').slice(0, 32),
      targetAttr: targetAttr,
      href: href,
      accept: tag === 'input' && type === 'file' ? String(el.getAttribute('accept') || '').slice(0, 160) : '',
      multiple: el.multiple === true,
      form: formInfo,
    };
  };`;
}

export interface WebClickTargetArgs {
  readonly refPath: string;
  readonly role: string;
  readonly name: string;
  readonly tag: string;
}

/** 宿主只读接管检测：只看固定选择器/属性，不读取字段值；页面文字不能抑制。 */
function webHandoffProbe(): string {
  return `  const handoffReasonOf = () => {
    try {
      const visibleNodes = (selector) => {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(selector)); } catch (error) { return []; }
        const found = [];
        for (const node of nodes) {
          if (found.length >= 20) break;
          if (node && node.nodeType === 1 && isVisible(node)) found.push(node);
        }
        return found;
      };
      const hintOf = (el) => [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder')].filter(Boolean).join(' ').toLowerCase();
      const captcha = visibleNodes('[data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], iframe[src*="geetest"]');
      if (captcha.length) return 'captcha-required';
      const inputs = visibleNodes('input').filter((el) => String(el.getAttribute('type') || 'text').toLowerCase() !== 'hidden');
      const otp = inputs.find((el) => {
        const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
        const hint = hintOf(el);
        return auto === 'one-time-code' || /(otp|one.?time|verification.?code|验证码|校验码)/.test(hint) || (String(el.getAttribute('inputmode') || '').toLowerCase() === 'numeric' && /(code|otp|验证码)/.test(hint));
      });
      if (otp) return 'otp-required';
      const payment = inputs.find((el) => {
        const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
        return ['cc-number','cc-csc','cc-exp','cc-exp-month','cc-exp-year'].includes(auto) || /(card.?number|cvv|cvc|credit.?card|卡号|有效期|安全码)/.test(hintOf(el));
      });
      if (payment) return 'payment-required';
      const password = inputs.find((el) => {
        const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
        return String(el.getAttribute('type') || '').toLowerCase() === 'password' || auto === 'current-password' || auto === 'new-password';
      });
      if (password) return 'login-required';
      const path = String(location.pathname || '') + ' ' + String(location.search || '');
      if (/(expired|reauth)/i.test(path)) return 'session-expired';
      if (/(^|\\/)(login|signin|sign-in|log-in|auth|sso)(\\/|$)/i.test(String(location.pathname || ''))) return 'login-required';
      return null;
    } catch (error) {
      return 'unknown';
    }
  };`;
}

/** 点击前复检：路径、指纹、可见与可用；不产生任何效果。 */
export function buildWebClickPreflightScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webHandoffProbe()}
${webApprovalFacts()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  if (!isVisible(el)) return { blocked: 'unsupported-control' };
  const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
  if (disabled) return { blocked: 'unsupported-control' };
  const checked = checkedOf(el, role);
  const expanded = expandedOf(el);
  return {
    ok: true,
    handoff: handoffReasonOf(),
    checked: checked === undefined ? null : checked,
    expanded: expanded === undefined ? null : expanded,
    disabled: false,
    ...approvalFactsOf(el),
  };
})()`;
}

/** 单步点击：再次复检后执行 DOM 激活，返回点击前后的可核状态。 */
export function buildWebClickScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  if (!isVisible(el)) return { blocked: 'unsupported-control' };
  if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') {
    return { blocked: 'unsupported-control' };
  }
  const checkedBefore = checkedOf(el, role);
  const expandedBefore = expandedOf(el);
  try {
    if (typeof el.click === 'function') el.click();
    else {
      const win = document.defaultView || null;
      const Mouse = (win && win.MouseEvent) || MouseEvent;
      el.dispatchEvent(new Mouse('click', { bubbles: true, cancelable: true, view: win }));
    }
  } catch (error) {
    return { failed: true };
  }
  const checked = checkedOf(el, role);
  const expanded = expandedOf(el);
  return {
    ok: true,
    connected: el.isConnected,
    before: {
      checked: checkedBefore === undefined ? null : checkedBefore,
      expanded: expandedBefore === undefined ? null : expandedBefore,
    },
    after: {
      checked: checked === undefined ? null : checked,
      expanded: expanded === undefined ? null : expanded,
    },
    role: role,
    name: name,
    tag: tag,
    checked: checked === undefined ? null : checked,
    expanded: expanded === undefined ? null : expanded,
    disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    url: String(location.href).slice(0, 2048),
    readyState: document.readyState,
  };
})()`;
}

/** fill 三个脚本共用的字段安全判定；敏感字段只返回 blocked，不读取值。 */
function webFieldGuard(): string {
  return `  const fieldInfoOf = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return { blocked: 'unsupported-control' };
    const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : 'textarea';
    const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
    const hint = [el.getAttribute('name'), el.id, el.getAttribute('aria-label')].filter(Boolean).join(' ');
    if (type === 'password' || /(^|\\s)(current-password|new-password|one-time-code|cc-number|cc-csc)(\\s|$)/.test(auto) || /(pass(word)?|pwd|otp|one.?time|cvv|cvc|card.?number|secret|token|credential)/i.test(hint)) return { blocked: 'sensitive-field' };
    if (el.readOnly || el.disabled === true || el.getAttribute('aria-disabled') === 'true') return { blocked: 'unsupported-control' };
    if (el.isContentEditable === true) return { blocked: 'unsupported-control' };
    if (!isVisible(el)) return { blocked: 'unsupported-control' };
    const allowed = ['text','search','email','tel','url','number'];
    if (type !== 'textarea' && !allowed.includes(type)) return { blocked: 'unsupported-control' };
    const rawMax = parseInt(el.getAttribute('maxlength') || '-1', 10);
    const maxLength = Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : -1;
    return { ok: true, kind: type === 'textarea' ? 'textarea' : 'input', inputType: type, maxLength, currentLength: String(el.value || '').length };
  };`;
}

/** upload 三个脚本共用的文件输入判定；只回读 name/size，不读取内容。 */
function webFileGuard(): string {
  return `  const fileInputOf = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' || String(el.getAttribute('type') || '').toLowerCase() !== 'file') return { blocked: 'unsupported-control' };
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return { blocked: 'unsupported-control' };
    if (!isVisible(el)) return { blocked: 'unsupported-control' };
    return { ok: true, multiple: el.multiple === true };
  };
  const filesOf = (el) => {
    const out = [];
    const list = el.files;
    if (!list) return out;
    for (let index = 0; index < list.length && out.length < ${WEB_UPLOAD_MAX_FILES}; index += 1) {
      const file = list[index];
      out.push({ name: String(file.name || '').slice(0, 255), size: Number.isFinite(file.size) ? Math.max(0, Math.floor(file.size)) : 0 });
    }
    return out;
  };`;
}

export function buildWebUploadPreflightScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webHandoffProbe()}
${webFileGuard()}
${webApprovalFacts()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  return { handoff: handoffReasonOf(), ...fileInputOf(el), ...approvalFactsOf(el) };
})()`;
}

/** 给目标 input 打临时标记，供宿主窄 CDP 精确设置文件；随后必须清理。 */
export function buildWebUploadMarkScript(args: WebClickTargetArgs & { marker: string }): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webFileGuard()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  const info = fileInputOf(el);
  if (info.blocked) return info;
  el.setAttribute('data-urchin-upload', ARGS.marker);
  return { ok: true, multiple: info.multiple };
})()`;
}

/** 清理临时标记并回读 input.files；marker 为空时只回读（核验用）。 */
export function buildWebUploadStateScript(
  args: WebClickTargetArgs & { marker?: string | null },
): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webFileGuard()}
  if (ARGS.marker) {
    let marked = null;
    try { marked = document.querySelector('[data-urchin-upload="' + ARGS.marker + '"]'); } catch (error) { marked = null; }
    if (marked && marked.getAttribute('data-urchin-upload') === ARGS.marker) marked.removeAttribute('data-urchin-upload');
  }
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  return { ok: true, connected: true, files: filesOf(el) };
})()`;
}

/** 标记清理兜底：授权被取消/导航打断时也尽量移除临时属性。 */
function buildWebUploadCleanupScript(marker: string): string {
  return `(() => {
  const marker = ${JSON.stringify(marker)};
  let marked = null;
  try { marked = document.querySelector('[data-urchin-upload="' + marker + '"]'); } catch (error) { marked = null; }
  if (marked && marked.getAttribute('data-urchin-upload') === marker) marked.removeAttribute('data-urchin-upload');
  return { ok: true };
})()`;
}

export interface WebSubmitScriptArgs {
  readonly form: WebClickTargetArgs;
  readonly submitter: WebClickTargetArgs | null;
}

/** submit 三个脚本共用的表单身份、字段摘要与敏感字段判定；值只进哈希。 */
function webSubmitPrelude(): string {
  return `${webDomPrelude()}
  const SUBMIT_MAX_FIELDS = ${WEB_SUBMIT_MAX_FIELDS};
  const SUBMIT_MAX_BYTES = ${WEB_SUBMIT_MAX_BYTES};
  const FNV = (value) => {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  };
  const sensitiveField = (type, auto, hint) =>
    type !== 'hidden' &&
    (type === 'password' ||
      /(^|\\s)(current-password|new-password|one-time-code|cc-number|cc-csc)(\\s|$)/.test(auto) ||
      /(pass(word)?|pwd|otp|one.?time|cvv|cvc|card.?number)/i.test(hint));
  const targetOf = (spec) => {
    const el = spec && spec.refPath ? resolvePath(spec.refPath) : null;
    if (!el || !el.isConnected) return { missing: true };
    const role = roleOf(el);
    const name = role ? nameOf(el, role) : '';
    const tag = el.tagName.toLowerCase();
    if (!spec || role !== spec.role || name !== spec.name || tag !== spec.tag) return { stale: true };
    return { el: el, role: role, name: name, tag: tag };
  };
  const submitterOf = (form, spec) => {
    if (!spec) return { ok: true };
    const found = targetOf(spec);
    if (found.missing || found.stale) return found;
    const el = found.el;
    const tag = found.tag;
    const type = tag === 'input'
      ? String(el.getAttribute('type') || 'text').toLowerCase()
      : String(el.type || '').toLowerCase();
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return { blocked: 'unsupported-control' };
    if (el.form !== form && !form.contains(el)) return { blocked: 'unsupported-control' };
    const isSubmit = (tag === 'button' && type === 'submit') || (tag === 'input' && (type === 'submit' || type === 'image'));
    if (!isSubmit) return { blocked: 'unsupported-control' };
    return { ok: true };
  };
  const formOf = (args) => {
    const found = targetOf(args.form);
    if (found.missing || found.stale) return found;
    if (found.tag !== 'form') return { blocked: 'unsupported-control' };
    const check = submitterOf(found.el, args.submitter);
    if (check.blocked) return check;
    return { form: found.el };
  };
  const signatureOf = (form) => {
    const fields = [];
    const controls = form.elements;
    for (let index = 0; index < controls.length && fields.length <= SUBMIT_MAX_FIELDS; index += 1) {
      const el = controls[index];
      const tag = el.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') continue;
      const name = String(el.name || '').slice(0, 120);
      if (!name) continue;
      if (el.disabled === true) continue;
      const rawType = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : tag;
      if (rawType === 'submit' || rawType === 'button' || rawType === 'reset' || rawType === 'image') continue;
      const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
      const hint = [el.getAttribute('name'), el.id, el.getAttribute('aria-label')].filter(Boolean).join(' ');
      if (sensitiveField(rawType, auto, hint)) return { blocked: 'sensitive-field' };
      let value = '';
      if (rawType === 'checkbox' || rawType === 'radio') value = el.checked === true ? String(el.value || 'on') : '';
      else if (rawType === 'file') value = 'files:' + String(el.files ? el.files.length : 0);
      else value = String(el.value || '');
      fields.push({ name: name, type: rawType.slice(0, 32), valueHash: FNV(value.slice(0, 2000)) });
    }
    if (fields.length > SUBMIT_MAX_FIELDS) return { blocked: 'limit-exceeded' };
    fields.sort((a, b) => {
      if (a.name === b.name) return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
      return a.name < b.name ? -1 : 1;
    });
    const action = String(form.action || location.href).slice(0, 2048);
    const method = String(form.method || 'get').toLowerCase().slice(0, 16);
    const enctype = String(form.enctype || 'application/x-www-form-urlencoded').slice(0, 64);
    const canonical = JSON.stringify({
      a: action,
      m: method,
      e: enctype,
      f: fields.map((item) => [item.name, item.type, item.valueHash]),
    });
    if (canonical.length > SUBMIT_MAX_BYTES) return { blocked: 'limit-exceeded' };
    return {
      ok: true,
      action: action,
      method: method,
      enctype: enctype,
      fieldCount: fields.length,
      fields: fields,
      signature: FNV(canonical),
    };
  };`;
}

export function buildWebSubmitPreflightScript(args: WebSubmitScriptArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webSubmitPrelude()}
${webHandoffProbe()}
  const found = formOf(ARGS);
  if (found.missing) return { missing: true };
  if (found.stale) return { stale: true };
  if (found.blocked) return { blocked: found.blocked };
  const info = signatureOf(found.form);
  if (info.blocked) return { blocked: info.blocked };
  return Object.assign({}, info, {
    handoff: handoffReasonOf(),
    submitter: !!ARGS.submitter,
    title: String(document.title || '').slice(0, 300),
  });
})()`;
}

/** 提交前原子复算摘要；与宿主预期不一致时不产生任何效果。 */
export function buildWebSubmitScript(
  args: WebSubmitScriptArgs & { expectedSignature: string },
): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webSubmitPrelude()}
  const found = formOf(ARGS);
  if (found.missing) return { missing: true };
  if (found.stale) return { stale: true };
  if (found.blocked) return { blocked: found.blocked };
  const info = signatureOf(found.form);
  if (info.blocked) return { blocked: info.blocked };
  if (info.signature !== ARGS.expectedSignature) return { changed: true };
  try {
    const form = found.form;
    const submitter = ARGS.submitter ? resolvePath(ARGS.submitter.refPath) : null;
    if (typeof form.requestSubmit === 'function') {
      if (submitter) form.requestSubmit(submitter);
      else form.requestSubmit();
    } else if (submitter && typeof submitter.click === 'function') {
      submitter.click();
    } else {
      return { failed: true };
    }
  } catch (error) {
    return { failed: true };
  }
  return { ok: true, connected: found.form.isConnected, changed: false };
})()`;
}

/** 提交后回读表单是否仍存在、被禁用或字段摘要已变化。 */
export function buildWebSubmitStateScript(args: WebSubmitScriptArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webSubmitPrelude()}
  const found = targetOf(ARGS.form);
  if (found.missing) return { missing: true };
  if (found.stale) return { stale: true };
  if (found.tag !== 'form') return { blocked: 'unsupported-control' };
  const info = signatureOf(found.el);
  if (info.blocked) return { blocked: info.blocked };
  let disabled = false;
  if (ARGS.submitter) {
    const submitter = targetOf(ARGS.submitter);
    if (submitter.missing || submitter.stale) disabled = true;
    else if (submitter.el.disabled === true || submitter.el.getAttribute('aria-disabled') === 'true') disabled = true;
  }
  return { ok: true, connected: found.el.isConnected, disabled: disabled, signature: info.signature };
})()`;
}

/** web.verify 的只读判据：URL / 可见文本；元素判据复用 locate 脚本。 */
export function buildWebVerifyReadyScript(): string {
  return `(() => ({ readyState: document.readyState }))()`;
}

export function buildWebVerifyUrlScript(): string {
  return `(() => ({ url: String(location.href).slice(0, 2048), readyState: document.readyState }))()`;
}

export function buildWebVerifyTextScript(args: { text: string }): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
  const body = document.body;
  const raw = body ? String(body.innerText || body.textContent || '').slice(0, 200000) : '';
  return { found: raw.indexOf(ARGS.text) !== -1, readyState: document.readyState };
})()`;
}

export function buildWebFillPreflightScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webHandoffProbe()}
${webFieldGuard()}
${webApprovalFacts()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  return { handoff: handoffReasonOf(), ...fieldInfoOf(el), ...approvalFactsOf(el) };
})()`;
}

export function buildWebFillScript(args: WebClickTargetArgs & { text: string }): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webFieldGuard()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  const info = fieldInfoOf(el);
  if (info.blocked) return info;
  try {
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, ARGS.text);
    else el.value = ARGS.text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (error) {
    return { failed: true };
  }
  return {
    ok: true,
    connected: el.isConnected,
    value: String(el.value || '').slice(0, 2000),
    kind: info.kind,
    inputType: info.inputType,
    maxLength: info.maxLength,
  };
})()`;
}

export function buildWebFillStateScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webFieldGuard()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  const info = fieldInfoOf(el);
  if (info.blocked) return info;
  return { ok: true, connected: el.isConnected, value: String(el.value || '').slice(0, 2000) };
})()`;
}

export function buildWebSelectPreflightScript(
  args: WebClickTargetArgs & { option: EryaWebSelectArgs['option'] },
): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webHandoffProbe()}
${webApprovalFacts()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  if (tag !== 'select' || el.multiple === true) return { blocked: 'unsupported-control' };
  if (el.disabled === true || el.getAttribute('aria-disabled') === 'true' || !isVisible(el)) return { blocked: 'unsupported-control' };
  const options = Array.from(el.options || []);
  const matches = options.filter((option) => ARGS.option.kind === 'value' ? String(option.value) === ARGS.option.value : String(option.label || option.textContent || '').trim() === ARGS.option.label);
  const selected = options[el.selectedIndex] || null;
  const base = {
    handoff: handoffReasonOf(),
    optionCount: options.length,
    selectedIndex: el.selectedIndex,
    selectedValue: selected ? String(selected.value).slice(0, 200) : '',
    selectedLabel: selected ? String(selected.label || selected.textContent || '').trim().slice(0, 200) : '',
    ...approvalFactsOf(el),
  };
  if (matches.length === 0) return { blocked: 'stale-target', ...base };
  if (matches.length > 1) return { blocked: 'not-unique', ...base };
  const target = matches[0];
  if (target.disabled) return { blocked: 'unsupported-control', ...base };
  return {
    ok: true,
    targetIndex: options.indexOf(target),
    targetValue: String(target.value).slice(0, 200),
    targetLabel: String(target.label || target.textContent || '').trim().slice(0, 200),
    ...base,
  };
})()`;
}

export function buildWebSelectScript(
  args: WebClickTargetArgs & { option: EryaWebSelectArgs['option'] },
): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  if (tag !== 'select' || el.multiple === true) return { blocked: 'unsupported-control' };
  if (el.disabled === true || el.getAttribute('aria-disabled') === 'true' || !isVisible(el)) return { blocked: 'unsupported-control' };
  const options = Array.from(el.options || []);
  const matches = options.filter((option) => ARGS.option.kind === 'value' ? String(option.value) === ARGS.option.value : String(option.label || option.textContent || '').trim() === ARGS.option.label);
  if (matches.length === 0) return { blocked: 'stale-target' };
  if (matches.length > 1) return { blocked: 'not-unique' };
  const target = matches[0];
  if (target.disabled) return { blocked: 'unsupported-control' };
  try {
    el.selectedIndex = options.indexOf(target);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (error) {
    return { failed: true };
  }
  const selected = options[el.selectedIndex] || null;
  return {
    ok: true,
    connected: el.isConnected,
    optionCount: options.length,
    selectedValue: selected ? String(selected.value).slice(0, 200) : '',
    selectedLabel: selected ? String(selected.label || selected.textContent || '').trim().slice(0, 200) : '',
  };
})()`;
}

export function buildWebSelectStateScript(args: WebClickTargetArgs): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (!el || !el.isConnected) return { missing: true };
  const role = roleOf(el);
  const name = role ? nameOf(el, role) : '';
  const tag = el.tagName.toLowerCase();
  if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
  if (tag !== 'select' || el.multiple === true) return { blocked: 'unsupported-control' };
  const options = Array.from(el.options || []);
  const selected = options[el.selectedIndex] || null;
  return {
    ok: true,
    connected: el.isConnected,
    optionCount: options.length,
    selectedValue: selected ? String(selected.value).slice(0, 200) : '',
    selectedLabel: selected ? String(selected.label || selected.textContent || '').trim().slice(0, 200) : '',
  };
})()`;
}

export function buildWebScrollScript(
  args: WebClickTargetArgs & {
    direction: EryaWebScrollArgs['direction'];
    distance: number;
  },
): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const el = ARGS.refPath ? resolvePath(ARGS.refPath) : null;
  if (ARGS.refPath && (!el || !el.isConnected)) return { missing: true };
  if (el) {
    const role = roleOf(el);
    const name = role ? nameOf(el, role) : '';
    const tag = el.tagName.toLowerCase();
    if (role !== ARGS.role || name !== ARGS.name || tag !== ARGS.tag) return { stale: true };
    if (!isVisible(el)) return { blocked: 'unsupported-control' };
  }
  const delta = ARGS.distance;
  const dx = ARGS.direction === 'left' ? -delta : ARGS.direction === 'right' ? delta : 0;
  const dy = ARGS.direction === 'up' ? -delta : ARGS.direction === 'down' ? delta : 0;
  try {
    if (el) {
      if (typeof el.scrollBy === 'function') el.scrollBy(dx, dy);
      else { el.scrollLeft += dx; el.scrollTop += dy; }
    } else if (typeof window.scrollBy === 'function') {
      window.scrollBy(dx, dy);
    } else {
      const root = document.scrollingElement || document.documentElement;
      root.scrollLeft += dx;
      root.scrollTop += dy;
    }
  } catch (error) {
    return { failed: true };
  }
  const scroller = el || document.scrollingElement || document.documentElement;
  if (!scroller) return { blocked: 'unsupported-control' };
  const scrollTop = Math.max(0, Math.round(scroller.scrollTop || 0));
  const scrollLeft = Math.max(0, Math.round(scroller.scrollLeft || 0));
  const scrollHeight = Math.max(0, Math.round(scroller.scrollHeight || 0));
  const scrollWidth = Math.max(0, Math.round(scroller.scrollWidth || 0));
  const clientHeight = Math.max(0, Math.round(el ? scroller.clientHeight : (window.innerHeight || scroller.clientHeight || 0)));
  const clientWidth = Math.max(0, Math.round(el ? scroller.clientWidth : (window.innerWidth || scroller.clientWidth || 0)));
  return {
    ok: true,
    connected: el ? el.isConnected : true,
    scrollTop,
    scrollLeft,
    scrollHeight,
    scrollWidth,
    clientHeight,
    clientWidth,
    atTop: scrollTop <= 0,
    atBottom: scrollTop + clientHeight >= scrollHeight - 1,
    atLeft: scrollLeft <= 0,
    atRight: scrollLeft + clientWidth >= scrollWidth - 1,
  };
})()`;
}

/**
 * 固定窄脚本：只读语义树，不读取 value/Cookie/storage，不接受外部代码。
 * 导出仅供主进程与单测构造脚本，参数只含数字与宿主生成的路径。
 */
export function buildWebObserveScript(args: {
  maxNodes: number;
  maxBytes: number;
  containerPath: string | null;
}): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
${webHandoffProbe()}
  const container = ARGS.containerPath ? resolvePath(ARGS.containerPath) : null;
  if (ARGS.containerPath && !container) return { containerMissing: true, handoff: handoffReasonOf(), nodes: [], truncated: false, gaps: [] };
  const root = container || document.body || document.documentElement;
  if (!root) return { handoff: handoffReasonOf(), nodes: [], truncated: false, gaps: [] };
  const contentType = String(document.contentType || '').toLowerCase();
  const gaps = {'iframe-same-origin': 0, 'iframe-cross-origin': 0, canvas: 0, 'pdf-viewer': contentType.indexOf('pdf') >= 0 ? 1 : 0};
  const nodes = [];
  const seen = new Set();
  const stack = [root];
  let visits = 0;
  let truncated = false;
  let bytes = 2;
  const maxVisits = Math.min(6000, ARGS.maxNodes * 24 + 400);
  while (stack.length) {
    if (visits >= maxVisits) { truncated = true; break; }
    const el = stack.pop();
    if (!el || el.nodeType !== 1) continue;
    visits += 1;
    if (el !== root && hiddenOf(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'iframe' || tag === 'frame') {
      let same = false;
      try { same = !!el.contentDocument; } catch (error) { same = false; }
      gaps[same ? 'iframe-same-origin' : 'iframe-cross-origin'] += 1;
      continue;
    }
    if (tag === 'canvas') { gaps.canvas += 1; continue; }
    if (tag === 'embed' || tag === 'object') {
      if ((el.getAttribute('type') || '').toLowerCase().indexOf('pdf') >= 0) { gaps['pdf-viewer'] += 1; continue; }
    }
    const role = roleOf(el);
    if (el !== root && role) {
      const name = nameOf(el, role);
      if (role !== 'generic' || name) {
        const node = nodeOf(el, role, name);
        if (node && !seen.has(node.path)) {
          seen.add(node.path);
          const piece = JSON.stringify(node);
          if (bytes + piece.length + 1 > ARGS.maxBytes) { truncated = true; break; }
          bytes += piece.length + 1;
          nodes.push(node);
          if (nodes.length >= ARGS.maxNodes) { truncated = true; break; }
        }
      }
    }
    pushChildren(stack, el);
  }
  const outGaps = [];
  for (const key of Object.keys(gaps)) if (gaps[key] > 0) outGaps.push({ kind: key, count: gaps[key] });
  return { handoff: handoffReasonOf(), nodes: nodes, truncated: truncated, gaps: outGaps };
})()`;
}

/** 效果后只读检测：导航到登录/验证码/支付页时交给用户，不自动继续。 */
export function buildWebHandoffProbeScript(): string {
  return `(() => {
${webDomPrelude()}
${webHandoffProbe()}
  return { reason: handoffReasonOf() };
})()`;
}

/**
 * 固定定位脚本：按 role+name 或受控 selector 查找，最多返回 50 个候选；
 * 多义时由服务层丢弃路径与引用，只保留 role/name/tag 摘要。
 */ export function buildWebLocateScript(args: {
  maxMatches: number;
  containerPath: string | null;
  locator:
    { kind: 'role-name'; role: string; name: string } | { kind: 'selector'; selector: string };
}): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const container = ARGS.containerPath ? resolvePath(ARGS.containerPath) : null;
  if (ARGS.containerPath && !container) return { containerMissing: true, matchCount: 0, capped: false, matches: [] };
  const root = container || document.body || document.documentElement;
  if (!root) return { matchCount: 0, capped: false, matches: [] };
  const limit = ARGS.maxMatches;
  const matches = [];
  if (ARGS.locator.kind === 'selector') {
    const scope = container || document;
    let found = null;
    try { found = scope.querySelectorAll(ARGS.locator.selector); } catch (error) { found = null; }
    if (found) {
      for (const el of found) {
        if (matches.length >= limit + 1) break;
        const role = roleOf(el) || 'generic';
        const node = nodeOf(el, role, nameOf(el, role));
        if (node) matches.push(node);
      }
    }
  } else {
    for (const el of collectByRole(root, ARGS.locator.role, ARGS.locator.name, limit + 1)) {
      const role = roleOf(el) || 'generic';
      const node = nodeOf(el, role, nameOf(el, role));
      if (node) matches.push(node);
    }
  }
  const capped = matches.length > limit;
  const visible = capped ? matches.slice(0, limit) : matches;
  return { matchCount: visible.length, capped: capped, matches: visible };
})()`;
}

type WebWaitLocator =
  { kind: 'role-name'; role: string; name: string } | { kind: 'selector'; selector: string };

/** 固定等待探针：返回 readyState、匹配/可见/可用计数与首个满足条件的节点。 */
export function buildWebWaitProbeScript(args: {
  kind: 'document-ready' | 'element-present' | 'element-visible' | 'element-enabled';
  locator: WebWaitLocator | null;
  refPath: string | null;
}): string {
  return `(() => {
  const ARGS = ${JSON.stringify(args)};
${webDomPrelude()}
  const rawReady = String(document.readyState || '');
  const readyState = rawReady === 'complete' || rawReady === 'interactive' ? rawReady : 'loading';
  const gaps = [];
  const addGap = (kind, count) => { if (count > 0) gaps.push({ kind: kind, count: count }); };
  const root = document.body || document.documentElement;
  if (root) {
    const contentType = String(document.contentType || '').toLowerCase();
    addGap('pdf-viewer', contentType.indexOf('pdf') >= 0 ? 1 : 0);
    let canvases = 0;
    try { canvases = root.querySelectorAll('canvas').length; } catch (error) { canvases = 0; }
    addGap('canvas', canvases);
    let frames = null;
    try { frames = root.querySelectorAll('iframe, frame'); } catch (error) { frames = null; }
    let sameFrames = 0;
    let crossFrames = 0;
    if (frames) for (const frame of frames) {
      let same = false;
      try { same = !!frame.contentDocument; } catch (error) { same = false; }
      if (same) sameFrames += 1; else crossFrames += 1;
    }
    addGap('iframe-same-origin', sameFrames);
    addGap('iframe-cross-origin', crossFrames);
  }
  if (ARGS.kind === 'document-ready' || !root) return { readyState: readyState, matchCount: 0, visibleCount: 0, enabledCount: 0, first: null, gaps: gaps };
  let matches = [];
  if (ARGS.refPath) {
    const target = resolvePath(ARGS.refPath);
    if (target) matches.push(target);
  } else if (ARGS.locator && ARGS.locator.kind === 'selector') {
    let found = null;
    try { found = document.querySelectorAll(ARGS.locator.selector); } catch (error) { found = null; }
    if (found) for (const el of found) { if (matches.length >= 50) break; matches.push(el); }
  } else if (ARGS.locator) {
    matches = collectByRole(root, ARGS.locator.role, ARGS.locator.name, 50);
  }
  const visible = matches.filter((el) => isVisible(el));
  const enabled = matches.filter((el) => !(el.disabled === true || el.getAttribute('aria-disabled') === 'true'));
  let first = null;
  if (ARGS.kind === 'element-present') first = matches[0] || null;
  if (ARGS.kind === 'element-visible') first = visible[0] || null;
  if (ARGS.kind === 'element-enabled') first = enabled[0] || null;
  let node = null;
  if (first) {
    const role = roleOf(first) || 'generic';
    node = nodeOf(first, role, nameOf(first, role));
  }
  return { readyState: readyState, matchCount: matches.length, visibleCount: visible.length, enabledCount: enabled.length, first: node, gaps: gaps };
})()`;
}

const WEB_CAPABILITIES = Object.freeze({
  frameScope: 'main' as const,
  shadowDom: 'open-only' as const,
  canvas: 'unsupported' as const,
  crossOriginFrame: 'unsupported' as const,
  pdfViewer: 'unsupported' as const,
});

const fingerprintOf = (role: string, name: string, tag: string) =>
  createHash('sha256').update(`${role}\n${name}\n${tag}`).digest('hex');
/** fill 回执只保存文本摘要，不保存原文。 */
const textHash = (value: string) => createHash('sha256').update(value).digest('hex');
const approvalHash = (value: string) => createHash('sha256').update(value).digest('hex');
/** 页面文本进入审批摘要前统一截断、折叠空白并去除控制字符。 */
const approvalText = (value: string | undefined, max: number) => {
  if (!value) return '';
  let cleaned = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) continue;
    if (code === 127 || (code >= 128 && code <= 159)) continue;
    cleaned += char;
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, max);
};
const approvalUrl = (raw: string | undefined): { origin: string; path: string } | null => {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return { origin: url.origin, path: (url.pathname || '/').slice(0, 160) };
  } catch {
    return null;
  }
};
const redactCdpValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((item) => redactCdpValue(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        /pass|token|secret|key|auth|cookie|credential/i.test(key)
          ? '[redacted]'
          : redactCdpValue(item),
      ]),
    );
  }
  return value;
};
const approvalActionOf = (toolId: WebWriteProposal['toolId']): WebApprovalSummary['action'] =>
  toolId === 'web.click'
    ? 'click'
    : toolId === 'web.fill'
      ? 'fill'
      : toolId === 'web.select'
        ? 'select'
        : toolId === 'web.handleDialog'
          ? 'handle-dialog'
          : toolId === 'web.upload'
            ? 'upload'
            : toolId === 'web.expectDownload'
              ? 'expect-download'
              : toolId === 'web.cdp'
                ? 'cdp'
                : 'submit';

export class WebAutomationService {
  private readonly captures = new Map<string, WebCaptureLease>();
  private readonly journal = new Map<string, WebWriteJournalEntry>();
  private readonly effectRevisions = new Map<string, number>();
  private readonly degraded = new Set<string>();
  /** tab 级接管标记：检测到后该 tab 的自动读写全部拒绝，直到宿主 recheck 清除。 */
  private readonly handoffs = new Map<string, WebHandoffSignal>();

  constructor(
    private readonly host: WebAutomationHost,
    private readonly now: () => number = Date.now,
    private readonly journalPort?: () => Promise<WebJournalPort>,
  ) {}

  async observe(
    args: EryaWebObserveArgs,
    context: WebObserveContext,
  ): Promise<EryaWebObserveResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const container = args.container ? lease.elements.get(args.container) : undefined;
    if (args.container && !container) throw new EryaFault('REVISION_CONFLICT');
    const script = buildWebObserveScript({
      maxNodes: args.limits.maxNodes,
      maxBytes: args.limits.maxBytes,
      containerPath: container?.path ?? null,
    });
    const parsed = rawObserveSchema.safeParse(
      await this.execute(target.webContents, script, context),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const raw = parsed.data;
    if (raw.containerMissing) throw new EryaFault('REVISION_CONFLICT');
    if (raw.handoff) this.enterHandoff(target, raw.handoff);
    const nodes: EryaWebObserveResult['nodes'] = [];
    let truncated = raw.truncated;
    let bytes = 2;
    for (const item of raw.nodes) {
      if (nodes.length >= args.limits.maxNodes) {
        truncated = true;
        break;
      }
      const materialized = this.materialize(lease, item);
      if (!materialized.node) {
        truncated = true;
        break;
      }
      const piece = Buffer.byteLength(JSON.stringify(materialized.node));
      if (bytes + piece + 1 > args.limits.maxBytes) {
        if (materialized.created) this.discard(lease, materialized.node.ref);
        truncated = true;
        break;
      }
      bytes += piece + 1;
      nodes.push(materialized.node);
    }
    this.ensureCurrent(target);
    lease.lastUsedAt = this.now();
    return {
      resource: args.resource,
      document: {
        tabId: target.tabId,
        origin: target.origin,
        frameRef: WEB_FRAME_REF,
        documentRevision: target.documentRevision,
        captureId: lease.captureId,
      },
      nodes,
      truncated,
      limits: args.limits,
      capabilities: WEB_CAPABILITIES,
      gaps: raw.gaps,
      observedAt: this.now(),
    };
  }

  async locate(args: EryaWebLocateArgs, context: WebObserveContext): Promise<EryaWebLocateResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const container = args.container ? lease.elements.get(args.container) : undefined;
    if (args.container && !container) throw new EryaFault('REVISION_CONFLICT');
    const script = buildWebLocateScript({
      maxMatches: WEB_LOCATE_MAX_MATCHES,
      containerPath: container?.path ?? null,
      locator: args.locator,
    });
    const parsed = rawLocateSchema.safeParse(
      await this.execute(target.webContents, script, context),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const raw = parsed.data;
    if (raw.containerMissing) throw new EryaFault('REVISION_CONFLICT');
    this.ensureCurrent(target);
    lease.lastUsedAt = this.now();
    const document = {
      tabId: target.tabId,
      origin: target.origin,
      frameRef: WEB_FRAME_REF,
      documentRevision: target.documentRevision,
      captureId: lease.captureId,
    };
    if (raw.matchCount === 0)
      return {
        resource: args.resource,
        document,
        status: 'not_found',
        matchCount: 0,
        capped: false,
      };
    if (raw.matchCount === 1) {
      const materialized = this.materialize(lease, raw.matches[0]!);
      if (!materialized.node) throw new EryaFault('TOOL_FAILED');
      return {
        resource: args.resource,
        document,
        status: 'unique',
        matchCount: 1,
        capped: false,
        element: materialized.node,
      };
    }
    return {
      resource: args.resource,
      document,
      status: 'ambiguous',
      matchCount: raw.matchCount,
      capped: raw.capped,
      matches: raw.matches.map((item) => ({
        role: item.role,
        name: item.name.slice(0, WEB_NAME_MAX_LENGTH),
        tag: item.tag,
      })),
    };
  }

  async waitFor(
    args: EryaWebWaitForArgs,
    context: WebObserveContext,
  ): Promise<EryaWebWaitForResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const condition = args.condition;
    const kind = condition.kind;
    const refPath = 'ref' in condition ? lease.elements.get(condition.ref)?.path : null;
    if ('ref' in condition && !refPath) throw new EryaFault('REVISION_CONFLICT');
    const locator = 'locator' in condition ? condition.locator : null;
    const script = buildWebWaitProbeScript({ kind, locator, refPath: refPath ?? null });
    const started = this.now();
    const limit = Math.min(args.timeoutMs, WEB_WAIT_MAX_MS);
    const deadline =
      context.deadline === null ? started + limit : Math.min(started + limit, context.deadline);
    if (deadline <= started) throw new EryaFault('TOOL_FAILED');
    let last: RawWaitProbe = {
      readyState: 'loading',
      matchCount: 0,
      visibleCount: 0,
      enabledCount: 0,
      first: null,
      gaps: [],
    };
    let probes = 0;
    for (;;) {
      if (context.signal.aborted) throw new EryaFault('CANCELLED');
      // 首轮必须探测一次；之后只要到达 deadline 就停止，避免计时抖动多跑一轮。
      if (probes > 0 && this.now() >= deadline) break;
      probes += 1;
      let executed = false;
      let raw: unknown;
      try {
        raw = await this.execute(target.webContents, script, { ...context, deadline });
        executed = true;
      } catch (error) {
        if (
          error instanceof EryaFault &&
          (error.code === 'CANCELLED' || error.code === 'REVISION_CONFLICT')
        )
          throw error;
        if (!(error instanceof EryaFault && error.code === 'TOOL_FAILED')) throw error;
      }
      if (executed) {
        const parsed = rawWaitProbeSchema.safeParse(raw);
        if (!parsed.success) throw new EryaFault('TOOL_FAILED');
        if (parsed.data.containerMissing) throw new EryaFault('REVISION_CONFLICT');
        last = parsed.data;
      }
      this.ensureCurrent(target);
      const elapsed = Math.max(0, this.now() - started);
      if (this.waitSatisfied(kind, last)) {
        let element: EryaWebObserveResult['nodes'][number] | undefined;
        if (kind !== 'document-ready') {
          if (!last.first) throw new EryaFault('TOOL_FAILED');
          const materialized = this.materialize(lease, last.first);
          if (!materialized.node) throw new EryaFault('TOOL_FAILED');
          element = materialized.node;
        }
        lease.lastUsedAt = this.now();
        return {
          resource: args.resource,
          document: {
            tabId: target.tabId,
            origin: target.origin,
            frameRef: WEB_FRAME_REF,
            documentRevision: target.documentRevision,
            captureId: lease.captureId,
          },
          condition: kind,
          status: 'satisfied',
          elapsedMs: Math.min(elapsed, 20000),
          evidence: {
            probes,
            lastMatchCount: last.matchCount,
            lastReadyState: last.readyState,
            gaps: last.gaps,
          },
          ...(element ? { element } : {}),
        };
      }
      const remaining = deadline - this.now();
      if (remaining <= 0 || probes >= WEB_WAIT_MAX_PROBES) break;
      await this.sleep(Math.min(WEB_WAIT_POLL_MS, remaining), context.signal);
    }
    this.ensureCurrent(target);
    lease.lastUsedAt = this.now();
    return {
      resource: args.resource,
      document: {
        tabId: target.tabId,
        origin: target.origin,
        frameRef: WEB_FRAME_REF,
        documentRevision: target.documentRevision,
        captureId: lease.captureId,
      },
      condition: kind,
      status: 'timed_out',
      elapsedMs: Math.min(Math.max(0, this.now() - started), 20000),
      evidence: {
        probes,
        lastMatchCount: last.matchCount,
        lastReadyState: last.readyState,
        gaps: last.gaps,
      },
    };
  }

  /** 审批前只读解析目标并生成摘要；不产生效果，不调用 authorize。 */
  async approvalContext(
    proposal: WebWriteProposal,
    context: WebObserveContext,
  ): Promise<WebApprovalContext> {
    const target = this.resolveTarget(proposal.arguments.resource, context.workspaceId);
    if (proposal.toolId === 'web.click') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const record = this.requireRecord(lease, args.ref);
      this.assertNoDialog(target.tabId);
      const parsed = rawClickPreflightSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebClickPreflightScript(this.elementArgs(record)),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.assertApprovalProbe(target, parsed.data);
      this.ensureCurrent(target);
      return this.buildElementApproval(proposal, target, record, parsed.data);
    }
    if (proposal.toolId === 'web.fill') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const record = this.requireRecord(lease, args.ref);
      this.assertNoDialog(target.tabId);
      const parsed = rawFillPreflightSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebFillPreflightScript(this.elementArgs(record)),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.assertApprovalProbe(target, parsed.data);
      if (!parsed.data.kind) throw new EryaFault('TOOL_FAILED');
      this.ensureCurrent(target);
      return this.buildElementApproval(proposal, target, record, parsed.data);
    }
    if (proposal.toolId === 'web.select') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const record = this.requireRecord(lease, args.ref);
      this.assertNoDialog(target.tabId);
      const parsed = rawSelectPreflightSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebSelectPreflightScript({ ...this.elementArgs(record), option: args.option }),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.assertApprovalProbe(target, parsed.data);
      if (
        parsed.data.targetIndex === undefined ||
        parsed.data.targetValue === undefined ||
        parsed.data.targetLabel === undefined
      )
        throw new EryaFault('TOOL_FAILED');
      this.ensureCurrent(target);
      return this.buildElementApproval(proposal, target, record, parsed.data);
    }
    if (proposal.toolId === 'web.handleDialog') {
      const args = proposal.arguments;
      this.leaseFor(target, context.taskId, args.captureId);
      const adapter = this.host.dialog;
      if (!adapter) throw new EryaFault('STATE');
      const pending = adapter.pending(target.tabId);
      if (!pending) throw new EryaFault('REVISION_CONFLICT');
      const parsed = webDialogSnapshotSchema.safeParse(pending);
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      if (parsed.data.dialogRef !== args.dialogRef) throw new EryaFault('REVISION_CONFLICT');
      if (parsed.data.type === 'prompt') throw new EryaFault('STATE');
      this.ensureCurrent(target);
      return this.buildDialogApproval(proposal, target, parsed.data, args.decision);
    }
    if (proposal.toolId === 'web.upload') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const record = this.requireRecord(lease, args.ref);
      this.assertNoDialog(target.tabId);
      const parsed = rawUploadPreflightSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebUploadPreflightScript(this.elementArgs(record)),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.assertApprovalProbe(target, parsed.data);
      if (parsed.data.multiple === undefined) throw new EryaFault('TOOL_FAILED');
      this.ensureCurrent(target);
      return this.buildElementApproval(proposal, target, record, parsed.data);
    }
    if (proposal.toolId === 'web.expectDownload') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const record = this.requireRecord(lease, args.ref);
      this.assertNoDialog(target.tabId);
      const parsed = rawClickPreflightSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebClickPreflightScript(this.elementArgs(record)),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.assertApprovalProbe(target, parsed.data);
      this.ensureCurrent(target);
      return this.buildElementApproval(proposal, target, record, parsed.data);
    }
    if (proposal.toolId === 'web.submitApproved') {
      const args = proposal.arguments;
      const lease = this.leaseFor(target, context.taskId, args.captureId);
      const formRecord = this.requireRecord(lease, args.formRef);
      if (formRecord.tag !== 'form') throw new EryaFault('STATE');
      const submitterRecord = args.submitterRef
        ? this.requireRecord(lease, args.submitterRef)
        : undefined;
      this.assertNoDialog(target.tabId);
      const probe = await this.probeSubmit(
        target,
        {
          form: this.elementArgs(formRecord),
          submitter: submitterRecord ? this.elementArgs(submitterRecord) : null,
        },
        context,
      );
      if (probe.handoff) this.enterHandoff(target, probe.handoff);
      const action = approvalUrl(probe.action);
      if (action?.origin !== target.origin || !['get', 'post'].includes(probe.method))
        throw new EryaFault('STATE');
      this.ensureCurrent(target);
      return this.buildSubmitApproval(proposal, target, formRecord, probe);
    }
    if (proposal.toolId === 'web.cdp') {
      this.leaseFor(target, context.taskId, proposal.arguments.captureId);
      this.assertNoDialog(target.tabId);
      this.ensureCurrent(target);
      return this.buildCdpApproval(proposal, target);
    }
    throw new EryaFault('PERMISSION_DENIED');
  }

  private requireRecord(lease: WebCaptureLease, ref: string): WebElementRecord {
    const record = lease.elements.get(ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    return record;
  }

  private assertApprovalProbe(
    target: WebPageTarget,
    data: {
      missing?: boolean;
      stale?: boolean;
      blocked?: unknown;
      ok?: boolean;
      handoff?: WebHandoffReason | null;
    },
  ) {
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.handoff) this.enterHandoff(target, data.handoff);
    if (data.blocked) throw new EryaFault('STATE');
    if (data.ok !== true) throw new EryaFault('TOOL_FAILED');
  }

  private approvalRisk(
    proposal: WebWriteProposal,
    target: WebTargetSnapshot,
    input: {
      controlType?: string;
      targetAttr?: string;
      href?: string;
      name?: string;
      form?: RawApprovalFacts['form'];
      dialogType?: WebDialogSnapshot['type'];
    },
  ): WebApprovalSummary['risk'] {
    const reasons = new Set<WebApprovalRiskReason>();
    let level: 'W' | 'H' =
      proposal.toolId === 'web.upload' ||
      proposal.toolId === 'web.submitApproved' ||
      proposal.toolId === 'web.cdp'
        ? 'H'
        : 'W';
    if (proposal.toolId === 'web.cdp') reasons.add('cdp-command');
    if (proposal.toolId === 'web.fill' || proposal.toolId === 'web.select')
      reasons.add('form-write');
    if (proposal.toolId === 'web.handleDialog') {
      reasons.add('dialog');
      if (input.dialogType === 'beforeunload') level = 'H';
    }
    if (proposal.toolId === 'web.upload') reasons.add('upload');
    if (proposal.toolId === 'web.expectDownload') {
      reasons.add('download');
      if (input.targetAttr === '_blank') {
        level = 'H';
        reasons.add('open-tab');
      }
    }
    if (proposal.toolId === 'web.submitApproved') reasons.add('submit-form');
    if (proposal.toolId === 'web.click') {
      reasons.add('unknown-effect');
      if (input.controlType === 'submit' || input.controlType === 'image') {
        level = 'H';
        reasons.add('submit-form');
      }
      const destination = approvalUrl(input.href);
      if (destination) {
        reasons.add('navigate');
        if (destination.origin !== target.origin) {
          level = 'H';
          reasons.add('cross-origin');
        }
      }
      if (input.targetAttr === '_blank') {
        level = 'H';
        reasons.add('open-tab');
      }
      if (
        input.name &&
        /(支付|付款|购买|删除|发送|授权|pay|payment|delete|send|authorize)/i.test(input.name)
      ) {
        level = 'H';
        reasons.add('high-impact');
      }
    }
    if (input.form?.sensitive) reasons.add('sensitive-field');
    if (reasons.size === 0) reasons.add('unknown-effect');
    return { level, reasons: [...reasons].slice(0, 8) };
  }

  private approvalFormSummary(
    form: NonNullable<RawApprovalFacts['form']>,
    destination: { origin: string; path: string },
  ): NonNullable<WebApprovalSummary['form']> {
    return {
      origin: destination.origin,
      path: destination.path,
      ...(['get', 'post'].includes(form.method) ? { method: form.method as 'get' | 'post' } : {}),
      enctype: form.enctype.slice(0, 64),
      fieldCount: Math.min(form.fieldCount, 50),
      fieldNames: form.fieldNames
        .slice(0, 20)
        .map((name) => approvalText(name, 120))
        .filter((name) => name.length > 0),
      ...(form.sensitive !== undefined ? { sensitive: form.sensitive } : {}),
    };
  }

  private buildElementApproval(
    proposal: WebWriteProposal,
    target: WebTargetSnapshot,
    record: WebElementRecord,
    facts: RawApprovalFacts,
  ): WebApprovalContext {
    const form = facts.form;
    const destination = approvalUrl(facts.href);
    const formDestination = form ? approvalUrl(form.action) : null;
    const risk = this.approvalRisk(proposal, target, {
      controlType: facts.controlType,
      targetAttr: facts.targetAttr,
      href: facts.href,
      name: record.name,
      form,
    });
    const summary: WebApprovalSummary = {
      version: 1,
      toolId: proposal.toolId,
      action: approvalActionOf(proposal.toolId),
      risk,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      pageTitle: approvalText(facts.title, 120),
      target: {
        role: record.role,
        name: approvalText(record.name, 120),
        tag: record.tag,
        ...(facts.controlType ? { controlType: facts.controlType.slice(0, 32) } : {}),
        ...(record.checked ? { checked: record.checked } : {}),
      },
      ...(destination ? { destination } : {}),
      ...(proposal.toolId === 'web.fill'
        ? { fillTextPreview: approvalText(proposal.arguments.text, 200) }
        : {}),
      ...(form && formDestination ? { form: this.approvalFormSummary(form, formDestination) } : {}),
      ...(proposal.toolId === 'web.upload'
        ? {
            upload: {
              ...(facts.accept ? { accept: approvalText(facts.accept, 160) } : {}),
              multiple: facts.multiple === true,
            },
          }
        : {}),
      ...(proposal.toolId === 'web.expectDownload'
        ? { download: { filenamePreview: approvalText(record.name, 160) } }
        : {}),
    };
    const digestFacts = {
      v: 1,
      toolId: proposal.toolId,
      action: summary.action,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      targetDigest: approvalHash(
        canonical({
          path: record.path,
          fingerprint: record.fingerprint,
          role: record.role,
          name: record.name,
          tag: record.tag,
        }),
      ),
      ...(facts.href ? { destinationUrlHash: approvalHash(facts.href) } : {}),
      ...(form
        ? {
            formActionHash: approvalHash(form.action),
            form: {
              actionOrigin: formDestination?.origin,
              method: form.method,
              enctype: form.enctype,
              fieldCount: form.fieldCount,
              fieldNames: form.fieldNames,
              sensitive: form.sensitive,
            },
          }
        : {}),
      ...(proposal.toolId === 'web.upload'
        ? { upload: { accept: facts.accept ?? '', multiple: facts.multiple === true } }
        : {}),
      ...(proposal.toolId === 'web.expectDownload'
        ? { downloadNameHash: approvalHash(record.name) }
        : {}),
      risk,
    };
    return { contextDigest: approvalHash(canonical(digestFacts)), webContext: summary };
  }

  private buildDialogApproval(
    proposal: WebWriteProposal,
    target: WebTargetSnapshot,
    dialog: WebDialogSnapshot,
    decision: 'accept' | 'dismiss',
  ): WebApprovalContext {
    const risk = this.approvalRisk(proposal, target, { dialogType: dialog.type });
    const summary: WebApprovalSummary = {
      version: 1,
      toolId: 'web.handleDialog',
      action: 'handle-dialog',
      risk,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      pageTitle: '',
      dialog: {
        type: dialog.type,
        messagePreview: approvalText(dialog.message, 160),
        decision,
      },
    };
    const digestFacts = {
      v: 1,
      toolId: proposal.toolId,
      action: summary.action,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      dialog: {
        dialogRef: dialog.dialogRef,
        type: dialog.type,
        messageHash: approvalHash(dialog.message),
        decision,
      },
      risk,
    };
    return { contextDigest: approvalHash(canonical(digestFacts)), webContext: summary };
  }

  private buildSubmitApproval(
    proposal: WebWriteProposal,
    target: WebTargetSnapshot,
    formRecord: WebElementRecord,
    probe: {
      readonly signature: string;
      readonly action: string;
      readonly method: string;
      readonly enctype: string;
      readonly fieldCount: number;
      readonly fieldNames: readonly string[];
      readonly digest: string;
      readonly title: string;
    },
  ): WebApprovalContext {
    const destination = approvalUrl(probe.action);
    if (!destination) throw new EryaFault('TOOL_FAILED');
    const form: NonNullable<RawApprovalFacts['form']> = {
      action: probe.action,
      method: probe.method,
      enctype: probe.enctype,
      fieldCount: probe.fieldCount,
      fieldNames: [...probe.fieldNames],
      sensitive: false,
    };
    const risk = this.approvalRisk(proposal, target, { controlType: 'submit', form });
    const summary: WebApprovalSummary = {
      version: 1,
      toolId: 'web.submitApproved',
      action: 'submit',
      risk,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      pageTitle: approvalText(probe.title, 120),
      target: {
        role: formRecord.role,
        name: approvalText(formRecord.name, 120),
        tag: formRecord.tag,
        controlType: 'form',
      },
      destination,
      form: this.approvalFormSummary(form, destination),
    };
    const digestFacts = {
      v: 1,
      toolId: proposal.toolId,
      action: summary.action,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      targetDigest: approvalHash(
        canonical({
          path: formRecord.path,
          fingerprint: formRecord.fingerprint,
          role: formRecord.role,
          name: formRecord.name,
          tag: formRecord.tag,
        }),
      ),
      formActionHash: approvalHash(probe.action),
      formDigest: probe.digest,
      signature: probe.signature,
      form: {
        actionOrigin: destination.origin,
        method: probe.method,
        enctype: probe.enctype,
        fieldCount: probe.fieldCount,
        fieldNames: probe.fieldNames,
      },
      risk,
    };
    return { contextDigest: approvalHash(canonical(digestFacts)), webContext: summary };
  }

  private buildCdpApproval(
    proposal: WebWriteProposal,
    target: WebTargetSnapshot,
  ): WebApprovalContext {
    const args = proposal.arguments as EryaWebCdpArgs;
    const paramsPreview = approvalText(JSON.stringify(redactCdpValue(args.params ?? {})), 1200);
    const risk: WebApprovalSummary['risk'] = {
      level: 'H',
      reasons: ['cdp-command', 'unknown-effect'],
    };
    const summary: WebApprovalSummary = {
      version: 1,
      toolId: 'web.cdp',
      action: 'cdp',
      risk,
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      pageTitle: '',
      cdp: {
        method: args.method,
        paramsPreview,
      },
    };
    const digestFacts = {
      v: 1,
      toolId: 'web.cdp',
      action: 'cdp',
      tabId: target.tabId,
      origin: target.origin,
      documentRevision: target.documentRevision,
      methodHash: approvalHash(args.method),
      paramsHash: approvalHash(canonical(args.params ?? {})),
      risk,
    };
    return { contextDigest: approvalHash(canonical(digestFacts)), webContext: summary };
  }

  private assertApprovalDigest(current: WebApprovalContext, expected?: string) {
    if (expected && current.contextDigest !== expected) throw new EryaFault('REVISION_CONFLICT');
  }

  async click(args: EryaWebClickArgs, context: WebWriteContext): Promise<EryaWebClickResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const record = lease.elements.get(args.ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    if (!record.interactive) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);

    const targetArgs = {
      refPath: record.path,
      role: record.role,
      name: record.name,
      tag: record.tag,
    };
    const scriptTimeout = Math.min(args.timeoutMs, WEB_CLICK_SCRIPT_TIMEOUT_MS);
    const preflight = rawClickPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebClickPreflightScript(targetArgs),
        context,
        scriptTimeout,
      ),
    );
    if (!preflight.success) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.missing || preflight.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (preflight.data.blocked) throw new EryaFault('STATE');
    if (preflight.data.ok !== true) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.handoff) this.enterHandoff(target, preflight.data.handoff);
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildElementApproval(
        { toolId: 'web.click', toolVersion: 1, arguments: args },
        target,
        record,
        preflight.data,
      ),
      context.expectedContextDigest,
    );

    await this.prepareJournal('web.click', context, target, { record });
    const tabsBefore = new Set(
      (this.host.tabsInWindow?.(target.windowId) ?? []).map((tab) => tab.tabId),
    );
    const watch = this.beginDialogWatch(target.tabId);
    let raw: unknown;
    let scriptFailed = false;
    let dialog: WebDialogSnapshot | null = null;
    try {
      if (watch && !(await watch.ready)) throw new EryaFault('STATE');
      await this.authorizeJournal(context);
      if (watch) {
        const scriptOutcome = this.execute(
          target.webContents,
          buildWebClickScript(targetArgs),
          context,
          scriptTimeout,
        ).then(
          (value) => ({ kind: 'script' as const, value, failed: false }),
          () => ({ kind: 'script' as const, value: undefined, failed: true }),
        );
        const dialogOutcome = watch.event.then((event) =>
          event
            ? Promise.resolve({ kind: 'dialog' as const, event })
            : new Promise<never>(() => undefined),
        );
        const outcome = await Promise.race([scriptOutcome, dialogOutcome]);
        if (outcome.kind === 'dialog') dialog = outcome.event;
        else {
          raw = outcome.value;
          scriptFailed = outcome.failed;
        }
      } else {
        try {
          raw = await this.execute(
            target.webContents,
            buildWebClickScript(targetArgs),
            context,
            scriptTimeout,
          );
        } catch {
          scriptFailed = true;
        }
      }
    } finally {
      watch?.cancel();
    }
    if (dialog) {
      const receipt = this.writeReceipt(
        context.operationId,
        target,
        this.nextEffectRevision(target),
      );
      const result: EryaWebClickResult = {
        resource: args.resource,
        document: this.documentIdentity(target, lease),
        status: 'dialog_open',
        dialog,
        receipt,
        observedAt: this.now(),
      };
      const entry: WebClickJournalEntry = {
        toolId: 'web.click',
        receipt,
        result,
        record,
        taskId: context.taskId,
        workspaceId: context.workspaceId,
        createdAt: this.now(),
      };
      this.recordJournal(entry);
      await this.commitJournal(entry, context, target);
      return result;
    }

    const parsedRaw = scriptFailed ? null : rawClickSchema.safeParse(raw);
    const stateChanged =
      !!parsedRaw?.success &&
      !!parsedRaw.data.connected &&
      (parsedRaw.data.before?.checked !== parsedRaw.data.after?.checked ||
        parsedRaw.data.before?.expanded !== parsedRaw.data.after?.expanded);
    const effect = await this.waitForClickEffect(
      target,
      tabsBefore,
      stateChanged ? 150 : Math.min(args.timeoutMs, WEB_CLICK_SETTLE_MAX_MS),
      context,
    );
    if (effect.navigated) {
      this.captures.delete(lease.captureId);
      const handoff = await this.probeHandoff(effect.navigated, context);
      const receipt = this.writeReceipt(
        context.operationId,
        target,
        effect.navigated.documentRevision,
      );
      const result: EryaWebClickResult = {
        resource: args.resource,
        document: this.documentIdentity(target, lease),
        documentAfter: {
          tabId: effect.navigated.tabId,
          origin: effect.navigated.origin,
          frameRef: WEB_FRAME_REF,
          documentRevision: effect.navigated.documentRevision,
        },
        status: 'navigated',
        receipt,
        observedAt: this.now(),
        ...(effect.openedTab ? { openedTab: effect.openedTab } : {}),
        ...(handoff ? { handoff } : {}),
      };
      const entry: WebClickJournalEntry = {
        toolId: 'web.click',
        receipt,
        result,
        record,
        taskId: context.taskId,
        workspaceId: context.workspaceId,
        createdAt: this.now(),
      };
      this.recordJournal(entry);
      await this.commitJournal(entry, context, target, effect.navigated);
      return result;
    }
    if (effect.openedTab) {
      const receipt = this.writeReceipt(
        context.operationId,
        target,
        this.nextEffectRevision(target),
      );
      const result: EryaWebClickResult = {
        resource: args.resource,
        document: this.documentIdentity(target, lease),
        status: 'opened_tab',
        openedTab: effect.openedTab,
        receipt,
        observedAt: this.now(),
      };
      const entry: WebClickJournalEntry = {
        toolId: 'web.click',
        receipt,
        result,
        record,
        taskId: context.taskId,
        workspaceId: context.workspaceId,
        createdAt: this.now(),
      };
      this.recordJournal(entry);
      await this.commitJournal(entry, context, target);
      lease.lastUsedAt = this.now();
      return result;
    }
    if (!parsedRaw?.success) throw new EryaFault('TOOL_FAILED');
    const data = parsedRaw.data;
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.blocked) throw new EryaFault('STATE');
    if (data.failed || data.ok !== true) throw new EryaFault('TOOL_FAILED');

    if (
      data.connected === true &&
      data.role === record.role &&
      data.name === record.name &&
      data.tag === record.tag
    ) {
      lease.elements.set(args.ref, {
        ...record,
        ...(data.checked === null || data.checked === undefined ? {} : { checked: data.checked }),
        ...(data.expanded === null || data.expanded === undefined
          ? {}
          : { expanded: data.expanded }),
        ...(data.disabled === undefined ? {} : { disabled: data.disabled }),
        interactive: record.interactive && data.disabled !== true,
      });
    } else {
      this.discard(lease, args.ref);
    }

    const effectName: 'checked' | 'expanded' | 'disabled' | 'none' =
      data.connected !== true
        ? 'none'
        : data.before?.checked !== data.after?.checked
          ? 'checked'
          : data.before?.expanded !== data.after?.expanded
            ? 'expanded'
            : data.disabled === true
              ? 'disabled'
              : 'none';
    const receipt = this.writeReceipt(context.operationId, target, this.nextEffectRevision(target));
    const result: EryaWebClickResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: 'applied',
      effect: effectName,
      receipt,
      observedAt: this.now(),
    };
    const entry: WebClickJournalEntry = {
      toolId: 'web.click',
      receipt,
      result,
      record,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target);
    lease.lastUsedAt = this.now();
    return result;
  }

  async fill(args: EryaWebFillArgs, context: WebWriteContext): Promise<EryaWebFillResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const record = lease.elements.get(args.ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    if (!record.interactive) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);
    const targetArgs = this.elementArgs(record);
    const preflight = rawFillPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebFillPreflightScript(targetArgs),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!preflight.success) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.missing || preflight.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (preflight.data.handoff) this.enterHandoff(target, preflight.data.handoff);
    if (preflight.data.blocked === 'sensitive-field') this.enterHandoff(target, 'unknown');
    if (preflight.data.blocked) throw new EryaFault('STATE');
    if (preflight.data.ok !== true || !preflight.data.kind) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.kind === 'input' && /[\r\n]/.test(args.text)) throw new EryaFault('STATE');
    if (
      preflight.data.kind === 'input' &&
      preflight.data.inputType === 'number' &&
      !Number.isFinite(Number(args.text))
    )
      throw new EryaFault('STATE');
    if (
      preflight.data.maxLength !== undefined &&
      preflight.data.maxLength >= 0 &&
      args.text.length > preflight.data.maxLength
    )
      throw new EryaFault('STATE');
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildElementApproval(
        { toolId: 'web.fill', toolVersion: 1, arguments: args },
        target,
        record,
        preflight.data,
      ),
      context.expectedContextDigest,
    );
    await this.prepareJournal('web.fill', context, target, {
      record,
      fill: { expectedHash: textHash(args.text), expectedLength: args.text.length },
    });
    await this.authorizeJournal(context);

    const parsed = rawFillSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebFillScript({ ...targetArgs, text: args.text }),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const data = parsed.data;
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.blocked) throw new EryaFault('STATE');
    if (data.failed || data.ok !== true) throw new EryaFault('TOOL_FAILED');
    if (data.value !== args.text) throw new EryaFault('TOOL_FAILED');

    const receipt = this.writeReceipt(context.operationId, target, this.nextEffectRevision(target));
    const result: EryaWebFillResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: 'filled',
      valueLength: args.text.length,
      matched: true,
      receipt,
      observedAt: this.now(),
    };
    const entry: WebFillJournalEntry = {
      toolId: 'web.fill',
      receipt,
      result,
      record,
      expectedHash: textHash(args.text),
      expectedLength: args.text.length,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target);
    lease.lastUsedAt = this.now();
    return result;
  }

  async verifyFill(receipt: EryaReceipt, args: EryaWebFillArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (entry.toolId !== 'web.fill' || JSON.stringify(entry.receipt) !== JSON.stringify(receipt))
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (target.documentRevision !== entry.result.document.documentRevision) return false;
    const parsed = rawFillStateSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebFillStateScript(this.elementArgs(entry.record)),
        {
          taskId: entry.taskId,
          workspaceId: entry.workspaceId,
          signal: new AbortController().signal,
          deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS,
        },
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success || parsed.data.missing || parsed.data.stale || parsed.data.blocked)
      return false;
    if (parsed.data.ok !== true || typeof parsed.data.value !== 'string') return false;
    return (
      parsed.data.value.length === entry.expectedLength &&
      textHash(parsed.data.value) === entry.expectedHash
    );
  }

  async select(args: EryaWebSelectArgs, context: WebWriteContext): Promise<EryaWebSelectResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const record = lease.elements.get(args.ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    if (!record.interactive) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);
    const targetArgs = this.elementArgs(record);
    const preflight = rawSelectPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebSelectPreflightScript({ ...targetArgs, option: args.option }),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!preflight.success) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.missing || preflight.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (preflight.data.handoff) this.enterHandoff(target, preflight.data.handoff);
    if (preflight.data.blocked) throw new EryaFault('STATE');
    if (
      preflight.data.ok !== true ||
      preflight.data.targetIndex === undefined ||
      preflight.data.targetValue === undefined ||
      preflight.data.targetLabel === undefined
    )
      throw new EryaFault('TOOL_FAILED');
    const expectedValue = preflight.data.targetValue;
    const expectedLabel = preflight.data.targetLabel;
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildElementApproval(
        { toolId: 'web.select', toolVersion: 1, arguments: args },
        target,
        record,
        preflight.data,
      ),
      context.expectedContextDigest,
    );
    await this.prepareJournal('web.select', context, target, {
      record,
      select: { expectedValue, ...(expectedLabel ? { expectedLabel } : {}) },
    });
    await this.authorizeJournal(context);

    const parsed = rawSelectSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebSelectScript({ ...targetArgs, option: args.option }),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const data = parsed.data;
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.blocked) throw new EryaFault('STATE');
    if (
      data.failed ||
      data.ok !== true ||
      data.selectedValue === undefined ||
      data.selectedLabel === undefined ||
      data.optionCount === undefined
    )
      throw new EryaFault('TOOL_FAILED');
    if (data.selectedValue !== expectedValue || data.selectedLabel !== expectedLabel)
      throw new EryaFault('TOOL_FAILED');

    const receipt = this.writeReceipt(context.operationId, target, this.nextEffectRevision(target));
    const result: EryaWebSelectResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: 'selected',
      selectedValue: data.selectedValue,
      selectedLabel: data.selectedLabel,
      optionCount: data.optionCount,
      receipt,
      observedAt: this.now(),
    };
    const entry: WebSelectJournalEntry = {
      toolId: 'web.select',
      receipt,
      result,
      record,
      expectedValue,
      expectedLabel,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target);
    lease.lastUsedAt = this.now();
    return result;
  }

  async verifySelect(receipt: EryaReceipt, args: EryaWebSelectArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (entry.toolId !== 'web.select' || JSON.stringify(entry.receipt) !== JSON.stringify(receipt))
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (target.documentRevision !== entry.result.document.documentRevision) return false;
    const parsed = rawSelectStateSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebSelectStateScript(this.elementArgs(entry.record)),
        {
          taskId: entry.taskId,
          workspaceId: entry.workspaceId,
          signal: new AbortController().signal,
          deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS,
        },
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success || parsed.data.missing || parsed.data.stale || parsed.data.blocked)
      return false;
    if (parsed.data.ok !== true || parsed.data.selectedValue === undefined) return false;
    if (parsed.data.selectedValue !== entry.expectedValue) return false;
    if (entry.expectedLabel !== undefined && parsed.data.selectedLabel !== entry.expectedLabel)
      return false;
    return true;
  }

  verifyHandleDialog(receipt: EryaReceipt, args: EryaWebHandleDialogArgs): Promise<boolean> {
    return Promise.resolve(this.handleDialogVerified(receipt, args));
  }

  private handleDialogVerified(receipt: EryaReceipt, args: EryaWebHandleDialogArgs): boolean {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (
      entry.toolId !== 'web.handleDialog' ||
      JSON.stringify(entry.receipt) !== JSON.stringify(receipt)
    )
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (entry.result.documentAfter) {
      if (target.documentRevision !== entry.result.documentAfter.documentRevision) return false;
    } else if (target.documentRevision !== entry.result.document.documentRevision) return false;
    const pending = this.host.dialog?.pending(target.tabId) ?? null;
    return pending?.dialogRef !== entry.dialog.dialogRef;
  }

  verifyCdp(receipt: EryaReceipt, args: EryaWebCdpArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (
      entry?.toolId !== 'web.cdp' ||
      entry.method !== args.method ||
      JSON.stringify(entry.receipt) !== JSON.stringify(receipt)
    )
      return Promise.resolve(false);
    const target = this.host.targetFor(args.resource.resourceId);
    if (target?.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return Promise.resolve(false);
    const expected =
      entry.result.documentAfter?.documentRevision ?? entry.result.document.documentRevision;
    return Promise.resolve(target.documentRevision === expected);
  }

  async verifyUpload(receipt: EryaReceipt, args: EryaWebUploadArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (entry.toolId !== 'web.upload' || JSON.stringify(entry.receipt) !== JSON.stringify(receipt))
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (target.documentRevision !== entry.result.document.documentRevision) return false;
    const parsed = rawUploadStateSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebUploadStateScript(this.elementArgs(entry.record)),
        {
          taskId: entry.taskId,
          workspaceId: entry.workspaceId,
          signal: new AbortController().signal,
          deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS,
        },
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success || parsed.data.missing || parsed.data.stale || parsed.data.blocked)
      return false;
    if (parsed.data.ok !== true || !parsed.data.files) return false;
    if (parsed.data.files.length !== entry.files.length) return false;
    return parsed.data.files.every(
      (file, index) =>
        file.name === entry.files[index]!.name && file.size === entry.files[index]!.size,
    );
  }

  verifyDownload(receipt: EryaReceipt, args: EryaWebExpectDownloadArgs): Promise<boolean> {
    return Promise.resolve(this.downloadVerified(receipt, args));
  }

  private downloadVerified(receipt: EryaReceipt, args: EryaWebExpectDownloadArgs): boolean {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (
      entry.toolId !== 'web.expectDownload' ||
      JSON.stringify(entry.receipt) !== JSON.stringify(receipt)
    )
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    const adapter = this.host.downloads;
    if (!adapter) return false;
    return adapter
      .list()
      .some(
        (item) =>
          item.downloadId === entry.download.downloadId &&
          item.filename === entry.download.filename,
      );
  }

  async scroll(args: EryaWebScrollArgs, context: WebObserveContext): Promise<EryaWebScrollResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    let lease: WebCaptureLease | undefined;
    let record: WebElementRecord | undefined;
    if (args.ref) {
      if (!args.captureId) throw new EryaFault('PERMISSION_DENIED');
      lease = this.leaseFor(target, context.taskId, args.captureId);
      record = lease.elements.get(args.ref);
      if (!record) throw new EryaFault('REVISION_CONFLICT');
    }
    const targetArgs = record
      ? this.elementArgs(record)
      : { refPath: '', role: '', name: '', tag: '' };
    const parsed = rawScrollSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebScrollScript({
          ...targetArgs,
          direction: args.direction,
          distance: args.distance,
        }),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const data = parsed.data;
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.blocked) throw new EryaFault('STATE');
    if (data.ok !== true) throw new EryaFault('TOOL_FAILED');
    this.ensureCurrent(target);
    if (lease) lease.lastUsedAt = this.now();
    const metric = (value: number | undefined) => {
      if (value === undefined) throw new EryaFault('TOOL_FAILED');
      return value;
    };
    return {
      resource: args.resource,
      document: {
        tabId: target.tabId,
        origin: target.origin,
        frameRef: WEB_FRAME_REF,
        documentRevision: target.documentRevision,
      },
      status: 'scrolled',
      scrollTop: metric(data.scrollTop),
      scrollLeft: metric(data.scrollLeft),
      scrollHeight: metric(data.scrollHeight),
      scrollWidth: metric(data.scrollWidth),
      clientHeight: metric(data.clientHeight),
      clientWidth: metric(data.clientWidth),
      atTop: data.atTop === true,
      atBottom: data.atBottom === true,
      atLeft: data.atLeft === true,
      atRight: data.atRight === true,
      observedAt: this.now(),
    };
  }

  /** 只处理宿主当前签发的 JS 弹窗；prompt 与系统权限弹窗交用户，不自动 accept。 */
  async handleDialog(
    args: EryaWebHandleDialogArgs,
    context: WebWriteContext,
  ): Promise<EryaWebHandleDialogResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const adapter = this.host.dialog;
    if (!adapter) throw new EryaFault('STATE');
    const pending = adapter.pending(target.tabId);
    if (!pending) throw new EryaFault('REVISION_CONFLICT');
    const parsed = webDialogSnapshotSchema.safeParse(pending);
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const dialog = parsed.data;
    if (dialog.dialogRef !== args.dialogRef) throw new EryaFault('REVISION_CONFLICT');
    if (dialog.type === 'prompt') throw new EryaFault('STATE');
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildDialogApproval(
        { toolId: 'web.handleDialog', toolVersion: 1, arguments: args },
        target,
        dialog,
        args.decision,
      ),
      context.expectedContextDigest,
    );
    await this.prepareJournal('web.handleDialog', context, target, {
      dialog,
    });
    await this.authorizeJournal(context);
    let closed = false;
    try {
      closed = await adapter.handle(target.tabId, dialog.dialogRef, args.decision);
    } catch {
      closed = false;
    }
    if (!closed) throw new EryaFault('TOOL_FAILED');
    const after = await this.waitForDialogSettle(
      target,
      dialog.type === 'beforeunload' ? WEB_DIALOG_SETTLE_MAX_MS : 0,
      context,
    );
    if (!after) throw new EryaFault('TOOL_FAILED');
    const navigated = after.documentRevision !== target.documentRevision;
    if (navigated) this.captures.delete(lease.captureId);
    const handoff = navigated ? await this.probeHandoff(after, context) : null;
    const receipt = this.writeReceipt(
      context.operationId,
      target,
      navigated ? after.documentRevision : this.nextEffectRevision(target),
    );
    const result: EryaWebHandleDialogResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: 'closed',
      dialogType: dialog.type,
      accepted: args.decision === 'accept',
      ...(navigated
        ? {
            documentAfter: {
              tabId: after.tabId,
              origin: after.origin,
              frameRef: WEB_FRAME_REF,
              documentRevision: after.documentRevision,
            },
          }
        : {}),
      receipt,
      observedAt: this.now(),
      ...(handoff ? { handoff } : {}),
    };
    const entry: WebDialogJournalEntry = {
      toolId: 'web.handleDialog',
      receipt,
      result,
      dialog,
      decision: args.decision,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target, navigated ? after : undefined);
    return result;
  }

  /** 通用 CDP：模型给 method+params，宿主只对已授权 tab 发送，H 级逐次审批已在 runtime 完成。 */
  async cdp(args: EryaWebCdpArgs, context: WebWriteContext): Promise<EryaWebCdpResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const adapter = this.host.cdp;
    if (!adapter) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildCdpApproval({ toolId: 'web.cdp', toolVersion: 1, arguments: args }, target),
      context.expectedContextDigest,
    );
    await this.prepareJournal('web.cdp', context, target, {});
    await this.authorizeJournal(context);
    let raw: unknown;
    try {
      raw = await adapter.send(target.tabId, args.method, args.params ?? {}, args.timeoutMs);
    } catch (error) {
      await this.abortJournal(context, error instanceof Error ? error : new Error('TOOL_FAILED'));
      return {
        resource: args.resource,
        document: this.documentIdentity(target, lease),
        status: 'blocked',
        method: args.method,
        resultTruncated: false,
        blockedReason: 'debugger-busy',
        observedAt: this.now(),
      };
    }
    const after = this.host.targetFor(target.tabId);
    const navigated = !!after && after.documentRevision !== target.documentRevision;
    if (navigated) this.captures.delete(lease.captureId);
    const receipt = this.writeReceipt(
      context.operationId,
      target,
      navigated ? after.documentRevision : this.nextEffectRevision(target),
    );
    const text = JSON.stringify(redactCdpValue(raw ?? null));
    const result: EryaWebCdpResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      ...(navigated
        ? {
            documentAfter: {
              tabId: after.tabId,
              origin: after.origin,
              frameRef: WEB_FRAME_REF,
              documentRevision: after.documentRevision,
            },
          }
        : {}),
      status: 'sent',
      method: args.method,
      resultPreview: text.slice(0, 4096),
      resultTruncated: text.length > 4096,
      receipt,
      observedAt: this.now(),
    };
    const entry: WebCdpJournalEntry = {
      toolId: 'web.cdp',
      receipt,
      result,
      method: args.method,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target, navigated ? after : undefined);
    return result;
  }

  /** 用户在原生选择器选文件；宿主窄 CDP 设置 input.files，回读 name/size，不提交。 */
  async upload(args: EryaWebUploadArgs, context: WebWriteContext): Promise<EryaWebUploadResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const record = lease.elements.get(args.ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    if (!record.interactive) throw new EryaFault('STATE');
    const adapter = this.host.upload;
    if (!adapter) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);

    const targetArgs = this.elementArgs(record);
    const preflight = rawUploadPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebUploadPreflightScript(targetArgs),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!preflight.success) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.missing || preflight.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (preflight.data.handoff) this.enterHandoff(target, preflight.data.handoff);
    if (preflight.data.blocked) throw new EryaFault('STATE');
    if (preflight.data.ok !== true) throw new EryaFault('TOOL_FAILED');
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildElementApproval(
        { toolId: 'web.upload', toolVersion: 1, arguments: args },
        target,
        record,
        preflight.data,
      ),
      context.expectedContextDigest,
    );

    let picked: readonly WebPickedFile[] | null = null;
    try {
      picked = await adapter.pickFiles();
    } catch {
      picked = null;
    }
    if (!picked || picked.length === 0) throw new EryaFault('STATE');
    if (picked.length > WEB_UPLOAD_MAX_FILES) throw new EryaFault('STATE');
    if (picked.length > 1 && preflight.data.multiple !== true) throw new EryaFault('STATE');
    const files = picked.map((file) => {
      const parsed = webUploadFileSchema.safeParse({ name: file.name, size: file.size });
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      return parsed.data;
    });

    const marker = `${WEB_UPLOAD_MARKER_PREFIX}${randomBytes(8).toString('hex')}`;
    const mark = rawUploadMarkSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebUploadMarkScript({ ...targetArgs, marker }),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!mark.success) throw new EryaFault('TOOL_FAILED');
    if (mark.data.missing || mark.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (mark.data.blocked) throw new EryaFault('STATE');
    if (mark.data.ok !== true) throw new EryaFault('TOOL_FAILED');

    let markerCleared = false;
    try {
      await this.prepareJournal('web.upload', context, target, { record });
      await this.authorizeJournal(context);
      let attached = false;
      try {
        attached = await adapter.setFiles(target.tabId, marker, picked);
      } catch {
        attached = false;
      }
      let state: z.infer<typeof rawUploadStateSchema> | null = null;
      try {
        const parsed = rawUploadStateSchema.safeParse(
          await this.execute(
            target.webContents,
            buildWebUploadStateScript({ ...targetArgs, marker }),
            context,
            WEB_CLICK_SCRIPT_TIMEOUT_MS,
          ),
        );
        markerCleared = true;
        state = parsed.success ? parsed.data : null;
      } catch {
        state = null;
      }
      if (
        !attached ||
        !state ||
        state.missing ||
        state.stale ||
        state.blocked ||
        state.ok !== true ||
        !state.files
      )
        throw new EryaFault('TOOL_FAILED');
      if (state.files.length !== files.length) throw new EryaFault('TOOL_FAILED');
      for (let index = 0; index < files.length; index += 1) {
        if (
          state.files[index]!.name !== files[index]!.name ||
          state.files[index]!.size !== files[index]!.size
        )
          throw new EryaFault('TOOL_FAILED');
      }
      const receipt = this.writeReceipt(
        context.operationId,
        target,
        this.nextEffectRevision(target),
      );
      const result: EryaWebUploadResult = {
        resource: args.resource,
        document: this.documentIdentity(target, lease),
        status: 'attached',
        files: state.files,
        fileCount: state.files.length,
        receipt,
        observedAt: this.now(),
      };
      const entry: WebUploadJournalEntry = {
        toolId: 'web.upload',
        receipt,
        result,
        record,
        files,
        taskId: context.taskId,
        workspaceId: context.workspaceId,
        createdAt: this.now(),
      };
      this.recordJournal(entry);
      await this.commitJournal(entry, context, target);
      lease.lastUsedAt = this.now();
      return result;
    } finally {
      if (!markerCleared && !context.signal.aborted) {
        try {
          await this.execute(
            target.webContents,
            buildWebUploadCleanupScript(marker),
            { ...context, deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS },
            WEB_CLICK_SCRIPT_TIMEOUT_MS,
          );
        } catch {
          // 临时标记不承载业务语义；清理失败不改变本次结果。
        }
      }
    }
  }

  /** 点击后由既有 DownloadManager 核实际记录；不返回保存路径、不执行下载内容。 */
  async expectDownload(
    args: EryaWebExpectDownloadArgs,
    context: WebWriteContext,
  ): Promise<EryaWebExpectDownloadResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const record = lease.elements.get(args.ref);
    if (!record) throw new EryaFault('REVISION_CONFLICT');
    if (!record.interactive) throw new EryaFault('STATE');
    const adapter = this.host.downloads;
    if (!adapter) throw new EryaFault('STATE');
    this.assertNoDialog(target.tabId);

    const targetArgs = this.elementArgs(record);
    const preflight = rawClickPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebClickPreflightScript(targetArgs),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!preflight.success) throw new EryaFault('TOOL_FAILED');
    if (preflight.data.missing || preflight.data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (preflight.data.handoff) this.enterHandoff(target, preflight.data.handoff);
    if (preflight.data.blocked) throw new EryaFault('STATE');
    if (preflight.data.ok !== true) throw new EryaFault('TOOL_FAILED');
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildElementApproval(
        { toolId: 'web.expectDownload', toolVersion: 1, arguments: args },
        target,
        record,
        preflight.data,
      ),
      context.expectedContextDigest,
    );

    const baseline = new Set(adapter.list().map((item) => item.downloadId));
    await this.prepareJournal('web.expectDownload', context, target, { record });
    await this.authorizeJournal(context);
    try {
      await this.execute(
        target.webContents,
        buildWebClickScript(targetArgs),
        context,
        Math.min(args.timeoutMs, WEB_CLICK_SCRIPT_TIMEOUT_MS),
      );
    } catch {
      // 下载触发后页面脚本可能被中断；以 DownloadManager 的实际记录为准。
    }

    const started = this.now();
    const limit =
      context.deadline === null
        ? args.timeoutMs
        : Math.min(args.timeoutMs, context.deadline - started);
    const deadline = started + Math.max(0, limit);
    let download: WebDownloadSnapshot | null = null;
    for (;;) {
      if (context.signal.aborted) throw new EryaFault('CANCELLED');
      const fresh = adapter.list().find((item) => !baseline.has(item.downloadId));
      if (fresh) {
        const parsed = webDownloadSnapshotSchema.safeParse(fresh);
        if (!parsed.success) throw new EryaFault('TOOL_FAILED');
        download = parsed.data;
        break;
      }
      if (this.now() >= deadline) break;
      await this.sleep(
        Math.min(WEB_DOWNLOAD_POLL_MS, Math.max(1, deadline - this.now())),
        context.signal,
      );
    }
    if (!download) throw new EryaFault('TOOL_FAILED');

    const receipt = this.writeReceipt(context.operationId, target, this.nextEffectRevision(target));
    const result: EryaWebExpectDownloadResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: 'started',
      download,
      receipt,
      observedAt: this.now(),
    };
    const entry: WebDownloadJournalEntry = {
      toolId: 'web.expectDownload',
      receipt,
      result,
      record,
      download,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target);
    lease.lastUsedAt = this.now();
    return result;
  }

  /** 提交已填写表单：form digest 绑定、有界等待、弹窗不自动处理。 */
  async submit(args: EryaWebSubmitArgs, context: WebWriteContext): Promise<EryaWebSubmitResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease = this.leaseFor(target, context.taskId, args.captureId);
    const formRecord = lease.elements.get(args.formRef);
    if (!formRecord) throw new EryaFault('REVISION_CONFLICT');
    if (formRecord.tag !== 'form') throw new EryaFault('STATE');
    const submitterRecord = args.submitterRef ? lease.elements.get(args.submitterRef) : undefined;
    if (args.submitterRef && !submitterRecord) throw new EryaFault('REVISION_CONFLICT');
    this.assertNoDialog(target.tabId);

    const scriptArgs: WebSubmitScriptArgs = {
      form: this.elementArgs(formRecord),
      submitter: submitterRecord ? this.elementArgs(submitterRecord) : null,
    };
    const probe = await this.probeSubmit(target, scriptArgs, context);
    if (probe.handoff) this.enterHandoff(target, probe.handoff);
    let action: URL;
    try {
      action = new URL(probe.action);
    } catch {
      throw new EryaFault('TOOL_FAILED');
    }
    // 跨源 action 与非 GET/POST 方法交用户，不在授权后猜测。
    if (!['http:', 'https:'].includes(action.protocol) || action.origin !== target.origin)
      throw new EryaFault('STATE');
    if (!['get', 'post'].includes(probe.method)) throw new EryaFault('STATE');
    this.ensureCurrent(target);
    this.assertApprovalDigest(
      this.buildSubmitApproval(
        { toolId: 'web.submitApproved', toolVersion: 1, arguments: args },
        target,
        formRecord,
        probe,
      ),
      context.expectedContextDigest,
    );

    // 审批前再算一次摘要，参数在审批窗口内变化即拒绝。
    const recheck = await this.probeSubmit(target, scriptArgs, context);
    if (recheck.signature !== probe.signature) throw new EryaFault('REVISION_CONFLICT');
    this.ensureCurrent(target);

    await this.prepareJournal('web.submitApproved', context, target, {
      record: formRecord,
      ...(submitterRecord ? { submitter: submitterRecord } : {}),
      submit: {
        formDigest: probe.digest,
        signature: probe.signature,
        actionOrigin: action.origin,
        method: probe.method,
        enctype: probe.enctype,
        fieldCount: probe.fieldCount,
      },
    });
    const watch = this.beginDialogWatch(target.tabId);
    try {
      if (watch && !(await watch.ready)) throw new EryaFault('STATE');
      await this.authorizeJournal(context);
      let raw: unknown;
      let dialog: WebDialogSnapshot | null = null;
      if (watch) {
        const scriptOutcome = this.execute(
          target.webContents,
          buildWebSubmitScript({ ...scriptArgs, expectedSignature: probe.signature }),
          context,
          WEB_CLICK_SCRIPT_TIMEOUT_MS,
        ).then(
          (value) => ({ kind: 'script' as const, value }),
          () => ({ kind: 'script' as const, value: undefined }),
        );
        const dialogOutcome = watch.event.then((event) =>
          event
            ? Promise.resolve({ kind: 'dialog' as const, event })
            : new Promise<never>(() => undefined),
        );
        const outcome = await Promise.race([scriptOutcome, dialogOutcome]);
        if (outcome.kind === 'dialog') dialog = outcome.event;
        else raw = outcome.value;
      } else {
        try {
          raw = await this.execute(
            target.webContents,
            buildWebSubmitScript({ ...scriptArgs, expectedSignature: probe.signature }),
            context,
            WEB_CLICK_SCRIPT_TIMEOUT_MS,
          );
        } catch {
          raw = undefined;
        }
      }
      if (dialog)
        return await this.finishSubmit(
          args,
          target,
          lease,
          formRecord,
          submitterRecord,
          context,
          probe,
          {
            status: 'dialog_open',
            dialog,
          },
        );
      const parsed = rawSubmitExecuteSchema.safeParse(raw);
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      const data = parsed.data;
      if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
      if (data.blocked) throw new EryaFault('STATE');
      if (data.changed) throw new EryaFault('REVISION_CONFLICT');
      if (data.failed || data.ok !== true) throw new EryaFault('TOOL_FAILED');

      const effect = await this.waitForSubmitEffect(
        target,
        scriptArgs,
        probe.signature,
        watch,
        context,
      );
      if (effect.dialog)
        return await this.finishSubmit(
          args,
          target,
          lease,
          formRecord,
          submitterRecord,
          context,
          probe,
          {
            status: 'dialog_open',
            dialog: effect.dialog,
          },
        );
      if (effect.navigated)
        return await this.finishSubmit(
          args,
          target,
          lease,
          formRecord,
          submitterRecord,
          context,
          probe,
          {
            status: 'submitted',
            navigated: effect.navigated,
          },
        );
      return await this.finishSubmit(
        args,
        target,
        lease,
        formRecord,
        submitterRecord,
        context,
        probe,
        {
          status: effect.observed ? 'submitted' : 'no_effect',
        },
      );
    } finally {
      watch?.cancel();
    }
  }

  /** 只读声明式核验：URL / 元素 / 可见文本；不点击、不提交。 */
  async verifyPage(
    args: EryaWebVerifyArgs,
    context: WebObserveContext,
  ): Promise<EryaWebVerifyResult> {
    const target = this.resolveTarget(args.resource, context.workspaceId);
    const lease =
      args.captureId || args.condition.kind === 'element'
        ? this.leaseFor(target, context.taskId, args.captureId)
        : null;
    const document = {
      tabId: target.tabId,
      origin: target.origin,
      frameRef: WEB_FRAME_REF,
      documentRevision: target.documentRevision,
    };
    if (args.condition.kind === 'url') {
      const parsed = rawVerifyUrlSchema.safeParse(
        await this.execute(target.webContents, buildWebVerifyUrlScript(), context),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.ensureCurrent(target);
      let url: URL;
      try {
        url = new URL(parsed.data.url);
      } catch {
        throw new EryaFault('TOOL_FAILED');
      }
      if (!['http:', 'https:'].includes(url.protocol)) throw new EryaFault('TOOL_FAILED');
      const matched =
        args.condition.mode === 'exact'
          ? url.href === args.condition.value
          : url.href.startsWith(args.condition.value);
      return {
        resource: args.resource,
        document,
        status: matched ? 'passed' : 'failed',
        condition: 'url',
        evidence: {
          urlOrigin: url.origin,
          urlPath: url.pathname.slice(0, 1024),
          matchCount: matched ? 1 : 0,
        },
        observedAt: this.now(),
      };
    }

    const ready = rawVerifyReadySchema.safeParse(
      await this.execute(target.webContents, buildWebVerifyReadyScript(), context),
    );
    if (!ready.success) throw new EryaFault('TOOL_FAILED');
    const complete = ready.data.readyState === 'complete';

    if (args.condition.kind === 'element') {
      const parsed = rawLocateSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebLocateScript({
            maxMatches: WEB_LOCATE_MAX_MATCHES,
            containerPath: null,
            locator: args.condition.locator,
          }),
          context,
        ),
      );
      if (!parsed.success) throw new EryaFault('TOOL_FAILED');
      this.ensureCurrent(target);
      const activeLease = lease!;
      if (parsed.data.matchCount === 0)
        return {
          resource: args.resource,
          document,
          status: complete ? 'failed' : 'unknown',
          condition: 'element',
          evidence: { matchCount: 0 },
          observedAt: this.now(),
        };
      const materialized = this.materialize(activeLease, parsed.data.matches[0]!);
      if (!materialized.node) throw new EryaFault('TOOL_FAILED');
      activeLease.lastUsedAt = this.now();
      return {
        resource: args.resource,
        document,
        status: 'passed',
        condition: 'element',
        evidence: { matchCount: 1, element: materialized.node },
        observedAt: this.now(),
      };
    }

    const parsed = rawVerifyTextSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebVerifyTextScript({ text: args.condition.text }),
        context,
      ),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    this.ensureCurrent(target);
    return {
      resource: args.resource,
      document,
      status: parsed.data.found ? 'passed' : complete ? 'failed' : 'unknown',
      condition: 'text',
      evidence: {
        matchCount: parsed.data.found ? 1 : 0,
        textLength: args.condition.text.length,
      },
      observedAt: this.now(),
    };
  }

  private async probeSubmit(
    target: WebTargetSnapshot,
    scriptArgs: WebSubmitScriptArgs,
    context: WebObserveContext,
  ): Promise<{
    readonly signature: string;
    readonly action: string;
    readonly method: string;
    readonly enctype: string;
    readonly fieldCount: number;
    readonly fieldNames: readonly string[];
    readonly digest: string;
    readonly title: string;
    readonly handoff: WebHandoffReason | null;
  }> {
    const parsed = rawSubmitProbeSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebSubmitPreflightScript(scriptArgs),
        context,
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) throw new EryaFault('TOOL_FAILED');
    const data = parsed.data;
    if (data.missing || data.stale) throw new EryaFault('REVISION_CONFLICT');
    if (data.blocked) throw new EryaFault('STATE');
    if (
      data.ok !== true ||
      !data.action ||
      !data.method ||
      !data.enctype ||
      !data.fields ||
      !data.signature ||
      data.fieldCount === undefined
    )
      throw new EryaFault('TOOL_FAILED');
    if (data.fields.length !== data.fieldCount) throw new EryaFault('TOOL_FAILED');
    if (JSON.stringify(data.fields).length > WEB_SUBMIT_MAX_BYTES) throw new EryaFault('STATE');
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          action: data.action,
          method: data.method,
          enctype: data.enctype,
          fields: data.fields,
        }),
      )
      .digest('hex');
    return {
      signature: data.signature,
      action: data.action,
      method: data.method,
      enctype: data.enctype,
      fieldCount: data.fieldCount,
      fieldNames: data.fields.map((field) => field.name),
      digest,
      title: data.title ?? '',
      handoff: data.handoff ?? null,
    };
  }

  private async finishSubmit(
    args: EryaWebSubmitArgs,
    target: WebTargetSnapshot,
    lease: WebCaptureLease,
    formRecord: WebElementRecord,
    submitterRecord: WebElementRecord | undefined,
    context: WebWriteContext,
    probe: {
      readonly signature: string;
      readonly digest: string;
      readonly action: string;
      readonly method: string;
      readonly enctype: string;
      readonly fieldCount: number;
    },
    outcome: {
      readonly status: EryaWebSubmitResult['status'];
      readonly navigated?: WebTargetSnapshot;
      readonly dialog?: WebDialogSnapshot;
    },
  ): Promise<EryaWebSubmitResult> {
    if (outcome.navigated) this.captures.delete(lease.captureId);
    const handoff = outcome.navigated ? await this.probeHandoff(outcome.navigated, context) : null;
    const receipt = this.writeReceipt(
      context.operationId,
      target,
      outcome.navigated ? outcome.navigated.documentRevision : this.nextEffectRevision(target),
    );
    const result: EryaWebSubmitResult = {
      resource: args.resource,
      document: this.documentIdentity(target, lease),
      status: outcome.status,
      navigated: !!outcome.navigated,
      ...(outcome.navigated
        ? {
            documentAfter: {
              tabId: outcome.navigated.tabId,
              origin: outcome.navigated.origin,
              frameRef: WEB_FRAME_REF,
              documentRevision: outcome.navigated.documentRevision,
            },
          }
        : {}),
      ...(outcome.dialog ? { dialog: outcome.dialog } : {}),
      receipt,
      observedAt: this.now(),
      ...(handoff ? { handoff } : {}),
    };
    const entry: WebSubmitJournalEntry = {
      toolId: 'web.submitApproved',
      receipt,
      result,
      record: formRecord,
      formDigest: probe.digest,
      signature: probe.signature,
      actionOrigin: new URL(probe.action).origin,
      method: probe.method,
      enctype: probe.enctype,
      fieldCount: probe.fieldCount,
      ...(submitterRecord ? { submitter: submitterRecord } : {}),
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      createdAt: this.now(),
    };
    this.recordJournal(entry);
    await this.commitJournal(entry, context, target, outcome.navigated);
    return result;
  }

  private async waitForSubmitEffect(
    target: WebTargetSnapshot,
    scriptArgs: WebSubmitScriptArgs,
    signature: string,
    watch: { event: Promise<WebDialogSnapshot | null> } | null,
    context: WebWriteContext,
  ): Promise<{ navigated?: WebTargetSnapshot; dialog?: WebDialogSnapshot; observed: boolean }> {
    const started = this.now();
    const limit =
      context.deadline === null
        ? WEB_SUBMIT_SETTLE_MAX_MS
        : Math.min(WEB_SUBMIT_SETTLE_MAX_MS, context.deadline - started);
    const deadline = started + Math.max(0, limit);
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal.addEventListener('abort', abort, { once: true });
    const poll = (async () => {
      for (;;) {
        if (context.signal.aborted) throw new EryaFault('CANCELLED');
        if (controller.signal.aborted) return { observed: false };
        const current = this.host.targetFor(target.tabId);
        if (current && current.documentRevision !== target.documentRevision)
          return { navigated: current, observed: true };
        let state: z.infer<typeof rawSubmitStateSchema> | null = null;
        try {
          const parsed = rawSubmitStateSchema.safeParse(
            await this.execute(
              target.webContents,
              buildWebSubmitStateScript(scriptArgs),
              { ...context, signal: controller.signal },
              WEB_CLICK_SCRIPT_TIMEOUT_MS,
            ),
          );
          state = parsed.success ? parsed.data : null;
        } catch {
          state = null;
        }
        if (
          state?.missing ||
          state?.stale ||
          state?.disabled === true ||
          (state?.signature !== undefined && state.signature !== signature)
        )
          return { observed: true };
        if (this.now() >= deadline) return { observed: false };
        await this.sleep(
          Math.min(WEB_SUBMIT_POLL_MS, Math.max(1, deadline - this.now())),
          controller.signal,
        );
      }
    })();
    // 弹窗分支先返回时，轮询会因 abort 停止；单独 catch 防止未处理拒绝。
    poll.catch(() => undefined);
    const dialogOutcome = watch
      ? watch.event.then((event) =>
          event ? { kind: 'dialog' as const, event } : new Promise<never>(() => undefined),
        )
      : new Promise<never>(() => undefined);
    let outcome:
      { kind: 'poll'; value: Awaited<typeof poll> } | { kind: 'dialog'; event: WebDialogSnapshot };
    try {
      outcome = await Promise.race([
        poll.then((value) => ({ kind: 'poll' as const, value })),
        dialogOutcome,
      ]);
    } finally {
      controller.abort();
      context.signal.removeEventListener('abort', abort);
    }
    if (outcome.kind === 'dialog') return { observed: true, dialog: outcome.event };
    return outcome.value;
  }

  async verifySubmit(receipt: EryaReceipt, args: EryaWebSubmitArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (
      entry.toolId !== 'web.submitApproved' ||
      JSON.stringify(entry.receipt) !== JSON.stringify(receipt)
    )
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (entry.result.navigated) {
      return (
        !!entry.result.documentAfter &&
        target.documentRevision === entry.result.documentAfter.documentRevision
      );
    }
    if (entry.result.status === 'dialog_open') {
      if (!entry.result.dialog) return false;
      if (target.documentRevision !== entry.result.document.documentRevision) return false;
      const pending = this.host.dialog?.pending(target.tabId) ?? null;
      return pending?.dialogRef === entry.result.dialog.dialogRef;
    }
    if (entry.result.status !== 'submitted') return false;
    if (target.documentRevision !== entry.result.document.documentRevision) return false;
    const parsed = rawSubmitStateSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebSubmitStateScript({
          form: this.elementArgs(entry.record),
          submitter: entry.submitter ? this.elementArgs(entry.submitter) : null,
        }),
        {
          taskId: entry.taskId,
          workspaceId: entry.workspaceId,
          signal: new AbortController().signal,
          deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS,
        },
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) return false;
    if (parsed.data.missing || parsed.data.stale || parsed.data.blocked) return true;
    if (parsed.data.disabled === true) return true;
    return parsed.data.signature !== undefined && parsed.data.signature !== entry.signature;
  }

  private elementArgs(record: WebElementRecord): WebClickTargetArgs {
    return {
      refPath: record.path,
      role: record.role,
      name: record.name,
      tag: record.tag,
    };
  }

  findReceipt(operationId: string): EryaReceipt | null {
    const entry = this.journal.get(operationId);
    return entry ? { ...entry.receipt } : null;
  }

  async verifyClick(receipt: EryaReceipt, args: EryaWebClickArgs): Promise<boolean> {
    const entry = this.journal.get(receipt.operationId);
    if (!entry) return false;
    if (entry.toolId !== 'web.click' || JSON.stringify(entry.receipt) !== JSON.stringify(receipt))
      return false;
    const target = this.host.targetFor(args.resource.resourceId);
    if (!target) return false;
    if (target.profileId !== this.host.profileId() || target.workspaceId !== entry.workspaceId)
      return false;
    if (entry.result.status === 'navigated') {
      return (
        !!entry.result.documentAfter &&
        target.documentRevision === entry.result.documentAfter.documentRevision
      );
    }
    if (entry.result.status === 'opened_tab') {
      if (!entry.result.openedTab || !this.host.tabsInWindow) return false;
      return this.host
        .tabsInWindow(target.windowId)
        .some(
          (tab) =>
            tab.tabId === entry.result.openedTab!.tabId &&
            tab.origin === entry.result.openedTab!.origin,
        );
    }
    if (entry.result.status === 'dialog_open') {
      if (!entry.result.dialog) return false;
      if (
        target.documentRevision !== entry.result.document.documentRevision ||
        target.origin !== entry.result.document.origin
      )
        return false;
      const pending = this.host.dialog?.pending(target.tabId) ?? null;
      return !!pending && pending.dialogRef === entry.result.dialog.dialogRef;
    }
    if (entry.result.status !== 'applied') return false;
    if (
      target.documentRevision !== entry.result.document.documentRevision ||
      target.origin !== entry.result.document.origin
    )
      return false;
    const parsed = rawClickPreflightSchema.safeParse(
      await this.execute(
        target.webContents,
        buildWebClickPreflightScript({
          refPath: entry.record.path,
          role: entry.record.role,
          name: entry.record.name,
          tag: entry.record.tag,
        }),
        {
          taskId: entry.taskId,
          workspaceId: entry.workspaceId,
          signal: new AbortController().signal,
          deadline: this.now() + WEB_CLICK_SCRIPT_TIMEOUT_MS,
        },
        WEB_CLICK_SCRIPT_TIMEOUT_MS,
      ),
    );
    if (!parsed.success) return false;
    return parsed.data.missing === true || parsed.data.ok === true;
  }

  private documentIdentity(
    target: WebPageTarget,
    lease: WebCaptureLease,
  ): EryaWebClickResult['document'] {
    return {
      tabId: target.tabId,
      origin: target.origin,
      frameRef: WEB_FRAME_REF,
      documentRevision: target.documentRevision,
      captureId: lease.captureId,
    };
  }

  private writeReceipt(
    operationId: string,
    target: WebPageTarget,
    afterRevision: string,
  ): EryaReceipt {
    return {
      operationId,
      resourceId: target.tabId,
      beforeRevision: target.documentRevision,
      afterRevision,
    };
  }

  private nextEffectRevision(target: WebPageTarget): string {
    const key = target.tabId + ':' + target.documentRevision;
    const next = (this.effectRevisions.get(key) ?? 0) + 1;
    this.effectRevisions.set(key, next);
    while (this.effectRevisions.size > WEB_JOURNAL_MAX * 2) {
      const first = this.effectRevisions.keys().next().value;
      if (!first) break;
      this.effectRevisions.delete(first);
    }
    return `w${next}-${randomBytes(4).toString('hex')}`;
  }

  private recordJournal(entry: WebWriteJournalEntry) {
    this.journal.set(entry.receipt.operationId, entry);
    while (this.journal.size > WEB_JOURNAL_MAX) {
      const first = this.journal.keys().next().value;
      if (!first) break;
      this.journal.delete(first);
    }
  }

  isJournalDegraded(operationId: string) {
    return this.degraded.has(operationId);
  }

  async findOutcome(operationId: string, owner?: JournalOwner): Promise<WebJournalOutcome> {
    const memory = this.journal.get(operationId);
    if (memory) return { kind: 'committed', receipt: { ...memory.receipt } };
    if (!this.journalPort) return { kind: 'missing' };
    if (!owner) throw new EryaFault('STATE');
    const record = await (await this.journalPort()).get(operationId, owner);
    if (!record) return { kind: 'missing' };
    if (record.phase === 'committed' && record.receipt) {
      this.hydrate(record);
      return { kind: 'committed', receipt: { ...record.receipt } };
    }
    if (record.phase === 'prepared' && record.effectStarted) return { kind: 'effect_started' };
    if (record.phase === 'prepared' || record.phase === 'aborted') return { kind: 'not_started' };
    return { kind: 'missing' };
  }

  private hydrate(record: WebJournalRecord) {
    if (!record.receipt || record.result === undefined) return false;
    const base = {
      receipt: record.receipt,
      taskId: record.taskId,
      workspaceId: record.workspaceId,
      createdAt: record.createdAt,
    };
    let entry: WebWriteJournalEntry;
    if (record.toolId === 'web.click') {
      const parsed = webClickResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record) return false;
      entry = { ...base, toolId: 'web.click', record: record.record, result: parsed.data };
    } else if (record.toolId === 'web.fill') {
      const parsed = webFillResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record || !record.fill) return false;
      entry = {
        ...base,
        toolId: 'web.fill',
        record: record.record,
        result: parsed.data,
        expectedHash: record.fill.expectedHash,
        expectedLength: record.fill.expectedLength,
      };
    } else if (record.toolId === 'web.select') {
      const parsed = webSelectResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record || !record.select) return false;
      entry = {
        ...base,
        toolId: 'web.select',
        record: record.record,
        result: parsed.data,
        expectedValue: record.select.expectedValue,
        ...(record.select.expectedLabel ? { expectedLabel: record.select.expectedLabel } : {}),
      };
    } else if (record.toolId === 'web.handleDialog') {
      const parsed = webHandleDialogResultSchema.safeParse(record.result);
      if (!parsed.success || !record.dialog?.decision) return false;
      entry = {
        ...base,
        toolId: 'web.handleDialog',
        result: parsed.data,
        dialog: {
          dialogRef: record.dialog.dialogRef,
          type: record.dialog.type,
          message: record.dialog.message,
        },
        decision: record.dialog.decision,
      };
    } else if (record.toolId === 'web.upload') {
      const parsed = webUploadResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record) return false;
      entry = {
        ...base,
        toolId: 'web.upload',
        record: record.record,
        result: parsed.data,
        files: record.upload?.files ?? parsed.data.files ?? [],
      };
    } else if (record.toolId === 'web.expectDownload') {
      const parsed = webExpectDownloadResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record || !record.download) return false;
      entry = {
        ...base,
        toolId: 'web.expectDownload',
        record: record.record,
        result: parsed.data,
        download: record.download,
      };
    } else if (record.toolId === 'web.cdp') {
      const parsed = webCdpResultSchema.safeParse(record.result);
      if (!parsed.success) return false;
      entry = { ...base, toolId: 'web.cdp', result: parsed.data, method: parsed.data.method };
    } else {
      const parsed = webSubmitResultSchema.safeParse(record.result);
      if (!parsed.success || !record.record || !record.submit) return false;
      entry = {
        ...base,
        toolId: 'web.submitApproved',
        record: record.record,
        result: parsed.data,
        formDigest: record.submit.formDigest,
        signature: record.submit.signature,
        actionOrigin: record.submit.actionOrigin,
        method: record.submit.method,
        enctype: record.submit.enctype,
        fieldCount: record.submit.fieldCount,
        ...(record.submitter ? { submitter: record.submitter } : {}),
      };
    }
    this.recordJournal(entry);
    return true;
  }

  private digestTarget(record?: WebElementRecord, dialog?: WebDialogSnapshot) {
    return createHash('sha256')
      .update(
        canonical(
          record
            ? {
                path: record.path,
                fingerprint: record.fingerprint,
                role: record.role,
                name: record.name,
                tag: record.tag,
              }
            : dialog
              ? {
                  dialogRef: dialog.dialogRef,
                  type: dialog.type,
                  message: dialog.message,
                }
              : {},
        ),
      )
      .digest('hex');
  }

  private async prepareJournal(
    toolId: WebWriteProposal['toolId'],
    context: WebWriteContext,
    target: WebPageTarget,
    evidence: {
      record?: WebElementRecord;
      submitter?: WebElementRecord;
      dialog?: WebDialogSnapshot;
      fill?: WebJournalIntent['fill'];
      select?: WebJournalIntent['select'];
      submit?: WebJournalIntent['submit'];
    },
  ) {
    if (!this.journalPort) return;
    if (!context.owner) throw new EryaFault('STATE');
    const port = await this.journalPort();
    const intent: WebJournalIntent = {
      operationId: context.operationId,
      owner: context.owner,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      toolId,
      documentBefore: {
        tabId: target.tabId,
        origin: target.origin,
        frameRef: WEB_FRAME_REF,
        documentRevision: target.documentRevision,
      },
      targetDigest: this.digestTarget(evidence.record, evidence.dialog),
      ...evidence,
      createdAt: this.now(),
      expiresAt: this.now() + WEB_RECEIPT_TTL_MS,
    };
    const prepared = await port.prepare(intent);
    if (prepared.phase !== 'prepared') throw new EryaFault('STATE');
    try {
      const started = await port.markEffectStarted(context.operationId, context.owner);
      if (started.phase !== 'prepared' || !started.effectStarted)
        throw new EryaFault('OUTCOME_UNKNOWN');
    } catch (error) {
      await this.abortJournal(context, error);
      throw error;
    }
  }

  private async authorizeJournal(context: WebWriteContext) {
    try {
      context.authorize();
    } catch (error) {
      await this.abortJournal(context, error);
      throw error;
    }
  }

  private async abortJournal(context: WebWriteContext, error: unknown) {
    if (!this.journalPort || !context.owner) return;
    const code =
      error instanceof EryaFault
        ? error.code
        : error instanceof Error
          ? error.message
          : 'TOOL_FAILED';
    try {
      await (
        await this.journalPort()
      ).abort(context.operationId, context.owner, code.slice(0, 64) || 'TOOL_FAILED');
    } catch {
      /* 失败关闭：保留 prepared；重启按未执行/unknown 保守处理。 */
    }
  }

  private async commitJournal(
    entry: WebWriteJournalEntry,
    context: WebWriteContext,
    target: WebPageTarget,
    documentAfter?: WebPageTarget,
  ) {
    if (!this.journalPort || !context.owner) return;
    const status: WebJournalRecord['status'] =
      entry.toolId === 'web.click'
        ? entry.result.status === 'navigated'
          ? 'navigated'
          : entry.result.status === 'opened_tab'
            ? 'opened_tab'
            : entry.result.status === 'dialog_open'
              ? 'dialog_open'
              : 'applied'
        : entry.toolId === 'web.expectDownload'
          ? 'download_started'
          : entry.toolId === 'web.submitApproved'
            ? entry.result.status === 'dialog_open'
              ? 'dialog_open'
              : entry.result.navigated
                ? 'navigated'
                : entry.result.status === 'submitted'
                  ? 'applied'
                  : 'unknown'
            : 'applied';
    const record = {
      v: 1 as const,
      operationId: entry.receipt.operationId,
      owner: context.owner,
      taskId: entry.taskId,
      workspaceId: entry.workspaceId,
      toolId: entry.toolId,
      phase: 'committed' as const,
      effectStarted: true,
      receipt: entry.receipt,
      status,
      documentBefore: {
        tabId: target.tabId,
        origin: target.origin,
        frameRef: WEB_FRAME_REF,
        documentRevision: target.documentRevision,
      },
      ...(documentAfter
        ? {
            documentAfter: {
              tabId: documentAfter.tabId,
              origin: documentAfter.origin,
              frameRef: WEB_FRAME_REF,
              documentRevision: documentAfter.documentRevision,
            },
          }
        : {}),
      targetDigest: this.digestTarget(
        'record' in entry ? entry.record : undefined,
        'dialog' in entry ? entry.dialog : undefined,
      ),
      result: entry.result,
      ...('record' in entry ? { record: entry.record } : {}),
      ...('submitter' in entry && entry.submitter ? { submitter: entry.submitter } : {}),
      ...(entry.toolId === 'web.fill'
        ? { fill: { expectedHash: entry.expectedHash, expectedLength: entry.expectedLength } }
        : {}),
      ...(entry.toolId === 'web.select'
        ? {
            select: {
              expectedValue: entry.expectedValue,
              ...(entry.expectedLabel ? { expectedLabel: entry.expectedLabel } : {}),
            },
          }
        : {}),
      ...(entry.toolId === 'web.handleDialog'
        ? {
            dialog: {
              dialogRef: entry.dialog.dialogRef,
              type: entry.dialog.type,
              message: entry.dialog.message,
              decision: entry.decision,
            },
          }
        : {}),
      ...(entry.toolId === 'web.upload'
        ? {
            upload: {
              files: entry.files.map((file) => ({ name: file.name, size: file.size })),
            },
          }
        : {}),
      ...(entry.toolId === 'web.expectDownload' ? { download: entry.download } : {}),
      ...(entry.toolId === 'web.submitApproved'
        ? {
            submit: {
              formDigest: entry.formDigest,
              signature: entry.signature,
              actionOrigin: entry.actionOrigin,
              method: entry.method,
              enctype: entry.enctype,
              fieldCount: entry.fieldCount,
            },
          }
        : {}),
      createdAt: entry.createdAt,
      updatedAt: this.now(),
      expiresAt: this.now() + WEB_RECEIPT_TTL_MS,
    };
    try {
      await (await this.journalPort()).commit(record);
    } catch {
      this.degraded.add(entry.receipt.operationId);
    }
  }

  private async waitForClickEffect(
    target: WebTargetSnapshot,
    tabsBefore: ReadonlySet<string>,
    timeoutMs: number,
    context: WebWriteContext,
  ): Promise<{ navigated?: WebTargetSnapshot; openedTab?: WebTabSummary }> {
    const started = this.now();
    const limit = Math.min(timeoutMs, WEB_CLICK_SETTLE_MAX_MS);
    const deadline =
      context.deadline === null ? started + limit : Math.min(started + limit, context.deadline);
    for (;;) {
      if (context.signal.aborted) throw new EryaFault('CANCELLED');
      const current = this.host.targetFor(target.tabId);
      const openedTab = this.openedTab(target, tabsBefore);
      if (current && current.documentRevision !== target.documentRevision) {
        return { navigated: current, ...(openedTab ? { openedTab } : {}) };
      }
      if (openedTab) return { openedTab };
      if (this.now() >= deadline) {
        // 导航提交期间 targetFor 可能短暂为 null；到上限仍不可解析才视为失败。
        if (!this.host.targetFor(target.tabId)) throw new EryaFault('TOOL_FAILED');
        return {};
      }
      await this.sleep(
        Math.min(WEB_CLICK_POLL_MS, Math.max(1, deadline - this.now())),
        context.signal,
      );
    }
  }

  private openedTab(target: WebPageTarget, before: ReadonlySet<string>): WebTabSummary | undefined {
    return this.host.tabsInWindow?.(target.windowId).find((tab) => !before.has(tab.tabId));
  }

  /** 非弹窗工具执行前，若宿主已观察到未处理弹窗则先交给 handleDialog。 */
  private assertNoDialog(tabId: string) {
    const adapter = this.host.dialog;
    if (!adapter) return;
    let pending: WebDialogSnapshot | null = null;
    try {
      pending = adapter.pending(tabId);
    } catch {
      pending = null;
    }
    if (pending) throw new EryaFault('STATE');
  }

  /** 宿主 recheck 确认障碍解除后清除接管标记；旧 capture/审批仍需失效。 */
  clearHandoff(tabId: string) {
    this.handoffs.delete(tabId);
  }

  handoffFor(tabId: string) {
    return this.handoffs.get(tabId) ?? null;
  }

  /** 用户点击“我已完成”后由宿主重新只读检测；不自动输入、不重放效果。 */
  async recheckHandoff(
    handoff: WebHandoffSignal,
    context: WebObserveContext,
  ): Promise<
    | { readonly status: 'cleared' }
    | { readonly status: 'blocked'; readonly signal: WebHandoffSignal }
    | { readonly status: 'unavailable' }
  > {
    const target = this.host.targetFor(handoff.tabId);
    if (
      target?.profileId !== this.host.profileId() ||
      target.workspaceId !== context.workspaceId ||
      target.origin !== handoff.origin
    )
      return { status: 'unavailable' };
    // 用户点击“我已完成”后清除旧的权限请求标记；页面若仍需要权限会再次请求。
    if (this.host.permissionHandoff?.(target.tabId))
      this.host.clearPermissionHandoff?.(target.tabId);
    let parsed;
    try {
      parsed = rawHandoffProbeSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebHandoffProbeScript(),
          context,
          WEB_HANDOFF_PROBE_TIMEOUT_MS,
        ),
      );
    } catch {
      return { status: 'unavailable' };
    }
    if (!parsed.success) return { status: 'unavailable' };
    if (!parsed.data.reason) {
      this.clearHandoff(target.tabId);
      this.invalidateCaptures(target.tabId);
      return { status: 'cleared' };
    }
    const signal = this.handoffSignal(target, parsed.data.reason);
    this.handoffs.set(target.tabId, signal);
    return { status: 'blocked', signal };
  }

  private invalidateCaptures(tabId: string) {
    for (const [id, lease] of this.captures)
      if (lease.target.tabId === tabId) this.captures.delete(id);
  }

  private handoffSignal(target: WebPageTarget, reason: WebHandoffReason): WebHandoffSignal {
    return webHandoffSignalSchema.parse({
      version: 1,
      reason,
      origin: target.origin,
      tabId: target.tabId,
      documentRevision: target.documentRevision,
      message: WEB_HANDOFF_MESSAGES[reason],
    });
  }

  /** 效果前检测到接管：不产生效果，抛带 handoff 的 STATE；由 runtime 转 paused+reasonCode。 */
  private enterHandoff(target: WebPageTarget, reason: WebHandoffReason): never {
    const signal = this.handoffSignal(target, reason);
    this.handoffs.set(target.tabId, signal);
    this.invalidateCaptures(target.tabId);
    throw new EryaFault('STATE', signal);
  }

  private assertNoHandoff(target: WebPageTarget) {
    const signal = this.handoffs.get(target.tabId);
    if (!signal) return;
    // 导航后旧接管绑定失效：新文档必须重新检测；旧 capture/审批仍不可复用。
    if (signal.documentRevision !== target.documentRevision) {
      this.handoffs.delete(target.tabId);
      return;
    }
    throw new EryaFault('STATE', signal);
  }

  /** 效果后只读检测；脚本失败或结果不可解析时不伪造 handoff，下一次工具调用会重新检测。 */
  private async probeHandoff(
    target: WebTargetSnapshot,
    context: WebObserveContext,
  ): Promise<WebHandoffSignal | null> {
    const permission = this.host.permissionHandoff?.(target.tabId);
    if (permission) {
      const signal = this.handoffSignal(target, permission);
      this.handoffs.set(target.tabId, signal);
      this.invalidateCaptures(target.tabId);
      return signal;
    }
    let parsed;
    try {
      parsed = rawHandoffProbeSchema.safeParse(
        await this.execute(
          target.webContents,
          buildWebHandoffProbeScript(),
          context,
          WEB_HANDOFF_PROBE_TIMEOUT_MS,
        ),
      );
    } catch {
      return null;
    }
    if (!parsed.success || !parsed.data.reason) return null;
    const signal = this.handoffSignal(target, parsed.data.reason);
    this.handoffs.set(target.tabId, signal);
    this.invalidateCaptures(target.tabId);
    return signal;
  }

  /** 点击前预置弹窗监听；监听未就绪时禁止产生点击效果。 */
  private beginDialogWatch(tabId: string): {
    event: Promise<WebDialogSnapshot | null>;
    ready: Promise<boolean>;
    cancel: () => void;
  } | null {
    const adapter = this.host.dialog;
    if (!adapter) return null;
    const controller = new AbortController();
    const watch = adapter.watch(tabId, controller.signal);
    if (!watch) throw new EryaFault('STATE');
    let cancelled = false;
    return {
      event: watch.event.then(
        (raw) => {
          if (raw === null) return null;
          const parsed = webDialogSnapshotSchema.safeParse(raw);
          return parsed.success ? parsed.data : null;
        },
        () => null,
      ),
      ready: watch.ready.then(
        (value) => value,
        () => false,
      ),
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        watch.cancel();
      },
    };
  }

  private async waitForDialogSettle(
    target: WebPageTarget,
    limitMs: number,
    context: WebWriteContext,
  ): Promise<WebTargetSnapshot | null> {
    const started = this.now();
    const deadline =
      context.deadline === null ? started + limitMs : Math.min(started + limitMs, context.deadline);
    for (;;) {
      if (context.signal.aborted) throw new EryaFault('CANCELLED');
      const current = this.host.targetFor(target.tabId);
      if (current && current.documentRevision !== target.documentRevision) return current;
      if (this.now() >= deadline) return current;
      await this.sleep(
        Math.min(WEB_CLICK_POLL_MS, Math.max(1, deadline - this.now())),
        context.signal,
      );
    }
  }

  private waitSatisfied(kind: EryaWebWaitForArgs['condition']['kind'], probe: RawWaitProbe) {
    if (kind === 'document-ready') return probe.readyState === 'complete';
    if (kind === 'element-present') return probe.matchCount >= 1;
    if (kind === 'element-visible') return probe.visibleCount >= 1;
    return probe.enabledCount >= 1;
  }

  private async sleep(ms: number, signal: AbortSignal) {
    if (signal.aborted) throw new EryaFault('CANCELLED');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      const abort = () => {
        cleanup();
        reject(new EryaFault('CANCELLED'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  /** 元素身份未变时复用引用；路径或指纹变化则换发新引用并废弃旧引用。 */
  private materialize(
    lease: WebCaptureLease,
    item: RawDomNode,
  ): { node: EryaWebObserveResult['nodes'][number] | null; created: boolean } {
    const name = item.name.slice(0, WEB_NAME_MAX_LENGTH);
    const fingerprint = fingerprintOf(item.role, name, item.tag);
    const reuse = lease.refsByPath.get(item.path);
    const existing = reuse ? lease.elements.get(reuse) : undefined;
    if (existing?.fingerprint === fingerprint)
      return { node: this.toNode(existing), created: false };
    if (existing) {
      lease.elements.delete(existing.ref);
      lease.refsByPath.delete(item.path);
    }
    if (lease.elements.size >= WEB_MAX_REFS_PER_CAPTURE) return { node: null, created: false };
    const ref = `el-${randomBytes(8).toString('hex')}`;
    const record: WebElementRecord = {
      ref,
      role: item.role,
      name,
      tag: item.tag,
      interactive: item.interactive,
      ...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.expanded !== undefined ? { expanded: item.expanded } : {}),
      ...(item.headingLevel !== undefined ? { headingLevel: item.headingLevel } : {}),
      fingerprint,
      path: item.path,
    };
    lease.elements.set(ref, record);
    lease.refsByPath.set(item.path, ref);
    return { node: this.toNode(record), created: true };
  }

  private discard(lease: WebCaptureLease, ref: string) {
    const record = lease.elements.get(ref);
    if (!record) return;
    lease.elements.delete(ref);
    if (lease.refsByPath.get(record.path) === ref) lease.refsByPath.delete(record.path);
  }

  private ensureCurrent(target: WebTargetSnapshot) {
    const after = this.host.targetFor(target.tabId);
    if (!after) throw new EryaFault('REVISION_CONFLICT');
    if (
      after.webContents !== target.webContents ||
      after.documentRevision !== target.documentRevision
    )
      throw new EryaFault('REVISION_CONFLICT');
  }

  private toNode(record: WebElementRecord): EryaWebObserveResult['nodes'][number] {
    return {
      ref: record.ref,
      role: record.role,
      name: record.name,
      tag: record.tag,
      interactive: record.interactive,
      ...(record.disabled !== undefined ? { disabled: record.disabled } : {}),
      ...(record.checked !== undefined ? { checked: record.checked } : {}),
      ...(record.expanded !== undefined ? { expanded: record.expanded } : {}),
      ...(record.headingLevel !== undefined ? { headingLevel: record.headingLevel } : {}),
    };
  }

  private resolveTarget(resource: EryaResourceRef, workspaceId: string): WebTargetSnapshot {
    if (resource.resourceType !== 'tab' || resource.scope !== 'workspace')
      throw new EryaFault('PERMISSION_DENIED');
    const target = this.host.targetFor(resource.resourceId);
    if (!target) throw new EryaFault('PERMISSION_DENIED');
    if (target.profileId !== this.host.profileId()) throw new EryaFault('PERMISSION_DENIED');
    if (target.workspaceId !== workspaceId) throw new EryaFault('PERMISSION_DENIED');
    if (
      target.documentRevision !== resource.resourceRevision ||
      target.resource.resourceRevision !== resource.resourceRevision
    )
      throw new EryaFault('REVISION_CONFLICT');
    this.assertNoHandoff(target);
    const permission = this.host.permissionHandoff?.(target.tabId);
    if (permission) this.enterHandoff(target, permission);
    return target;
  }

  private leaseFor(
    target: WebTargetSnapshot,
    taskId: string,
    captureId: string | undefined,
  ): WebCaptureLease {
    const now = this.now();
    this.prune(now);
    for (const [id, lease] of this.captures)
      if (
        lease.target.tabId === target.tabId &&
        lease.target.documentRevision !== target.documentRevision
      )
        this.captures.delete(id);
    if (captureId) {
      const lease = this.captures.get(captureId);
      if (!lease) throw new EryaFault('REVISION_CONFLICT');
      if (
        lease.taskId !== taskId ||
        lease.target.tabId !== target.tabId ||
        lease.target.workspaceId !== target.workspaceId ||
        lease.target.documentRevision !== target.documentRevision ||
        lease.webContents !== target.webContents
      )
        throw new EryaFault('REVISION_CONFLICT');
      if (now - lease.createdAt > WEB_CAPTURE_MAX_LIFETIME_MS) {
        this.captures.delete(captureId);
        throw new EryaFault('REVISION_CONFLICT');
      }
      lease.lastUsedAt = now;
      return lease;
    }
    const sameDocument = [...this.captures.values()].filter(
      (lease) =>
        lease.target.tabId === target.tabId &&
        lease.target.documentRevision === target.documentRevision,
    );
    while (sameDocument.length >= WEB_MAX_CAPTURES_PER_DOCUMENT) {
      const oldest = sameDocument.shift()!;
      this.captures.delete(oldest.captureId);
    }
    if (this.captures.size >= WEB_MAX_CAPTURES) {
      let oldest: WebCaptureLease | undefined;
      for (const lease of this.captures.values())
        if (!oldest || lease.lastUsedAt < oldest.lastUsedAt) oldest = lease;
      if (oldest) this.captures.delete(oldest.captureId);
    }
    const lease: WebCaptureLease = {
      captureId: randomUUID(),
      taskId,
      target,
      webContents: target.webContents,
      elements: new Map(),
      refsByPath: new Map(),
      createdAt: now,
      lastUsedAt: now,
    };
    this.captures.set(lease.captureId, lease);
    return lease;
  }

  private prune(now: number) {
    for (const [id, lease] of this.captures)
      if (
        now - lease.lastUsedAt > WEB_CAPTURE_TTL_MS ||
        now - lease.createdAt > WEB_CAPTURE_MAX_LIFETIME_MS
      )
        this.captures.delete(id);
  }

  private async execute(
    contents: WebAutomationContents,
    script: string,
    context: WebObserveContext,
    timeoutMs = WEB_OBSERVE_TIMEOUT_MS,
  ): Promise<unknown> {
    if (context.signal.aborted) throw new EryaFault('CANCELLED');
    const remaining =
      context.deadline === null ? WEB_OBSERVE_TIMEOUT_MS : context.deadline - this.now();
    if (remaining <= 0) throw new EryaFault('TOOL_FAILED');
    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () => finish(new EryaFault('CANCELLED'));
      const timer = setTimeout(
        () => finish(new EryaFault('TOOL_FAILED')),
        Math.min(timeoutMs, remaining),
      );
      context.signal.addEventListener('abort', abort, { once: true });
      contents.executeJavaScriptInIsolatedWorld(WEB_ISOLATED_WORLD_ID, [{ code: script }]).then(
        (value) => finish(undefined, value),
        () => finish(new EryaFault('TOOL_FAILED')),
      );
    });
  }
}
