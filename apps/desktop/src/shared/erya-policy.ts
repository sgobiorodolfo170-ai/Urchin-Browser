import { z } from 'zod';
import { resourceRefSchema, type EryaResourceRef } from './erya-contract';
export const eryaModeSchema = z.enum(['chat', 'read', 'autonomous', 'full']);
export const ERYA_MODE_LABELS = {
  chat: '仅对话',
  read: '读取所选内容',
  autonomous: '自主模式',
  full: '完全访问',
} as const;
export const ERYA_PROJECTS = [
  {
    id: 'mail',
    name: '邮件',
    children: [
      { id: 'mail-account', name: '账户' },
      { id: 'mail-message', name: '邮件' },
      { id: 'mail-draft', name: '草稿' },
      { id: 'mail-attachment', name: '附件', unavailable: '附件工具尚未接入' },
    ],
  },
  {
    id: 'notes',
    name: '速记',
    children: [
      { id: 'calendar', name: '日历' },
      { id: 'notebook', name: '笔记本' },
      { id: 'note', name: '笔记' },
      { id: 'task-list', name: '任务清单' },
      { id: 'canvas', name: '便签画布' },
    ],
  },
  {
    id: 'pages',
    name: '页面',
    children: [
      { id: 'workspace', name: '工作区', unavailable: '工作区整理工具尚未接入' },
      { id: 'tab', name: '网页' },
      { id: 'web-debug', name: '网页调试' },
      { id: 'bookmark-folder', name: '书签' },
    ],
  },
  {
    id: 'other',
    name: '其他',
    children: [
      { id: 'genoffice', name: 'GenOffice', unavailable: '工作台任务接口尚未接入' },
      { id: 'dsh', name: 'DSH', unavailable: '工作台任务接口尚未接入' },
      { id: 'pi', name: 'Pi', unavailable: '工作台任务接口尚未接入' },
    ],
  },
] as const;
/**
 * 类别级（项目）授权：一个类别 id 覆盖其全部资源类型，含当前不存在、以后才出现的对象。
 * 这是「用户主动授权、模型在授权内执行」的主入口；对象级 `resources` 仅作精细补充。
 */
export const ERYA_PROJECT_RESOURCE_TYPES: Record<
  string,
  readonly EryaResourceRef['resourceType'][]
> = {
  'mail-account': ['mail-account'],
  'mail-message': ['mail-message'],
  'mail-draft': ['mail-draft'],
  'mail-attachment': [],
  calendar: ['calendar'],
  notebook: ['notebook', 'notebook-collection', 'notebook-name'],
  note: ['note'],
  'task-list': ['task-list', 'task-item'],
  canvas: ['canvas', 'sticky'],
  workspace: [],
  tab: ['tab'],
  'web-debug': ['web-debug'],
  'bookmark-folder': ['bookmark-folder'],
  genoffice: [],
  dsh: [],
  pi: [],
};
export const ERYA_PROJECT_CATEGORY_IDS = ERYA_PROJECTS.flatMap((g) =>
  g.children.map((c) => c.id as string),
);
/** 该资源是否被任一类别授权覆盖（类别授权不绑定对象版本）。 */
export function projectCovers(
  projects: readonly string[],
  ref: Pick<EryaResourceRef, 'resourceType'>,
): boolean {
  return projects.some((id) => (ERYA_PROJECT_RESOURCE_TYPES[id] ?? []).includes(ref.resourceType));
}
export const eryaPolicyConfigSchema = z
  .object({
    mode: eryaModeSchema,
    resources: z.array(resourceRefSchema).max(600),
    projects: z
      .array(z.string().max(80))
      .max(64)
      .refine((ids) => ids.every((id) => ERYA_PROJECT_CATEGORY_IDS.includes(id)))
      .default([]),
    allowOutbound: z.boolean(),
    preauthorizeBatch: z.boolean(),
  })
  .strict();
export const eryaPolicySnapshotSchema = z
  .object({
    version: z.literal(1),
    revision: z.string().uuid(),
    config: eryaPolicyConfigSchema,
    modelCalls: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    providerEndpoint: z.string().nullable(),
    review: z
      .object({
        decision: z.enum(['approve', 'ask', 'deny']),
        reason: z.string().max(500),
        toolId: z.string(),
        hash: z.string(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export const eryaPolicyCatalogSchema = z
  .array(
    z
      .object({
        category: z.string(),
        label: z.string().max(600),
        resource: resourceRefSchema,
      })
      .strict(),
  )
  .max(600);
export type EryaPolicyConfig = z.infer<typeof eryaPolicyConfigSchema>;
export type EryaPolicySnapshot = z.infer<typeof eryaPolicySnapshotSchema>;
export type EryaPolicyCatalog = z.infer<typeof eryaPolicyCatalogSchema>;
export function policyRefKey(ref: { resourceType: string; resourceId: string }) {
  return ref.resourceType + ':' + ref.resourceId;
}
export function samePolicyRef(
  a: z.infer<typeof resourceRefSchema>,
  b: z.infer<typeof resourceRefSchema>,
) {
  return (
    a.resourceType === b.resourceType &&
    a.resourceId === b.resourceId &&
    a.scope === b.scope &&
    a.resourceRevision === b.resourceRevision
  );
}

/** 通用 CDP 影响范围大于普通网页操作，必须单独授权到当前标签页。 */
export function webDebugRef(tab: EryaResourceRef): EryaResourceRef {
  if (tab.resourceType !== 'tab') throw Error('VALIDATION');
  return {
    resourceType: 'web-debug',
    resourceId: tab.resourceId,
    resourceRevision: tab.resourceRevision,
    scope: tab.scope,
  };
}

/** Business grants cover the selected object until revoked; webpage navigation still requires its original page version. */
export function samePolicyResource(
  a: Parameters<typeof samePolicyRef>[0],
  b: Parameters<typeof samePolicyRef>[0],
) {
  return (
    a.resourceType === b.resourceType &&
    a.resourceId === b.resourceId &&
    a.scope === b.scope &&
    ((a.resourceType !== 'tab' && a.resourceType !== 'web-debug') ||
      a.resourceRevision === b.resourceRevision)
  );
}
