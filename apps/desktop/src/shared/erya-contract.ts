/** 二丫原型合同；独立于Pi配置与旧AI RPC，尚未注册公共IPC。 */
import { z } from 'zod';
import { calendarToolContracts } from '@urchin/ipc-contract';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const resourceRefSchema = z
  .object({
    resourceType: z.enum([
      'mail-account',
      'mail-message',
      'mail-draft',
      'calendar',
      'tab',
      'web-debug',
      'bookmark-folder',
      'notebook',
      'note',
      'task-list',
      'task-item',
      'canvas',
      'sticky',
      'notebook-collection',
      'notebook-name',
    ]),
    resourceId: id,
    scope: z.enum(['workspace', 'profile']),
    resourceRevision: id,
  })
  .strict();
export type EryaResourceRef = z.infer<typeof resourceRefSchema>;
export const taskStateSchema = z.enum([
  'draft',
  'planning',
  'awaiting_approval',
  'running',
  'verifying',
  'paused',
  'completed',
  'cancelled',
  'failed',
]);
export const stepStateSchema = z.enum([
  'prepared',
  'running',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
  'outcome_unknown',
]);
export const toolIdSchema = z.enum([
  'notebook.create',
  'notebook.rename',
  'calendar_list_calendars',
  'calendar_list_events',
  'calendar_get_event',
  'calendar_check_conflicts',
  'calendar_find_free_slots',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'mail.read',
  'mail.draft.get',
  'mail.draft.create',
  'mail.draft.update',
  'mail.send',
  'page.read',
  'bookmark.create',
  'note.create',
  'note.read',
  'note.update',
  'task.create',
  'task.read',
  'task.update',
  'task.complete',
  'sticky.read',
  'sticky.create',
  'sticky.update',
  'sticky.move',
  'sticky.layout',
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
export const isEryaWriteTool = (id: string) =>
  ![
    'mail.read',
    'mail.draft.get',
    'page.read',
    'note.read',
    'task.read',
    'sticky.read',
    'web.observe',
    'web.locate',
    'web.waitFor',
    'web.scroll',
    'web.verify',
    'calendar_list_calendars',
    'calendar_list_events',
    'calendar_get_event',
    'calendar_check_conflicts',
    'calendar_find_free_slots',
  ].includes(id);
export type EryaToolId = z.infer<typeof toolIdSchema>;
export const pageReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'tab' && ref.scope === 'workspace',
    ),
  })
  .strict();
const bookmarkUrl = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  });
export const bookmarkCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'bookmark-folder' && ref.scope === 'profile',
    ),
    title: z.string().trim().min(1).max(512),
    url: bookmarkUrl,
  })
  .strict();
export const mailDraftInputSchema = z
  .object({
    to: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .min(1)
      .max(100),
    cc: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .max(100)
      .default([]),
    bcc: z
      .array(
        z
          .string()
          .email()
          .max(320)
          .regex(/^[^\r\n]+$/),
      )
      .max(100)
      .default([]),
    subject: z
      .string()
      .max(512)
      .regex(/^[^\r\n]*$/),
    text: z.string().max(16000),
  })
  .strict();
const mailSourceResource = resourceRefSchema.refine(
  (r) =>
    (r.resourceType === 'mail-account' || r.resourceType === 'mail-message') &&
    r.scope === 'profile',
);
const mailDraftResource = resourceRefSchema.refine(
  (r) => r.resourceType === 'mail-draft' && r.scope === 'profile',
);
const calendarResource = resourceRefSchema.refine(
  (ref) => ref.resourceType === 'calendar' && ref.scope === 'profile',
);
export const notebookCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook-collection' && ref.scope === 'profile',
    ),
    name: z.string().trim().min(1).max(512),
  })
  .strict();
export const notebookRenameArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook-name' && ref.scope === 'profile',
    ),
    name: z.string().trim().min(1).max(512),
  })
  .strict();
export const mailSourceRefSchema = resourceRefSchema.refine(
  (r) => r.resourceType === 'mail-message' && r.scope === 'profile',
);
/** 邮件只读参数：正文消息与草稿上下文都只接受精确资源引用。 */
export const mailReadArgsSchema = z.object({ resource: mailSourceRefSchema }).strict();
export const mailDraftReadArgsSchema = z.object({ resource: mailDraftResource }).strict();
/** 邮件写参数：创建绑定来源消息/账户，更新与发送绑定已有草稿。 */
export const mailDraftCreateArgsSchema = z
  .object({ resource: mailSourceResource, draft: mailDraftInputSchema })
  .strict();
export const mailDraftUpdateArgsSchema = z
  .object({ resource: mailDraftResource, draft: mailDraftInputSchema })
  .strict();
export const mailSendArgsSchema = z.object({ resource: mailDraftResource }).strict();
/** 日历写参数：请求复用日历通道合同，创建不携带模型可自填的幂等键。 */
export const calendarCreateEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_create_event.req.omit({ idempotencyKey: true }),
  })
  .strict();
