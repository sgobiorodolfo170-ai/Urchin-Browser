/** 固定公开搜索入口；无登录态、任意URL抓取或跟随重定向能力。 */
import { z } from 'zod';
const decode = (text: string) =>
  text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
export async function searchEryaWeb(
  raw: unknown,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  const query = z.string().trim().min(1).max(200).parse(raw);
  const url = new URL('https://www.bing.com/search');
  url.searchParams.set('format', 'rss');
  url.searchParams.set('q', query);
  const controller = new AbortController(),
    abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, 10000);
  try {
    const response = await transport(url, {
      signal: controller.signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { accept: 'application/rss+xml,application/xml,text/xml' },
    });
    if (!response.ok) throw Error('TOOL_FAILED');
    const reader = response.body?.getReader();
    if (!reader) throw Error('TOOL_FAILED');
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      for (;;) {
        const n = await reader.read();
        if (n.done) break;
        size += n.value.byteLength;
        if (size > 131072) throw Error('BUDGET_EXCEEDED');
        chunks.push(n.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const xml = Buffer.concat(chunks).toString('utf8');
    if (!/<rss\b/i.test(xml)) throw Error('TOOL_FAILED');
    return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].slice(0, 5).flatMap((item) => {
      const field = (name: string) =>
        decode(
          new RegExp('<' + name + '[^>]*>([\\s\\S]*?)</' + name + '>', 'i').exec(item[1]!)?.[1] ??
            '',
        ).trim();
      const link = field('link');
      try {
        const parsed = new URL(link);
        if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password)
          return [];
      } catch {
        return [];
      }
      return [
        {
          title: field('title').slice(0, 300),
          url: link.slice(0, 2048),
          summary: field('description').slice(0, 1000),
        },
      ];
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.abort();
  }
}
