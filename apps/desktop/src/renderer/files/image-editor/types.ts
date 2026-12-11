/**
 * 图片编辑器 · 数据类型与默认状态
 *
 * 编辑状态是**非破坏性操作流水线**：原图像素永不原地修改，导出时按
 * 「旋转/翻转 → 裁剪 → 滤镜 → 马赛克/标注 → 缩放」顺序重放。
 * 好处：撤销/重做就是状态栈（不存像素快照，内存恒定），
 * 「按住看原图」就是跳过全部操作直接画原图。
 */

/** RGBA 像素缓冲（与 ImageData 同构，但不依赖 canvas API，便于单测）。 */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** 归一化矩形（0..1，相对当前工作画布），拖拽与裁剪共用。 */
export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** 调整参数：每项 -100..100，0 = 不处理。 */
export interface Filters {
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly sharpen: number;
}

/** 标注基类：坐标均为工作画布的归一化值（0..1），与分辨率无关。 */
interface AnnotationBase {
  readonly id: string;
  readonly color: string;
}

export interface RectAnnotation extends AnnotationBase {
  readonly kind: 'rect';
  readonly rect: NormalizedRect;
  readonly strokeWidth: number;
  /** 选区语义（裁剪框草稿）：渲染时压暗框外区域并内缩描边，而不是画普通标注。 */
  readonly selection?: boolean;
}

export interface ArrowAnnotation extends AnnotationBase {
  readonly kind: 'arrow';
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly strokeWidth: number;
}

export interface BrushAnnotation extends AnnotationBase {
  readonly kind: 'brush';
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly strokeWidth: number;
}

export interface TextAnnotation extends AnnotationBase {
  readonly kind: 'text';
  readonly x: number;
  readonly y: number;
  readonly text: string;
  /** 字号（像素，相对导出画布宽度的百分比换算前的绝对值）。 */
  readonly fontSize: number;
}

/** 马赛克：按 blockSize 像素取块平均，遮挡敏感信息。 */
export interface MosaicAnnotation extends AnnotationBase {
  readonly kind: 'mosaic';
  readonly rect: NormalizedRect;
  readonly blockSize: number;
}

export type Annotation =
  RectAnnotation | ArrowAnnotation | BrushAnnotation | TextAnnotation | MosaicAnnotation;

/** 旋转角度：只支持 90° 整数倍（无损且无需重采样）。 */
export type Rotation = 0 | 90 | 180 | 270;

/** 完整编辑状态。 */
export interface EditState {
  readonly rotation: Rotation;
  readonly flipH: boolean;
  readonly flipV: boolean;
  /** 裁剪框（null = 未裁剪）；坐标相对旋转/翻转后的图。 */
  readonly crop: NormalizedRect | null;
  /** 导出目标宽度（像素）；null = 未指定。 */
  readonly targetWidth: number | null;
  /** 导出目标高度（像素）；与 targetWidth 同时指定时精确生效，单独指定时另一边等比。 */
  readonly targetHeight: number | null;
  readonly filters: Filters;
  readonly annotations: readonly Annotation[];
}

/** 裁剪常用比例（null = 自由拖拽）。 */
export const CROP_ASPECTS: readonly { readonly value: number | null; readonly label: string }[] = [
  { value: null, label: '自由' },
  { value: 1, label: '1:1' },
  { value: 4 / 3, label: '4:3' },
  { value: 3 / 2, label: '3:2' },
  { value: 16 / 9, label: '16:9' },
  { value: 9 / 16, label: '9:16' },
];

export const DEFAULT_FILTERS: Filters = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  sharpen: 0,
};

export const INITIAL_EDIT_STATE: EditState = {
  rotation: 0,
  flipH: false,
  flipV: false,
  crop: null,
  targetWidth: null,
  targetHeight: null,
  filters: DEFAULT_FILTERS,
  annotations: [],
};

/** 编辑尺寸护栏：超过即拒绝进入编辑（避免渲染进程内存被单张图撑爆）。 */
export const MAX_EDITABLE_PIXELS = 40_000_000;
export const MAX_EDITABLE_SIDE = 12_000;

/** 标注默认样式。 */
export const DEFAULT_STROKE_WIDTH = 4;
export const DEFAULT_FONT_SIZE = 28;
export const DEFAULT_MOSAIC_BLOCK = 16;
export const DEFAULT_ANNOTATION_COLOR = '#ff3b30';