export const calendarUpdateEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_update_event.req,
  })
  .strict();
export const calendarDeleteEventArgsSchema = z
  .object({
    resource: calendarResource,
    request: calendarToolContracts.calendar_delete_event.req,
  })
  .strict();
export const noteCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'notebook' && ref.scope === 'profile',
    ),
    title: z.string().trim().min(1).max(512),
    content: z.string().max(16000),
    mailSource: mailSourceRefSchema.optional(),
  })
  .strict();
export const taskItemCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'task-list' && ref.scope === 'profile',
    ),
    text: z.string().trim().min(1).max(16000),
    mailSource: mailSourceRefSchema.optional(),
  })
  .strict();
export const taskItemReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'task-item' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
const taskItemExisting = taskItemReadArgsSchema.extend({
  expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const taskItemUpdateArgsSchema = taskItemExisting
  .extend({ text: z.string().trim().min(1).max(16000) })
  .strict();
export const taskItemCompleteArgsSchema = taskItemExisting.extend({ done: z.boolean() }).strict();
export const selectedTaskContextSchema = taskItemReadArgsSchema
  .extend({
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    text: z.string().max(16000),
    done: z.boolean(),
  })
  .strict();
export const noteReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'note' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
export const noteUpdateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'note' && ref.scope === 'profile',
    ),
    notebookId: id,
    expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().trim().min(1).max(512),
    content: z.string().max(16000),
  })
  .strict();
export const selectedNoteContextSchema = noteReadArgsSchema
  .extend({
    title: z.string().max(512),
    content: z.string().max(16000),
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const stickyGeometrySchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    color: z.enum(['amber', 'pink', 'sky', 'emerald', 'violet']),
  })
  .strict();
const coordinate = z.number().finite().min(-1000000).max(1000000);
export const stickyReadArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'sticky' && ref.scope === 'profile',
    ),
    notebookId: id,
  })
  .strict();
const stickyExisting = stickyReadArgsSchema.extend({
  expectedSnapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const stickyUpdateArgsSchema = stickyExisting
  .extend({ text: z.string().max(16000) })
  .strict();
export const stickyMoveArgsSchema = stickyExisting
  .extend({ x: coordinate, y: coordinate })
  .strict();
export const stickyCreateArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'canvas' && ref.scope === 'profile',
    ),
    text: z.string().max(16000),
    x: coordinate,
    y: coordinate,
    width: z.number().finite().min(120).max(1200),
    height: z.number().finite().min(80).max(1200),
    color: stickyGeometrySchema.shape.color,
  })
  .strict();
export const stickyLayoutArgsSchema = z
  .object({
    resource: resourceRefSchema.refine(
      (ref) => ref.resourceType === 'canvas' && ref.scope === 'profile',
    ),
    items: z
      .array(
        z
          .object({
            resource: resourceRefSchema.refine(
              (ref) => ref.resourceType === 'sticky' && ref.scope === 'profile',
            ),
            x: coordinate,
            y: coordinate,
          })
          .strict(),
      )
      .min(2)
      .max(4)
      .refine(
        (items) => new Set(items.map((item) => item.resource.resourceId)).size === items.length,
      ),
  })
  .strict();
export const selectedStickyContextSchema = stickyReadArgsSchema
  .extend({
    snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
    text: z.string().max(16000),
    geometry: stickyGeometrySchema,
  })
  .strict();
export const canvasSelectionRefsSchema = z
  .array(
    resourceRefSchema.refine((ref) => ref.resourceType === 'sticky' && ref.scope === 'profile'),
  )
  .min(2)
  .max(4)
  .refine((refs) => new Set(refs.map((ref) => ref.resourceId)).size === refs.length);
export const selectedStickyListContextSchema = z
  .array(selectedStickyContextSchema)
  .min(2)
  .max(4)
  .refine(
    (items) =>
      new Set(items.map((item) => item.resource.resourceId)).size === items.length &&
      items.every(
        (item) =>
          item.notebookId === items[0]!.notebookId &&
          item.snapshotRevision === items[0]!.snapshotRevision,
      ) &&
      items.reduce((sum, item) => sum + item.text.length, 0) <= 16000,
  );
/** WEB-01 网页只读观察：不透明元素引用，只校验形状，解析只走宿主内存表。 */
export const elementRefSchema = z.string().regex(/^el-[a-z0-9]{8,40}$/);
export const webRoleSchema = z.enum([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'heading',
  'img',
  'list',
  'listitem',
  'table',
  'row',
  'columnheader',
  'rowheader',
  'cell',
  'dialog',
  'alertdialog',
  'navigation',
  'main',
  'form',
  'article',
  'region',
  'status',
  'alert',
  'progressbar',
  'separator',
  'group',
  'generic',
]);
const webTagSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const webOriginSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
    } catch {
      return false;
    }
  });
