/**
 * 图片编辑器 · 选区（裁剪框）描边几何测试
 *
 * render.ts 的 canvas 绘制在 jsdom 下不可执行，这里只覆盖纯几何函数：
 * 线宽随画布自适应 + 内缩半个线宽，保证选框贴边时四条边完整可见
 * （修复前 2px 描边贴边只剩一半，表现为「只看到左右边框」）。
 */
import { describe, it, expect } from 'vitest';
import { selectionFrameGeometry } from '../../src/renderer/files/image-editor/render';

describe('selectionFrameGeometry', () => {
  it('should inset the frame by half the adaptive line width', () => {
    const frame = selectionFrameGeometry({ x: 0, y: 0, w: 1, h: 1 }, 4000, 3000);
    // 线宽 = max(2, round(min(4000, 3000) / 250)) = 12
    expect(frame.lineWidth).toBe(12);
    expect(frame.x).toBe(6);
    expect(frame.y).toBe(6);
    expect(frame.w).toBe(4000 - 12);
    expect(frame.h).toBe(3000 - 12);
  });

  it('should keep a minimum line width on small canvases', () => {
    const frame = selectionFrameGeometry({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, 200, 100);
    expect(frame.lineWidth).toBe(2);
    expect(frame.x).toBe(50 + 1);
    expect(frame.y).toBe(50 + 1);
    expect(frame.w).toBe(100 - 2);
    expect(frame.h).toBe(25 - 2);
  });

  it('should never return negative extents for degenerate rects', () => {
    const frame = selectionFrameGeometry({ x: 0.5, y: 0.5, w: 0, h: 0 }, 4000, 3000);
    expect(frame.w).toBe(0);
    expect(frame.h).toBe(0);
  });
});
