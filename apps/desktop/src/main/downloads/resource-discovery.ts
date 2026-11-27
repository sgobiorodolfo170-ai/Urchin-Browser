import { createHash } from 'node:crypto';
import type { PageResource } from '@urchin/ipc-contract';

const EXTENSIONS: Record<PageResource['category'], string[]> = {
  video: ['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'm3u8', 'mpd', 'flv', 'ts'],
  picture: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico', 'heic'],
  music: ['mp3', 'm4a', 'aac', 'ogg', 'wav', 'flac', 'opus', 'wma'],
  app: ['exe', 'msi', 'msix', 'apk', 'dmg', 'pkg', 'deb', 'rpm', 'appx'],
  documents: [
    'pdf',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'txt',
    'md',
    'csv',
    'epub',
    'rtf',
    'odt',
  ],
  other: [],
};
export function classifyResource(name: string, mime = ''): PageResource['category'] {
  const ext = name.split(/[?#]/)[0]?.split('.').pop()?.toLowerCase() ?? '';
  for (const [category, extensions] of Object.entries(EXTENSIONS)) {
    if (extensions.includes(ext)) return category as PageResource['category'];
  }
  if (/mpegurl|dash\+xml/i.test(mime)) return 'video';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'picture';
  if (mime.startsWith('audio/')) return 'music';
  if (/pdf|document|text\/|spreadsheet|presentation/.test(mime)) return 'documents';
  return 'other';
}
export function normalizeResources(raw: unknown[]): PageResource[] {
  const found = new Map<string, PageResource>();
  for (const value of raw) {
    if (!value || typeof value !== 'object') continue;
    const r = value as Record<string, unknown>;
    if (typeof r.url !== 'string' || r.url.length > 16384) continue;
    let url: URL;
    try {
      url = new URL(r.url);
    } catch {
      continue;
    }
    if (!['http:', 'https:', 'blob:'].includes(url.protocol) || url.username || url.password)
      continue;
    if (
      url.protocol === 'blob:' &&
      (!/^blob:https?:\/\//i.test(url.href) || r.kind === 'performance')
    )
      continue;
    url.hash = '';
    const key = url.href;
    if (found.has(key)) continue;
    let filename = url.pathname.split('/').pop() ?? 'resource';
    try {
      filename = decodeURIComponent(filename);
    } catch {
      /* malformed escape */
    }
    const category = classifyResource(filename, typeof r.mime === 'string' ? r.mime : '');
    const hint = r.kind;
    const actual =
      (category === 'other' || (hint === 'music' && /mpegurl|dash\+xml/i.test(String(r.mime)))) &&
      (hint === 'video' || hint === 'music' || hint === 'picture')
        ? hint
        : category;
    if (r.kind === 'performance' && category === 'other') continue;
    const thumb =
      typeof r.thumbnail === 'string' && /^https?:\/\//i.test(r.thumbnail)
        ? r.thumbnail.slice(0, 16384)
        : undefined;
    found.set(key, {
      id: createHash('sha256').update(key).digest('hex'),
      url: key,
      name: (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : filename).slice(0, 500),
      category: actual,
      thumbnail: actual === 'picture' ? key : thumb,
      stream: /\.(m3u8|mpd)(?:$|[?#])/i.test(key) || /mpegurl|dash\+xml/i.test(String(r.mime)),
    });
    if (found.size >= 2000) break;
  }
  return [...found.values()];
}

/** Runs inside each frame. Bounded traversal includes lazy images and open shadow roots. */
export const RESOURCE_SCAN_SCRIPT = String.raw`(async () => {
  const rows = [];
  const add = (url, kind, name = '', thumbnail = '', mime = '') => {
    if (!url || rows.length >= 4000) return;
    try { rows.push({url: new URL(url, document.baseURI).href, kind, name, thumbnail, mime}); } catch {}
  };
  const roots = [document];
  let visited = 0;
  while (roots.length && visited < 20000) {
    const root = roots.shift();
    for (const el of root.querySelectorAll('*')) {
      if (++visited > 20000) break;
      if (el.shadowRoot) roots.push(el.shadowRoot);
      const tag = el.tagName.toLowerCase();
      if (tag === 'img') {
        add(el.currentSrc || el.src || el.dataset.src, 'picture', el.alt || el.title);
        if (el.dataset.src) add(el.dataset.src, 'picture', el.alt);
        for (const part of (el.srcset || '').split(',')) add(part.trim().split(/\s+/)[0], 'picture', el.alt);
      }
      if (tag === 'video' || tag === 'audio') add(el.currentSrc || el.src, tag === 'audio' ? 'music' : 'video', el.title, el.poster);
      if (tag === 'source') add(el.src, el.parentElement?.tagName === 'AUDIO' ? 'music' : el.parentElement?.tagName === 'PICTURE' ? 'picture' : 'video', '', '', el.type);
      if (tag === 'a' && (el.hasAttribute('download') || /\.(mp4|webm|mkv|mov|m3u8|mpd|mp3|m4a|wav|flac|ogg|jpg|jpeg|png|gif|webp|svg|avif|pdf|docx?|xlsx?|pptx?|txt|csv|epub|exe|msi|apk|dmg|zip|7z|rar|gz|tar|iso)(?:$|[?#])/i.test(el.href))) add(el.href, 'link', el.getAttribute('download') || el.textContent);
    }
  }
  for (const entry of performance.getEntriesByType('resource').slice(-2000)) add(entry.name, 'performance');
  const blobs = [...new Set(rows.filter((r) => r.url.startsWith('blob:')).map((r) => r.url))].slice(0, 100);
  const valid = new Map();
  await Promise.all(blobs.map(async (url) => {
    try { const response = await fetch(url, {signal: AbortSignal.timeout(3000)}); if (response.ok) valid.set(url, response.headers.get('content-type') || ''); await response.body?.cancel(); } catch {}
  }));
  return rows.filter((r) => !r.url.startsWith('blob:') || valid.has(r.url)).map((r) => r.url.startsWith('blob:') ? {...r, mime: valid.get(r.url)} : r);
})()`;