export const webObservedNodeSchema = z
  .object({
    ref: elementRefSchema,
    role: webRoleSchema,
    name: z.string().max(160),
    tag: webTagSchema,
    interactive: z.boolean(),
    disabled: z.boolean().optional(),
    checked: z.enum(['true', 'false', 'mixed']).optional(),
    expanded: z.boolean().optional(),
    headingLevel: z.number().int().min(1).max(6).optional(),
  })
  .strict();
export const webElementSummarySchema = z
  .object({ role: webRoleSchema, name: z.string().max(160), tag: webTagSchema })
  .strict();
export const webCapabilitiesSchema = z
  .object({
    frameScope: z.literal('main'),
    shadowDom: z.literal('open-only'),
    canvas: z.literal('unsupported'),
    crossOriginFrame: z.literal('unsupported'),
    pdfViewer: z.literal('unsupported'),
  })
  .strict();
export const webGapKindSchema = z.enum([
  'iframe-same-origin',
  'iframe-cross-origin',
  'canvas',
  'pdf-viewer',
]);
export const webGapSchema = z
  .object({ kind: webGapKindSchema, count: z.number().int().min(0).max(10000) })
  .strict();
export const webObserveLimitsSchema = z
  .object({
    maxNodes: z.number().int().min(1).max(500).default(200),
    maxBytes: z.number().int().min(1024).max(65536).default(24576),
  })
  .strict();
const WEB_SELECTOR_SEGMENT =
  /^(?=.)(?:[a-z][a-z0-9-]{0,31})?(?:#[A-Za-z0-9_-]{1,64})?(?:\.[A-Za-z0-9_-]{1,64})*(?:\[[a-z][a-z0-9-]{0,31}="[^"\\\r\n]{0,64}"\])?$/;
/** 受控选择器：1–4 段简单复合选择器，仅后代组合符；禁止伪类/通配/逗号/兄弟组合符。 */
export const webSelectorSchema = z
  .string()
  .max(200)
  .refine((value) => {
    if (value.length === 0 || value !== value.trim()) return false;
    const segments = value.split(' ');
    return (
      segments.length >= 1 &&
      segments.length <= 4 &&
      segments.every((segment) => segment.length > 0 && WEB_SELECTOR_SEGMENT.test(segment))
    );
  });
const webNameSchema = z.string().trim().min(1).max(256);
export const webLocatorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role-name'), role: webRoleSchema, name: webNameSchema }).strict(),
  z.object({ kind: z.literal('selector'), selector: webSelectorSchema }).strict(),
]);
const webTabRef = resourceRefSchema.refine(
  (ref) => ref.resourceType === 'tab' && ref.scope === 'workspace',
);
export const webObserveArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    container: elementRefSchema.optional(),
    limits: webObserveLimitsSchema.default({}),
  })
  .strict()
  .refine((args) => !args.container || !!args.captureId);
export const webLocateArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    container: elementRefSchema.optional(),
    locator: webLocatorSchema,
  })
  .strict()
  .refine((args) => !args.container || !!args.captureId);
/** 同一条件既可给 locator 也可给 ref，故用 union 而非 discriminatedUnion。 */
export const webWaitConditionSchema = z.union([
  z.object({ kind: z.literal('document-ready') }).strict(),
  z.object({ kind: z.literal('element-present'), locator: webLocatorSchema }).strict(),
  z.object({ kind: z.literal('element-present'), ref: elementRefSchema }).strict(),
  z.object({ kind: z.literal('element-visible'), locator: webLocatorSchema }).strict(),
  z.object({ kind: z.literal('element-visible'), ref: elementRefSchema }).strict(),
  z.object({ kind: z.literal('element-enabled'), locator: webLocatorSchema }).strict(),
  z.object({ kind: z.literal('element-enabled'), ref: elementRefSchema }).strict(),
]);
export const webWaitForArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    condition: webWaitConditionSchema,
    timeoutMs: z.number().int().min(100).max(10000),
  })
  .strict()
  .refine((args) => !('ref' in args.condition) || !!args.captureId);
export const webDocumentIdentitySchema = z
  .object({
    tabId: id,
    origin: webOriginSchema,
    frameRef: z.literal('main'),
    documentRevision: id,
    captureId: z.string().uuid(),
  })
  .strict();
export const webObserveResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    nodes: z.array(webObservedNodeSchema).max(500),
    truncated: z.boolean(),
    limits: webObserveLimitsSchema,
    capabilities: webCapabilitiesSchema,
    gaps: z.array(webGapSchema).max(8),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId);
