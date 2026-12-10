/** 原型工具清单；风险与作用域由可信代码定义，模型不能自填。 */
import type { EryaToolId, EryaProposal } from '../../shared/erya-contract';
import { modelPlanSchema } from '../../shared/erya-contract';
export const ERYA_PROTOTYPE_MANIFEST = Object.freeze([
  Object.freeze({
    toolId: 'mail.read' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'mail.draft.get' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'mail.draft.create' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'mail.draft.update' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'mail.send' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),

  Object.freeze({
    toolId: 'calendar_list_calendars' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_list_events' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_get_event' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_check_conflicts' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_find_free_slots' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_create_event' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_update_event' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'calendar_delete_event' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),

  ...(['notebook.create', 'notebook.rename'] as const).map((toolId) =>
    Object.freeze({
      toolId,
      toolVersion: 1 as const,
      access: 'write' as const,
      scope: 'profile' as const,
      status: 'preview' as const,
    }),
  ),
  ...(
    ['sticky.read', 'sticky.create', 'sticky.update', 'sticky.move', 'sticky.layout'] as const
  ).map((toolId) =>
    Object.freeze({
      toolId,
      toolVersion: 1 as const,
      access: toolId === 'sticky.read' ? ('read' as const) : ('write' as const),
      scope: 'profile' as const,
      status: 'preview' as const,
    }),
  ),
  ...(['task.read', 'task.update', 'task.complete'] as const).map((toolId) =>
    Object.freeze({
      toolId,
      toolVersion: 1 as const,
      access: toolId === 'task.read' ? ('read' as const) : ('write' as const),
      scope: 'profile' as const,
      status: 'preview' as const,
    }),
  ),
  Object.freeze({
    toolId: 'task.create' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'note.read' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'note.update' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'note.create' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
  Object.freeze({
    toolId: 'page.read' as const,
    toolVersion: 1 as const,
    access: 'read' as const,
    scope: 'workspace' as const,
    status: 'preview' as const,
  }),
  ...(
    [
      ['web.observe', 'read'],
      ['web.locate', 'read'],
      ['web.waitFor', 'read'],
      ['web.click', 'write'],
      ['web.fill', 'write'],
      ['web.select', 'write'],
      ['web.scroll', 'read'],
      ['web.handleDialog', 'write'],
      ['web.upload', 'write'],
      ['web.expectDownload', 'write'],
      ['web.submitApproved', 'write'],
      ['web.verify', 'read'],
      ['web.cdp', 'write'],
    ] as const
  ).map(([toolId, access]) =>
    Object.freeze({
      toolId,
      toolVersion: 1 as const,
      access,
      scope: 'workspace' as const,
      status: 'preview' as const,
    }),
  ),
  Object.freeze({
    toolId: 'bookmark.create' as const,
    toolVersion: 1 as const,
    access: 'write' as const,
    scope: 'profile' as const,
    status: 'preview' as const,
  }),
]);
export function toolDefinition(id: EryaToolId) {
  return ERYA_PROTOTYPE_MANIFEST.find((tool) => tool.toolId === id)!;
}
/** Zod创建独立对象，随后摘要绑定该快照；不保留模型可继续修改的参数对象。 */
export function parseEryaModelPlan(raw: unknown): EryaProposal[] {
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > 65536)
    throw new Error('model-plan-too-large');
  return modelPlanSchema.parse(raw).steps;
}
