/** 可信宿主内部调用合同；不作为bookmark IPC暴露。 */
import { z } from 'zod';
import { bookmarkCreateArgsSchema, eryaOperationReceiptSchema } from '../../shared/erya-contract';
export const approvedBookmarkSchema = z
  .object({
    operationId: z.string().uuid(),
    profileId: z.string().min(1).max(80),
    workspaceId: z.string().min(1).max(80),
    arguments: bookmarkCreateArgsSchema,
  })
  .strict();
export type ApprovedBookmarkCreate = z.infer<typeof approvedBookmarkSchema>;
/** 回执形状由共享合同单一维护；书签域沿用历史导出名。 */
export const bookmarkReceiptSchema = eryaOperationReceiptSchema;
export type BookmarkOperationReceipt = z.infer<typeof bookmarkReceiptSchema>;
