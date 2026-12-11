import '../styles/utilities.css';
/**
 * 本地文件查看器 / 文件夹浏览器（urchin://file-viewer）
 *
 * 职责：在主窗口 React 中渲染本地文件与文件夹浏览：
 * - 文件查看（?path=）：image → <img>；video/audio → 媒体元素；pdf → <iframe>
 *   （Chromium 内置 PDF 查看器）；markdown/json/txt → 文本渲染
 * - 目录浏览（?dir=）：资源管理器式列表（面包屑路径 + 列头排序 + 单击选择 /
 *   双击打开 + 状态栏），子目录在前，点击进入
 * - 同目录连续查看：打开文件时自动捕获所在目录，列出同目录全部可预览文件，
 *   工具栏上/下一个 + 键盘 ←/→ 在同标签内自由切换（不限类型）
 * - 图片查看：标题栏置顶（上/下一个居中、编辑入口在右），滚轮以光标为锚点
 *   缩放图片，放大后可按住左键拖动，鼠标前进/后退键切换上/下一个
 *
 * 数据/资源流：
 * - 文件元数据与目录列表经 IPC（file.stat / file.dir）
 * - 媒体/PDF/图片内容经 urchin://file-resource 协议流式加载（主进程 Range 支持）
 *
 * 安全（AGENTS.md §六 跨进程边界 + XSS 防御）：
 * - 所有 IPC 入参/出参经 zod 校验（window.urchin.invoke 封装层自动执行）
 * - Markdown 渲染禁用 raw HTML（自定义 renderer 丢弃 <html> token），
 *   链接 href 仅放行 http/https/mailto/#，其余降级为纯文本
 * - json/txt 走 React 文本节点渲染（自动 HTML 转义），不用 dangerouslySetInnerHTML
 * - 本地文件内容经 file-resource 协议加载（主进程校验 Referer 必须 urchin://）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { marked, type Tokens } from 'marked';
import {
  Folder,
  FileText,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Image as ImageIcon,
  Music,
  Pause,
  Pencil,
  Play,
  Check,
  RefreshCw,
  Video,
  Volume2,
} from 'lucide-react';
import type { FileKind } from '@urchin/ipc-contract';
import { isTextKind, planTextRender, type ReadPlan, type TextKind } from './read-plan';
import { useEditSession } from './editor/use-edit-session';
import { PlainTextEditor } from './editor/PlainTextEditor';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Button } from '../components/ui/button';
import { getCurrentWindowId } from '../lib/current-window';
import { createLogger } from '../lib/logger';
import { useFileResourceToken } from '../lib/use-file-resource-token';
import { formatTime, useAudioPlayer } from '../player/audio-player';
import { ImageEditor } from './image-editor/ImageEditor';

const log = createLogger('file-viewer');

// ───────────────── 常量 ─────────────────

/** 视频键盘 seek 步进（秒）。 */
const VIDEO_SEEK_STEP = 10;
/** 视频键盘音量步进（0~1）：每按一次 ↑/↓ 增减 2%。 */
const VIDEO_VOLUME_STEP = 0.02;

/** 图片滚轮缩放灵敏度：每 100 deltaY 缩放 e^0.2 ≈ 1.22 倍。 */
const IMAGE_ZOOM_WHEEL_SENSITIVITY = 0.002;
/** 图片缩放范围（相对适应窗口的倍率）。 */
const IMAGE_ZOOM_MIN = 0.25;
const IMAGE_ZOOM_MAX = 8;

/** 类型分类 → 展示徽标文案。 */
const KIND_LABELS: Readonly<Record<FileKind, string>> = {
  audio: '音频',
  video: '视频',
  pdf: 'PDF',
  image: '图片',
  html: 'HTML',
  mhtml: 'MHTML',
  markdown: 'Markdown',
  json: 'JSON',
  text: '文本',
  binary: '二进制',
  docx: 'Word 文档',
  pptx: 'PowerPoint',
  xlsx: 'Excel 表格',
};

/** 可网页化预览的文件类型（序列成员）。html 走 file:// 直开、binary 不支持预览，均不入选。 */
const PREVIEWABLE_KINDS: ReadonlySet<FileKind> = new Set([
  'audio',
  'video',
  'pdf',
  'image',
  'markdown',
  'json',
  'text',
]);

/** 目录条目（与 ipc-contract FileDirEntry 对齐；invoke 返回 unknown，此处局部定型）。 */
interface DirEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: FileKind;
  readonly isDir: boolean;
  readonly size: number;
}

/** file.stat IPC 出参。 */
interface FileStatResult {
  readonly name: string;
  readonly size: number;
  readonly kind: FileKind;
}

/** file.read IPC 出参。 */
interface FileReadResult {
  readonly content: string;
  readonly truncated: boolean;
  readonly totalSize: number;
  readonly readBytes: number;
}

// ───────────────── 工具函数（纯函数，便于单测） ─────────────────

/** 解析 urchin://file-viewer URL 的 path / dir 参数。 */
export function getViewerParams(url: string): { path: string | null; dir: string | null } {
  try {
    const u = new URL(url);
    if (u.hostname !== 'file-viewer') return { path: null, dir: null };
    return { path: u.searchParams.get('path'), dir: u.searchParams.get('dir') };
  } catch {
    return { path: null, dir: null };
  }
}

/** 从 urchin://file-viewer URL 提取文件绝对路径；URL 非法或无 path 参数返回 null。 */
export function extractViewerPath(url: string): string | null {
  return getViewerParams(url).path;
}

/** 构造 file-resource 资源 URL（FileViewer 内嵌媒体/PDF/图片加载用）。
 *  必须携带主进程下发的访问令牌——缺令牌协议层直接 403（防远程网页盗读本地文件）。 */
export function fileResourceUrl(path: string, token: string): string {
  return `urchin://file-resource/${encodeURIComponent(path)}?token=${encodeURIComponent(token)}`;
}

/** 取路径所在目录（Windows 反斜杠 + 正斜杠兼容）；无目录分隔符返回原路径。 */
export function dirname(p: string): string {
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return idx <= 0 ? p : p.slice(0, idx);
}

