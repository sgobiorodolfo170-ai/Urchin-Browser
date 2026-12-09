/**
 * 图片编辑管线 · 纯函数（像素运算，不依赖 canvas API，可在 jsdom 下单测）
 *
 * 每个函数都返回**新**缓冲，不改入参——编辑是非破坏性的，撤销靠状态栈而非像素快照。
 * 标注里只有马赛克是像素运算（矩形/箭头/画笔/文字由 render.ts 用 canvas 2D 绘制）。
 */
import {
  MAX_EDITABLE_PIXELS,
  MAX_EDITABLE_SIDE,
  type EditState,
  type Filters,
  type NormalizedRect,
  type PixelBuffer,
  type Rotation,
} from './types';

/** 尺寸是否在可编辑范围内。 */
export function isEditableSize(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  if (width > MAX_EDITABLE_SIDE || height > MAX_EDITABLE_SIDE) return false;
  return width * height <= MAX_EDITABLE_PIXELS;
}

/** 顺时针旋转 90° × times（times 取 0..3）。 */
export function rotate90(src: PixelBuffer, times: number): PixelBuffer {
  const n = ((times % 4) + 4) % 4;
  if (n === 0) return src;

  const { width: sw, height: sh, data: sd } = src;
  const dw = n % 2 === 1 ? sh : sw;
  const dh = n % 2 === 1 ? sw : sh;
  const out = new Uint8ClampedArray(dw * dh * 4);

  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const si = (y * sw + x) * 4;
      let dx: number;
      let dy: number;
      if (n === 1) {
        // 顺时针 90°：源 (x, y) → 目标 (sh-1-y, x)
        dx = sh - 1 - y;
        dy = x;
      } else if (n === 2) {
        dx = sw - 1 - x;
        dy = sh - 1 - y;
      } else {
        // 顺时针 270°（= 逆时针 90°）
        dx = y;
        dy = sw - 1 - x;
      }
      const di = (dy * dw + dx) * 4;
      out[di] = sd[si]!;
      out[di + 1] = sd[si + 1]!;
      out[di + 2] = sd[si + 2]!;
      out[di + 3] = sd[si + 3]!;
    }
  }
  return { width: dw, height: dh, data: out };
}

/** 水平 / 垂直翻转。 */
export function flip(src: PixelBuffer, axis: 'h' | 'v'): PixelBuffer {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const si = (y * width + x) * 4;
      const dx = axis === 'h' ? width - 1 - x : x;
      const dy = axis === 'v' ? height - 1 - y : y;
      const di = (dy * width + dx) * 4;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
      out[di + 3] = data[si + 3]!;
    }
  }
  return { width, height, data: out };
}

