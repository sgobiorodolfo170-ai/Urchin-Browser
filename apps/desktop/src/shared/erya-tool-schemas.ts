/**
 * 二丫工具 schema 注册表（ALL-02 第 4 步起持续扩展）。
 *
 * - 输入/输出使用既有合同 schema，不另造宽泛参数；
 * - 输出未收敛的只读工具显式标记 open（z.unknown），写工具输出为操作回执；
 * - resourceResolver 只做 schema 级类型/作用域校验，对象存在性由适配器解析。
 */
import { z } from 'zod';
import { calendarToolContracts } from '@urchin/ipc-contract';
import {
  pageReadArgsSchema,
  noteReadArgsSchema,
  taskItemReadArgsSchema,
  stickyReadArgsSchema,
  mailReadArgsSchema,
  mailDraftReadArgsSchema,
  mailDraftCreateArgsSchema,
  mailDraftUpdateArgsSchema,
  mailSendArgsSchema,
  calendarCreateEventArgsSchema,
  calendarUpdateEventArgsSchema,
  calendarDeleteEventArgsSchema,
  notebookCreateArgsSchema,
  notebookRenameArgsSchema,
  noteCreateArgsSchema,
  noteUpdateArgsSchema,
  taskItemCreateArgsSchema,
  taskItemUpdateArgsSchema,
  taskItemCompleteArgsSchema,
  stickyCreateArgsSchema,
  stickyUpdateArgsSchema,
  stickyMoveArgsSchema,
  stickyLayoutArgsSchema,
  bookmarkCreateArgsSchema,
  webObserveArgsSchema,
  webLocateArgsSchema,
  webWaitForArgsSchema,
  webObserveResultSchema,
  webLocateResultSchema,
  webWaitForResultSchema,
  webClickArgsSchema,
  webClickResultSchema,
  webFillArgsSchema,
  webFillResultSchema,
  webSelectArgsSchema,
  webSelectResultSchema,
  webScrollArgsSchema,
  webScrollResultSchema,
  webHandleDialogArgsSchema,
  webHandleDialogResultSchema,
  webUploadArgsSchema,
  webUploadResultSchema,
  webExpectDownloadArgsSchema,
  webExpectDownloadResultSchema,
  webSubmitArgsSchema,
  webSubmitResultSchema,
  webVerifyArgsSchema,
  webVerifyResultSchema,
  webCdpArgsSchema,
  webCdpResultSchema,
  eryaOperationReceiptSchema,
  type EryaResourceRef,
  type EryaToolId,
} from './erya-contract';

export interface EryaToolSchemaDefinition {
  readonly input: z.ZodTypeAny;
  readonly output: z.ZodTypeAny;
  readonly outputStatus: 'defined' | 'open';
  readonly resourceResolver: (ref: EryaResourceRef) => boolean;
}

const pageRef = (ref: EryaResourceRef) => ref.resourceType === 'tab' && ref.scope === 'workspace';
const noteRef = (ref: EryaResourceRef) => ref.resourceType === 'note' && ref.scope === 'profile';
const taskRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'task-item' && ref.scope === 'profile';
const stickyRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'sticky' && ref.scope === 'profile';
const calendarRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'calendar' && ref.scope === 'profile';
const mailMessageRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'mail-message' && ref.scope === 'profile';
const mailSourceRef = (ref: EryaResourceRef) =>
  (ref.resourceType === 'mail-message' || ref.resourceType === 'mail-account') &&
  ref.scope === 'profile';
const mailDraftRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'mail-draft' && ref.scope === 'profile';
const notebookCollectionRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'notebook-collection' && ref.scope === 'profile';
const notebookNameRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'notebook-name' && ref.scope === 'profile';
const notebookRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'notebook' && ref.scope === 'profile';
const taskListRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'task-list' && ref.scope === 'profile';
const canvasRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'canvas' && ref.scope === 'profile';
const bookmarkFolderRef = (ref: EryaResourceRef) =>
  ref.resourceType === 'bookmark-folder' && ref.scope === 'profile';

const openOutput = z.unknown();

