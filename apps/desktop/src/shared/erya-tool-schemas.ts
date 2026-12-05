/**
 * 二丫工具 schema 注册表（ALL-02 第 4 步）。
 *
 * 首批只读 E 批工具：页面、笔记、任务、便签与日历只读。
 * - 输入/输出使用既有合同 schema，不另造宽泛参数；
 * - 输出未收敛的工具显式标记 open（z.unknown），不伪装成已定义结果；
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

const openOutput = z.unknown();

export const ERYA_TOOL_SCHEMAS: Partial<Record<EryaToolId, EryaToolSchemaDefinition>> =
  Object.freeze({
    'page.read': {
      input: pageReadArgsSchema,
      output: openOutput,
      outputStatus: 'open',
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
