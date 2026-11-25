/** 可信宿主内部调用合同；不作为bookmark IPC暴露。 */
import { z } from 'zod';
import { bookmarkCreateArgsSchema } from '../../shared/erya-contract';
export const approvedBookmarkSchema = z
  .object({
    operationId: z.string().uuid(),
    profileId: z.string().min(1).max(80),
    workspaceId: z.string().min(1).max(80),
    arguments: bookmarkCreateArgsSchema,
  })
  .strict();
export type ApprovedBookmarkCreate = z.infer<typeof approvedBookmarkSchema>;
export const bookmarkReceiptSchema = z
  .object({
    operationId: z.string().uuid(),
    resourceId: z.string().min(1).max(80),
    beforeRevision: z.string().min(1).max(80),
    afterRevision: z.string().min(1).max(80),
  })
  .strict();
export type BookmarkOperationReceipt = z.infer<typeof bookmarkReceiptSchema>;
