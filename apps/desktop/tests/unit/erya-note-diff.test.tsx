import { expect, it } from 'vitest';
import { noteChangeRegion } from '../../src/renderer/erya/note-diff';
it('describes an exact replacement region while preserving common outer lines', () => {
  const before = 'header\nold\nfooter',
    after = 'header\nnew\nextra\nfooter';
  const diff = noteChangeRegion(before, after);
  expect(diff).toEqual({
    changed: true,
    prefix: 1,
    suffix: 1,
    removed: ['old'],
    added: ['new', 'extra'],
  });
  expect(
    [
      ...before.split('\n').slice(0, diff.prefix),
      ...diff.added,
      ...before.split('\n').slice(before.split('\n').length - diff.suffix),
    ].join('\n'),
  ).toBe(after);
  expect(noteChangeRegion('', '').changed).toBe(false);
  expect(noteChangeRegion('same', 'same').removed).toEqual([]);
  expect(noteChangeRegion('a\nb', 'a').added).toEqual([]);
});
