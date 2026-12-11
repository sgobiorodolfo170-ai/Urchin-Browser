/**
 * 本地图片编辑器（查看器内编辑态）
 *
 * 数据流：
 * 1. file.image.read → base64 → Blob → createImageBitmap → 像素缓冲（canvas 不跨源污染）
 * 2. 编辑只改状态（EditState），像素运算走 pipeline 纯函数，撤销重做走状态栈
 * 3. 导出：renderEdit → canvas.toBlob → base64 → file.image.write / file.image.saveAs
 *
 * 安全边界（AGENTS.md §六）：
 * - 覆盖保存是破坏性操作，必经 ConfirmDialog 二次确认
 * - 另存默认名 `<原名>-edited.<ext>`，不碰原图
 * - 尺寸超过护栏（4000 万像素 / 单边 12000）拒绝进入编辑，避免渲染进程内存爆
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crop,
  Download,
  Eye,
  FlipHorizontal,
  FlipVertical,
  Grid3x3,
  MoveUpRight,
  Pencil,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Sliders,
  Square,
  Type,
  Undo2,
  Check,
  X,
} from 'lucide-react';
import type { ImageExportFormat } from '@urchin/ipc-contract';
import { Button } from '../../components/ui/button';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { createLogger } from '../../lib/logger';
import { base64ToBytes, formatFromFileName, suggestExportName } from './codec';
import { canRedo, canUndo, commit, createHistory, isPristine, redo, undo } from './history';
import {
  computeOutputSize,
  constrainAspect,
  isEditableSize,
  isValidRect,
  normalizeRect,
  orientedSize,
} from './pipeline';
import { bitmapToBuffer, canvasToBase64, renderEdit, renderOriginal } from './render';
import {
  CROP_ASPECTS,
  DEFAULT_ANNOTATION_COLOR,
  DEFAULT_FONT_SIZE,
  DEFAULT_MOSAIC_BLOCK,
  DEFAULT_STROKE_WIDTH,
  INITIAL_EDIT_STATE,
  type Annotation,
  type EditState,
  type NormalizedRect,
  type PixelBuffer,
  type Rotation,
} from './types';

const log = createLogger('image-editor');

type Tool = 'none' | 'crop' | 'rect' | 'arrow' | 'brush' | 'text' | 'mosaic';

type LoadStatus = 'loading' | 'ready' | 'error';

const COLOR_PRESETS = ['#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#ffffff', '#000000'];

interface Pointer {
  readonly x: number;
  readonly y: number;
}

export interface ImageEditorProps {
  readonly path: string;
  readonly fileName: string;
  /** 轻提示（保存结果 / 失败原因）。 */
  readonly onToast?: (msg: string) => void;
  /** 退出编辑态（回到只读查看）。 */
  readonly onExit: () => void;
}