/** 取目录的上一级；盘符根（C:\）或已到顶返回 null（无上一级）。 */
export function parentDir(p: string): string | null {
  const trimmed = p.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (idx < 0) return null;
  const parent = trimmed.slice(0, idx);
  if (/^[a-zA-Z]:$/.test(parent)) return null;
  return parent.length > 0 ? parent : null;
}

/** 字节数 → 可读大小字符串（B/KB/MB/GB）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** 图片缩放倍率收敛到允许范围（滚轮无级缩放用；非有限值回落到 1）。 */
export function clampImageZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, zoom));
}

/**
 * 图片平移量收敛：未放大（≤1x）永远居中；放大时限制在 (zoom-1)*尺寸/2 内，
 * 保证缩放后的图片始终覆盖视口、不会被拖出视野。
 */
export function clampImagePan(
  pan: { readonly x: number; readonly y: number },
  zoom: number,
  width: number,
  height: number,
): { x: number; y: number } {
  if (!Number.isFinite(zoom) || zoom <= 1) return { x: 0, y: 0 };
  const maxX = ((zoom - 1) * width) / 2;
  const maxY = ((zoom - 1) * height) / 2;
  return {
    x: Math.min(maxX, Math.max(-maxX, pan.x)),
    y: Math.min(maxY, Math.max(-maxY, pan.y)),
  };
}

