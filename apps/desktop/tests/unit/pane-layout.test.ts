/**
 * 双栏布局批 1：按栏布局状态与双栏矩形计算单测
 *
 * 单栏（split disabled）必须与引入栏模型前的公式逐值等价；
 * 双栏（split enabled）两栏矩形不重叠、按 ratio 分配、各减自己的 rightWidth。
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeViewBounds,
  getLayoutState,
  getSplitLayout,
  setLayoutState,
  setSplitLayout,
} from '../../src/main/tabs/view-integration';
import { SPLIT_DIVIDER_WIDTH } from '../../src/shared/pane-layout';

const FRAME = 8;
const TITLEBAR = 40;
const BOTTOM_INSET = 6;

afterEach(() => {
  setSplitLayout({ enabled: false, ratio: 0.5 });
  setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'left');
  setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'right');
});

describe('computeViewBounds 单栏等价', () => {
  it('should match the legacy single-pane formula', () => {
    setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'left');
    const b = computeViewBounds({ width: 1280, height: 800 });
    expect(b).toEqual({
      x: FRAME + 44,
      y: FRAME + TITLEBAR,
      width: 1280 - FRAME * 2 - 44 - 44,
      height: 800 - (FRAME * 2 + TITLEBAR + BOTTOM_INSET),
    });
  });

  it('should honor bookmarksBarHeight like before', () => {
    setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 28 }, 'left');
    const b = computeViewBounds({ width: 1280, height: 800 });
    expect(b.y).toBe(FRAME + TITLEBAR + 28);
    expect(b.height).toBe(800 - (FRAME * 2 + TITLEBAR + 28 + BOTTOM_INSET));
  });
});

describe('computeViewBounds 双栏', () => {
  it('should split content width by ratio without overlap and subtract per-pane rightWidth', () => {
    setLayoutState({ leftWidth: 44, rightWidth: 44 }, 'left');
    setLayoutState({ rightWidth: 200 }, 'right');
    setSplitLayout({ enabled: true, ratio: 0.5 });

    const left = computeViewBounds({ width: 1280, height: 800 }, 'left');
    const right = computeViewBounds({ width: 1280, height: 800 }, 'right');
    const avail = 1280 - FRAME * 2 - 44 - SPLIT_DIVIDER_WIDTH;

    expect(left.x).toBe(FRAME + 44);
    expect(left.width).toBe(avail * 0.5 - 44);
    expect(right.x).toBe(FRAME + 44 + avail * 0.5 + SPLIT_DIVIDER_WIDTH);
    expect(right.width).toBe(avail * 0.5 - 200);
    // 两栏不重叠：右栏起点 = 左栏起点 + 左栏内容宽（含其右侧栏）
    expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
    expect(left.height).toBe(right.height);
  });

  it('should clamp ratio into [0.1, 0.9]', () => {
    setSplitLayout({ enabled: true, ratio: 0.05 });
    expect(getSplitLayout().ratio).toBe(0.1);
    setSplitLayout({ ratio: 0.97 });
    expect(getSplitLayout().ratio).toBe(0.9);
  });
});

describe('layout state per pane', () => {
  it('should keep left and right layout independent', () => {
    setLayoutState({ rightWidth: 44 }, 'left');
    setLayoutState({ rightWidth: 300 }, 'right');
    expect(getLayoutState('left').rightWidth).toBe(44);
    expect(getLayoutState('right').rightWidth).toBe(300);
    // 未指定 paneId 默认 left（单栏等价）
    expect(getLayoutState().rightWidth).toBe(44);
  });
});

it('keeps split ratio and sidebar widths local to each window', () => {
  const first = 11;
  const second = 12;
  const bounds = { width: 1280, height: 800 };
  const initial = computeViewBounds(bounds, 'left', second);
  setSplitLayout({ enabled: true, ratio: 0.6 }, first);
  setLayoutState({ rightWidth: 180 }, 'left', first);
  expect(getSplitLayout(first)).toEqual({ enabled: true, ratio: 0.6 });
  expect(getSplitLayout(second)).toEqual({ enabled: false, ratio: 0.5 });
  expect(computeViewBounds(bounds, 'left', first).width).toBeLessThan(initial.width);
  expect(computeViewBounds(bounds, 'left', second)).toEqual(initial);
});
