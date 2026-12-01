import { describe, it, expect } from 'vitest';
import {
  classifyResource,
  galleryBatchRename,
  normalizeResources,
  pickPageTitle,
  RESOURCE_SCAN_SCRIPT,
  ResourceHistory,
} from '../../src/main/downloads/resource-discovery';
import type { PageResource } from '@urchin/ipc-contract';

describe('page resource discovery', () => {
  it.each([
    ['a.MP4?x=1', 'video'],
    ['a.png', 'picture'],
    ['a.flac', 'music'],
    ['setup.msi', 'app'],
    ['a.docx', 'documents'],
    ['a.zip', 'other'],
  ])('classifies %s', (name, category) => expect(classifyResource(name)).toBe(category));
  it('uses MIME for extensionless resources', () =>
    expect(classifyResource('/asset', 'video/mp4')).toBe('video'));
  it('rejects local URLs, credentials and deduplicates fragments', () => {
    const resources = normalizeResources([
      { url: 'file:///secret.png' },
      { url: 'javascript:alert(1)' },
      { url: 'https://u:p@example.com/a.png' },
      { url: 'https://example.com/a.png#a' },
      { url: 'https://example.com/a.png#b' },
    ]);
    expect(resources).toHaveLength(1);
    expect(resources[0]?.category).toBe('picture');
  });
  it('recognizes stream MIME without a filename extension and preserves audio intent', () => {
    const result = normalizeResources([
      { url: 'https://example.com/play', mime: 'application/vnd.apple.mpegurl', kind: 'music' },
    ]);
    expect(result[0]).toMatchObject({ stream: true, category: 'music' });
  });
  it('marks HLS and DASH as streams and ignores incidental API calls', () => {
    const resources = normalizeResources([
      { url: 'https://example.com/live.m3u8' },
      { url: 'https://example.com/live.mpd' },
      { url: 'https://example.com/api', kind: 'performance' },
    ]);
    expect(resources).toHaveLength(2);
    expect(resources.every((r) => r.stream)).toBe(true);
  });
  it('discovers DOM, shadow roots, lazy sources and download links with working regexes', async () => {
    document.body.innerHTML =
      '<img src="https://example.com/image.png" srcset="https://example.com/large.webp 2x"><audio src="https://example.com/song.mp3"></audio><a href="https://example.com/report.pdf?token=1">Report</a><div id="shadow"></div>';
    document.querySelector('#shadow')!.attachShadow({ mode: 'open' }).innerHTML =
      '<a download href="https://example.com/file">File</a>';
    const raw = await (window.eval(RESOURCE_SCAN_SCRIPT) as Promise<unknown[]>);
    const resources = normalizeResources(raw);
    expect(resources.map((r) => r.url)).toEqual(
      expect.arrayContaining([
        'https://example.com/large.webp',
        'https://example.com/report.pdf?token=1',
        'https://example.com/file',
      ]),
    );
  });
  it('finds CSS backgrounds, picture source sets and additional lazy image attributes', async () => {
    document.body.innerHTML =
      '<div style="background-image:url(https://example.com/background)"></div><img data-original="https://example.com/original"><picture><source srcset="https://example.com/wide 2x"><img data-lazy-src="https://example.com/lazy"></picture>';
    const resources = normalizeResources(
      await (window.eval(RESOURCE_SCAN_SCRIPT) as Promise<unknown[]>),
    );
    for (const name of ['background', 'original', 'wide', 'lazy'])
      expect(resources.find((r) => r.url === 'https://example.com/' + name)?.category).toBe(
        'picture',
      );
  });
  it('keeps noise flags when performance entries repeat the same decorative image', () => {
    const resources = normalizeResources([
      { url: 'https://example.com/banner.png', kind: 'picture', excludedReason: '广告或页面装饰' },
      { url: 'https://example.com/banner.png', kind: 'picture', fromPerformance: true },
    ]);
    expect(resources[0]?.excludedReason).toBe('广告或页面装饰');
  });
  it('deduplicates responsive variants and identical inline contents without changing download URLs', () => {
    const resources = normalizeResources([
      { url: 'https://example.com/photo.jpg?w=100&utm_source=test' },
      { url: 'https://example.com/photo.jpg?w=600' },
      { url: 'blob:https://example.com/one', kind: 'picture', contentHash: 'a'.repeat(64) },
      { url: 'blob:https://example.com/two', kind: 'picture', contentHash: 'a'.repeat(64) },
    ]);
    expect(resources).toHaveLength(2);
    expect(resources[0]?.url).toContain('w=100');
  });
  it('removes repeated resources across pages, preserving same-page scans and separate sites', () => {
    const history = new ResourceHistory();
    const resources = normalizeResources([{ url: 'https://cdn.example.com/photo.jpg' }]);
    expect(history.clean('https://example.com/one', resources)[0]?.excludedReason).toBeUndefined();
    expect(history.clean('https://example.com/one', resources)[0]?.excludedReason).toBeUndefined();
    expect(history.clean('https://example.com/two', resources)[0]?.excludedReason).toBe(
      '同站跨页重复',
    );
    expect(
      history.clean('https://another.example.com/two', resources)[0]?.excludedReason,
    ).toBeUndefined();
  });
  it('marks header, sidebar and modal imagery while retaining article images', async () => {
    document.body.innerHTML =
      '<header><img src="https://example.com/brand.png"></header><aside><img src="https://example.com/side.png"></aside><div role="dialog"><img src="https://example.com/promo.png"></div><article><img src="https://example.com/main.png"></article>';
    const resources = normalizeResources(
      await (window.eval(RESOURCE_SCAN_SCRIPT) as Promise<unknown[]>),
    );
    expect(resources.filter((r) => !r.excludedReason).map((r) => r.url)).toEqual([
      'https://example.com/main.png',
    ]);
  });
});

