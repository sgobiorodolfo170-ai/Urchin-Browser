import { createHash } from 'node:crypto';
import type { PageResource } from '@urchin/ipc-contract';
import type { NamedResource } from './resource-transfer';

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

/** Windows 文件名非法字符；批量套图命名前先清洗页面标题。 */
// eslint-disable-next-line no-control-regex -- Windows filename restrictions
const TITLE_ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 套图扩展名推导：优先资源名，其次 URL 路径，blob 与无扩展名地址按主流图片格式兜底。 */
function resourceExt(resource: PageResource): string {
  const fromName = /\.([a-z]{1,5})$/i.exec(resource.name.trim())?.[1];
  if (fromName) return fromName.toLowerCase();
  if (!resource.url.startsWith('blob:')) {
    try {
      const fromUrl = /\.([a-z]{1,5})$/i.exec(new URL(resource.url).pathname)?.[1];
      if (fromUrl) return fromUrl.toLowerCase();
    } catch {
      /* URL 已过 zod 校验，防御解析失败 */
    }
  }
  return 'jpg';
}

/** 从各框架的 document.title 探测结果中取首个非空标题：主框架优先，子框架（含临时内嵌页）兜底。 */
export function pickPageTitle(values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/** 无标题时的套图命名兜底：本地日期 + 时间（精确到秒），末尾下划线用于分隔后续序号，如 2026-11-28_205032_。 */
function fallbackStem(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_`;
}

/**
 * 批量套图命名：页面标题 + 两位序号（01、02…，超过 99 自然进位）。
 * 标题来自快照（主框架或页面内临时网页/iframe），清洗后仍为空时兜底「日期_时分秒」+ 序号。
 * 仅改写图片类资源的落盘名（saveAs），其余资源保持原命名行为；不改 id，选择与去重不受影响。
 * 同标题跨批次由 reserveDownloadPath 的既有碰撞后缀兜底。
 */
export function galleryBatchRename(
  title: string,
  resources: PageResource[],
  now: Date = new Date(),
): NamedResource[] {
  const stem =
    title.replace(TITLE_ILLEGAL, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || fallbackStem(now);
  let sequence = 0;
  return resources.map((resource) => {
    if (resource.category !== 'picture') return resource;
    sequence++;
    return {
      ...resource,
      saveAs: `${stem}${String(sequence).padStart(2, '0')}.${resourceExt(resource)}`,
    };
  });
}
export function resourceIdentity(value: string): string {
  const url = new URL(value);
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|_t|timestamp|cachebust|width|height|w|h|quality|q)$/i.test(name))
      url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url.href;
}
/** Session-only, origin-scoped deduplication. Re-scanning the same page keeps its resources visible. */
export class ResourceHistory {
  private sites = new Map<string, Map<string, string>>();
  clean(page: string, resources: PageResource[]): PageResource[] {
    const origin = new URL(page).origin;
    let seen = this.sites.get(origin);
    if (!seen) {
      if (this.sites.size >= 20) this.sites.delete(this.sites.keys().next().value!);
      seen = new Map();
      this.sites.set(origin, seen);
    }
    return resources.map((resource) => {
      const previous = seen.get(resource.id);
      if (!resource.excludedReason && previous && previous !== page)
        return { ...resource, excludedReason: '同站跨页重复' };
      if (!resource.excludedReason && !previous) {
        if (seen.size >= 2000) seen.delete(seen.keys().next().value!);
        seen.set(resource.id, page);
      }
      return resource;
    });
  }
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
    const key =
      typeof r.contentHash === 'string' && /^[a-f0-9]{64}$/.test(r.contentHash)
        ? r.contentHash
        : resourceIdentity(url.href);
    if (found.has(key)) {
      const existing = found.get(key)!;
      if (existing.category === 'other' && r.kind === 'picture') {
        existing.category = 'picture';
        existing.thumbnail = existing.url;
      }
      continue;
    }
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
    if (
      r.kind === 'performance' &&
      (category === 'other' || /\.(txt|json|xml)(?:$|[?#])/i.test(url.href))
    )
      continue;
    const noiseName =
      /(?:^|[/_.-])(favicon|logo|icon|avatar|badge|spinner|loading|loader|placeholder|skeleton|banner|advert|advertisement|popup|sidebar|masthead|title|header|footer|arrow|button|close|tracking|pixel)(?:[/_.-]|\d|$)/i.test(
        url.pathname,
      );
    const excludedReason =
      typeof r.excludedReason === 'string'
        ? r.excludedReason.slice(0, 100)
        : noiseName
          ? '图标或页面装饰'
          : /\.(ico|gif)(?:$|[?#])/i.test(url.href) || r.mime === 'image/gif'
            ? '图标或动图'
            : undefined;
    const thumb =
      typeof r.thumbnail === 'string' && /^https?:\/\//i.test(r.thumbnail)
        ? r.thumbnail.slice(0, 16384)
        : undefined;
    found.set(key, {
      id: createHash('sha256').update(key).digest('hex'),
      url: url.href,
      excludedReason,
      name: (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : filename).slice(0, 500),
      category: actual,
      thumbnail: actual === 'picture' ? url.href : thumb,
      stream: /\.(m3u8|mpd)(?:$|[?#])/i.test(key) || /mpegurl|dash\+xml/i.test(String(r.mime)),
    });
    if (found.size >= 2000) break;
  }
  return [...found.values()];
}

/** Runs inside each frame. Bounded traversal includes lazy images and open shadow roots. */
export const RESOURCE_SCAN_SCRIPT = String.raw`(async () => {
  const rows = [];
  let sourceElement = null;
  const reasonFor = (el) => {
    if (!el) return '';
    if (el.closest('header, nav, aside, footer, [role="banner"], [role="navigation"], [role="complementary"], [role="dialog"], [aria-modal="true"]')) return '标题、侧栏或弹窗区域';
    let ancestor = el;
    for (let depth = 0; ancestor && depth < 5; depth++, ancestor = ancestor.parentElement) {
      const label = String(ancestor.id || '') + ' ' + String(ancestor.getAttribute('class') || '');
      if (/(?:^|[\s_-])(ad|ads|advert|advertisement|sponsor|popup|modal|overlay|banner|sidebar|logo|icon|avatar|spinner|loading)(?:$|[\s_-])/i.test(label)) return '广告或页面装饰';
    }
    if (el.tagName === 'IMG' && el.complete && el.getAttribute('src') && !el.naturalWidth && !['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc'].some(name => el.hasAttribute(name))) return '加载失败或占位图片';
    if (el.tagName === 'IMG' && el.complete && el.naturalWidth > 0) {
      if (el.naturalWidth <= 64 && el.naturalHeight <= 64) return '小图标或追踪图片';
      if (el.naturalWidth / el.naturalHeight > 6 || el.naturalHeight / el.naturalWidth > 6) return '横幅或侧栏长条';
    }
    return '';
  };
  const add = (url, kind, name = '', thumbnail = '', mime = '') => {
    if (!url || rows.length >= 4000) return;
    try { rows.push({url: new URL(url, document.baseURI).href, kind, name, thumbnail, mime, excludedReason: reasonFor(sourceElement) || undefined}); } catch {}
  };
  const roots = [document];
  let visited = 0;
  while (roots.length && visited < 20000) {
    const root = roots.shift();
    for (const el of root.querySelectorAll('*')) {
      if (++visited > 20000) break;
      if (el.shadowRoot) roots.push(el.shadowRoot);
      sourceElement = el;
      const tag = el.tagName.toLowerCase();
      if (tag === 'img') {
        add(el.currentSrc || el.src || el.dataset.src, 'picture', el.alt || el.title);
        for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc', 'data-url']) {
          if (el.getAttribute(attr)) add(el.getAttribute(attr), 'picture', el.alt);
        }
        for (const attr of ['data-srcset', 'data-lazy-srcset']) {
          for (const part of (el.getAttribute(attr) || '').split(',')) add(part.trim().split(/\s+/)[0], 'picture', el.alt);
        }
        for (const part of (el.srcset || '').split(',')) add(part.trim().split(/\s+/)[0], 'picture', el.alt);
      }
      if (tag === 'video' || tag === 'audio') add(el.currentSrc || el.src, tag === 'audio' ? 'music' : 'video', el.title, el.poster);
      if (tag === 'source') {
        const kind = el.parentElement?.tagName === 'AUDIO' ? 'music' : el.parentElement?.tagName === 'PICTURE' ? 'picture' : 'video';
        add(el.src, kind, '', '', el.type);
        if (kind === 'picture') for (const part of (el.srcset || '').split(',')) add(part.trim().split(/\s+/)[0], kind);
      }
      for (const attr of ['data-bg', 'data-background', 'data-background-image']) {
        const value = el.getAttribute(attr);
        if (value && !value.includes('url(')) add(value, 'picture', el.title);
      }
      if (visited <= 5000) {
        for (const background of [el.style?.backgroundImage, getComputedStyle(el).backgroundImage]) {
          for (const match of (background || '').matchAll(/url\(\s*['"]?([^'"\)]+)['"]?\s*\)/g)) add(match[1], 'picture', el.title);
        }
      }
      if (tag === 'a' && (el.hasAttribute('download') || /\.(mp4|webm|mkv|mov|m3u8|mpd|mp3|m4a|wav|flac|ogg|jpg|jpeg|png|gif|webp|svg|avif|pdf|docx?|xlsx?|pptx?|txt|csv|epub|exe|msi|apk|dmg|zip|7z|rar|gz|tar|iso)(?:$|[?#])/i.test(el.href))) add(el.href, 'link', el.getAttribute('download') || el.textContent);
    }
  }
  sourceElement = null;
  for (const entry of performance.getEntriesByType('resource').slice(-2000)) { const before = rows.length; add(entry.name, entry.initiatorType === 'img' ? 'picture' : 'performance'); if (rows.length > before) rows[rows.length - 1].fromPerformance = true; }

  // Materialize only images the page has already loaded; no remote fetching or access-control changes.
  const cacheKey = Symbol.for('urchin.resource.inlineImages');
  const cache = globalThis[cacheKey] ||= { images: new Map(), bytes: 0 };
  const inline = [...new Set(rows.filter(r => /^data:image\//i.test(r.url)).map(r => r.url))].slice(0, 100);
  for (const url of inline) {
    if (cache.images.has(url)) continue;
    if (!/^data:image\/(png|jpeg|webp|gif|avif|bmp);base64,/i.test(url) || url.length > 12 * 1024 * 1024 || cache.images.size >= 100) continue;
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      if (!blob.size || blob.size > 8 * 1024 * 1024 || cache.bytes + blob.size > 32 * 1024 * 1024) continue;
      cache.images.set(url, { url: URL.createObjectURL(blob), mime: blob.type });
      cache.bytes += blob.size;
    } catch {}
  }
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index], image = cache.images.get(row.url);
    if (image) {
      const ext = image.mime.split('/')[1].replace('jpeg', 'jpg');
      rows[index] = { ...row, url: image.url, kind: 'picture', mime: image.mime, name: (row.name || 'image-' + (index + 1)) + '.' + ext };
    }
  }

  const hashes = cache.hashes ||= new Map();
  for (const url of [...new Set(rows.filter(r => r.kind === 'picture' && r.url.startsWith('blob:')).map(r => r.url))].slice(0, 100)) {
    if (!crypto.subtle || hashes.has(url)) continue;
    try {
      const response = await fetch(url, {signal: AbortSignal.timeout(3000)});
      const blob = await response.blob();
      if (blob.size <= 8 * 1024 * 1024) {
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))).map(b => b.toString(16).padStart(2, '0')).join('');
        if (hashes.size >= 100) hashes.delete(hashes.keys().next().value);
        hashes.set(url, hash);
      }
    } catch {}
  }
  for (const row of rows) if (hashes.has(row.url)) row.contentHash = hashes.get(row.url);
  const blobs = [...new Set(rows.filter((r) => r.url.startsWith('blob:')).map((r) => r.url))].slice(0, 100);
  const valid = new Map();
  await Promise.all(blobs.map(async (url) => {
    try { const response = await fetch(url, {signal: AbortSignal.timeout(3000)}); if (response.ok) valid.set(url, response.headers.get('content-type') || ''); await response.body?.cancel(); } catch {}
  }));
  return rows.filter((r) => !r.url.startsWith('blob:') || valid.has(r.url)).map((r) => r.url.startsWith('blob:') ? {...r, mime: valid.get(r.url)} : r);
})()`;
