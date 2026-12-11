/**
 * file-viewer 标签图标分类
 *
 * 职责：从 urchin://file-viewer 标签 URL 推出标签图标类别：
 * - ?dir= 目录浏览 → 文件夹
 * - ?path= 文件查看 → 按扩展名分：图片 / 音乐 / 视频 / 文档（文档带格式名徽标）
 *
 * 为什么在渲染层单独维护扩展名集合：kind 分类的真源是主进程
 * main/files/file-kind.ts（渲染层不能导入主进程模块）。这里只决定「图标」：
 * 未知扩展名一律落到文档徽标并直接显示扩展名，新格式不会丢图标；
 * 媒体集合与其保持同步即可（漏同步只会让新格式显示为格式徽标）。
 */
import { extOf } from '../../shared/file-routing';

export type FileTabIcon =
  | { readonly type: 'image' }
  | { readonly type: 'audio' }
  | { readonly type: 'video' }
  | { readonly type: 'folder' }
  | { readonly type: 'document'; readonly label: string };

/** 图片扩展名（与 file-kind.ts 的 image 分类同步）。 */
const IMAGE_EXTS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'bmp',
  'ico',
  'avif',
  'apng',
]);

/** 音乐扩展名（与 file-kind.ts 的 audio 分类同步）。 */
const AUDIO_EXTS: ReadonlySet<string> = new Set([
  'mp3',
  'wav',
  'ogg',
  'oga',
  'm4a',
  'flac',
  'aac',
  'opus',
  'wma',
  'mid',
  'midi',
]);

/** 视频扩展名（与 file-kind.ts 的 video 分类同步）。 */
const VIDEO_EXTS: ReadonlySet<string> = new Set([
  'mp4',
  'm4v',
  'webm',
  'ogv',
  'mov',
  'mpg',
  'mpeg',
  '3gp',
  'mkv',
  'avi',
]);

/** 过长扩展名的短标签（徽标最多 5 个字符）。 */
const EXT_LABELS: Readonly<Record<string, string>> = {
  markdown: 'MD',
  mhtml: 'MHT',
  mht: 'MHT',
};

/** 文档徽标文案：扩展名大写；无扩展名显示 FILE。 */
export function documentLabel(ext: string): string {
  if (!ext) return 'FILE';
  return (EXT_LABELS[ext] ?? ext).toUpperCase().slice(0, 5);
}

/**
 * 解析 file-viewer 标签的图标类别。
 *
 * @param url 标签 URL（urchin://file-viewer/?path=... 或 ?dir=...）
 * @returns 图标类别；非 file-viewer URL 返回 null
 */
export function fileTabIcon(url: string): FileTabIcon | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'file-viewer') return null;
  const path = parsed.searchParams.get('path');
  const dir = parsed.searchParams.get('dir');
  if (dir !== null && path === null) return { type: 'folder' };
  if (path === null) return null;
  const ext = extOf(path);
  if (IMAGE_EXTS.has(ext)) return { type: 'image' };
  if (AUDIO_EXTS.has(ext)) return { type: 'audio' };
  if (VIDEO_EXTS.has(ext)) return { type: 'video' };
  return { type: 'document', label: documentLabel(ext) };
}