export const webLocateResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['unique', 'ambiguous', 'not_found']),
    matchCount: z.number().int().min(0).max(50),
    capped: z.boolean(),
    element: webObservedNodeSchema.optional(),
    matches: z.array(webElementSummarySchema).max(50).optional(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine(
    (result) =>
      (result.status === 'unique' &&
        result.matchCount === 1 &&
        !!result.element &&
        !result.matches) ||
      (result.status === 'ambiguous' &&
        !result.element &&
        !!result.matches &&
        result.matches.length >= 2 &&
        result.matchCount === result.matches.length) ||
      (result.status === 'not_found' &&
        result.matchCount === 0 &&
        !result.element &&
        !result.matches),
  );
export const webWaitEvidenceSchema = z
  .object({
    probes: z.number().int().min(1).max(100),
    lastMatchCount: z.number().int().min(0).max(50),
    lastReadyState: z.enum(['loading', 'interactive', 'complete']),
    gaps: z.array(webGapSchema).max(8),
  })
  .strict();
export const webWaitForResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    condition: z.enum(['document-ready', 'element-present', 'element-visible', 'element-enabled']),
    status: z.enum(['satisfied', 'timed_out']),
    elapsedMs: z.number().int().min(0).max(20000),
    evidence: webWaitEvidenceSchema,
    element: webObservedNodeSchema.optional(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine(
    (result) =>
      result.condition === 'document-ready' || result.status === 'timed_out' || !!result.element,
  );
export type EryaWebObserveArgs = z.infer<typeof webObserveArgsSchema>;
export type EryaWebObserveResult = z.infer<typeof webObserveResultSchema>;
export type EryaWebLocateArgs = z.infer<typeof webLocateArgsSchema>;
export type EryaWebLocateResult = z.infer<typeof webLocateResultSchema>;
export type EryaWebWaitForArgs = z.infer<typeof webWaitForArgsSchema>;
export type EryaWebWaitForResult = z.infer<typeof webWaitForResultSchema>;

/** 写工具统一操作回执：适配器原子提交业务写入与回执，核验据此对账。 */
export const eryaOperationReceiptSchema = z
  .object({
    operationId: z.string().uuid(),
    resourceId: z.string().min(1).max(80),
    beforeRevision: z.string().min(1).max(80),
    afterRevision: z.string().min(1).max(80),
  })
  .strict();

/** WEB-02 网页写操作：只接受宿主签发的 ElementRef 与 captureId。 */
export const webDialogRefSchema = z.string().regex(/^dlg-[a-z0-9]{8,40}$/);
/** 审批卡展示用风险原因；全部由宿主推导，页面文字只能作为输入信号。 */
export const webApprovalRiskReasonSchema = z.enum([
  'submit-form',
  'form-write',
  'navigate',
  'open-tab',
  'cross-origin',
  'download',
  'upload',
  'dialog',
  'sensitive-field',
  'high-impact',
  'unknown-effect',
  'cdp-command',
]);
export const webApprovalTargetSchema = z
  .object({
    role: webRoleSchema,
    name: z.string().max(120),
    tag: z.string().max(32),
    controlType: z.string().max(32).optional(),
    checked: z.enum(['true', 'false', 'mixed']).optional(),
  })
  .strict();
export const webApprovalDestinationSchema = z
  .object({ origin: webOriginSchema, path: z.string().max(160) })
  .strict();
export const webApprovalFormSchema = z
  .object({
    origin: webOriginSchema,
    path: z.string().max(160).optional(),
    method: z.enum(['get', 'post']).optional(),
    enctype: z.string().max(64).optional(),
    fieldCount: z.number().int().min(0).max(50),
    fieldNames: z.array(z.string().max(120)).max(20),
    sensitive: z.boolean().optional(),
  })
  .strict();
export const webApprovalDialogSchema = z
  .object({
    type: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']),
    messagePreview: z.string().max(160),
    decision: z.enum(['accept', 'dismiss']).optional(),
  })
  .strict();
export const webApprovalUploadSchema = z
  .object({ accept: z.string().max(160).optional(), multiple: z.boolean() })
  .strict();
export const webApprovalDownloadSchema = z
  .object({ filenamePreview: z.string().max(160).optional() })
  .strict();
export const webApprovalCdpSchema = z
  .object({
    method: z.string().min(3).max(80),
    paramsPreview: z.string().max(1200),
    resultPreview: z.string().max(400).optional(),
  })
  .strict();
/** 审批期宿主摘要；digest 单独存放，不把页面正文/字段值纳入。 */
export const webApprovalSummarySchema = z
  .object({
    version: z.literal(1),
    toolId: z.enum([
      'web.click',
      'web.fill',
      'web.select',
      'web.handleDialog',
      'web.upload',
      'web.expectDownload',
      'web.submitApproved',
      'web.cdp',
    ]),
    action: z.enum([
      'click',
      'fill',
      'select',
      'handle-dialog',
      'upload',
      'expect-download',
      'submit',
      'cdp',
    ]),
    risk: z
      .object({
        level: z.enum(['W', 'H']),
        reasons: z.array(webApprovalRiskReasonSchema).min(1).max(8),
      })
      .strict(),
    tabId: id,
    origin: webOriginSchema,
    documentRevision: id,
    pageTitle: z.string().max(120),
    target: webApprovalTargetSchema.optional(),
    /** 仅非敏感 fill 文本用于审批确认；不进 journal/日志。 */
    fillTextPreview: z.string().max(200).optional(),
    destination: webApprovalDestinationSchema.optional(),
    form: webApprovalFormSchema.optional(),
    dialog: webApprovalDialogSchema.optional(),
    upload: webApprovalUploadSchema.optional(),
    download: webApprovalDownloadSchema.optional(),
    cdp: webApprovalCdpSchema.optional(),
  })
  .strict();
export type WebApprovalSummary = z.infer<typeof webApprovalSummarySchema>;
export type WebApprovalRiskReason = z.infer<typeof webApprovalRiskReasonSchema>;
export const webBlockedReasonSchema = z.enum([
  'stale-target',
  'sensitive-field',
  'unsupported-control',
  'pending-dialog',
  'cross-origin',
  'user-cancelled',
  'debugger-busy',
  'not-unique',
  'limit-exceeded',
]);
export const webDocumentSnapshotSchema = z
  .object({
    tabId: id,
    origin: webOriginSchema,
    frameRef: z.literal('main'),
    documentRevision: id,
  })
  .strict();
/** F005 D4：宿主只读检测到的接管原因；不是任务状态，也不能由页面文字自行满足。 */
export const webHandoffReasonSchema = z.enum([
  'login-required',
  'otp-required',
  'captcha-required',
  'payment-required',
  'system-permission',
  'session-expired',
  'unknown',
]);
export type WebHandoffReason = z.infer<typeof webHandoffReasonSchema>;
export const webHandoffSignalSchema = z
  .object({
    version: z.literal(1),
    reason: webHandoffReasonSchema,
    origin: webOriginSchema,
    tabId: id,
    documentRevision: id,
    message: z.string().min(1).max(200),
  })
  .strict();
export type WebHandoffSignal = z.infer<typeof webHandoffSignalSchema>;
/** 任务快照中的接管状态；resume 前必须通过宿主 recheck 并重新观察/审批。 */
export const webHandoffSchema = webHandoffSignalSchema
  .extend({
    handoffRef: z.string().uuid(),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    completedStepCount: z.number().int().nonnegative(),
    resumeAllowed: z.boolean(),
  })
  .strict();
export type WebHandoff = z.infer<typeof webHandoffSchema>;
export const webDialogSnapshotSchema = z
  .object({
    dialogRef: webDialogRefSchema,
    type: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']),
    message: z.string().max(400),
  })
  .strict();
export const webOpenedTabSchema = z.object({ tabId: id, origin: webOriginSchema }).strict();
export const webClickEffectSchema = z.enum(['none', 'navigation', 'toggle', 'submit', 'unknown']);
export const webClickArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    ref: elementRefSchema,
    expectedEffect: webClickEffectSchema.default('unknown'),
    timeoutMs: z.number().int().min(100).max(10000).default(3000),
  })
  .strict();
