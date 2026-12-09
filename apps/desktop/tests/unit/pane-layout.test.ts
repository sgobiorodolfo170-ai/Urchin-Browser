/**
 * 双栏布局批 1：按栏布局状态与双栏矩形计算单测
 *
 * 单栏（split disabled）按原公式扣除 chrome 与侧栏后再内缩焦点框；
 * 双栏（split enabled）两栏矩形不重叠、按 ratio 分配、各减自己的 rightWidth。
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeViewBounds,
  getLayoutState,
  getSplitLayout,
  setLayoutState,
  setSplitLayout,
  SHELL_BOTTOM_INSET,
  WINDOW_FRAME_WIDTH,
  WINDOW_TITLEBAR_HEIGHT,
} from '../../src/main/tabs/view-integration';
import { PANE_FOCUS_RING_WIDTH, SPLIT_DIVIDER_WIDTH } from '../../src/shared/pane-layout';

const FRAME = WINDOW_FRAME_WIDTH;
const TITLEBAR = WINDOW_TITLEBAR_HEIGHT;
const BOTTOM_INSET = SHELL_BOTTOM_INSET;

afterEach(() => {
  setSplitLayout({ enabled: false, ratio: 0.5 });
  setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'left');
  setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'right');
});

describe('computeViewBounds 单栏', () => {
  it('should inset the native view for the pane focus ring', () => {
    setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 0 }, 'left');
    const b = computeViewBounds({ width: 1280, height: 800 });
    expect(b).toEqual({
      x: FRAME + 44 + PANE_FOCUS_RING_WIDTH,
      y: FRAME + TITLEBAR + PANE_FOCUS_RING_WIDTH,
      width: 1280 - FRAME * 2 - 44 - 44 - PANE_FOCUS_RING_WIDTH,
      height: 800 - (FRAME * 2 + TITLEBAR + BOTTOM_INSET) - PANE_FOCUS_RING_WIDTH,
    });
  });

  it('should honor bookmarksBarHeight like before', () => {
    setLayoutState({ leftWidth: 44, rightWidth: 44, bookmarksBarHeight: 28 }, 'left');
    const b = computeViewBounds({ width: 1280, height: 800 });
    expect(b.y).toBe(FRAME + TITLEBAR + 28 + PANE_FOCUS_RING_WIDTH);
    expect(b.height).toBe(800 - (FRAME * 2 + TITLEBAR + 28 + BOTTOM_INSET) - PANE_FOCUS_RING_WIDTH);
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
    // 主进程按 Math.round 分配左栏宽度；分隔线收窄后 avail 可能为奇数，需按取整后的宽度断言
    const leftPaneWidth = Math.round(avail * 0.5);

    expect(left.x).toBe(FRAME + 44 + PANE_FOCUS_RING_WIDTH);
    expect(left.width).toBe(leftPaneWidth - 44 - PANE_FOCUS_RING_WIDTH);
    expect(right.x).toBe(FRAME + 44 + leftPaneWidth + SPLIT_DIVIDER_WIDTH + PANE_FOCUS_RING_WIDTH);
    expect(right.width).toBe(avail - leftPaneWidth - 200 - PANE_FOCUS_RING_WIDTH);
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
  it('should apply bookmarks height only to its pane', () => {
    setSplitLayout({ enabled: true, ratio: 0.5 });
    setLayoutState({ bookmarksBarHeight: 36 }, 'left');
    setLayoutState({ bookmarksBarHeight: 0 }, 'right');
    const bounds = { width: 1280, height: 800 };
    const left = computeViewBounds(bounds, 'left');
    const right = computeViewBounds(bounds, 'right');
    expect(left.y - right.y).toBe(36);
    expect(right.height - left.height).toBe(36);
  });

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
