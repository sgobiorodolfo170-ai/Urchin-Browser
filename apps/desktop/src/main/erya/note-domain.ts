import { createHash } from 'node:crypto';
import {
  noteCreateArgsSchema,
  noteUpdateArgsSchema,
  noteReadArgsSchema,
  type EryaProposal,
} from '../../shared/erya-contract';
import { z } from 'zod';
import type { EryaReceipt } from './runtime';
import type { NotebookDomain } from '../settings/notebook-domain';
import { journalOwnerSchema, type JournalOwner, type OperationJournal } from './journal-contract';
type Args = Extract<EryaProposal, { toolId: 'note.create' | 'note.update' }>['arguments'];
const writeArgsSchema = z.union([noteCreateArgsSchema, noteUpdateArgsSchema]);
export function createEryaNoteDomain(
  notebooks: NotebookDomain,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner);
  const notebookId = (args: Args) =>
    'notebookId' in args ? args.notebookId : args.resource.resourceId;
  const command = (args: Args, operationId: string) =>
    'notebookId' in args
      ? {
          action: 'note.update' as const,
          operationId,
          notebookId: args.notebookId,
          noteId: args.resource.resourceId,
          expectedSnapshotRevision: args.expectedSnapshotRevision,
          expectedNoteRevision: args.resource.resourceRevision,
          title: args.title,
          content: args.content,
        }
      : {
          action: 'note.create' as const,
          ...(args.mailSource
            ? { source: { type: 'email' as const, id: args.mailSource.resourceId } }
            : {}),
          operationId,
          notebookId: args.resource.resourceId,
          expectedSnapshotRevision: args.resource.resourceRevision,
          title: args.title,
          content: args.content,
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
  return {
    resolveNote(noteId: string) {
      try {
        const item = notebooks.listNotes(() => true).find((item) => item.id === noteId);
        return item
          ? {
              ref: {
                resourceType: 'note' as const,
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
    readNote(
      raw: Extract<EryaProposal, { toolId: 'note.read' }>['arguments'],
      signal: AbortSignal,
    ) {
      const args = noteReadArgsSchema.parse(raw);
      const actual = notebooks.readNote(
        args.notebookId,
        args.resource.resourceId,
        () => !signal.aborted,
      );
      if (actual.revision !== args.resource.resourceRevision || actual.note.content.length > 16000)
        throw Error('REVISION_CONFLICT');
      return Promise.resolve({ resource: args.resource, text: actual.note.content });
    },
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
      const args = writeArgsSchema.parse(raw);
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
      const args = writeArgsSchema.parse(raw);
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (intent?.requestHash !== digest(args)) return null;
      const result = notebooks.lookup(
        operationId,
        notebookId(args),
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
        const args = writeArgsSchema.parse(raw);
        const result = notebooks.lookup(
          receipt.operationId,
          notebookId(args),
          () => true,
          command(args, receipt.operationId),
        );
        const actual = notebooks.readNote(notebookId(args), receipt.resourceId, () => true);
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
