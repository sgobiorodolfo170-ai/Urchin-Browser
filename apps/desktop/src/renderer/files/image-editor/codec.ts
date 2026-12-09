/**
 * 图片编解码辅助（纯函数）
 *
 * 二进制经 base64 过 IPC（契约层只认 JSON 可序列化值），
 * 这里负责两端转换与导出格式映射。
 */
import type { ImageExportFormat } from '@urchin/ipc-contract';

/** base64 → 字节。 */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 字节 → base64（分块拼接，避免大数组一次性 apply 爆调用栈）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const chunk = bytes.subarray(i, i + CHUNK);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/** 导出格式 → canvas.toBlob 的 MIME。 */
export function exportMime(format: ImageExportFormat): string {
  return format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
}

/** 导出格式 → 文件扩展名（jpeg 用 jpg，与 Windows 惯例一致）。 */
export function exportExtension(format: ImageExportFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}

/**
 * 另存默认文件名：`<原名>-edited.<ext>`。
 * 不覆盖原图是默认安全姿势——用户要覆盖得显式点「保存」。
 */
export function suggestExportName(originalName: string, format: ImageExportFormat): string {
  const dot = originalName.lastIndexOf('.');
  const base = dot > 0 ? originalName.slice(0, dot) : originalName;
  return `${base}-edited.${exportExtension(format)}`;
}

/** 原图扩展名 → 导出格式（未知扩展名回退 png，无损）。 */
export function formatFromFileName(name: string): ImageExportFormat {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  if (ext === 'webp') return 'webp';
  return 'png';
}