describe('galleryBatchRename', () => {
  const picture = (over: Partial<PageResource> = {}): PageResource => ({
    id: 'p',
    url: 'https://example.com/a/photo.jpg?w=1',
    name: '',
    category: 'picture',
    stream: false,
    ...over,
  });
  it('renames pictures with page title and two-digit sequence, leaving others untouched', () => {
    const video = {
      id: 'v',
      url: 'https://example.com/x.mp4',
      name: 'x.mp4',
      category: 'video',
      stream: false,
    } as PageResource;
    const batch = [
      picture({ id: '1' }),
      video,
      picture({ id: '2', url: 'blob:https://example.com/uuid', name: 'inline.png' }),
    ];
    const renamed = galleryBatchRename('旅行相册', batch);
    expect(renamed[0]).toMatchObject({ id: '1', saveAs: '旅行相册01.jpg' });
    expect(renamed[1]).toBe(video);
    expect(renamed[2]).toMatchObject({ id: '2', saveAs: '旅行相册02.png' });
    expect(batch[0]).not.toHaveProperty('saveAs');
  });
  it('sanitizes illegal title characters, caps length and falls back to date+second', () => {
    expect(galleryBatchRename('  旅/行:*?"相<>|册  ', [picture()])[0]?.saveAs).toBe(
      '旅 行 相 册01.jpg',
    );
    expect(galleryBatchRename('标'.repeat(80), [picture(), picture()])[1]?.saveAs).toBe(
      `${'标'.repeat(60)}02.jpg`,
    );
    expect(
      galleryBatchRename('   ', [picture()], new Date(2026, 10, 28, 20, 50, 7))[0]?.saveAs,
    ).toBe('2026-11-28_205007_01.jpg');
    expect(
      galleryBatchRename('', [picture(), picture()], new Date(2026, 0, 3, 8, 5, 30))[1]?.saveAs,
    ).toBe('2026-01-03_080530_02.jpg');
  });
  it('numbers past 99 without truncation and prefers name extension over URL', () => {
    const many = galleryBatchRename(
      '套图',
      Array.from({ length: 101 }, (_, i) => picture({ id: String(i) })),
    );
    expect(many[9]?.saveAs).toBe('套图10.jpg');
    expect(many[99]?.saveAs).toBe('套图100.jpg');
    expect(
      galleryBatchRename('套图', [
        picture({ url: 'https://example.com/a/uuid', name: 'photo.webp' }),
      ])[0]?.saveAs,
    ).toBe('套图01.webp');
  });
});

describe('pickPageTitle', () => {
  it('prefers the main frame title and falls back to inner frame documents', () => {
    expect(pickPageTitle(['  主标题 ', '', '   内嵌套图页', null])).toBe('主标题');
    expect(pickPageTitle(['', null, '临时网页标题'])).toBe('临时网页标题');
    expect(pickPageTitle([undefined, 42, '   '])).toBe('');
  });
});