export const webClickResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    documentAfter: webDocumentSnapshotSchema.optional(),
    status: z.enum(['applied', 'navigated', 'opened_tab', 'dialog_open', 'blocked']),
    effect: z.enum(['checked', 'expanded', 'disabled', 'none']).optional(),
    openedTab: webOpenedTabSchema.optional(),
    dialog: webDialogSnapshotSchema.optional(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'dialog_open' || !!result.dialog)
  .refine((result) => result.status !== 'opened_tab' || !!result.openedTab)
  .refine((result) => result.status !== 'navigated' || !!result.documentAfter)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webFillArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    ref: elementRefSchema,
    text: z
      .string()
      .max(2000)
      .refine((value) => !value.includes('\0')),
    mode: z.literal('replace').default('replace'),
  })
  .strict();
export const webFillResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['filled', 'blocked']),
    valueLength: z.number().int().min(0).max(2000).optional(),
    matched: z.boolean().optional(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine(
    (result) =>
      result.status !== 'filled' || (result.valueLength !== undefined && result.matched === true),
  )
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webSelectOptionSchema = z.union([
  z.object({ kind: z.literal('value'), value: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('label'), label: z.string().trim().min(1).max(200) }).strict(),
]);
export const webSelectArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    ref: elementRefSchema,
    option: webSelectOptionSchema,
  })
  .strict();
export const webSelectResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['selected', 'blocked']),
    selectedValue: z.string().max(200).optional(),
    selectedLabel: z.string().max(200).optional(),
    optionCount: z.number().int().min(0).max(10000),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'selected' || result.selectedValue !== undefined)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webScrollArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    ref: elementRefSchema.optional(),
    direction: z.enum(['up', 'down', 'left', 'right']),
    distance: z.number().int().min(1).max(2000),
  })
  .strict()
  .refine((args) => !args.ref || !!args.captureId);
export const webScrollResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentSnapshotSchema,
    status: z.enum(['scrolled', 'blocked']),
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
    blockedReason: webBlockedReasonSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine(
    (result) =>
      result.status !== 'scrolled' ||
      ([
        result.scrollTop,
        result.scrollLeft,
        result.scrollHeight,
        result.scrollWidth,
        result.clientHeight,
        result.clientWidth,
      ].every((value) => value !== undefined) &&
        result.atTop !== undefined &&
        result.atBottom !== undefined &&
        result.atLeft !== undefined &&
        result.atRight !== undefined),
  )
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason);
export const webHandleDialogArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    dialogRef: webDialogRefSchema,
    decision: z.enum(['accept', 'dismiss']),
  })
  .strict();