/** 把两个对角点规整成非负矩形，并夹到 0..1。 */
export function normalizeRect(x1: number, y1: number, x2: number, y2: number): NormalizedRect {
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  const left = clamp(Math.min(x1, x2));
  const top = clamp(Math.min(y1, y2));
  const right = clamp(Math.max(x1, x2));
  const bottom = clamp(Math.max(y1, y2));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** 矩形是否有效（宽高都大于 0）。 */
export function isValidRect(rect: NormalizedRect): boolean {
  return rect.w > 0 && rect.h > 0;
}

/**
 * 按固定像素宽高比构造裁剪框。
 *
 * 归一化坐标需按**图像像素尺寸**换算：拖动更远的一边决定尺寸，
 * 另一边按比例补齐；若超出画布边界则等比收缩。
 */
export function constrainAspect(
  startX: number,
  startY: number,
  x: number,
  y: number,
  imageWidth: number,
  imageHeight: number,
  aspect: number,
): NormalizedRect {
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  const x0 = clamp(startX);
  const y0 = clamp(startY);
  const dx = clamp(x) - x0;
  const dy = clamp(y) - y0;
  const signX = dx < 0 ? -1 : 1;
  const signY = dy < 0 ? -1 : 1;

  const pxDx = Math.abs(dx) * imageWidth;
  const pxDy = Math.abs(dy) * imageHeight;
  let pxW: number;
  let pxH: number;
  if (pxDx >= pxDy * aspect) {
    pxW = pxDx;
    pxH = pxDx / aspect;
  } else {
    pxH = pxDy;
    pxW = pxDy * aspect;
  }

  const availX = (signX > 0 ? 1 - x0 : x0) * imageWidth;
  const availY = (signY > 0 ? 1 - y0 : y0) * imageHeight;
  const shrink = Math.min(1, availX / pxW, availY / pxH);
  pxW *= shrink;
  pxH *= shrink;
  return normalizeRect(x0, y0, x0 + (signX * pxW) / imageWidth, y0 + (signY * pxH) / imageHeight);
}

/** 按归一化矩形裁剪（像素对齐；宽高至少 1）。 */
export function crop(src: PixelBuffer, rect: NormalizedRect): PixelBuffer {
  const { width, height, data } = src;
  const x0 = Math.min(width - 1, Math.max(0, Math.round(rect.x * width)));
  const y0 = Math.min(height - 1, Math.max(0, Math.round(rect.y * height)));
  const w = Math.max(1, Math.min(width - x0, Math.round(rect.w * width)));
  const h = Math.max(1, Math.min(height - y0, Math.round(rect.h * height)));

  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const srcRow = (y0 + y) * width + x0;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      const si = (srcRow + x) * 4;
      const di = (dstRow + x) * 4;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
      out[di + 3] = data[si + 3]!;
    }
  }
  return { width: w, height: h, data: out };
}

/** 亮度 / 对比度 / 饱和度（逐像素，-100..100）。 */
function applyTone(src: PixelBuffer, filters: Filters): PixelBuffer {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const brightness = filters.brightness / 100;
  const contrast = 1 + filters.contrast / 100;
  const saturation = 1 + filters.saturation / 100;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i]!;
    let g = data[i + 1]!;
    let b = data[i + 2]!;

    if (saturation !== 1) {
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = gray + (r - gray) * saturation;
      g = gray + (g - gray) * saturation;
      b = gray + (b - gray) * saturation;
    }
    if (contrast !== 1) {
      r = (r - 128) * contrast + 128;
      g = (g - 128) * contrast + 128;
      b = (b - 128) * contrast + 128;
    }
    if (brightness !== 0) {
      r += 255 * brightness;
      g += 255 * brightness;
      b += 255 * brightness;
    }

    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = data[i + 3]!;
  }
  return { width, height, data: out };
}

/** 锐化（3×3 卷积，amount = sharpen/100 映射到 0..1）。 */
function applySharpen(src: PixelBuffer, amount: number): PixelBuffer {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const k = Math.max(0, Math.min(1, amount)) * 0.6;
  if (k === 0) return src;

  const center = 1 + 4 * k;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const up = y > 0 ? i - width * 4 : i;
      const down = y < height - 1 ? i + width * 4 : i;
      const left = x > 0 ? i - 4 : i;
      const right = x < width - 1 ? i + 4 : i;
      for (let c = 0; c < 3; c += 1) {
        const value =
          data[i + c]! * center -
          k * (data[up + c]! + data[down + c]! + data[left + c]! + data[right + c]!);
        out[i + c] = value;
      }
      out[i + 3] = data[i + 3]!;
    }
  }
  return { width, height, data: out };
}

/** 应用全部滤镜（亮度/对比度/饱和度/锐化）。 */
export function applyFilters(src: PixelBuffer, filters: Filters): PixelBuffer {
  const toned = applyTone(src, filters);
  return filters.sharpen !== 0 ? applySharpen(toned, filters.sharpen / 100) : toned;
}

