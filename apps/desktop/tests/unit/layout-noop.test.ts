/**
 * T1.3 ui.layout.setState 主进程短路判断单测
 */
import { describe, expect, it } from 'vitest';
import { isLayoutUpdateNoop } from '../../src/main/tabs/view-integration';
import type { LayoutState } from '../../src/main/tabs/view-integration';

const PREV: LayoutState = {
  leftWidth: 120,
  rightWidth: 200,
  bottomHeight: 24,
  bookmarksBarHeight: 0,
  browserViewHidden: false,
};

describe('isLayoutUpdateNoop', () => {
  it('should treat a fully identical request as noop', () => {
    expect(isLayoutUpdateNoop({ ...PREV }, PREV)).toBe(true);
  });

  it('should treat an empty request as noop', () => {
    expect(isLayoutUpdateNoop({}, PREV)).toBe(true);
  });

  it('should ignore the deprecated contentHidden field', () => {
    expect(isLayoutUpdateNoop({ contentHidden: true }, PREV)).toBe(true);
  });

  it('should not be noop when any width changes', () => {
    expect(isLayoutUpdateNoop({ rightWidth: 44 }, PREV)).toBe(false);
    expect(isLayoutUpdateNoop({ leftWidth: 121 }, PREV)).toBe(false);
  });

  it('should not be noop when bottomHeight or bookmarksBarHeight changes', () => {
    expect(isLayoutUpdateNoop({ bottomHeight: 25 }, PREV)).toBe(false);
    expect(isLayoutUpdateNoop({ bookmarksBarHeight: 28 }, PREV)).toBe(false);
  });

  it('should not be noop when browserViewHidden changes', () => {
    expect(isLayoutUpdateNoop({ browserViewHidden: true }, PREV)).toBe(false);
  });
});