export const webHandleDialogResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['closed', 'blocked']),
    dialogType: z.enum(['alert', 'confirm', 'prompt', 'beforeunload']).optional(),
    accepted: z.boolean().optional(),
    documentAfter: webDocumentSnapshotSchema.optional(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine(
    (result) =>
      result.status !== 'closed' ||
      (result.dialogType !== undefined && result.accepted !== undefined),
  )
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webUploadFileSchema = z
  .object({
    name: z.string().min(1).max(255),
    size: z.number().int().min(0).max(1_000_000_000),
  })
  .strict();
export const webUploadArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    ref: elementRefSchema,
  })
  .strict();
export const webUploadResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['attached', 'blocked']),
    files: z.array(webUploadFileSchema).max(10).optional(),
    fileCount: z.number().int().min(0).max(10),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine(
    (result) =>
      result.status !== 'attached' ||
      (!!result.files && result.files.length === result.fileCount && result.fileCount > 0),
  )
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webDownloadSnapshotSchema = z
  .object({
    downloadId: id,
    filename: z.string().min(1).max(255),
    state: z.enum(['progressing', 'completed', 'cancelled', 'interrupted']),
    receivedBytes: z.number().int().min(0).max(1_000_000_000),
    totalBytes: z.number().int().min(0).max(1_000_000_000),
  })
  .strict();
export const webExpectDownloadArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    ref: elementRefSchema,
    timeoutMs: z.number().int().min(1000).max(30000).default(10000),
  })
  .strict();
export const webExpectDownloadResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    status: z.enum(['started', 'blocked']),
    download: webDownloadSnapshotSchema.optional(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'started' || !!result.download)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webSubmitArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid(),
    formRef: elementRefSchema,
    submitterRef: elementRefSchema.optional(),
  })
  .strict();
export const webSubmitResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    documentAfter: webDocumentSnapshotSchema.optional(),
    status: z.enum(['submitted', 'dialog_open', 'no_effect', 'blocked']),
    navigated: z.boolean(),
    dialog: webDialogSnapshotSchema.optional(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'dialog_open' || !!result.dialog)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => !result.navigated || !!result.documentAfter)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
export const webCdpMethodSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/)
  .min(3)
  .max(80);
export const webCdpParamsSchema = z
  .record(z.unknown())
  .refine((value) => JSON.stringify(value).length <= 16384);
export const webCdpArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    method: webCdpMethodSchema,
    params: webCdpParamsSchema.default({}),
    timeoutMs: z.number().int().min(100).max(10000).default(5000),
  })
  .strict();
export const webCdpResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentIdentitySchema,
    documentAfter: webDocumentSnapshotSchema.optional(),
    status: z.enum(['sent', 'blocked']),
    method: webCdpMethodSchema,
    resultPreview: z.string().max(4096).optional(),
    resultTruncated: z.boolean(),
    blockedReason: webBlockedReasonSchema.optional(),
    receipt: eryaOperationReceiptSchema.optional(),
    handoff: webHandoffSignalSchema.optional(),
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'blocked' || !!result.blockedReason)
  .refine((result) => (result.status === 'blocked' ? !result.receipt : !!result.receipt));
const webHttpUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  });
export const webVerifyConditionSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('url'),
      mode: z.enum(['exact', 'prefix']),
      value: webHttpUrlSchema,
    })
    .strict(),
  z.object({ kind: z.literal('element'), locator: webLocatorSchema }).strict(),
  z.object({ kind: z.literal('text'), text: z.string().trim().min(1).max(256) }).strict(),
]);
export const webVerifyArgsSchema = z
  .object({
    resource: webTabRef,
    captureId: z.string().uuid().optional(),
    condition: webVerifyConditionSchema,
  })
  .strict();
export const webVerifyEvidenceSchema = z
  .object({
    urlOrigin: webOriginSchema.optional(),
    urlPath: z.string().max(1024).optional(),
    matchCount: z.number().int().min(0).max(50),
    element: webObservedNodeSchema.optional(),
    textLength: z.number().int().min(0).max(256).optional(),
  })
  .strict();
export const webVerifyResultSchema = z
  .object({
    resource: resourceRefSchema,
    document: webDocumentSnapshotSchema,
    status: z.enum(['passed', 'failed', 'unknown']),
    condition: z.enum(['url', 'element', 'text']),
    evidence: webVerifyEvidenceSchema,
    observedAt: z.number().int().nonnegative(),
  })
  .strict()
  .refine((result) => result.document.tabId === result.resource.resourceId)
  .refine((result) => result.status !== 'passed' || result.evidence.matchCount > 0)
  .refine(
    (result) =>
      result.condition !== 'element' || result.status !== 'passed' || !!result.evidence.element,
  )
  .refine(
    (result) =>
      result.condition !== 'url' || result.status !== 'passed' || !!result.evidence.urlOrigin,
  )
  .refine(
    (result) =>
      result.condition !== 'text' ||
      result.status !== 'passed' ||
      (result.evidence.textLength !== undefined && result.evidence.textLength > 0),
  );