/** 马赛克：矩形内按 blockSize 像素取块平均。 */
export function applyMosaic(
  src: PixelBuffer,
  rect: NormalizedRect,
  blockSize: number,
): PixelBuffer {
  const { width, height, data } = src;
  const block = Math.max(2, Math.round(blockSize));
  const x0 = Math.max(0, Math.round(rect.x * width));
  const y0 = Math.max(0, Math.round(rect.y * height));
  const x1 = Math.min(width, Math.round((rect.x + rect.w) * width));
  const y1 = Math.min(height, Math.round((rect.y + rect.h) * height));
  if (x1 <= x0 || y1 <= y0) return src;

  const out = new Uint8ClampedArray(data);
  for (let by = y0; by < y1; by += block) {
    for (let bx = x0; bx < x1; bx += block) {
      const ex = Math.min(x1, bx + block);
      const ey = Math.min(y1, by + block);
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let y = by; y < ey; y += 1) {
        for (let x = bx; x < ex; x += 1) {
          const i = (y * width + x) * 4;
          r += data[i]!;
          g += data[i + 1]!;
          b += data[i + 2]!;
          count += 1;
        }
      }
      const ar = r / count;
      const ag = g / count;
      const ab = b / count;
      for (let y = by; y < ey; y += 1) {
        for (let x = bx; x < ex; x += 1) {
          const i = (y * width + x) * 4;
          out[i] = ar;
          out[i + 1] = ag;
          out[i + 2] = ab;
        }
      }
    }
  }
  return { width, height, data: out };
}

/** 旋转 + 翻转后的尺寸（裁剪前）。 */
export function orientedSize(
  width: number,
  height: number,
  rotation: Rotation,
): { width: number; height: number } {
  return rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/**
 * 计算最终导出尺寸：裁剪后的尺寸按 targetWidth / targetHeight 缩放。
 * - 两者都给出：精确使用（自由拉伸）
 * - 只给一边：另一边等比
 * - 非法值（≤0 / 非整数）当作未给出
 */
export function computeOutputSize(
  state: EditState,
  sourceWidth: number,
  sourceHeight: number,
): { width: number; height: number } {
  const oriented = orientedSize(sourceWidth, sourceHeight, state.rotation);
  let width = oriented.width;
  let height = oriented.height;
  if (state.crop) {
    width = Math.max(1, Math.round(state.crop.w * width));
    height = Math.max(1, Math.round(state.crop.h * height));
  }
  const valid = (n: number | null): n is number => n !== null && Number.isFinite(n) && n >= 1;
  if (valid(state.targetWidth) && valid(state.targetHeight)) {
    return { width: Math.round(state.targetWidth), height: Math.round(state.targetHeight) };
  }
  if (valid(state.targetWidth)) {
    const ratio = Math.round(state.targetWidth) / width;
    return {
      width: Math.round(state.targetWidth),
      height: Math.max(1, Math.round(height * ratio)),
    };
  }
  if (valid(state.targetHeight)) {
    const ratio = Math.round(state.targetHeight) / height;
    return {
      width: Math.max(1, Math.round(width * ratio)),
      height: Math.round(state.targetHeight),
    };
  }
  return { width, height };
}

/**
 * 重放「旋转/翻转 → 裁剪 → 滤镜 → 马赛克」这四段像素运算。
 * 矩形/箭头/画笔/文字标注由 render.ts 用 canvas 2D 叠加（需要字体与描边）。
 */
export function applyPixelOps(src: PixelBuffer, state: EditState): PixelBuffer {
  let buffer = rotate90(src, state.rotation / 90);
  if (state.flipH) buffer = flip(buffer, 'h');
  if (state.flipV) buffer = flip(buffer, 'v');
  if (state.crop) buffer = crop(buffer, state.crop);
  buffer = applyFilters(buffer, state.filters);
  for (const annotation of state.annotations) {
    if (annotation.kind === 'mosaic') {
      buffer = applyMosaic(buffer, annotation.rect, annotation.blockSize);
    }
  }
  return buffer;
}
