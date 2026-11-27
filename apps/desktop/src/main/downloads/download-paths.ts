import { mkdirSync, existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
const reserved = new Set<string>();
export function safeDownloadFilename(name: string): string {
  const clean =
    (name.replaceAll('\\', '/').split('/').pop() ?? 'download')
      // eslint-disable-next-line no-control-regex -- Windows filename restrictions
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 180) || 'download';
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(clean) ? `_${clean}` : clean;
}
export function reserveDownloadPath(directory: string, filename: string): string {
  mkdirSync(directory, { recursive: true });
  filename = safeDownloadFilename(filename);
  const ext = extname(filename);
  const stem = basename(filename, ext);
  let path = join(directory, filename);
  let suffix = 1;
  while (reserved.has(path.toLowerCase()) || existsSync(path))
    path = join(directory, `${stem} (${suffix++})${ext}`);
  reserved.add(path.toLowerCase());
  return path;
}
export function releaseDownloadPath(path: string): void {
  reserved.delete(path.toLowerCase());
}
