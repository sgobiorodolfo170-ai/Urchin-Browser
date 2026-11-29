import { z } from 'zod';

export const journalOwnerSchema = z
  .object({
    profileId: z.string().min(1).max(80),
    workspaceId: z.string().min(1).max(80),
    actorId: z.string().min(1).max(80),
    windowId: z.string().min(1).max(80),
  })
  .strict();
export type JournalOwner = z.infer<typeof journalOwnerSchema>;
