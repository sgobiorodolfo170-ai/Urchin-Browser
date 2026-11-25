import { createHash } from 'node:crypto';
import { noteCreateArgsSchema } from '../../shared/erya-contract';
import type { EryaReceipt } from './runtime';
import type { NotebookDomain } from '../settings/notebook-domain';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
type Args = ReturnType<typeof noteCreateArgsSchema.parse>;
export function createEryaNoteDomain(
  notebooks: NotebookDomain,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner);
  const command = (args: Args, operationId: string) => ({
    action: 'note.create' as const,
    operationId,
    notebookId: args.resource.resourceId,
    expectedSnapshotRevision: args.resource.resourceRevision,
    title: args.title,
    content: args.content,
  });
  const digest = (args: Args) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          owner: { profileId: owner.profileId, workspaceId: owner.workspaceId },
          arguments: args,
        }),
      )
      .digest('hex');
  return {
    resolveNotebook(notebookId: string) {
      try {
        const item = notebooks.listNotebooks(() => true).find((item) => item.id === notebookId);
        return item
          ? {
              ref: {
                resourceType: 'notebook' as const,
                resourceId: item.id,
                scope: 'profile' as const,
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
    async createNote(raw: Args, operationId: string, signal: AbortSignal, authorize: () => void) {
      const args = noteCreateArgsSchema.parse(raw);
      if (signal.aborted) throw Error('CANCELLED');
      await journal.request({
        action: 'prepare',
        intent: { operationId, owner, requestHash: digest(args), resource: args.resource },
      });
      const permitted = () => {
        if (signal.aborted) throw Error('CANCELLED');
        authorize();
        return true;
      };
      const result = notebooks.execute(command(args, operationId), permitted);
      const receipt = {
        operationId,
        resourceId: result.noteId,
        beforeRevision: args.resource.resourceRevision,
        afterRevision: result.noteRevision,
      };
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findNoteReceipt(operationId: string, raw: Args) {
      const args = noteCreateArgsSchema.parse(raw);
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (intent?.requestHash !== digest(args)) return null;
      const result = notebooks.lookup(
        operationId,
        args.resource.resourceId,
        () => true,
        command(args, operationId),
      );
      if (!result) return null;
      const receipt = {
        operationId,
        resourceId: result.noteId,
        beforeRevision: args.resource.resourceRevision,
        afterRevision: result.noteRevision,
      };
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    verifyNote(receipt: EryaReceipt, raw: Args) {
      try {
        const args = noteCreateArgsSchema.parse(raw);
        const result = notebooks.lookup(
          receipt.operationId,
          args.resource.resourceId,
          () => true,
          command(args, receipt.operationId),
        );
        const actual = notebooks.readNote(args.resource.resourceId, receipt.resourceId, () => true);
        return Promise.resolve(
          result?.noteId === receipt.resourceId &&
            result.noteRevision === receipt.afterRevision &&
            receipt.beforeRevision === args.resource.resourceRevision &&
            actual.revision === receipt.afterRevision &&
            actual.note.title === args.title &&
            actual.note.content === args.content,
        );
      } catch {
        return Promise.resolve(false);
      }
    },
  };
}
