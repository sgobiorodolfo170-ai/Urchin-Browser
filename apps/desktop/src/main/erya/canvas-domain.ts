import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  stickyCreateArgsSchema,
  stickyUpdateArgsSchema,
  stickyMoveArgsSchema,
  stickyReadArgsSchema,
  stickyLayoutArgsSchema,
  type EryaProposal,
} from '../../shared/erya-contract';
import type { NotebookDomain } from '../settings/notebook-domain';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
import type { EryaReceipt } from './runtime';
type Args = Extract<
  EryaProposal,
  { toolId: 'sticky.create' | 'sticky.update' | 'sticky.move' | 'sticky.layout' }
>['arguments'];
const writeArgs = z.union([
  stickyCreateArgsSchema,
  stickyUpdateArgsSchema,
  stickyMoveArgsSchema,
  stickyLayoutArgsSchema,
]);
/** 文字画布领域适配器：不读取媒体路径，未知结果只核查原回执。 */
export function createEryaCanvasDomain(
  notebooks: NotebookDomain,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner),
    api = notebooks.collaboration;
  const parentId = (args: Args) =>
    'notebookId' in args ? args.notebookId : args.resource.resourceId;
  const command = (args: Args, operationId: string) =>
    'items' in args
      ? {
          action: 'sticky.layout' as const,
          operationId,
          notebookId: args.resource.resourceId,
          expectedSnapshotRevision: args.resource.resourceRevision,
          items: args.items.map((item) => ({
            resourceId: item.resource.resourceId,
            expectedResourceRevision: item.resource.resourceRevision,
            x: item.x,
            y: item.y,
          })),
        }
      : 'notebookId' in args
        ? {
            action: 'text' in args ? ('sticky.update' as const) : ('sticky.move' as const),
            operationId,
            notebookId: args.notebookId,
            resourceId: args.resource.resourceId,
            expectedSnapshotRevision: args.expectedSnapshotRevision,
            expectedResourceRevision: args.resource.resourceRevision,
            ...('text' in args ? { text: args.text } : { x: args.x, y: args.y }),
          }
        : {
            action: 'sticky.create' as const,
            operationId,
            notebookId: args.resource.resourceId,
            expectedSnapshotRevision: args.resource.resourceRevision,
            text: args.text,
            x: args.x,
            y: args.y,
            width: args.width,
            height: args.height,
            color: args.color,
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
    resolveCanvas(id: string) {
      try {
        const item = notebooks.listNotebooks(() => true).find((item) => item.id === id);
        return item
          ? {
              ref: {
                resourceType: 'canvas' as const,
                scope: 'profile' as const,
                resourceId: id,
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
    resolveSticky(id: string) {
      try {
        const item = api.listStickies(() => true).find((item) => item.id === id && !item.media);
        return item
          ? {
              ref: {
                resourceType: 'sticky' as const,
                scope: 'profile' as const,
                resourceId: id,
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
    readSticky(
      raw: Extract<EryaProposal, { toolId: 'sticky.read' }>['arguments'],
      signal: AbortSignal,
    ) {
      const args = stickyReadArgsSchema.parse(raw),
        item = api.readSelection(
          args.notebookId,
          [],
          [args.resource.resourceId],
          () => !signal.aborted,
        ).stickies[0]!;
      if (item.media || item.revision !== args.resource.resourceRevision)
        throw Error('REVISION_CONFLICT');
      return Promise.resolve({ resource: args.resource, text: item.text });
    },
    async writeSticky(raw: Args, operationId: string, signal: AbortSignal, authorize: () => void) {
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
    async findStickyReceipt(operationId: string, raw: Args) {
      const args = writeArgs.parse(raw),
        [intent] = await journal.request({ action: 'get', owner, operationId });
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
    verifySticky(receipt: EryaReceipt, raw: Args) {
      try {
        const args = writeArgs.parse(raw),
          result = api.verify(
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
