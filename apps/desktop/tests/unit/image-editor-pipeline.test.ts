/**
 * 图片编辑管线 + 历史栈 单元测试
 *
 * 覆盖：旋转/翻转/裁剪/滤镜/马赛克/输出尺寸/尺寸护栏（纯像素运算）
 * 与撤销重做栈语义。渲染（canvas 2D）与 UI 在 ImageEditor 组件测试覆盖。
 */
import { describe, it, expect } from 'vitest';
import {
  applyFilters,
  applyMosaic,
  applyPixelOps,
  computeOutputSize,
  constrainAspect,
  crop,
  flip,
  isEditableSize,
  isValidRect,
  normalizeRect,
  orientedSize,
  rotate90,
} from '../../src/renderer/files/image-editor/pipeline';
import {
  canRedo,
  canUndo,
  commit,
  createHistory,
  isPristine,
  MAX_HISTORY,
  redo,
  undo,
} from '../../src/renderer/files/image-editor/history';
import {
  DEFAULT_FILTERS,
  INITIAL_EDIT_STATE,
  MAX_EDITABLE_PIXELS,
  MAX_EDITABLE_SIDE,
  type EditState,
  type PixelBuffer,
} from '../../src/renderer/files/image-editor/types';

/** 构造测试图：每个像素按坐标编码，便于断言搬运是否正确。 */
function makeBuffer(width: number, height: number): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      data[i] = x * 10;
      data[i + 1] = y * 10;
      data[i + 2] = 100;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function pixelAt(buffer: PixelBuffer, x: number, y: number): number[] {
  const i = (y * buffer.width + x) * 4;
  return [buffer.data[i]!, buffer.data[i + 1]!, buffer.data[i + 2]!, buffer.data[i + 3]!];
}

describe('rotate90', () => {
  it('should return the same buffer for 0 turns', () => {
    const src = makeBuffer(3, 2);
    expect(rotate90(src, 0)).toBe(src);
  });

  it('should rotate clockwise 90° (source top-left → destination top-right)', () => {
    const src = makeBuffer(3, 2); // x: 0,10,20 / y: 0,10
    const out = rotate90(src, 1);

    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    // 源 (0,0) → 目标 (sh-1-0, 0) = (1,0)
    expect(pixelAt(out, 1, 0)).toEqual([0, 0, 100, 255]);
    // 源 (2,1) → 目标 (0, 2)
    expect(pixelAt(out, 0, 2)).toEqual([20, 10, 100, 255]);
  });

  it('should be identity after four turns', () => {
    const src = makeBuffer(4, 3);
    const out = rotate90(rotate90(rotate90(rotate90(src, 1), 1), 1), 1);
    expect(out.width).toBe(4);
    expect(out.height).toBe(3);
    expect(Array.from(out.data)).toEqual(Array.from(src.data));
  });
});

describe('flip', () => {
  it('should mirror horizontally', () => {
    const src = makeBuffer(3, 1);
    const out = flip(src, 'h');
    expect(pixelAt(out, 0, 0)[0]).toBe(20);
    expect(pixelAt(out, 2, 0)[0]).toBe(0);
  });

  it('should mirror vertically', () => {
    const src = makeBuffer(1, 3);
    const out = flip(src, 'v');
    expect(pixelAt(out, 0, 0)[1]).toBe(20);
    expect(pixelAt(out, 0, 2)[1]).toBe(0);
  });
});

