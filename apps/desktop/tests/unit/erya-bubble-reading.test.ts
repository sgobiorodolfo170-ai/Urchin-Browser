import { describe, expect, it } from 'vitest';
import { bubbleReadingMs } from '../../src/shared/erya-bubble';
describe('reply reading time', () => {
  it('provides a minimum dwell time and grows with Chinese and English text', () => {
    expect(bubbleReadingMs('你好')).toBe(5000);
    expect(bubbleReadingMs('字'.repeat(300))).toBe(62000);
    expect(bubbleReadingMs('word '.repeat(200))).toBe(62000);
    expect(bubbleReadingMs('字'.repeat(1000))).toBeGreaterThan(bubbleReadingMs('字'.repeat(300)));
  });
});
