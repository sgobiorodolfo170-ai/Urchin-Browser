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
  webGapKindSchema,
  webRoleSchema,
  type EryaResourceRef,
  type EryaWebLocateArgs,
  type EryaWebLocateResult,
  type EryaWebObserveArgs,
  type EryaWebObserveResult,
} from '../../shared/erya-contract';
import { EryaFault } from './runtime';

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

export interface WebAutomationHost {
  profileId(): string;
  /** 返回 null 表示目标不存在、不是普通网页或协议不受支持。 */
  targetFor(tabId: string): WebTargetSnapshot | null;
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
  };`;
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
  const container = ARGS.containerPath ? resolvePath(ARGS.containerPath) : null;
  if (ARGS.containerPath && !container) return { containerMissing: true, nodes: [], truncated: false, gaps: [] };
  const root = container || document.body || document.documentElement;
  if (!root) return { nodes: [], truncated: false, gaps: [] };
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
  return { nodes: nodes, truncated: truncated, gaps: outGaps };
})()`;
}

/**
 * 固定定位脚本：按 role+name 或受控 selector 查找，最多返回 50 个候选；
 * 多义时由服务层丢弃路径与引用，只保留 role/name/tag 摘要。
 */
export function buildWebLocateScript(args: {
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
    const targetName = String(ARGS.locator.name).toLowerCase();
    const stack = [root];
    let visits = 0;
    const maxVisits = 6000;
    while (stack.length && matches.length < limit + 1) {
      if (visits >= maxVisits) break;
      const el = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      visits += 1;
      if (el !== root && hiddenOf(el)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'iframe' || tag === 'frame' || tag === 'canvas') continue;
      const role = roleOf(el);
      if (el !== root && role === ARGS.locator.role) {
        const name = nameOf(el, role);
        if (name && name.toLowerCase() === targetName) {
          const node = nodeOf(el, role, name);
          if (node) matches.push(node);
        }
      }
      pushChildren(stack, el);
    }
  }
  const capped = matches.length > limit;
  const visible = capped ? matches.slice(0, limit) : matches;
  return { matchCount: visible.length, capped: capped, matches: visible };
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

export class WebAutomationService {
  private readonly captures = new Map<string, WebCaptureLease>();

  constructor(
    private readonly host: WebAutomationHost,
    private readonly now: () => number = Date.now,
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
        Math.min(WEB_OBSERVE_TIMEOUT_MS, remaining),
      );
      context.signal.addEventListener('abort', abort, { once: true });
      contents.executeJavaScriptInIsolatedWorld(WEB_ISOLATED_WORLD_ID, [{ code: script }]).then(
        (value) => finish(undefined, value),
        () => finish(new EryaFault('TOOL_FAILED')),
      );
    });
  }
}