export const ERYA_TOOL_SCHEMAS: Partial<Record<EryaToolId, EryaToolSchemaDefinition>> =
  Object.freeze({
    'page.read': {
      input: pageReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: pageRef,
    },
    'web.observe': {
      input: webObserveArgsSchema,
      output: webObserveResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.locate': {
      input: webLocateArgsSchema,
      output: webLocateResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.waitFor': {
      input: webWaitForArgsSchema,
      output: webWaitForResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.click': {
      input: webClickArgsSchema,
      output: webClickResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.fill': {
      input: webFillArgsSchema,
      output: webFillResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.select': {
      input: webSelectArgsSchema,
      output: webSelectResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.scroll': {
      input: webScrollArgsSchema,
      output: webScrollResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.handleDialog': {
      input: webHandleDialogArgsSchema,
      output: webHandleDialogResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.upload': {
      input: webUploadArgsSchema,
      output: webUploadResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.expectDownload': {
      input: webExpectDownloadArgsSchema,
      output: webExpectDownloadResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.submitApproved': {
      input: webSubmitArgsSchema,
      output: webSubmitResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.verify': {
      input: webVerifyArgsSchema,
      output: webVerifyResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'web.cdp': {
      input: webCdpArgsSchema,
      output: webCdpResultSchema,
      outputStatus: 'defined',
      resourceResolver: pageRef,
    },
    'note.read': {
      input: noteReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: noteRef,
    },
    'task.read': {
      input: taskItemReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: taskRef,
    },
    'sticky.read': {
      input: stickyReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: stickyRef,
    },
    'mail.read': {
      input: mailReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: mailMessageRef,
    },
    'mail.draft.get': {
      input: mailDraftReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
      resourceResolver: mailDraftRef,
    },
    'mail.draft.create': {
      input: mailDraftCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: mailSourceRef,
    },
    'mail.draft.update': {
      input: mailDraftUpdateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: mailDraftRef,
    },
    'mail.send': {
      input: mailSendArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: mailDraftRef,
    },
    calendar_create_event: {
      input: calendarCreateEventArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_update_event: {
      input: calendarUpdateEventArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_delete_event: {
      input: calendarDeleteEventArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    'notebook.create': {
      input: notebookCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: notebookCollectionRef,
    },
    'notebook.rename': {
      input: notebookRenameArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: notebookNameRef,
    },
    'note.create': {
      input: noteCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: notebookRef,
    },
    'note.update': {
      input: noteUpdateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: noteRef,
    },
    'task.create': {
      input: taskItemCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: taskListRef,
    },
    'task.update': {
      input: taskItemUpdateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: taskRef,
    },
    'task.complete': {
      input: taskItemCompleteArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: taskRef,
    },
    'sticky.create': {
      input: stickyCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: canvasRef,
    },
    'sticky.update': {
      input: stickyUpdateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: stickyRef,
    },
    'sticky.move': {
      input: stickyMoveArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: stickyRef,
    },
    'sticky.layout': {
      input: stickyLayoutArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: canvasRef,
    },
    'bookmark.create': {
      input: bookmarkCreateArgsSchema,
      output: eryaOperationReceiptSchema,
      outputStatus: 'defined',
      resourceResolver: bookmarkFolderRef,
    },
    calendar_list_calendars: {
      input: calendarToolContracts.calendar_list_calendars.req,
      output: calendarToolContracts.calendar_list_calendars.res,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_list_events: {
      input: calendarToolContracts.calendar_list_events.req,
      output: calendarToolContracts.calendar_list_events.res,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_get_event: {
      input: calendarToolContracts.calendar_get_event.req,
      output: calendarToolContracts.calendar_get_event.res,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_check_conflicts: {
      input: calendarToolContracts.calendar_check_conflicts.req,
      output: calendarToolContracts.calendar_check_conflicts.res,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
    calendar_find_free_slots: {
      input: calendarToolContracts.calendar_find_free_slots.req,
      output: calendarToolContracts.calendar_find_free_slots.res,
      outputStatus: 'defined',
      resourceResolver: calendarRef,
    },
  });

export function getEryaToolSchemaDefinition(toolId: EryaToolId): EryaToolSchemaDefinition | null {
  return ERYA_TOOL_SCHEMAS[toolId] ?? null;
}
