import { z } from 'zod';
export const ERYA_ATTACHMENT_LIMIT = 20 * 1024 * 1024;
export const eryaAttachmentSchema = z
  .object({
    name: z.string().min(1).max(255),
    kind: z.enum(['text', 'image']),
    content: z.string().max(28 * 1024 * 1024),
  })
  .strict()
  .superRefine((file, ctx) => {
    if (
      file.kind === 'image' &&
      !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(file.content)
    )
      ctx.addIssue({ code: 'custom', message: '无效图片附件' });
    if (file.kind === 'text' && file.content.length > 200000)
      ctx.addIssue({ code: 'custom', message: '文本附件最多20万字符' });
  });
export type EryaAttachment = z.infer<typeof eryaAttachmentSchema>;
export const eryaAttachmentsSchema = z
  .array(eryaAttachmentSchema)
  .max(10)
  .refine(
    (files) =>
      files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0) <= 28 * 1024 * 1024,
    '附件总量过大',
  );
