import { createHash } from 'node:crypto';
import {
  taskItemCreateArgsSchema,
  taskItemReadArgsSchema,
  taskItemUpdateArgsSchema,
  taskItemCompleteArgsSchema,
  type EryaProposal,
} from '../../shared/erya-contract';
import { z } from 'zod';
import type { NotebookDomain } from '../settings/notebook-domain';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
import type { EryaReceipt } from './runtime';
type Args = Extract<
  EryaProposal,
  { toolId: 'task.create' | 'task.update' | 'task.complete' }
>['arguments'];
const writeArgs = z.union([
  taskItemCreateArgsSchema,
  taskItemUpdateArgsSchema,
  taskItemCompleteArgsSchema,
]);
/** 单条清单任务：可信宿主授权、日志准备、最终CAS和原回执回读。 */
export function createEryaTaskDomain(
  notebooks: NotebookDomain,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner),
    api = notebooks.collaboration;
  const parentId = (args: Args) =>
    'notebookId' in args ? args.notebookId : args.resource.resourceId;
  const command = (args: Args, operationId: string) =>
    'notebookId' in args
      ? {
          action: 'done' in args ? ('task.complete' as const) : ('task.update' as const),
          operationId,
          notebookId: args.notebookId,
          resourceId: args.resource.resourceId,
          expectedSnapshotRevision: args.expectedSnapshotRevision,
          expectedResourceRevision: args.resource.resourceRevision,
          ...('done' in args ? { done: args.done } : { text: args.text }),
        }
      : {
          action: 'task.create' as const,
          ...(args.mailSource
            ? { source: { type: 'email' as const, id: args.mailSource.resourceId } }
            : {}),
          operationId,
          notebookId: args.resource.resourceId,
          expectedSnapshotRevision: args.resource.resourceRevision,
          text: args.text,
        };
  const digest = (args: Args) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          owner: { profileId: owner.profileId, workspaceId: owner.workspaceId },
          arguments: args,
        }),
      )
      .digest('hex');
  const receiptFor = (
    args: Args,
    result: { operationId: string; resourceId: string; resourceRevision: string },
  ) => ({
    operationId: result.operationId,
    resourceId: result.resourceId,
    beforeRevision: args.resource.resourceRevision,
    afterRevision: result.resourceRevision,
  });
  return {
    resolveTaskItem(id: string) {
      try {
        const item = api.listTaskItems(() => true).find((item) => item.id === id);
        return item
          ? {
              ref: {
                resourceType: 'task-item' as const,
                scope: 'profile' as const,
                resourceId: item.id,
                resourceRevision: item.revision,
              },
              profileId: owner.profileId,
              workspaceId: null,
            }
          : null;
      } catch {
        return null;
      }
    },
    readTaskItem(
      raw: Extract<EryaProposal, { toolId: 'task.read' }>['arguments'],
      signal: AbortSignal,
    ) {
      const args = taskItemReadArgsSchema.parse(raw),
        selected = api.readSelection(
          args.notebookId,
          [args.resource.resourceId],
          [],
          () => !signal.aborted,
        );
      const item = selected.tasks[0]!;
      if (item.revision !== args.resource.resourceRevision) throw Error('REVISION_CONFLICT');
      return Promise.resolve({ resource: args.resource, text: item.text });
    },
    resolveTaskList(id: string) {
      try {
        const item = notebooks.listNotebooks(() => true).find((item) => item.id === id);
        return item
          ? {
              ref: {
                resourceType: 'task-list' as const,
                scope: 'profile' as const,
                resourceId: item.id,
                resourceRevision: item.revision,
              },
              profileId: owner.profileId,
              workspaceId: null,
            }
          : null;
      } catch {
        return null;
      }
    },
    async createTaskItem(
      raw: Args,
      operationId: string,
      signal: AbortSignal,
      authorize: () => void,
    ) {
      const args = writeArgs.parse(raw);
      if (signal.aborted) throw Error('CANCELLED');
      await journal.request({
        action: 'prepare',
        intent: { operationId, owner, requestHash: digest(args), resource: args.resource },
      });
      const result = api.execute(command(args, operationId), () => {
        if (signal.aborted) throw Error('CANCELLED');
        authorize();
        return true;
      });
      const receipt = receiptFor(args, result);
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findTaskItemReceipt(operationId: string, raw: Args) {
      const args = writeArgs.parse(raw);
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (intent?.requestHash !== digest(args)) return null;
      const result = api.lookup(
        operationId,
        parentId(args),
        () => true,
        command(args, operationId),
      );
      if (!result) return null;
      const receipt = receiptFor(args, result);
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    verifyTaskItem(receipt: EryaReceipt, raw: Args) {
      try {
        const args = writeArgs.parse(raw);
        const result = api.verify(
          receipt.operationId,
          parentId(args),
          command(args, receipt.operationId),
          () => true,
        );
        return Promise.resolve(
          result.verified &&
            result.receipt?.resourceId === receipt.resourceId &&
            result.receipt.resourceRevision === receipt.afterRevision &&
            receipt.beforeRevision === args.resource.resourceRevision,
        );
      } catch {
        return Promise.resolve(false);
      }
    },
  };
}
