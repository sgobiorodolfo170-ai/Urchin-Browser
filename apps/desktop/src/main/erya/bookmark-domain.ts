/** 真实书签领域接入基础；仅供可信宿主组装，尚未注册产品IPC。 */
import type { BookmarkManager } from '../bookmarks/bookmark-manager';
import {
  bookmarkRequestHash,
  type SqliteBookmarkPersistence,
} from '../bookmarks/sqlite-persistence';
import { bookmarkCreateArgsSchema } from '../../shared/erya-contract';
import type { EryaPrototypeDomains, EryaReceipt } from './runtime';
import { journalOwnerSchema, type OperationJournal, type JournalOwner } from './journal-contract';
export function createEryaBookmarkDomain(
  manager: BookmarkManager,
  persistence: SqliteBookmarkPersistence,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner);
  const input = (
    args: Parameters<EryaPrototypeDomains['createBookmark']>[0],
    operationId: string,
  ) => ({
    operationId,
    profileId: owner.profileId,
    workspaceId: owner.workspaceId,
    arguments: bookmarkCreateArgsSchema.parse(args),
  });
  return {
    resolveFolder(folderId: string) {
      const revision = persistence.folderRevision(folderId);
      return revision
        ? {
            ref: {
              resourceType: 'bookmark-folder' as const,
              resourceId: folderId,
              scope: 'profile' as const,
              resourceRevision: revision,
            },
            profileId: owner.profileId,
            workspaceId: null,
          }
        : null;
    },
    async createBookmark(
      args: Parameters<EryaPrototypeDomains['createBookmark']>[0],
      operationId: string,
      signal: AbortSignal,
      authorize: () => void,
    ) {
      if (signal.aborted) throw Error('CANCELLED');
      const request = input(args, operationId);
      await journal.request({
        action: 'prepare',
        intent: {
          operationId,
          owner,
          requestHash: bookmarkRequestHash(request),
          resource: request.arguments.resource,
        },
      });
      // worker等待后重新核对可信UI、授权、取消与资源，再同步进入最终SQL CAS。
      if (signal.aborted) throw Error('CANCELLED');
      authorize();
      const receipt = manager.createApproved(request);
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findBookmarkReceipt(operationId: string) {
      const [intent] = await journal.request({ action: 'get', owner, operationId });
      if (!intent) return null;
      const record = persistence.findReceipt(owner.profileId, owner.workspaceId, operationId);
      if (record?.requestHash !== intent.requestHash) return null;
      await journal.request({ action: 'commit', owner, operationId, receipt: record.receipt });
      return record.receipt;
    },
    verifyBookmark(
      receipt: EryaReceipt,
      args: Parameters<EryaPrototypeDomains['createBookmark']>[0],
    ) {
      return Promise.resolve(persistence.verify(input(args, receipt.operationId), receipt));
    },
  };
}