export type EryaWebClickArgs = z.infer<typeof webClickArgsSchema>;
export type EryaWebClickResult = z.infer<typeof webClickResultSchema>;
export type EryaWebFillArgs = z.infer<typeof webFillArgsSchema>;
export type EryaWebFillResult = z.infer<typeof webFillResultSchema>;
export type EryaWebSelectArgs = z.infer<typeof webSelectArgsSchema>;
export type EryaWebSelectResult = z.infer<typeof webSelectResultSchema>;
export type EryaWebScrollArgs = z.infer<typeof webScrollArgsSchema>;
export type EryaWebScrollResult = z.infer<typeof webScrollResultSchema>;
export type EryaWebHandleDialogArgs = z.infer<typeof webHandleDialogArgsSchema>;
export type EryaWebHandleDialogResult = z.infer<typeof webHandleDialogResultSchema>;
export type EryaWebUploadArgs = z.infer<typeof webUploadArgsSchema>;
export type EryaWebUploadResult = z.infer<typeof webUploadResultSchema>;
export type EryaWebExpectDownloadArgs = z.infer<typeof webExpectDownloadArgsSchema>;
export type EryaWebExpectDownloadResult = z.infer<typeof webExpectDownloadResultSchema>;
export type EryaWebSubmitArgs = z.infer<typeof webSubmitArgsSchema>;
export type EryaWebSubmitResult = z.infer<typeof webSubmitResultSchema>;
export type EryaWebVerifyArgs = z.infer<typeof webVerifyArgsSchema>;
export type EryaWebVerifyResult = z.infer<typeof webVerifyResultSchema>;
export const webCdpProposalSchema = z
  .object({
    toolId: z.literal('web.cdp'),
    toolVersion: z.literal(1),
    arguments: webCdpArgsSchema,
  })
  .strict();
export type EryaWebCdpArgs = z.infer<typeof webCdpArgsSchema>;
export type EryaWebCdpResult = z.infer<typeof webCdpResultSchema>;

