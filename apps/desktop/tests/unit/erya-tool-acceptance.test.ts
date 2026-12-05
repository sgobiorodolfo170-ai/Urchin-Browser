import { describe, expect, it } from 'vitest';
import { isEryaWriteTool } from '../../src/shared/erya-contract';
import { getEryaCapabilities } from '../../src/shared/erya-tool-registry';
import { getEryaToolSchemaDefinition } from '../../src/shared/erya-tool-schemas';

const tabRef = {
  resourceType: 'tab' as const,
  resourceId: 'tab-1',
  resourceRevision: 'rev-1',
  scope: 'workspace' as const,
};
const noteRef = {
  resourceType: 'note' as const,
  resourceId: 'note-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const taskRef = {
  resourceType: 'task-item' as const,
  resourceId: 'task-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const stickyRef = {
  resourceType: 'sticky' as const,
  resourceId: 'sticky-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const calendarRef = {
  resourceType: 'calendar' as const,
  resourceId: 'cal-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const mailMessageRef = {
  resourceType: 'mail-message' as const,
  resourceId: 'mail-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const mailDraftRef = {
  resourceType: 'mail-draft' as const,
  resourceId: 'draft-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const draftInput = {
  to: ['recipient@example.invalid'],
  subject: '合成主题',
  text: '合成正文',
};
const calendarEventInput = {
  calendarId: 'cal-1',
  title: '合成日程',
  timeZone: 'UTC',
  startAt: '2026-12-05T09:00:00.000Z',
  endAt: '2026-12-05T10:00:00.000Z',
};
const notebookCollectionRef = {
  resourceType: 'notebook-collection' as const,
  resourceId: 'notebooks-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const notebookNameRef = {
  resourceType: 'notebook-name' as const,
  resourceId: 'nb-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const notebookRef = {
  resourceType: 'notebook' as const,
  resourceId: 'nb-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};
const taskListRef = {
  resourceType: 'task-list' as const,
  resourceId: 'nb-1',
  resourceRevision: 'rev-1',
  scope: 'profile' as const,
};

describe('首批只读工具验收矩阵', () => {
  const domainCases = [
    { toolId: 'page.read' as const, args: { resource: tabRef }, ref: tabRef, wrong: noteRef },
    {
      toolId: 'note.read' as const,
      args: { resource: noteRef, notebookId: 'nb-1' },
      ref: noteRef,
      wrong: tabRef,
    },
    {
      toolId: 'task.read' as const,
      args: { resource: taskRef, notebookId: 'nb-1' },
      ref: taskRef,
      wrong: noteRef,
    },
    {
      toolId: 'sticky.read' as const,
      args: { resource: stickyRef, notebookId: 'nb-1' },
      ref: stickyRef,
      wrong: taskRef,
    },
    {
      toolId: 'mail.read' as const,
      args: { resource: mailMessageRef },
      ref: mailMessageRef,
      wrong: mailDraftRef,
    },
    {
      toolId: 'mail.draft.get' as const,
      args: { resource: mailDraftRef },
      ref: mailDraftRef,
      wrong: mailMessageRef,
    },
  ];

  for (const item of domainCases) {
    it(`${item.toolId}：schema 接收合法参数并拒绝空参数/错误资源`, () => {
      const schema = getEryaToolSchemaDefinition(item.toolId);
      expect(schema).not.toBeNull();
      expect(schema!.input.safeParse(item.args).success).toBe(true);
      expect(schema!.input.safeParse({}).success).toBe(false);
      expect(schema!.resourceResolver(item.ref)).toBe(true);
      expect(schema!.resourceResolver(item.wrong)).toBe(false);
      expect(isEryaWriteTool(item.toolId)).toBe(false);
    });
  }

  const calendarCases = [
    'calendar_list_calendars',
    'calendar_list_events',
    'calendar_get_event',
    'calendar_check_conflicts',
    'calendar_find_free_slots',
  ] as const;

  for (const toolId of calendarCases) {
    it(`${toolId}：拒绝空参数、要求日历资源且保持只读`, () => {
      const schema = getEryaToolSchemaDefinition(toolId);
      expect(schema).not.toBeNull();
      expect(schema!.input.safeParse({}).success).toBe(toolId === 'calendar_list_calendars');
      expect(schema!.resourceResolver(calendarRef)).toBe(true);
      expect(schema!.resourceResolver(noteRef)).toBe(false);
      expect(isEryaWriteTool(toolId)).toBe(false);
    });
  }

  const mailWriteCases = [
    {
      toolId: 'mail.draft.create' as const,
      args: { resource: mailMessageRef, draft: draftInput },
      ref: mailMessageRef,
      wrong: mailDraftRef,
    },
    {
      toolId: 'mail.draft.update' as const,
      args: { resource: mailDraftRef, draft: draftInput },
      ref: mailDraftRef,
      wrong: mailMessageRef,
    },
    {
      toolId: 'mail.send' as const,
      args: { resource: mailDraftRef },
      ref: mailDraftRef,
      wrong: mailMessageRef,
    },
  ];

  for (const item of mailWriteCases) {
    it(`${item.toolId}：schema 接收合法参数、要求匹配资源且保持写边界`, () => {
      const schema = getEryaToolSchemaDefinition(item.toolId);
      expect(schema).not.toBeNull();
      expect(schema!.input.safeParse(item.args).success).toBe(true);
      expect(schema!.input.safeParse({}).success).toBe(false);
      expect(schema!.resourceResolver(item.ref)).toBe(true);
      expect(schema!.resourceResolver(item.wrong)).toBe(false);
      expect(schema!.outputStatus).toBe('defined');
      expect(isEryaWriteTool(item.toolId)).toBe(true);
    });
  }

  const calendarWriteCases = [
    {
      toolId: 'calendar_create_event' as const,
      args: { resource: calendarRef, request: { event: calendarEventInput } },
      ref: calendarRef,
      wrong: noteRef,
    },
    {
      toolId: 'calendar_update_event' as const,
      args: {
        resource: calendarRef,
        request: { eventId: 'event-1', expectedVersion: 1, event: calendarEventInput },
      },
      ref: calendarRef,
      wrong: noteRef,
    },
    {
      toolId: 'calendar_delete_event' as const,
      args: {
        resource: calendarRef,
        request: { eventId: 'event-1', expectedVersion: 1 },
      },
      ref: calendarRef,
      wrong: noteRef,
    },
  ];

  for (const item of calendarWriteCases) {
    it(`${item.toolId}：schema 接收合法参数、要求日历资源且保持写边界`, () => {
      const schema = getEryaToolSchemaDefinition(item.toolId);
      expect(schema).not.toBeNull();
      expect(schema!.input.safeParse(item.args).success).toBe(true);
      expect(schema!.input.safeParse({}).success).toBe(false);
      expect(schema!.resourceResolver(item.ref)).toBe(true);
      expect(schema!.resourceResolver(item.wrong)).toBe(false);
      expect(schema!.outputStatus).toBe('defined');
      expect(isEryaWriteTool(item.toolId)).toBe(true);
    });
  }

  const documentWriteCases = [
    {
      toolId: 'notebook.create' as const,
      args: { resource: notebookCollectionRef, name: '合成笔记本' },
      ref: notebookCollectionRef,
      wrong: notebookNameRef,
    },
    {
      toolId: 'notebook.rename' as const,
      args: { resource: notebookNameRef, name: '重命名笔记本' },
      ref: notebookNameRef,
      wrong: notebookCollectionRef,
    },
    {
      toolId: 'note.create' as const,
      args: { resource: notebookRef, title: '合成笔记', content: '正文' },
      ref: notebookRef,
      wrong: noteRef,
    },
    {
      toolId: 'note.update' as const,
      args: {
        resource: noteRef,
        notebookId: 'nb-1',
        expectedSnapshotRevision: 'a'.repeat(64),
        title: '合成笔记',
        content: '更新正文',
      },
      ref: noteRef,
      wrong: notebookRef,
    },
    {
      toolId: 'task.create' as const,
      args: { resource: taskListRef, text: '合成任务' },
      ref: taskListRef,
      wrong: taskRef,
    },
    {
      toolId: 'task.update' as const,
      args: {
        resource: taskRef,
        notebookId: 'nb-1',
        expectedSnapshotRevision: 'b'.repeat(64),
        text: '更新任务',
      },
      ref: taskRef,
      wrong: noteRef,
    },
    {
      toolId: 'task.complete' as const,
      args: {
        resource: taskRef,
        notebookId: 'nb-1',
        expectedSnapshotRevision: 'b'.repeat(64),
        done: true,
      },
      ref: taskRef,
      wrong: noteRef,
    },
  ];

  for (const item of documentWriteCases) {
    it(`${item.toolId}：schema 接收合法参数、要求匹配资源且保持写边界`, () => {
      const schema = getEryaToolSchemaDefinition(item.toolId);
      expect(schema).not.toBeNull();
      expect(schema!.input.safeParse(item.args).success).toBe(true);
      expect(schema!.input.safeParse({}).success).toBe(false);
      expect(schema!.resourceResolver(item.ref)).toBe(true);
      expect(schema!.resourceResolver(item.wrong)).toBe(false);
      expect(schema!.outputStatus).toBe('defined');
      expect(isEryaWriteTool(item.toolId)).toBe(true);
    });
  }

  it('运行验收通过的工具标记可用，未验收写工具保持 pending', () => {
    const capabilities = getEryaCapabilities();
    for (const toolId of [
      'page.read',
      'note.read',
      'task.read',
      'sticky.read',
      'mail.read',
      'mail.draft.get',
      'mail.draft.create',
      'mail.draft.update',
      'mail.send',
      ...calendarCases,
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
    ]) {
      const capability = capabilities.find((item) => item.toolId === toolId);
      expect(capability?.verificationStatus).toBe('verified');
      expect(capability?.available).toBe(true);
      expect(capability?.unavailableReason).toBeNull();
    }
    const pending = capabilities.find((item) => item.toolId === 'sticky.create');
    expect(pending?.verificationStatus).toBe('pending');
    expect(pending?.available).toBe(false);
    expect(pending?.unavailableReason).toBe('not-verified');
  });
});
