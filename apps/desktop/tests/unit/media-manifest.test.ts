import { describe, expect, it } from 'vitest';
import { rewriteManifest, networkUrl } from '../../src/main/downloads/media-manifest';
const base = 'https://example.com/video/master.m3u8';
const proxy = (url: string): string => `PROXY(${url})`;
describe('media manifests', () => {
  it('rewrites HLS variants, audio tracks, initialization files, keys and segments', () => {
    const master = rewriteManifest(
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100\nvideo.m3u8',
      base,
      proxy,
    );
    expect(master).toContain('PROXY(https://example.com/video/audio.m3u8)');
    const vod = rewriteManifest(
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:5,\n1.ts\n#EXT-X-ENDLIST',
      base,
      proxy,
    );
    expect(vod).toContain('PROXY(https://example.com/video/key)');
    expect(vod).toContain('PROXY(https://example.com/video/1.ts)');
  });
  it('rejects live, DRM and local file protocols', () => {
    expect(() => rewriteManifest('#EXTM3U\n#EXTINF:5,\n1.ts', base, proxy)).toThrow('点播');
    expect(() =>
      rewriteManifest(
        '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXT-X-ENDLIST',
        base,
        proxy,
      ),
    ).toThrow('DRM');
    expect(() =>
      rewriteManifest('#EXTM3U\nfile:///secret.ts\n#EXT-X-ENDLIST', base, proxy),
    ).toThrow();
    expect(() => networkUrl('data:text/plain,x')).toThrow();
  });
  it('resolves DASH nested BaseURL and retains segment template tokens', () => {
    const output = rewriteManifest(
      '<MPD type="static"><BaseURL>https://cdn.example.com/</BaseURL><Period><AdaptationSet><Representation id="video"><BaseURL>movie/</BaseURL><SegmentTemplate initialization="init-$RepresentationID$.m4s" media="$Number%05d$.m4s"/></Representation></AdaptationSet></Period></MPD>',
      base,
      proxy,
    );
    expect(output).toContain('PROXY(https://cdn.example.com/movie/$Number%05d$.m4s)');
    expect(output).toContain('PROXY(https://cdn.example.com/movie/init-$RepresentationID$.m4s)');
  });
  it('rejects protected DASH, XML entities and invalid manifests', () => {
    expect(() =>
      rewriteManifest(
        '<MPD><Period><ContentProtection schemeIdUri="drm"/></Period></MPD>',
        base,
        proxy,
      ),
    ).toThrow('DRM');
    expect(() => rewriteManifest('<!DOCTYPE MPD><MPD/>', base, proxy)).toThrow('实体');
    expect(() => rewriteManifest('<html/>', base, proxy)).toThrow('清单');
  });
});