/** HTML 属性值转义（防属性注入）。 */
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 链接协议白名单：http/https/mailto/页内锚点。 */
function isSafeLink(href: string): boolean {
  return /^(https?:|mailto:|#)/i.test(href);
}

/**
 * 构建安全 Markdown 渲染器：丢弃 raw HTML + 过滤危险链接。
 * v18 marked.parse 的 options.renderer 需要 _Renderer 实例（泛型显式 string）。
 */
function buildMarkdownRenderer() {
  const renderer = new marked.Renderer<string, string>();
  // raw HTML（如 <script>、<iframe>）一律丢弃，防 XSS（无参箭头函数：
  // TS 允许少参赋值给多参签名，且避免未使用参数触发 lint）
  renderer.html = (): string => '';
  // 非法协议链接降级为纯文本（保留可见文字，不生成 <a>）
  renderer.link = ({ href, title, text }: Tokens.Link): string => {
    if (!href || !isSafeLink(href)) return text;
    const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
    return `<a href="${escapeAttr(href)}"${titleAttr}>${text}</a>`;
  };
  return renderer;
}

/**
 * JSON 内容美化：可解析则格式化缩进，不可解析（非 JSON）返回原文，
 * 由调用方按纯文本渲染。不抛异常。
 */
export function formatJsonContent(content: string): string {
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}

// ───────────────── 组件 ─────────────────

/**
 * 无法内联渲染时的兜底块：说明原因 + 「用系统程序打开」出口。
 *
 * 场景：媒体解码失败、binary/html 类型、图片损坏。没有这个出口时用户只能
 * 关掉标签页，且不知道文件本身没问题、只是浏览器不解码。
 */
function ExternalOpenFallback({
  message,
  onOpen,
}: {
  readonly message: string;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-text-secondary">
      <p className="text-text">{message}</p>
      <p className="text-sm">可以改用系统默认程序打开</p>
      <Button size="sm" variant="secondary" className="mt-1" onClick={onOpen}>
        用系统程序打开
      </Button>
    </div>
  );
}

interface FileViewerProps {
  /** 当前激活标签的 URL（urchin://file-viewer/?path=... 或 ?dir=...）。 */
  readonly url: string;
  /** 导航回调（同标签切换到下一张/上级目录等），由 App 注入 handleNavigate。 */
  readonly onNavigate?: (url: string) => void;
  /** 所属标签 id（编辑守卫注册归属）。 */
  readonly tabId?: number;
  /** 轻提示（保存失败等），由 App 注入 toast。 */
  readonly onToast?: (msg: string) => void;
}

/** 入口：按 URL 参数分发到文件查看 / 目录浏览。 */
export function FileViewer({ url, onNavigate, tabId, onToast }: FileViewerProps) {
  const { path, dir } = getViewerParams(url);
  if (dir !== null && path === null) {
    return <DirBrowser dir={dir} onNavigate={onNavigate} />;
  }
  return <FileViewerInner path={path} onNavigate={onNavigate} tabId={tabId} onToast={onToast} />;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'error'; readonly message: string };

/** 预览提示（内容区上方横幅）：超阈值 → 头部截断预览。
 * 语义说明：plan.renderAs 降级（如 markdown >2MB）必然伴随截断
 * （阈值 = 头部大小），故无需单独的「降级未截断」形态。 */
type PreviewNote = {
  readonly type: 'truncated';
  readonly totalSize: number;
  readonly readBytes: number;
} | null;

/** 文件查看（单文件渲染 + 同类型连续导航 + 编辑模式）。 */
function FileViewerInner({
  path,
  onNavigate,
  tabId,
  onToast,
}: {
  readonly path: string | null;
  readonly onNavigate?: (url: string) => void;
  readonly tabId?: number;
  readonly onToast?: (msg: string) => void;
}) {
  const [meta, setMeta] = useState<FileStatResult | null>(null);
  // file-resource 访问令牌（未就绪前不渲染本地资源，避免空 src 触发解码失败兜底）
  const resourceToken = useFileResourceToken();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [content, setContent] = useState<string>('');
  const [markdownHtml, setMarkdownHtml] = useState<string>('');
  // 文本渲染形态（read-plan 决策结果）：markdown 原生渲染 / json 美化 / 纯文本
  const [renderAs, setRenderAs] = useState<TextKind>('text');
  // 预览横幅：截断预览（超大文件）
  const [previewNote, setPreviewNote] = useState<PreviewNote>(null);
  // 读取计划（编辑会话取 maxBytes 用；null = 尚未就绪）
  const [plan, setPlan] = useState<ReadPlan | null>(null);
  // 保存后回读盘上内容刷新阅读态（+1 触发加载 effect 重跑）
  const [reloadKey, setReloadKey] = useState(0);
  // 同目录序列：同目录下全部可预览文件（自动捕获所在文件夹），用于上/下一个自由切换
  const [sequence, setSequence] = useState<readonly string[]>([]);
  const [seqIndex, setSeqIndex] = useState(-1);
  // 视频元素引用：键盘 ←/→ 控制进度、↑/↓ 控制音量（仅视频查看模式）。
  // 音量浮层：按 ↑/↓ 调音量时短暂弹出（喇叭 + 竖条 + 百分比），1.5s 自动消失。
  // 原生 controls 的音量条只能点击喇叭弹出（Shadow DOM 不可编程触发），故自绘轻量浮层。
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [volume, setVolume] = useState(1);
  const [volumeVisible, setVolumeVisible] = useState(false);
  const volumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 媒体/图片解码失败（编解码不支持、文件损坏、协议读取被拒）：显示兜底出口。
  // 没有它时 <img>/<video> 失败只留一片空白，用户会以为「本浏览器打不开这种格式」，
  // 也无从知道可以改用系统默认程序。
  const [mediaError, setMediaError] = useState(false);
  // 图片编辑态：进入后由 ImageEditor 接管内容区（自带未保存确认）
  const [imageEditing, setImageEditing] = useState(false);
  // 图片查看缩放/平移（滚轮以光标为锚点缩放；放大后左键拖动平移；切换文件复位）。
  // ref 保存最新值供 window 级滚轮/拖动监听读取，避免每次缩放都重订阅监听器。
  const imageCanvasRef = useRef<HTMLDivElement | null>(null);
  const imageZoomRef = useRef(1);
  const imagePanRef = useRef({ x: 0, y: 0 });
  const imageDragRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const [imageZoom, setImageZoom] = useState(1);
  const [imagePan, setImagePan] = useState({ x: 0, y: 0 });
  const [imageDragging, setImageDragging] = useState(false);
  // 图片原始像素尺寸（<img> 加载完成才有值；标题栏在文件大小后展示）
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);

  /** 同步更新缩放/平移（ref 与渲染 state 一起写，保证事件监听读到最新值）。 */
  const setImageTransform = useCallback((zoom: number, pan: { x: number; y: number }): void => {
    imageZoomRef.current = zoom;
    imagePanRef.current = pan;
    setImageZoom(zoom);
    setImagePan(pan);
  }, []);

  // 编辑会话（阅读/编辑互切、脏状态、草稿、保存/放弃、离开确认）
  const noopToast = useRef((msg: string): void => {
    if (msg) console.info(msg);
  });
  const session = useEditSession({
    path: path ?? '',
    maxBytes: plan?.maxBytes ?? 0,
    tabId,
    onToast: onToast ?? noopToast.current,
  });

  // 卸载时清理音量浮层计时器（避免卸载后 setState）
  useEffect(() => {
    return () => {
      if (volumeTimerRef.current) clearTimeout(volumeTimerRef.current);
    };
  }, []);

  /** 按音量键后短暂显示音量浮层（1.5s 后自动隐藏）。 */
  const showVolumeIndicator = useCallback(() => {
    setVolumeVisible(true);
    if (volumeTimerRef.current) clearTimeout(volumeTimerRef.current);
    volumeTimerRef.current = setTimeout(() => setVolumeVisible(false), 1500);
  }, []);

  /**
   * 用系统默认程序打开当前文件（解码失败 / 不支持预览时的兜底出口）。
   *
   * 走主进程 shell.openPath：渲染层沙箱内无法直接启动外部程序；失败时
   * 主进程回传具体原因（如「没有关联的应用」），这里转成 toast 提示。
   */
  const handleOpenExternal = useCallback(async (): Promise<void> => {
    if (!path) return;
    const toast = onToast ?? noopToast.current;
    try {
      const res = (await window.urchin.invoke('file.openExternal', { path })) as {
        ok: boolean;
        error?: string;
      };
      if (!res.ok) toast(`无法用系统程序打开：${res.error ?? '未知原因'}`);
    } catch (e) {
      toast('无法用系统程序打开：' + String(e));
    }
  }, [onToast, path]);

  useEffect(() => {
    if (!path) {
      setState({ status: 'error', message: '无效的文件地址（缺少 path 参数）' });
      return;
    }
    let cancelled = false;
    setPreviewNote(null);
    setMediaError(false);
    // 换了文件就退出图片编辑态（编辑器状态与原图绑定），缩放/平移/尺寸提示也复位
    setImageEditing(false);
    setImageTransform(1, { x: 0, y: 0 });
    setImageSize(null);
    void (async () => {
      try {
        const statRes = (await window.urchin.invoke('file.stat', { path })) as FileStatResult;
        if (cancelled) return;
        setMeta(statRes);

        // 同目录序列：读当前文件所在目录 → 收集全部可预览文件（不限类型，自动捕获目录）。
        // 当前文件自身也是序列成员（html/binary 除外，它们不进查看器）。
        if (PREVIEWABLE_KINDS.has(statRes.kind)) {
          try {
            const dirRes = (await window.urchin.invoke('file.dir', {
              path: dirname(path),
            })) as { entries: readonly DirEntry[] };
            if (cancelled) return;
            const files = dirRes.entries
              .filter((e) => !e.isDir && PREVIEWABLE_KINDS.has(e.kind))
              .map((e) => e.path);
            const idx = files.indexOf(path);
            setSequence(files);
            setSeqIndex(idx >= 0 ? idx : -1);
          } catch {
            // 目录读取失败（如单文件直开无权限）→ 无序列，仅单文件查看
            setSequence([]);
            setSeqIndex(-1);
          }
        } else {
          setSequence([]);
          setSeqIndex(-1);
        }

        // 文本类（markdown/json/text）读内容渲染；媒体/PDF/图片不读内容（资源协议加载）。
        // 渲染护栏（read-plan）：超阈值不整读，只取头部降级纯文本——
        // markdown 解析实测 ≈1.8s/MB，json 美化 4.9MB ≈2.9s，截断/降级保证耗时恒定。
        if (isTextKind(statRes.kind)) {
          const planLocal = planTextRender(statRes.kind, statRes.size);
          setPlan(planLocal);
          const readRes = (await window.urchin.invoke('file.read', {
            path,
            maxBytes: planLocal.maxBytes,
          })) as FileReadResult;
          if (cancelled) return;
          if (planLocal.renderAs === 'markdown') {
            const html = await marked.parse(readRes.content, {
              gfm: true,
              breaks: true,
              renderer: buildMarkdownRenderer(),
            });
            if (cancelled) return;
            setMarkdownHtml(html);
          } else if (planLocal.renderAs === 'json') {
            setContent(formatJsonContent(readRes.content));
          } else {
            setContent(readRes.content);
          }
          setRenderAs(planLocal.renderAs);
          setPreviewNote(
            readRes.truncated
              ? {
                  type: 'truncated',
                  totalSize: readRes.totalSize,
                  readBytes: readRes.readBytes,
                }
              : null,
          );
        } else {
          setPlan(null);
        }
        setState({ status: 'ready' });
      } catch (err) {
        if (cancelled) return;
        setState({
          status: 'error',
          message: (err as Error)?.message ?? String(err),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey, setImageTransform]);

  // ── 编辑模式接线 ──

  /** 可编辑判定：文本家族且内容完整加载（未截断）。截断文件只展示头部，
   * 编辑会产生残缺保存——明确禁用并提示。 */
  const editable =
    state.status === 'ready' && meta !== null && isTextKind(meta.kind) && previewNote === null;
  const showEditToggle = state.status === 'ready' && meta !== null && isTextKind(meta.kind);

  /** 离开编辑后的统一动作（守卫通过才执行）。查看器内导航（序列/目录）用。 */
  const guardedNavigate = useCallback(
    (url: string): void => {
      void (async () => {
        if (imageEditing) {
          // 图片编辑器自带未保存确认；这里不重复弹，直接拦下并提示
          (onToast ?? noopToast.current)('请先完成或退出图片编辑');
          return;
        }
        if (session.mode === 'edit') {
          const ok = await session.requestExit();
          if (!ok) return;
        }
        onNavigate?.(url);
      })();
    },
    [imageEditing, onToast, session, onNavigate],
  );

  /** 完成（退出编辑）：守卫通过后回读盘上内容刷新阅读态。 */
  const handleFinishEdit = useCallback((): void => {
    void (async () => {
      const ok = await session.requestExit();
      if (!ok) return;
      setReloadKey((k) => k + 1);
    })();
  }, [session]);

  /** 另存为成功 → 导航到新文件（阅读态展示已保存内容）。 */
  const handleSaveAs = useCallback((): void => {
    void (async () => {
      const r = await session.saveAs();
      if (r.saved && r.savedAsPath) {
        onNavigate?.(`urchin://file-viewer/?path=${encodeURIComponent(r.savedAsPath)}`);
      }
    })();
  }, [session, onNavigate]);

  /** 同类型序列导航：delta ±1；越界或无序列不动作（脏时先过离开守卫）。 */
  const navigateSeq = useCallback(
    (delta: number) => {
      if (seqIndex < 0 || sequence.length <= 1) return;
      const next = seqIndex + delta;
      if (next < 0 || next >= sequence.length) return;
      const target = sequence[next];
      if (target) guardedNavigate(`urchin://file-viewer/?path=${encodeURIComponent(target)}`);
    },
    [seqIndex, sequence, guardedNavigate],
  );

  // 键盘：视频查看模式 ←/→ = 进度后退/前进、↑/↓ = 音量减小/增大（阻止 video 原生默认避免双触发）；
  // 其余类型 ←/→ = 上/下一个文件。
  // 滚轮：图片 = 放大/缩小；其余不可滚动内容（视频/音频/PDF）= 上/下一个切换——
  // 这些内容区本身不滚动，滚轮切换符合看图软件习惯；
  // md/txt/json 长文档保留滚轮滚动内容，不拦截切换。
  // 鼠标前进/后退键（button 4/3）：图片模式下 = 下一个/上一个（拦截默认历史导航）。
  useEffect(() => {
    if (state.status !== 'ready') return;
    const kind = meta?.kind ?? 'text';
    const scrollableKinds: ReadonlySet<FileKind> = new Set(['markdown', 'json', 'text']);
    const scrollable = scrollableKinds.has(kind);
    const isImage = kind === 'image';
    const onKeyDown = (e: KeyboardEvent) => {
      const v = videoRef.current;
      if (kind === 'video' && v) {
        if (
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown'
        ) {
          e.preventDefault();
          const current = v.currentTime || 0;
          if (e.key === 'ArrowLeft') {
            v.currentTime = Math.max(0, current - VIDEO_SEEK_STEP);
          } else if (e.key === 'ArrowRight') {
            const dur = Number.isFinite(v.duration) ? v.duration : Number.POSITIVE_INFINITY;
            v.currentTime = Math.min(dur, current + VIDEO_SEEK_STEP);
          } else if (e.key === 'ArrowUp') {
            v.volume = Math.min(1, v.volume + VIDEO_VOLUME_STEP);
          } else {
            v.volume = Math.max(0, v.volume - VIDEO_VOLUME_STEP);
          }
          // 同步展示音量浮层（反映调整后的音量值）
          setVolume(v.volume);
          showVolumeIndicator();
          return;
        }
      }
      if (e.key === 'ArrowLeft') navigateSeq(-1);
      if (e.key === 'ArrowRight') navigateSeq(1);
    };
    const onWheel = (e: WheelEvent) => {
      if (isImage) {
        // 编辑态交给 ImageEditor 的滚轮逻辑，不拦截
        if (imageEditing) return;
        e.preventDefault();
        if (e.deltaY === 0) return;
        const prevZoom = imageZoomRef.current;
        const nextZoom = clampImageZoom(
          prevZoom * Math.exp(-e.deltaY * IMAGE_ZOOM_WHEEL_SENSITIVITY),
        );
        if (nextZoom === prevZoom) return;
        // 以光标为锚点：光标下的图像点在缩放前后保持不动。
        // 坐标取相对容器中心（transform-origin 默认居中）的偏移，
        // 变换为 p → p*zoom + pan，故 pan' = c - (c - pan) * (zoom'/zoom)。
        const rect = imageCanvasRef.current?.getBoundingClientRect();
        const prevPan = imagePanRef.current;
        let nextPan = prevPan;
        if (rect) {
          const cx = e.clientX - (rect.left + rect.width / 2);
          const cy = e.clientY - (rect.top + rect.height / 2);
          const ratio = nextZoom / prevZoom;
          nextPan = clampImagePan(
            { x: cx - (cx - prevPan.x) * ratio, y: cy - (cy - prevPan.y) * ratio },
            nextZoom,
            rect.width,
            rect.height,
          );
        }
        setImageTransform(nextZoom, nextPan);
        return;
      }
      if (scrollable) return;
      // 小幅滚动忽略（防触控板/鼠标微抖误触）
      if (Math.abs(e.deltaY) < 5) return;
      if (e.deltaY > 0) navigateSeq(1);
      else navigateSeq(-1);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      navigateSeq(e.button === 3 ? -1 : 1);
    };
    const suppressMouseButton = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    // 图片滚轮缩放需要 preventDefault，监听不能是 passive
    window.addEventListener('wheel', onWheel, { passive: false });
    if (isImage) {
      window.addEventListener('mouseup', onMouseUp, true);
      window.addEventListener('mousedown', suppressMouseButton, true);
      window.addEventListener('auxclick', suppressMouseButton, true);
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
      if (isImage) {
        window.removeEventListener('mouseup', onMouseUp, true);
        window.removeEventListener('mousedown', suppressMouseButton, true);
        window.removeEventListener('auxclick', suppressMouseButton, true);
      }
    };
  }, [state.status, meta, navigateSeq, showVolumeIndicator, imageEditing, setImageTransform]);

  // 图片拖动平移：放大（>1x）后光标变手型，按住左键拖动图片。
  // 平移量经 clampImagePan 限制，图片不会拖出视野；未放大时不响应。
  useEffect(() => {
    if (state.status !== 'ready' || meta?.kind !== 'image' || imageEditing) return;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || imageZoomRef.current <= 1) return;
      if (!imageCanvasRef.current?.contains(e.target as Node)) return;
      // 阻止原生图片拖拽与文本选择
      e.preventDefault();
      imageDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        panX: imagePanRef.current.x,
        panY: imagePanRef.current.y,
      };
      setImageDragging(true);
    };
    const onMouseMove = (e: MouseEvent) => {
      const drag = imageDragRef.current;
      if (!drag) return;
      e.preventDefault();
      const rect = imageCanvasRef.current?.getBoundingClientRect();
      const nextPan = clampImagePan(
        { x: drag.panX + (e.clientX - drag.startX), y: drag.panY + (e.clientY - drag.startY) },
        imageZoomRef.current,
        rect?.width ?? 0,
        rect?.height ?? 0,
      );
      imagePanRef.current = nextPan;
      setImagePan(nextPan);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (!imageDragRef.current || e.button !== 0) return;
      imageDragRef.current = null;
      setImageDragging(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [state.status, meta, imageEditing]);

  // md 内链接点击：拦截后新标签打开，防止直接导航替换浏览器 UI
  const handleMarkdownClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    e.preventDefault();
    void (async () => {
      try {
        await window.urchin.invoke('tab.create', {
          windowId: await getCurrentWindowId(),
          url: href,
          active: true,
        });
      } catch (err) {
        log.error('Failed to open link:', err);
      }
    })();
  }, []);

  // ── 状态渲染 ──
  if (state.status === 'loading') {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-text-secondary">
        加载中…
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="flex h-full items-center justify-center bg-surface text-error">
        无法打开文件：{state.message}
      </div>
    );
  }

  const kind = meta?.kind ?? 'text';
  const resource = path && resourceToken ? fileResourceUrl(path, resourceToken) : '';
  const canPrev = seqIndex > 0;
  const canNext = seqIndex >= 0 && seqIndex < sequence.length - 1;

  // 图片编辑态：编辑器接管整个内容区（自带工具栏、导出与未保存确认）
  if (imageEditing && path && meta) {
    return (
      <ImageEditor
        path={path}
        fileName={meta.name}
        onToast={onToast}
        onExit={() => setImageEditing(false)}
      />
    );
  }

  return (
    <div className="ui-file-viewer relative flex h-full min-h-0 min-w-0 flex-col bg-surface text-text">
      {/* 顶部标题栏（所有类型统一）：左侧文件信息，中间上/下一个，右侧编辑动作。
       * 上/下一个由 3 列网格的恒定中列保证居中，不随左右内容宽度偏移。 */}
      <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-border bg-surface-secondary px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span title={path ?? undefined} className="min-w-0 truncate text-sm font-medium">
            {meta?.name ?? path}
          </span>
          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
            {KIND_LABELS[kind]}
          </span>
          {meta && (
            <span className="shrink-0 text-xs text-text-secondary">{formatBytes(meta.size)}</span>
          )}
          {kind === 'image' && imageSize && (
            <span className="shrink-0 text-xs text-text-secondary">
              {imageSize.width} × {imageSize.height}
            </span>
          )}
        </div>
        <div className="flex items-center justify-center gap-1">
          {sequence.length > 1 && (
            <>
              <button
                className="flex aspect-[1.6/1] h-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text disabled:opacity-30"
                onClick={() => navigateSeq(-1)}
                disabled={!canPrev}
                aria-label="上一个"
                title="上一个（← / 鼠标后退键）"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <span className="flex min-w-[3.5rem] items-center justify-center text-center text-xs text-text-secondary">
                {seqIndex >= 0 ? `${seqIndex + 1}/${sequence.length}` : '—'}
              </span>
              <button
                className="flex aspect-[1.6/1] h-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text disabled:opacity-30"
                onClick={() => navigateSeq(1)}
                disabled={!canNext}
                aria-label="下一个"
                title="下一个（→ / 鼠标前进键）"
              >
                <ArrowRight className="h-5 w-5" />
              </button>
            </>
          )}
        </div>
        <div className="flex items-center justify-end gap-1.5">
          {kind === 'image' ? (
            <Button size="sm" variant="secondary" onClick={() => setImageEditing(true)}>
              <Pencil className="mr-1 h-3.5 w-3.5" /> 编辑图片
            </Button>
          ) : showEditToggle ? (
            session.mode === 'edit' ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void session.saveWithFallback()}
                >
                  保存
                </Button>
                <Button size="sm" variant="secondary" onClick={handleSaveAs}>
                  另存为
                </Button>
                <Button size="sm" variant="primary" onClick={handleFinishEdit}>
                  <Check className="mr-1 h-3.5 w-3.5" /> 完成
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={!editable || session.starting}
                title={editable ? '进入编辑' : '该文件不支持编辑（类型或体量超出限制）'}
                onClick={session.startEdit}
              >
                <Pencil className="mr-1 h-3.5 w-3.5" /> 编辑
              </Button>
            )
          ) : null}
        </div>
      </div>
      {/* 预览横幅：超大文件头部截断预览（read-plan 护栏；md 降级必然伴随截断） */}
      {previewNote && (
        <div className="shrink-0 border-b border-border bg-warning/10 px-6 py-2 text-xs text-text-secondary">
          {`文件较大（共 ${formatBytes(previewNote.totalSize)}），已显示前 ${formatBytes(
            previewNote.readBytes,
          )}，完整内容请用外部程序打开`}
        </div>
      )}
      {/* 内容区：按 kind 渲染（唯一滚动容器，上下滑动不影响底部工具栏）；
       * 编辑模式下替换为编辑器（会话 value 回写 → 脏判定 + 草稿调度） */}
      <div className="flex-1 overflow-auto">
        {session.mode === 'edit' && (
          <PlainTextEditor
            key={session.version}
            initialContent={session.value}
            onChange={session.setValue}
          />
        )}
        {session.mode === 'read' && kind === 'image' && resource && !mediaError && (
          // 缩放画布：图片铺满容器（object-contain 保持比例），滚轮以光标为锚点
          // 缩放、放大后左键拖动平移；transform 不改变布局，裁剪由 overflow-hidden 承担。
          <div
            ref={imageCanvasRef}
            className={`flex h-full w-full overflow-hidden bg-surface-secondary/50 ${
              imageZoom > 1 ? (imageDragging ? 'cursor-grabbing' : 'cursor-grab') : ''
            }`}
          >
            <img
              src={resource}
              alt={meta?.name ?? '图片'}
              className="h-full w-full select-none object-contain"
              style={{
                transform: `translate(${imagePan.x}px, ${imagePan.y}px) scale(${imageZoom})`,
              }}
              draggable={false}
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.currentTarget;
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setImageSize({ width: naturalWidth, height: naturalHeight });
                }
              }}
              onError={() => setMediaError(true)}
            />
          </div>
        )}
        {session.mode === 'read' && kind === 'image' && mediaError && (
          <ExternalOpenFallback
            message="无法在浏览器内显示此图片（格式不支持或文件损坏）"
            onOpen={() => void handleOpenExternal()}
          />
        )}
        {session.mode === 'read' && kind === 'video' && resource && !mediaError && (
          // 容器铺满网页（无内边距/宽度限制），视频按比例 contain 铺满
          <div className="relative flex h-full w-full items-center justify-center">
            {/* 内嵌视频播放：file-resource 协议流式加载（主进程 Range 支持拖动 seek）；
             * ref 供键盘 ←/→ 进度、↑/↓ 音量控制 */}
            <video
              ref={videoRef}
              controls
              src={resource}
              className="h-full w-full object-contain"
              onError={() => setMediaError(true)}
            />
            {/* 精简音量浮层：按 ↑/↓ 调音量时短暂弹出（竖条 + 内部百分比），
             * 位于视频右侧中部，1.5s 自动消失。填充从下往上（absolute bottom-0）。 */}
            {volumeVisible && (
              <div className="pointer-events-none absolute right-8 top-1/2 -translate-y-1/2 rounded-lg bg-black/70 px-1.5 py-2 text-white">
                <div className="relative h-32 w-5 overflow-hidden rounded bg-white/25">
                  {/* 音量填充：absolute bottom-0 锚底 + height 比例 → 从下往上增长 */}
                  <div
                    className="absolute inset-x-0 bottom-0 bg-white"
                    style={{ height: `${volume * 100}%` }}
                  />
                  {/* 百分比数字显示在竖条内部（底部，深色文字保对比度） */}
                  <span className="absolute inset-x-0 bottom-1 flex items-center justify-center text-[10px] font-medium text-black mix-blend-difference">
                    {Math.round(volume * 100)}%
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
        {session.mode === 'read' && kind === 'video' && mediaError && (
          <ExternalOpenFallback
            message="无法在浏览器内播放此视频（编解码不受支持或文件损坏）"
            onOpen={() => void handleOpenExternal()}
          />
        )}
        {session.mode === 'read' && kind === 'audio' && resource && !mediaError && (
          <AudioFileView
            src={resource}
            title={meta?.name ?? '音频'}
            filePath={path ?? ''}
            onError={() => setMediaError(true)}
          />
        )}
        {session.mode === 'read' && kind === 'audio' && mediaError && (
          <ExternalOpenFallback
            message="无法在浏览器内播放此音频（编解码不受支持或文件损坏）"
            onOpen={() => void handleOpenExternal()}
          />
        )}
        {session.mode === 'read' && kind === 'pdf' && resource && (
          <div className="h-full">
            {/* Chromium 内置 PDF 查看器：缩放/翻页/打印保留。
             * 内容经 file-resource 协议流式加载（Range 支持），读取侧无文件大小上限，
             * 50MB 级 PDF 实测正常加载（2026-08-30）；更大文件由 Chromium 按需解析。 */}
            <iframe src={resource} title={meta?.name ?? 'PDF'} className="h-full w-full" />
          </div>
        )}
        {session.mode === 'read' && renderAs === 'markdown' && (
          <div
            className="prose-viewer mx-auto max-w-3xl px-6 py-4"
            onClick={handleMarkdownClick}
            // md 经自定义 renderer 过滤（丢弃 raw HTML + 白名单链接），见 buildMarkdownRenderer
            dangerouslySetInnerHTML={{ __html: markdownHtml }}
          />
        )}
        {session.mode === 'read' && (renderAs === 'text' || renderAs === 'json') && (
          // 阅读列居中限宽（与 Markdown 列一致的网页式阅读体验）；
          // 滚动（纵向 + 长行横向）归外层全宽容器——滚动条贴窗口边缘而非列缘
          <pre className="mx-auto max-w-3xl px-6 py-4 font-mono text-sm leading-relaxed">
            {content}
          </pre>
        )}
        {session.mode === 'read' && (kind === 'binary' || kind === 'html') && (
          <ExternalOpenFallback
            message="此文件类型不支持在浏览器内预览"
            onOpen={() => void handleOpenExternal()}
          />
        )}
      </div>

      {/* 离开编辑确认（模式切换 / 查看器内导航；关闭/切换标签的守卫在 App 层） */}
      <ConfirmDialog
        open={session.confirm !== null}
        title="未保存的更改"
        message="文档有未保存的修改，要保存后再离开吗？（保存写入原文件）"
        onDismiss={session.cancelExit}
        actions={[
          {
            label: '保存并继续',
            variant: 'primary',
            autoFocus: true,
            onClick: () => session.confirm?.onSave(),
          },
          {
            label: '不保存',
            variant: 'danger',
            onClick: () => session.confirm?.onDiscard(),
          },
          {
            label: '取消',
            onClick: () => session.confirm?.onCancel(),
          },
        ]}
      />
    </div>
  );
}

/**
 * 音乐页播放器：绑定 App 级音频元素（切标签继续播放，回来状态一致）。
 *
 * 全局播放器正在放本文件时按钮/进度/时长实时联动；否则点「播放」才载入。
 * 页面卸载不停止播放（这是迷你播放条存在的意义），由播放条继续控制。
 */
function AudioFileView({
  src,
  title,
  filePath,
  onError,
}: {
  readonly src: string;
  readonly title: string;
  readonly filePath: string;
  readonly onError: () => void;
}): React.JSX.Element {
  const player = useAudioPlayer();
  const isCurrent = player.track?.src === src;
  const playing = isCurrent && player.playing;
  const currentTime = isCurrent ? player.currentTime : 0;
  const duration = isCurrent ? player.duration : 0;

  // 全局播放器加载/解码失败 → 交给查看器的兜底出口（用系统程序打开）
  useEffect(() => {
    if (isCurrent && player.failed) onError();
  }, [isCurrent, player.failed, onError]);

  return (
    <div className="flex h-full w-full items-center justify-center p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-5 rounded-xl border border-border bg-surface-secondary/70 p-8">
        <Music className="h-16 w-16 text-primary" />
        <p className="max-w-full truncate text-base font-medium" title={title}>
          {title}
        </p>
        <div className="flex w-full items-center gap-2">
          <button
            type="button"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-white hover:opacity-90"
            onClick={() =>
              isCurrent ? player.toggle() : player.play({ src, title, path: filePath })
            }
            aria-label={playing ? '暂停' : '播放'}
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <span className="w-10 shrink-0 text-right text-xs tabular-nums text-text-secondary">
            {formatTime(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={duration > 0 ? duration : 0}
            step={0.1}
            value={Math.min(currentTime, duration)}
            onChange={(e) => player.seek(Number(e.target.value))}
            aria-label="播放进度"
            className="min-w-0 flex-1"
            disabled={!isCurrent || duration <= 0}
          />
          <span className="w-10 shrink-0 text-xs tabular-nums text-text-secondary">
            {formatTime(duration)}
          </span>
        </div>
        <label className="flex w-full items-center gap-2 text-xs text-text-secondary">
          <Volume2 className="h-4 w-4 shrink-0" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={player.volume}
            onChange={(e) => player.setVolume(Number(e.target.value))}
            aria-label="音量"
            className="min-w-0 flex-1"
          />
        </label>
      </div>
    </div>
  );
}

/**
 * 路径 → 面包屑（根在首、逐级到当前目录）。
 *
 * 盘符根（C:）与 UNC 共享根（\\server\share）各作为一个根段；
 * 每段 path 可直接作为 ?dir= 导航目标。
 */
export function pathTrail(
  dir: string,
): readonly { readonly label: string; readonly path: string }[] {
  const clean = dir.replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = clean.split('\\').filter((part) => part.length > 0);
  if (parts.length === 0) return [];
  const trail: { label: string; path: string }[] = [];
  const first = parts[0] ?? '';
  if (/^[a-zA-Z]:$/.test(first)) {
    parts.shift();
    trail.push({ label: first, path: `${first}\\` });
  } else if (clean.startsWith('\\\\')) {
    const server = parts.shift() ?? '';
    const share = parts.shift() ?? '';
    trail.push({ label: `${server}\\${share}`, path: `\\\\${server}\\${share}` });
  }
  for (const part of parts) {
    const prev = trail[trail.length - 1];
    trail.push({
      label: part,
      path: prev ? `${prev.path.replace(/\\$/, '')}\\${part}` : part,
    });
  }
  return trail;
}

/** 目录条目图标：文件夹 / 图片 / 音乐 / 视频 / 文档。 */
function DirEntryIcon({ entry }: { readonly entry: DirEntry }): React.JSX.Element {
  if (entry.isDir) return <Folder className="h-4 w-4 shrink-0 text-info" />;
  const cls = 'h-4 w-4 shrink-0 text-text-secondary';
  if (entry.kind === 'image') return <ImageIcon className={cls} />;
  if (entry.kind === 'audio') return <Music className={cls} />;
  if (entry.kind === 'video') return <Video className={cls} />;
  return <FileText className={cls} />;
}

type DirSortKey = 'name' | 'type' | 'size';

/** 目录浏览（?dir=）：资源管理器式布局（面包屑 + 列头排序 + 列表选择 + 状态栏）。 */
function DirBrowser({
  dir,
  onNavigate,
}: {
  readonly dir: string;
  readonly onNavigate?: (url: string) => void;
}) {
  const [entries, setEntries] = useState<readonly DirEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: DirSortKey; asc: boolean }>({ key: 'name', asc: true });
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    setError(null);
    setSelectedPath(null);
    void (async () => {
      try {
        const res = (await window.urchin.invoke('file.dir', { path: dir })) as {
          entries: readonly DirEntry[];
        };
        if (cancelled) return;
        setEntries(res.entries);
      } catch (e) {
        if (cancelled) return;
        setError((e as Error)?.message ?? String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dir, reloadKey]);

  const up = parentDir(dir);
  const trail = pathTrail(dir);

  const handleOpenEntry = useCallback(
    (entry: DirEntry) => {
      if (!onNavigate) return;
      if (entry.isDir) {
        onNavigate(`urchin://file-viewer/?dir=${encodeURIComponent(entry.path)}`);
      } else {
        onNavigate(`urchin://file-viewer/?path=${encodeURIComponent(entry.path)}`);
      }
    },
    [onNavigate],
  );

  /** 排序后条目：文件夹恒在前（资源管理器习惯），其余按列头选择排序。 */
  const sortedEntries = useMemo(() => {
    if (!entries) return entries;
    const typeLabel = (entry: DirEntry): string =>
      entry.isDir ? '文件夹' : KIND_LABELS[entry.kind];
    const direction = sort.asc ? 1 : -1;
    return [...entries].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (sort.key === 'name') return a.name.localeCompare(b.name, 'zh') * direction;
      if (sort.key === 'size') return (a.size - b.size) * direction;
      return typeLabel(a).localeCompare(typeLabel(b), 'zh') * direction;
    });
  }, [entries, sort]);

  const selectedEntry = sortedEntries?.find((entry) => entry.path === selectedPath) ?? null;

  // 键盘：↑/↓ 选择、Enter 打开、Backspace 返回上一级
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!sortedEntries || sortedEntries.length === 0) return;
      const index = sortedEntries.findIndex((entry) => entry.path === selectedPath);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const next = index < 0 ? 0 : Math.min(sortedEntries.length - 1, Math.max(0, index + delta));
        setSelectedPath(sortedEntries[next]?.path ?? null);
        return;
      }
      if (e.key === 'Enter' && index >= 0) {
        const entry = sortedEntries[index];
        if (entry) handleOpenEntry(entry);
        return;
      }
      if (e.key === 'Backspace' && up) {
        e.preventDefault();
        onNavigate?.(`urchin://file-viewer/?dir=${encodeURIComponent(up)}`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sortedEntries, selectedPath, handleOpenEntry, up, onNavigate]);

  // 键盘移动选择时保持选中行在可视区内
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedPath]);

  return (
    <div className="ui-file-viewer flex h-full min-h-0 min-w-0 flex-col bg-surface text-text">
      {/* 地址栏：上一级 + 面包屑（每段可点）+ 刷新 */}
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface-secondary px-2 py-1.5">
        <button
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text disabled:opacity-30"
          onClick={() => up && onNavigate?.(`urchin://file-viewer/?dir=${encodeURIComponent(up)}`)}
          disabled={!up}
          aria-label="返回上一级"
          title="返回上一级（Backspace）"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
        <nav aria-label="路径" className="flex min-w-0 flex-1 items-center overflow-hidden">
          {trail.map((segment, index) => (
            <span key={segment.path} className="flex min-w-0 items-center">
              {index > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-text-secondary" />}
              <button
                type="button"
                className={`min-w-0 truncate rounded px-1.5 py-0.5 text-sm hover:bg-surface ${
                  index === trail.length - 1 ? 'font-medium text-text' : 'text-text-secondary'
                }`}
                title={segment.path}
                onClick={() =>
                  onNavigate?.(`urchin://file-viewer/?dir=${encodeURIComponent(segment.path)}`)
                }
              >
                {segment.label}
              </button>
            </span>
          ))}
        </nav>
        <button
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text"
          onClick={() => setReloadKey((key) => key + 1)}
          aria-label="刷新"
          title="刷新"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {/* 列头：点击切换排序（名称 / 类型 / 大小） */}
      <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_7rem_6rem] items-center gap-2 border-b border-border px-4 py-1 text-xs text-text-secondary">
        {(
          [
            ['name', '名称'],
            ['type', '类型'],
            ['size', '大小'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`flex items-center gap-1 hover:text-text ${
              key === 'size' ? 'justify-end' : ''
            }`}
            onClick={() => setSort((prev) => ({ key, asc: prev.key === key ? !prev.asc : true }))}
          >
            {label}
            <span className="w-3">{sort.key === key ? (sort.asc ? '▲' : '▼') : ''}</span>
          </button>
        ))}
      </div>

      {/* 列表：单击选择、双击打开（资源管理器习惯） */}
      <div ref={listRef} className="flex-1 overflow-auto" role="listbox" aria-label="目录内容">
        {error && (
          <div className="flex h-full items-center justify-center text-error">
            无法打开文件夹：{error}
          </div>
        )}
        {!error && !entries && (
          <div className="flex h-full items-center justify-center text-text-secondary">加载中…</div>
        )}
        {!error && entries?.length === 0 && (
          <div className="flex h-full items-center justify-center text-text-secondary">
            此文件夹为空
          </div>
        )}
        {!error &&
          sortedEntries?.map((entry) => {
            const selected = entry.path === selectedPath;
            return (
              <div
                key={entry.path}
                role="option"
                aria-selected={selected}
                data-selected={selected}
                className={`grid cursor-default grid-cols-[minmax(0,1fr)_7rem_6rem] items-center gap-2 border-b border-border/50 px-4 py-1.5 text-sm ${
                  selected ? 'bg-primary/15 text-primary' : 'hover:bg-surface-secondary'
                }`}
                onClick={() => setSelectedPath(entry.path)}
                onDoubleClick={() => handleOpenEntry(entry)}
                title={entry.path}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <DirEntryIcon entry={entry} />
                  <span className="truncate">{entry.name}</span>
                </span>
                <span className="truncate text-xs text-text-secondary">
                  {entry.isDir ? '文件夹' : KIND_LABELS[entry.kind]}
                </span>
                <span className="text-right text-xs tabular-nums text-text-secondary">
                  {entry.isDir ? '' : formatBytes(entry.size)}
                </span>
              </div>
            );
          })}
      </div>

      {/* 状态栏：项目数 + 当前选中项 */}
      <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-1 text-xs text-text-secondary">
        <span>{entries ? `${entries.length} 个项目` : '…'}</span>
        {selectedEntry && <span className="min-w-0 truncate">已选择：{selectedEntry.name}</span>}
      </div>
    </div>
  );
}
