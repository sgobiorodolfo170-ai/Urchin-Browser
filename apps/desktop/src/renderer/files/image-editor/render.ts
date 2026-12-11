/**
 * 图片编辑 · canvas 渲染 glue（唯一依赖 DOM canvas API 的模块）
 *
 * 拆出来是为了让管线（pipeline）与历史栈（history）保持纯函数、可在 jsdom 单测；
 * 本模块只做「像素缓冲 ↔ canvas」的搬运与矢量标注绘制。
 */
import { applyPixelOps, computeOutputSize } from './pipeline';
import type { Annotation, EditState, NormalizedRect, PixelBuffer } from './types';
import { exportMime } from './codec';
import type { ImageExportFormat } from '@urchin/ipc-contract';

/** ImageBitmap → 像素缓冲（读回 RGBA，供纯函数管线处理）。 */
export function bitmapToBuffer(bitmap: ImageBitmap): PixelBuffer {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.drawImage(bitmap, 0, 0);
  const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width: image.width, height: image.height, data: image.data };
}

function putBuffer(ctx: CanvasRenderingContext2D, buffer: PixelBuffer): void {
  ctx.putImageData(
    new ImageData(new Uint8ClampedArray(buffer.data), buffer.width, buffer.height),
    0,
    0,
  );
}

/**
 * 选区（裁剪框）描边几何：线宽随画布自适应，并内缩半个线宽。
 *
 * 为什么：普通 2px 描边在大图上会被预览缩放抹没；选框贴画布边缘时
 * 一半描边落在画布外被裁掉，只剩另一侧可见（表现为「只有左右边框」）。
 * 内缩后四条边始终完整落在画布内，线宽也按画布尺寸放大保证可见。
 */
export function selectionFrameGeometry(
  rect: NormalizedRect,
  width: number,
  height: number,
): { x: number; y: number; w: number; h: number; lineWidth: number } {
  const lineWidth = Math.max(2, Math.round(Math.min(width, height) / 250));
  return {
    x: rect.x * width + lineWidth / 2,
    y: rect.y * height + lineWidth / 2,
    w: Math.max(0, rect.w * width - lineWidth),
    h: Math.max(0, rect.h * height - lineWidth),
    lineWidth,
  };
}

/** 矢量标注（矩形 / 箭头 / 画笔 / 文字）——马赛克已在像素阶段完成。 */
function drawAnnotations(
  ctx: CanvasRenderingContext2D,
  annotations: readonly Annotation[],
  width: number,
  height: number,
): void {
  for (const annotation of annotations) {
    ctx.save();
    ctx.strokeStyle = annotation.color;
    ctx.fillStyle = annotation.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (annotation.kind === 'rect') {
      if (annotation.selection) {
        // 裁剪框（选区）：框外压暗 + 内缩描边，保证贴边拖拽时四条边完整可见。
        const frame = selectionFrameGeometry(annotation.rect, width, height);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        const x = annotation.rect.x * width;
        const y = annotation.rect.y * height;
        const w = annotation.rect.w * width;
        const h = annotation.rect.h * height;
        ctx.fillRect(0, 0, width, y);
        ctx.fillRect(0, y + h, width, Math.max(0, height - (y + h)));
        ctx.fillRect(0, y, x, h);
        ctx.fillRect(x + w, y, Math.max(0, width - (x + w)), h);
        ctx.lineWidth = frame.lineWidth;
        ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
      } else {
        ctx.lineWidth = annotation.strokeWidth;
        ctx.strokeRect(
          annotation.rect.x * width,
          annotation.rect.y * height,
          annotation.rect.w * width,
          annotation.rect.h * height,
        );
      }
    } else if (annotation.kind === 'arrow') {
      const x1 = annotation.from.x * width;
      const y1 = annotation.from.y * height;
      const x2 = annotation.to.x * width;
      const y2 = annotation.to.y * height;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(8, annotation.strokeWidth * 3);
      ctx.lineWidth = annotation.strokeWidth;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - head * Math.cos(angle - Math.PI / 6),
        y2 - head * Math.sin(angle - Math.PI / 6),
      );
      ctx.lineTo(
        x2 - head * Math.cos(angle + Math.PI / 6),
        y2 - head * Math.sin(angle + Math.PI / 6),
      );
      ctx.closePath();
      ctx.fill();
    } else if (annotation.kind === 'brush') {
      if (annotation.points.length > 0) {
        ctx.lineWidth = annotation.strokeWidth;
        ctx.beginPath();
        annotation.points.forEach((point, index) => {
          const px = point.x * width;
          const py = point.y * height;
          if (index === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
    } else if (annotation.kind === 'text') {
      ctx.font = `${annotation.fontSize}px sans-serif`;
      ctx.textBaseline = 'top';
      ctx.fillText(annotation.text, annotation.x * width, annotation.y * height);
    }
    ctx.restore();
  }
}

/**
 * 把编辑状态渲染到目标 canvas（导出与预览共用）。
 * 像素阶段先在临时 canvas 完成，再连同标注一起缩放到最终尺寸——
 * 这样标注线宽与文字大小随缩放等比变化，不会出现「图缩了标注没缩」。
 */
export function renderEdit(
  canvas: HTMLCanvasElement,
  source: PixelBuffer,
  state: EditState,
  draft: readonly Annotation[] = [],
): void {
  const pixelStage = applyPixelOps(source, state);
  const { width, height } = computeOutputSize(state, source.width, source.height);

  const working = document.createElement('canvas');
  working.width = pixelStage.width;
  working.height = pixelStage.height;
  const workingCtx = working.getContext('2d');
  const ctx = canvas.getContext('2d');
  if (!workingCtx || !ctx) return;

  putBuffer(workingCtx, pixelStage);
  drawAnnotations(
    workingCtx,
    [...state.annotations, ...draft],
    pixelStage.width,
    pixelStage.height,
  );

  canvas.width = width;
  canvas.height = height;
  ctx.drawImage(working, 0, 0, width, height);
}

/** 原图直出（「按住看原图」用）：跳过全部操作。 */
export function renderOriginal(canvas: HTMLCanvasElement, source: PixelBuffer): void {
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  putBuffer(ctx, source);
}

/** canvas → base64（按格式与质量编码）。 */
export async function canvasToBase64(
  canvas: HTMLCanvasElement,
  format: ImageExportFormat,
  quality: number,
): Promise<string> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, exportMime(format), format === 'png' ? undefined : quality / 100);
  });
  if (!blob) throw new Error('图片编码失败');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
