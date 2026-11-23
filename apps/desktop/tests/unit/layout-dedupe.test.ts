/**
 * T1.2 布局 IPC 去重器单测
 */
import { describe, expect, it } from 'vitest';
import { createLayoutDeduper } from '../../src/renderer/lib/layout-dedupe';

describe('createLayoutDeduper', () => {
  it('should pass the first key and suppress duplicates', () => {
    const d = createLayoutDeduper();
    expect(d.shouldSend('120|120|24|0|false')).toBe(true);
    expect(d.shouldSend('120|120|24|0|false')).toBe(false);
    expect(d.shouldSend('120|120|24|0|false')).toBe(false);
  });

  it('should pass when any part of the key changes', () => {
    const d = createLayoutDeduper();
    expect(d.shouldSend('120|120|24|0|false')).toBe(true);
    expect(d.shouldSend('120|200|24|0|false')).toBe(true);
    expect(d.shouldSend('120|200|24|0|false')).toBe(false);
    expect(d.shouldSend('120|200|24|0|true')).toBe(true);
  });

  it('should allow retry with the same key after reset (send failure)', () => {
    const d = createLayoutDeduper();
    expect(d.shouldSend('a')).toBe(true);
    expect(d.shouldSend('a')).toBe(false);
    d.reset();
    expect(d.shouldSend('a')).toBe(true);
  });
});
