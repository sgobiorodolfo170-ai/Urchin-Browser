import { describe, expect, it } from 'vitest';
import { safeWebLink, webLinkTextParts } from '../../src/renderer/lib/web-link-text';

describe('webLinkTextParts', () => {
  it('should preserve surrounding text and extract multiple web links', () => {
    expect(webLinkTextParts('参考 https://example.com/a 和 http://example.org/b。')).toEqual([
      { text: '参考 ' },
      { text: 'https://example.com/a', url: 'https://example.com/a' },
      { text: ' 和 ' },
      { text: 'http://example.org/b', url: 'http://example.org/b' },
      { text: '。' },
    ]);
  });

  it('should keep balanced URL parentheses and discard surrounding punctuation', () => {
    expect(webLinkTextParts('（https://example.com/a_(b)）。')).toEqual([
      { text: '（' },
      { text: 'https://example.com/a_(b)', url: 'https://example.com/a_(b)' },
      { text: '）。' },
    ]);
  });

  it('should leave non-web schemes and plain text unchanged', () => {
    expect(webLinkTextParts('javascript:alert(1) file:///C:/note.txt')).toEqual([
      { text: 'javascript:alert(1) file:///C:/note.txt' },
    ]);
    expect(safeWebLink('data:text/html,test')).toBeNull();
  });
});