describe('normalizeRect / isValidRect', () => {
  it('should order corners and clamp into 0..1', () => {
    const rect = normalizeRect(0.8, 0.9, 0.2, 0.1);
    expect(rect.x).toBeCloseTo(0.2);
    expect(rect.y).toBeCloseTo(0.1);
    expect(rect.w).toBeCloseTo(0.6);
    expect(rect.h).toBeCloseTo(0.8);
    expect(normalizeRect(-1, -1, 2, 2)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('should treat zero-area rect as invalid', () => {
    expect(isValidRect(normalizeRect(0.5, 0.5, 0.5, 0.5))).toBe(false);
    expect(isValidRect(normalizeRect(0.1, 0.1, 0.4, 0.4))).toBe(true);
  });
});

describe('crop', () => {
  it('should cut the normalized rect with pixel alignment', () => {
    const src = makeBuffer(4, 4);
    const out = crop(src, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });

    expect(out.width).toBe(2);
    expect(out.height).toBe(2);
    // 左上角对应源 (1,1)
    expect(pixelAt(out, 0, 0)).toEqual([10, 10, 100, 255]);
  });

  it('should keep at least one pixel for degenerate rects', () => {
    const src = makeBuffer(4, 4);
    const out = crop(src, { x: 0.99, y: 0.99, w: 0, h: 0 });
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
  });
});

describe('applyFilters', () => {
  it('should return identical pixels for neutral filters', () => {
    const src = makeBuffer(2, 2);
    const out = applyFilters(src, DEFAULT_FILTERS);
    expect(Array.from(out.data)).toEqual(Array.from(src.data));
  });

  it('should brighten pixels and clamp at 255', () => {
    const src = makeBuffer(1, 1);
    const out = applyFilters(src, { ...DEFAULT_FILTERS, brightness: 100 });
    expect(pixelAt(out, 0, 0)[0]).toBe(255);
  });

  it('should desaturate to gray when saturation is -100', () => {
    const src: PixelBuffer = {
      width: 1,
      height: 1,
      data: new Uint8ClampedArray([200, 50, 50, 255]),
    };
    const out = applyFilters(src, { ...DEFAULT_FILTERS, saturation: -100 });
    const [r, g, b] = pixelAt(out, 0, 0);
    expect(r).toBe(g);
    expect(g).toBe(b);
  });

  it('should increase local contrast when sharpen is positive', () => {
    // 5×5：中心更亮；边缘像素的卷积邻居会夹到自身，故断言取内部像素
    const src: PixelBuffer = {
      width: 5,
      height: 5,
      data: new Uint8ClampedArray(25 * 4).fill(128),
    };
    for (let c = 0; c < 3; c += 1) src.data[(2 * 5 + 2) * 4 + c] = 200;
    const out = applyFilters(src, { ...DEFAULT_FILTERS, sharpen: 100 });
    expect(pixelAt(out, 2, 2)[0]).toBeGreaterThan(200);
    // 亮像素的四邻（卷积核只取上下左右）被压暗
    expect(pixelAt(out, 2, 1)[0]).toBeLessThan(128);
  });
});

describe('applyMosaic', () => {
  it('should average each block and leave outside untouched', () => {
    const src: PixelBuffer = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([0, 0, 0, 255, 100, 0, 0, 255, 200, 0, 0, 255, 255, 0, 0, 255]),
    };
    const out = applyMosaic(src, { x: 0, y: 0, w: 0.5, h: 1 }, 2);

    expect(pixelAt(out, 0, 0)[0]).toBe(50);
    expect(pixelAt(out, 1, 0)[0]).toBe(50);
    // 区域外保持原值
    expect(pixelAt(out, 2, 0)[0]).toBe(200);
  });

  it('should ignore empty rects', () => {
    const src = makeBuffer(2, 2);
    expect(applyMosaic(src, { x: 0.5, y: 0.5, w: 0, h: 0 }, 8)).toBe(src);
  });
});

describe('computeOutputSize / orientedSize', () => {
  it('should swap dimensions for 90/270 rotation', () => {
    expect(orientedSize(100, 50, 90)).toEqual({ width: 50, height: 100 });
    expect(orientedSize(100, 50, 180)).toEqual({ width: 100, height: 50 });
  });

  it('should apply crop then proportional scale', () => {
    const state: EditState = {
      ...INITIAL_EDIT_STATE,
      crop: { x: 0, y: 0, w: 0.5, h: 0.5 },
      targetWidth: 200,
    };
    // 400×200 → 裁一半 200×100 → 目标宽 200（等比 1:1）
    expect(computeOutputSize(state, 400, 200)).toEqual({ width: 200, height: 100 });
  });

  it('should scale by height only', () => {
    const state: EditState = { ...INITIAL_EDIT_STATE, targetHeight: 100 };
    // 400×200 → 目标高 100（等比 1:2）
    expect(computeOutputSize(state, 400, 200)).toEqual({ width: 200, height: 100 });
  });

  it('should honor explicit width and height together', () => {
    const state: EditState = { ...INITIAL_EDIT_STATE, targetWidth: 300, targetHeight: 300 };
    expect(computeOutputSize(state, 400, 200)).toEqual({ width: 300, height: 300 });
  });

  it('should ignore invalid scale width', () => {
    const state: EditState = { ...INITIAL_EDIT_STATE, targetWidth: 0 };
    expect(computeOutputSize(state, 400, 200)).toEqual({ width: 400, height: 200 });
  });
});

describe('constrainAspect', () => {
  it('should keep a square crop square on a non-square image', () => {
    // 200×100 的图：拖出 40×20 像素框，宽度拖得更远 → 1:1 时补齐为 40×40 像素
    // 归一化后 w = 40/200 = 0.2，h = 40/100 = 0.4
    const rect = constrainAspect(0, 0, 0.2, 0.2, 200, 100, 1);
    expect(rect.x).toBe(0);
    expect(rect.y).toBe(0);
    expect(rect.w).toBeCloseTo(0.2);
    expect(rect.h).toBeCloseTo(0.4);
  });

  it('should clamp to the canvas edge while preserving aspect', () => {
    // 从右下角向左上拖 16:9，超出边界时等比收缩
    const rect = constrainAspect(0.9, 0.9, 0.0, 0.0, 1600, 900, 16 / 9);
    expect(rect.w / rect.h).toBeCloseTo((16 / 9) * (900 / 1600));
    expect(rect.x).toBeCloseTo(0.9 - rect.w);
    expect(rect.y).toBeCloseTo(0.9 - rect.h);
    expect(rect.w).toBeLessThanOrEqual(0.9);
    expect(rect.h).toBeLessThanOrEqual(0.9);
  });

  it('should follow the dominant drag axis', () => {
    // 水平拖得远：宽度决定尺寸，高度按比例补齐
    const rect = constrainAspect(0.5, 0.1, 0.9, 0.2, 400, 400, 2);
    expect(rect.w).toBeCloseTo(0.4);
    expect(rect.h).toBeCloseTo(0.2);
  });
});

describe('applyPixelOps', () => {
  it('should replay rotate + flip + crop in order', () => {
    const src = makeBuffer(4, 2);
    const out = applyPixelOps(src, {
      ...INITIAL_EDIT_STATE,
      rotation: 90,
      flipH: true,
      crop: { x: 0, y: 0, w: 0.5, h: 1 },
    });

    // 4×2 → 旋转 90° 得 2×4 → 水平翻转尺寸不变 → 取左半宽得 1×4
    expect(out.width).toBe(1);
    expect(out.height).toBe(4);
  });

  it('should apply mosaic annotations in the pixel stage', () => {
    const src = makeBuffer(4, 1);
    const out = applyPixelOps(src, {
      ...INITIAL_EDIT_STATE,
      annotations: [
        {
          id: 'm1',
          kind: 'mosaic',
          color: '#000',
          rect: { x: 0, y: 0, w: 0.5, h: 1 },
          blockSize: 2,
        },
      ],
    });
    expect(pixelAt(out, 0, 0)[0]).toBe(pixelAt(out, 1, 0)[0]);
  });
});

describe('isEditableSize', () => {
  it('should accept normal images', () => {
    expect(isEditableSize(4000, 3000)).toBe(true);
  });

  it('should reject oversized sides and pixel counts', () => {
    expect(isEditableSize(MAX_EDITABLE_SIDE + 1, 100)).toBe(false);
    expect(isEditableSize(10_000, 10_000)).toBe(false); // 1 亿像素 > 4000 万
    // 恰好等于像素上限且单边未超限时放行
    expect(isEditableSize(8_000, MAX_EDITABLE_PIXELS / 8_000)).toBe(true);
  });

  it('should reject degenerate sizes', () => {
    expect(isEditableSize(0, 100)).toBe(false);
  });
});

describe('history', () => {
  const a: EditState = INITIAL_EDIT_STATE;
  const b: EditState = { ...INITIAL_EDIT_STATE, rotation: 90 };
  const c: EditState = { ...INITIAL_EDIT_STATE, rotation: 180 };

  it('should start with no undo/redo', () => {
    const history = createHistory(a);
    expect(canUndo(history)).toBe(false);
    expect(canRedo(history)).toBe(false);
    expect(isPristine(history, a)).toBe(true);
  });

  it('should undo and redo symmetrically', () => {
    let history = createHistory(a);
    history = commit(history, b);
    history = commit(history, c);
    expect(canUndo(history)).toBe(true);

    history = undo(history);
    expect(history.present).toBe(b);
    expect(canRedo(history)).toBe(true);

    history = redo(history);
    expect(history.present).toBe(c);
  });

  it('should clear redo stack on a new commit', () => {
    let history = createHistory(a);
    history = commit(history, b);
    history = undo(history);
    history = commit(history, c);
    expect(canRedo(history)).toBe(false);
    expect(history.present).toBe(c);
  });

  it('should be a no-op when nothing changes', () => {
    const history = createHistory(a);
    expect(commit(history, a)).toBe(history);
  });

  it('should drop the oldest entries beyond MAX_HISTORY', () => {
    let history = createHistory(a);
    for (let i = 0; i < MAX_HISTORY + 10; i += 1) {
      history = commit(history, { ...INITIAL_EDIT_STATE, rotation: 90 });
    }
    expect(history.past.length).toBe(MAX_HISTORY);
  });

  it('should report pristine only when state matches the initial one', () => {
    let history = createHistory(a);
    history = commit(history, b);
    expect(isPristine(history, a)).toBe(false);
    history = undo(history);
    expect(isPristine(history, a)).toBe(true);
  });
});