export function ImageEditor({ path, fileName, onToast, onExit }: ImageEditorProps) {
  const toast = useCallback(
    (msg: string): void => {
      if (onToast) onToast(msg);
      else log.warn(msg);
    },
    [onToast],
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [source, setSource] = useState<PixelBuffer | null>(null);
  const [history, setHistory] = useState(() => createHistory(INITIAL_EDIT_STATE));
  const [tool, setTool] = useState<Tool>('none');
  const [draft, setDraft] = useState<Annotation[]>([]);
  const [dragStart, setDragStart] = useState<Pointer | null>(null);
  const [compare, setCompare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [pendingText, setPendingText] = useState<{ at: Pointer; text: string } | null>(null);
  const [color, setColor] = useState(DEFAULT_ANNOTATION_COLOR);
  const [strokeWidth, setStrokeWidth] = useState(DEFAULT_STROKE_WIDTH);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [blockSize, setBlockSize] = useState(DEFAULT_MOSAIC_BLOCK);
  const [cropAspect, setCropAspect] = useState<number | null>(null);
  const [widthInput, setWidthInput] = useState('');
  const [heightInput, setHeightInput] = useState('');
  const [exportFormat, setExportFormat] = useState<ImageExportFormat>(() =>
    formatFromFileName(fileName),
  );
  const [quality, setQuality] = useState(90);

  const state = history.present;
  const dirty = !isPristine(history, INITIAL_EDIT_STATE);

  // ── 载入原图 ──
  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    void (async () => {
      try {
        const res = (await window.urchin.invoke('file.image.read', { path })) as {
          base64: string;
          mimeType: string;
          size: number;
        };
        if (cancelled) return;
        const bytes = base64ToBytes(res.base64);
        const blob = new Blob([bytes as BlobPart], { type: res.mimeType });
        const bitmap = await createImageBitmap(blob);
        if (cancelled) {
          bitmap.close?.();
          return;
        }
        if (!isEditableSize(bitmap.width, bitmap.height)) {
          bitmap.close?.();
          setErrorMessage(`图片尺寸过大（${bitmap.width}×${bitmap.height}），超出浏览器内编辑上限`);
          setStatus('error');
          return;
        }
        const buffer = bitmapToBuffer(bitmap);
        bitmap.close?.();
        if (cancelled) return;
        setSource(buffer);
        setStatus('ready');
      } catch (e) {
        if (cancelled) return;
        log.warn('image load failed', { path, error: String(e) });
        setErrorMessage(String(e instanceof Error ? e.message : e));
        setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  // ── 渲染（状态 / 草稿 / 原图对比 任一变化即重绘）──
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source || status !== 'ready') return;
    if (compare) renderOriginal(canvas, source);
    else renderEdit(canvas, source, state, draft);
  }, [source, state, draft, compare, status]);

  // 无缩放的基准尺寸（比例滑杆的分母）与含缩放的最终导出尺寸
  const baseSize = useMemo(
    () =>
      source
        ? computeOutputSize(
            { ...state, targetWidth: null, targetHeight: null },
            source.width,
            source.height,
          )
        : null,
    [source, state],
  );
  const outputSize = useMemo(
    () => (source ? computeOutputSize(state, source.width, source.height) : null),
    [source, state],
  );
  const scalePercent =
    baseSize && state.targetWidth !== null
      ? Math.round((state.targetWidth / baseSize.width) * 100)
      : 100;

  const apply = useCallback((next: EditState): void => {
    setHistory((prev) => commit(prev, next));
  }, []);

  const rotate = useCallback(
    (delta: number): void => {
      const rotation = ((((state.rotation + delta) % 360) + 360) % 360) as Rotation;
      // 旋转会改变坐标系，已有的裁剪框与标注不再对齐——清掉裁剪，保留标注由用户自行判断
      apply({ ...state, rotation, crop: null });
    },
    [apply, state],
  );

  const setCrop = useCallback(
    (crop: EditState['crop']): void => apply({ ...state, crop }),
    [apply, state],
  );

  const setFilter = useCallback(
    (key: keyof EditState['filters'], value: number): void =>
      apply({ ...state, filters: { ...state.filters, [key]: value } }),
    [apply, state],
  );

  const addAnnotation = useCallback(
    (annotation: Annotation): void =>
      apply({ ...state, annotations: [...state.annotations, annotation] }),
    [apply, state],
  );

  const removeAnnotation = useCallback(
    (id: string): void =>
      apply({ ...state, annotations: state.annotations.filter((a) => a.id !== id) }),
    [apply, state],
  );

  const applyScale = useCallback((): void => {
    const w = Number(widthInput);
    const h = Number(heightInput);
    const hasW = widthInput.trim() !== '' && Number.isFinite(w) && w >= 1;
    const hasH = heightInput.trim() !== '' && Number.isFinite(h) && h >= 1;
    if (!hasW && !hasH) {
      toast('请输入目标宽度或高度（像素）');
      return;
    }
    apply({
      ...state,
      targetWidth: hasW ? Math.round(w) : null,
      targetHeight: hasH ? Math.round(h) : null,
    });
  }, [apply, heightInput, state, toast, widthInput]);

  const applyScalePercent = useCallback(
    (percent: number): void => {
      if (!baseSize) return;
      const ratio = percent / 100;
      apply({
        ...state,
        targetWidth: Math.max(1, Math.round(baseSize.width * ratio)),
        targetHeight: Math.max(1, Math.round(baseSize.height * ratio)),
      });
    },
    [apply, baseSize, state],
  );

  // ── 画布指针交互 ──
  const toNormalized = useCallback((e: React.PointerEvent<HTMLCanvasElement>): Pointer => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const y = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }, []);

  /** 以 dragStart 为锚点构造裁剪框；选了固定比例时按像素比约束。 */
  const buildCropRect = useCallback(
    (point: Pointer): NormalizedRect => {
      if (!dragStart) return { x: 0, y: 0, w: 0, h: 0 };
      if (cropAspect !== null && source) {
        const oriented = orientedSize(source.width, source.height, state.rotation);
        return constrainAspect(
          dragStart.x,
          dragStart.y,
          point.x,
          point.y,
          oriented.width,
          oriented.height,
          cropAspect,
        );
      }
      return normalizeRect(dragStart.x, dragStart.y, point.x, point.y);
    },
    [cropAspect, dragStart, source, state.rotation],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): void => {
      if (tool === 'none' || tool === 'text') return;
      const point = toNormalized(e);
      setDragStart(point);
      if (tool === 'brush') {
        setDraft([
          {
            id: 'draft',
            kind: 'brush',
            color,
            strokeWidth,
            points: [point],
          },
        ]);
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    [color, strokeWidth, toNormalized, tool],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): void => {
      if (!dragStart) return;
      const point = toNormalized(e);
      if (tool === 'brush') {
        setDraft((prev) =>
          prev.map((a) => (a.kind === 'brush' ? { ...a, points: [...a.points, point] } : a)),
        );
        return;
      }
      if (tool === 'crop') {
        setDraft([
          {
            id: 'draft',
            kind: 'rect',
            color: '#0a84ff',
            strokeWidth: 2,
            rect: buildCropRect(point),
            selection: true,
          },
        ]);
        return;
      }
      if (tool === 'rect' || tool === 'mosaic') {
        const rect = normalizeRect(dragStart.x, dragStart.y, point.x, point.y);
        setDraft([
          tool === 'rect'
            ? { id: 'draft', kind: 'rect', color, strokeWidth, rect }
            : { id: 'draft', kind: 'mosaic', color, rect, blockSize },
        ]);
        return;
      }
      if (tool === 'arrow') {
        setDraft([{ id: 'draft', kind: 'arrow', color, strokeWidth, from: dragStart, to: point }]);
      }
    },
    [blockSize, buildCropRect, color, dragStart, strokeWidth, toNormalized, tool],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): void => {
      if (!dragStart) return;
      const point = toNormalized(e);
      const finished = draft[0];
      setDragStart(null);
      setDraft([]);

      if (tool === 'crop') {
        const rect = buildCropRect(point);
        if (isValidRect(rect)) {
          setCrop(rect);
          setTool('none');
        } else {
          toast('裁剪框太小，请重新拖拽');
        }
        return;
      }
      if (finished?.id !== 'draft') return;
      if (finished.kind === 'brush') {
        if (finished.points.length > 1) addAnnotation({ ...finished, id: crypto.randomUUID() });
        return;
      }
      if (finished.kind === 'rect' && !isValidRect(finished.rect)) return;
      addAnnotation({ ...finished, id: crypto.randomUUID() });
    },
    [addAnnotation, buildCropRect, draft, dragStart, setCrop, toast, toNormalized, tool],
  );

  const handleCanvasClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>): void => {
      if (tool !== 'text') return;
      const rect = e.currentTarget.getBoundingClientRect();
      const x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
      const y = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
      setPendingText({ at: { x, y }, text: '' });
    },
    [tool],
  );

  const commitText = useCallback((): void => {
    if (!pendingText) return;
    const text = pendingText.text.trim();
    if (!text) {
      setPendingText(null);
      return;
    }
    addAnnotation({
      id: crypto.randomUUID(),
      kind: 'text',
      color,
      x: pendingText.at.x,
      y: pendingText.at.y,
      text,
      fontSize,
    });
    setPendingText(null);
  }, [addAnnotation, color, fontSize, pendingText]);

  // ── 导出 ──
  const exportBase64 = useCallback(async (): Promise<string> => {
    if (!source) throw new Error('图片尚未载入');
    const canvas = document.createElement('canvas');
    renderEdit(canvas, source, state);
    return canvasToBase64(canvas, exportFormat, quality);
  }, [exportFormat, quality, source, state]);

  const handleSaveAs = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      const base64 = await exportBase64();
      const dir = path.slice(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')));
      const res = (await window.urchin.invoke('file.image.saveAs', {
        base64,
        defaultName: suggestExportName(fileName, exportFormat),
        ...(dir ? { defaultDir: dir } : {}),
        format: exportFormat,
      })) as { path: string | null };
      if (res.path) toast(`已另存为：${res.path}`);
    } catch (e) {
      toast('另存失败：' + String(e));
    } finally {
      setBusy(false);
    }
  }, [exportBase64, exportFormat, fileName, path, toast]);

  const handleOverwrite = useCallback(async (): Promise<void> => {
    setConfirmOverwrite(false);
    setBusy(true);
    try {
      const base64 = await exportBase64();
      await window.urchin.invoke('file.image.write', { path, base64 });
      toast('已覆盖保存原图');
    } catch (e) {
      toast('保存失败：' + String(e));
    } finally {
      setBusy(false);
    }
  }, [exportBase64, path, toast]);

  const requestExit = useCallback((): void => {
    if (dirty) setConfirmExit(true);
    else onExit();
  }, [dirty, onExit]);

  // ── 键盘：撤销 / 重做 / 取消当前工具 ──
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        setHistory((prev) => (e.shiftKey ? redo(prev) : undo(prev)));
        return;
      }
      if (e.key === 'Escape') {
        setDraft([]);
        setDragStart(null);
        setTool('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (status === 'loading') {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-text-secondary">
        正在载入图片…
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface text-text">
        <p className="text-sm text-error">无法编辑此图片：{errorMessage}</p>
        <Button size="sm" variant="secondary" onClick={onExit}>
          返回查看
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface text-text">
      {/* 顶部工具栏 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setHistory((prev) => undo(prev))}
          disabled={!canUndo(history)}
          aria-label="撤销"
          title="撤销（Ctrl+Z）"
        >
          <Undo2 className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setHistory((prev) => redo(prev))}
          disabled={!canRedo(history)}
          aria-label="重做"
          title="重做（Ctrl+Shift+Z）"
        >
          <Redo2 className="h-4 w-4" />
        </Button>
        <span className="mx-1 h-5 w-px bg-border" />
        <Button size="sm" variant="secondary" onClick={() => rotate(-90)} aria-label="向左旋转">
          <RotateCcw className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="secondary" onClick={() => rotate(90)} aria-label="向右旋转">
          <RotateCw className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => apply({ ...state, flipH: !state.flipH })}
          aria-label="水平翻转"
        >
          <FlipHorizontal className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => apply({ ...state, flipV: !state.flipV })}
          aria-label="垂直翻转"
        >
          <FlipVertical className="h-4 w-4" />
        </Button>
        <span className="mx-1 h-5 w-px bg-border" />
        <Button
          size="sm"
          variant={tool === 'crop' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'crop' ? 'none' : 'crop')}
          aria-label="裁剪"
          title="拖拽选框后自动应用"
        >
          <Crop className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant={tool === 'rect' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'rect' ? 'none' : 'rect')}
          aria-label="矩形标注"
        >
          <Square className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant={tool === 'arrow' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'arrow' ? 'none' : 'arrow')}
          aria-label="箭头标注"
        >
          <MoveUpRight className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant={tool === 'brush' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'brush' ? 'none' : 'brush')}
          aria-label="画笔标注"
        >
          <Pencil className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant={tool === 'text' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'text' ? 'none' : 'text')}
          aria-label="文字标注"
          title="点击画布定位，再在右侧输入文字"
        >
          <Type className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          variant={tool === 'mosaic' ? 'primary' : 'secondary'}
          onClick={() => setTool(tool === 'mosaic' ? 'none' : 'mosaic')}
          aria-label="马赛克"
        >
          <Grid3x3 className="h-4 w-4" />
        </Button>
        <span className="mx-1 h-5 w-px bg-border" />
        <Button
          size="sm"
          variant={compare ? 'primary' : 'secondary'}
          onPointerDown={() => setCompare(true)}
          onPointerUp={() => setCompare(false)}
          onPointerLeave={() => setCompare(false)}
          aria-label="按住看原图"
          title="按住查看原图"
        >
          <Eye className="h-4 w-4" />
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleSaveAs()}
            disabled={busy}
            aria-label="另存为"
          >
            <Download className="mr-1 h-4 w-4" /> 另存为
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => setConfirmOverwrite(true)}
            disabled={busy || !dirty}
            aria-label="保存"
          >
            <Save className="mr-1 h-4 w-4" /> 保存
          </Button>
          <Button size="sm" variant="secondary" onClick={requestExit} aria-label="完成">
            <Check className="mr-1 h-4 w-4" /> 完成
          </Button>
        </div>
      </div>

      {/* 主体：画布 + 参数面板 */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 items-center justify-center overflow-auto bg-surface-secondary/50 p-4">
          <canvas
            ref={canvasRef}
            className="max-h-full max-w-full object-contain"
            style={{ cursor: tool === 'none' ? 'default' : 'crosshair' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onClick={handleCanvasClick}
          />
        </div>

        <div className="flex w-64 shrink-0 flex-col gap-4 overflow-auto border-l border-border p-3 text-xs">
          {/* 调整 */}
          <section className="flex flex-col gap-2">
            <h3 className="flex items-center gap-1 font-medium">
              <Sliders className="h-3.5 w-3.5" /> 调整
            </h3>
            {(
              [
                ['brightness', '亮度'],
                ['contrast', '对比度'],
                ['saturation', '饱和度'],
                ['sharpen', '锐化'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-text-secondary">{label}</span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={state.filters[key]}
                  onChange={(e) => setFilter(key, Number(e.target.value))}
                  aria-label={label}
                  className="min-w-0 flex-1"
                />
                <span className="w-8 shrink-0 text-right tabular-nums">{state.filters[key]}</span>
              </label>
            ))}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => apply({ ...state, filters: INITIAL_EDIT_STATE.filters })}
              disabled={
                state.filters.brightness === 0 &&
                state.filters.contrast === 0 &&
                state.filters.saturation === 0 &&
                state.filters.sharpen === 0
              }
            >
              重置调整
            </Button>
          </section>

          {/* 缩放：百分比滑杆 + 指定宽高 */}
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">缩放</h3>
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-text-secondary">比例</span>
              <input
                type="range"
                min={10}
                max={400}
                step={5}
                value={scalePercent}
                onChange={(e) => applyScalePercent(Number(e.target.value))}
                aria-label="缩放比例"
                className="min-w-0 flex-1"
              />
              <span className="w-10 shrink-0 text-right tabular-nums">{scalePercent}%</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={1}
                value={widthInput}
                onChange={(e) => setWidthInput(e.target.value)}
                placeholder={baseSize ? String(baseSize.width) : '宽'}
                aria-label="目标宽度"
                className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1"
              />
              <span className="shrink-0 text-text-secondary">×</span>
              <input
                type="number"
                min={1}
                value={heightInput}
                onChange={(e) => setHeightInput(e.target.value)}
                placeholder={baseSize ? String(baseSize.height) : '高'}
                aria-label="目标高度"
                className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1"
              />
              <Button size="sm" variant="secondary" onClick={applyScale}>
                应用
              </Button>
            </div>
            {outputSize && (
              <p className="text-text-secondary">
                当前输出：{outputSize.width}×{outputSize.height}
              </p>
            )}
            {(state.targetWidth !== null || state.targetHeight !== null) && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => apply({ ...state, targetWidth: null, targetHeight: null })}
              >
                还原原始尺寸
              </Button>
            )}
          </section>

          {/* 裁剪：常用比例 + 取消 */}
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">裁剪</h3>
            <div className="flex flex-wrap gap-1">
              {CROP_ASPECTS.map(({ value, label }) => (
                <button
                  key={label}
                  type="button"
                  aria-label={`比例 ${label}`}
                  aria-pressed={cropAspect === value}
                  onClick={() => {
                    setCropAspect(value);
                    setTool('crop');
                  }}
                  className={`rounded border px-1.5 py-0.5 ${
                    cropAspect === value
                      ? 'border-primary text-primary'
                      : 'border-border text-text-secondary hover:bg-surface-secondary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-text-secondary">选择比例后在画布上拖拽裁剪框</p>
            {state.crop && (
              <Button size="sm" variant="secondary" onClick={() => setCrop(null)}>
                <X className="mr-1 h-3.5 w-3.5" /> 取消裁剪
              </Button>
            )}
          </section>

          {/* 标注样式 */}
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">标注样式</h3>
            <div className="flex flex-wrap gap-1">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-label={`颜色 ${preset}`}
                  onClick={() => setColor(preset)}
                  className={`h-5 w-5 rounded border ${
                    color === preset ? 'border-primary ring-1 ring-primary' : 'border-border'
                  }`}
                  style={{ backgroundColor: preset }}
                />
              ))}
            </div>
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-text-secondary">线宽</span>
              <input
                type="range"
                min={1}
                max={24}
                value={strokeWidth}
                onChange={(e) => setStrokeWidth(Number(e.target.value))}
                aria-label="线宽"
                className="min-w-0 flex-1"
              />
              <span className="w-8 shrink-0 text-right tabular-nums">{strokeWidth}</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-text-secondary">字号</span>
              <input
                type="range"
                min={12}
                max={96}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                aria-label="字号"
                className="min-w-0 flex-1"
              />
              <span className="w-8 shrink-0 text-right tabular-nums">{fontSize}</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-text-secondary">马赛克</span>
              <input
                type="range"
                min={4}
                max={64}
                value={blockSize}
                onChange={(e) => setBlockSize(Number(e.target.value))}
                aria-label="马赛克块大小"
                className="min-w-0 flex-1"
              />
              <span className="w-8 shrink-0 text-right tabular-nums">{blockSize}</span>
            </label>
            {pendingText && (
              <div className="flex flex-col gap-1">
                <input
                  type="text"
                  value={pendingText.text}
                  onChange={(e) => setPendingText({ ...pendingText, text: e.target.value })}
                  placeholder="输入文字"
                  aria-label="文字内容"
                  className="rounded border border-border bg-surface px-2 py-1"
                />
                <Button size="sm" variant="primary" onClick={commitText}>
                  添加文字
                </Button>
              </div>
            )}
            {state.annotations.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  removeAnnotation(state.annotations[state.annotations.length - 1]!.id)
                }
              >
                删除最后一个标注
              </Button>
            )}
          </section>

          {/* 导出 */}
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">导出</h3>
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-text-secondary">格式</span>
              <select
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as ImageExportFormat)}
                aria-label="导出格式"
                className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1"
              >
                <option value="png">PNG（无损）</option>
                <option value="jpeg">JPG</option>
                <option value="webp">WebP</option>
              </select>
            </label>
            {exportFormat !== 'png' && (
              <label className="flex items-center gap-2">
                <span className="w-14 shrink-0 text-text-secondary">质量</span>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={quality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  aria-label="导出质量"
                  className="min-w-0 flex-1"
                />
                <span className="w-8 shrink-0 text-right tabular-nums">{quality}</span>
              </label>
            )}
          </section>
        </div>
      </div>

      {/* 覆盖保存是破坏性操作：二次确认 */}
      <ConfirmDialog
        open={confirmOverwrite}
        title="覆盖原图"
        message={`将用编辑后的图片覆盖原文件（${fileName}），此操作不可撤销。建议先「另存为」。`}
        onDismiss={() => setConfirmOverwrite(false)}
        actions={[
          {
            label: '覆盖保存',
            variant: 'danger',
            autoFocus: true,
            onClick: () => void handleOverwrite(),
          },
          { label: '取消', onClick: () => setConfirmOverwrite(false) },
        ]}
      />

      <ConfirmDialog
        open={confirmExit}
        title="放弃未保存的修改"
        message="当前编辑尚未保存，退出将丢失这些修改。"
        onDismiss={() => setConfirmExit(false)}
        actions={[
          {
            label: '放弃修改并退出',
            variant: 'danger',
            autoFocus: true,
            onClick: () => {
              setConfirmExit(false);
              onExit();
            },
          },
          { label: '继续编辑', onClick: () => setConfirmExit(false) },
        ]}
      />
    </div>
  );
}
