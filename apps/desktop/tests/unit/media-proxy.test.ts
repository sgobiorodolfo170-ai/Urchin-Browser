// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createMediaProxy } from '../../src/main/downloads/media-proxy';
describe('media proxy', () => {
  it('rewrites manifests with exact byte length and streams media without buffering', async () => {
    const calls: string[] = [];
    const proxy = await createMediaProxy('https://example.com/movie.m3u8', (input) => {
      const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
      calls.push(url);
      return Promise.resolve(
        url.endsWith('.m3u8')
          ? new Response('#EXTM3U\n#EXTINF:1,\n1.ts\n#EXT-X-ENDLIST', {
              headers: { 'content-type': 'application/vnd.apple.mpegurl' },
            })
          : new Response('media bytes', { headers: { 'content-length': '11' } }),
      );
    });
    try {
      const response = await fetch(proxy.url);
      const text = await response.text();
      expect(Number(response.headers.get('content-length'))).toBe(Buffer.byteLength(text));
      const segment = text.split('\n').find((line) => line.startsWith('http'))!;
      expect(await (await fetch(segment)).text()).toBe('media bytes');
      expect(calls).toContain('https://example.com/1.ts');
      expect((await fetch(proxy.url.replace(/\/[a-f0-9]{48}\//, '/wrong/'))).status).toBe(404);
    } finally {
      await proxy.close();
    }
  });
  it('rejects protected DASH before giving it to the media tool', async () => {
    const proxy = await createMediaProxy('https://example.com/movie.mpd', () =>
      Promise.resolve(
        new Response('<MPD><ContentProtection/></MPD>', {
          headers: { 'content-type': 'application/dash+xml' },
        }),
      ),
    );
    try {
      expect((await fetch(proxy.url)).status).toBe(502);
      expect(proxy.error()).toContain('DRM');
    } finally {
      await proxy.close();
    }
  });
});