export const proposalSchema = z.discriminatedUnion('toolId', [
  z
    .object({
      toolId: z.literal('mail.read'),
      toolVersion: z.literal(1),
      arguments: mailReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.get'),
      toolVersion: z.literal(1),
      arguments: mailDraftReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.create'),
      toolVersion: z.literal(1),
      arguments: mailDraftCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.draft.update'),
      toolVersion: z.literal(1),
      arguments: mailDraftUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('mail.send'),
      toolVersion: z.literal(1),
      arguments: mailSendArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_list_calendars'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_list_calendars.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_list_events'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_list_events.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_get_event'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_get_event.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_check_conflicts'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_check_conflicts.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_find_free_slots'),
      toolVersion: z.literal(1),
      arguments: z
        .object({
          resource: calendarResource,
          request: calendarToolContracts.calendar_find_free_slots.req,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_create_event'),
      toolVersion: z.literal(1),
      arguments: calendarCreateEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_update_event'),
      toolVersion: z.literal(1),
      arguments: calendarUpdateEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('calendar_delete_event'),
      toolVersion: z.literal(1),
      arguments: calendarDeleteEventArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('notebook.create'),
      toolVersion: z.literal(1),
      arguments: notebookCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('notebook.rename'),
      toolVersion: z.literal(1),
      arguments: notebookRenameArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.layout'),
      toolVersion: z.literal(1),
      arguments: stickyLayoutArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.read'),
      toolVersion: z.literal(1),
      arguments: stickyReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.create'),
      toolVersion: z.literal(1),
      arguments: stickyCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.update'),
      toolVersion: z.literal(1),
      arguments: stickyUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('sticky.move'),
      toolVersion: z.literal(1),
      arguments: stickyMoveArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.read'),
      toolVersion: z.literal(1),
      arguments: taskItemReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.update'),
      toolVersion: z.literal(1),
      arguments: taskItemUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.complete'),
      toolVersion: z.literal(1),
      arguments: taskItemCompleteArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('task.create'),
      toolVersion: z.literal(1),
      arguments: taskItemCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.read'),
      toolVersion: z.literal(1),
      arguments: noteReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.update'),
      toolVersion: z.literal(1),
      arguments: noteUpdateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('note.create'),
      toolVersion: z.literal(1),
      arguments: noteCreateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('page.read'),
      toolVersion: z.literal(1),
      arguments: pageReadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.observe'),
      toolVersion: z.literal(1),
      arguments: webObserveArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.locate'),
      toolVersion: z.literal(1),
      arguments: webLocateArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.waitFor'),
      toolVersion: z.literal(1),
      arguments: webWaitForArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.click'),
      toolVersion: z.literal(1),
      arguments: webClickArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.fill'),
      toolVersion: z.literal(1),
      arguments: webFillArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.select'),
      toolVersion: z.literal(1),
      arguments: webSelectArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.scroll'),
      toolVersion: z.literal(1),
      arguments: webScrollArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.handleDialog'),
      toolVersion: z.literal(1),
      arguments: webHandleDialogArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.upload'),
      toolVersion: z.literal(1),
      arguments: webUploadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.expectDownload'),
      toolVersion: z.literal(1),
      arguments: webExpectDownloadArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.submitApproved'),
      toolVersion: z.literal(1),
      arguments: webSubmitArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.verify'),
      toolVersion: z.literal(1),
      arguments: webVerifyArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('web.cdp'),
      toolVersion: z.literal(1),
      arguments: webCdpArgsSchema,
    })
    .strict(),
  z
    .object({
      toolId: z.literal('bookmark.create'),
      toolVersion: z.literal(1),
      arguments: bookmarkCreateArgsSchema,
    })
    .strict(),
]);
export const validNoteSequence = (steps: { toolId: string }[]) => {
  const notes = steps.filter((step) =>
    [
      'mail.draft.create',
      'mail.draft.update',
      'mail.send',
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
    ].includes(step.toolId),
  );
  return (
    notes.length === 0 ||
    (notes.length === 1 &&
      [
        'mail.draft.create',
        'mail.draft.update',
        'mail.send',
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
      ].includes(steps.at(-1)!.toolId))
  );
};
export const modelPlanSchema = z
  .object({
    schemaVersion: z.literal(1),
    steps: z.array(proposalSchema).min(1).max(8).refine(validNoteSequence),
  })
  .strict();
export type EryaProposal = z.infer<typeof proposalSchema>;
export const grantCreateSchema = z
  .object({
    level: z.enum(['L1', 'L2']),
    tools: z.array(toolIdSchema).min(1).max(12),
    resources: z.array(resourceRefSchema).min(1).max(16),
    maxToolCalls: z.number().int().min(1).max(32),
    expiresAt: z.number().int().nonnegative().nullable(),
    idempotencyKey: id,
  })
  .strict();
export const calendarRangeSchema = z
  .object({
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine(
    (r) =>
      Date.parse(r.endAt) > Date.parse(r.startAt) &&
      Date.parse(r.endAt) - Date.parse(r.startAt) <= 366 * 86400000,
  );
export const taskCreateSchema = z
  .object({
    mailSource: mailSourceRefSchema.optional(),
    workflowId: z.string().uuid().optional(),
    workflowArtifacts: z.object({ noteId: id, taskId: id }).strict().optional(),
    calendarRange: calendarRangeSchema.optional(),
    canvasMode: z.enum(['summary', 'layout']).optional(),
    modelRevision: z.string().uuid().optional(),
    goal: z.string().trim().min(1).max(4096),
    contextRefs: z.array(resourceRefSchema).min(1).max(16),
    grantIds: z.array(id).min(1).max(8),
    budget: z
      .object({
        maxToolCalls: z.number().int().min(1).max(16),
        maxModelCalls: z.number().int().min(1).max(4),
      })
      .strict(),
    idempotencyKey: id,
    presetPlan: z.array(webCdpProposalSchema).min(1).max(8).optional(),
  })
  .strict();
export function eryaRequestSchema<T extends z.ZodTypeAny>(payload: T) {
  return z
    .object({ schemaVersion: z.literal(1), requestId: id, workspaceId: id, payload })
    .strict();
}
export const approvalDecisionSchema = z
  .object({
    approvalId: id,
    decision: z.enum(['approve', 'reject']),
    expectedRevision: z.number().int().positive(),
    idempotencyKey: id,
  })
  .strict();
export const eryaErrorCodeSchema = z.enum([
  'VALIDATION',
  'PERMISSION_DENIED',
  'REVISION_CONFLICT',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'IDEMPOTENCY_CONFLICT',
  'BUDGET_EXCEEDED',
  'MODEL_CAPABILITY_UNSUPPORTED',
  'OUTCOME_UNKNOWN',
  'CANCELLED',
  'STATE',
  'TOOL_FAILED',
]);
export type EryaErrorCode = z.infer<typeof eryaErrorCodeSchema>;
export const eryaEventSchema = z
  .object({
    schemaVersion: z.literal(1),
    taskId: id,
    sequence: z.number().int().positive(),
    timestamp: z.number().int().nonnegative(),
    type: z.enum([
      'task.state_changed',
      'approval.required',
      'step.started',
      'step.verified',
      'step.outcome_unknown',
      'handoff.required',
    ]),
    state: taskStateSchema,
    stepId: id.optional(),
    code: eryaErrorCodeSchema.optional(),
  })
  .strict();
export type EryaEvent = z.infer<typeof eryaEventSchema>;
