/**
 * 工作区总览页（urchin://workspaces，参考 ego-lite Space 卡片设计）。
 *
 * 折叠态「点击卡片切换」模式的核心页面：只保留卡片网格，无标题/说明文字。
 * 布局（用户指令 2026-11-13，2026-11-15 修订）：固定 3×3 网格，单屏最多 9 卡——
 * 首格为默认工作区卡（固定不可拖）、其后是可拖工作区卡，**「新建」卡恒居全部
 * 卡片末位**（原为固定第 9 格，经用户指令改为最后）；工作区较多时网格纵向滚动
 * （可见滑块）查看，「新建」卡随末位滚动出现。每张卡片是该工作区**整个浏览器
 * 窗口**的截图（由 App 采集并注入 snapshot）：
 * - 窗口 UI（侧栏/地址栏）来自 window.captureUi
 * - 激活标签网页来自 tab.captureThumbnail，按内容区矩形叠加
 * 卡片高度 = 总览区可视高度 / 3（三行恰好铺满首屏；所有行统一等高，滚动后的
 * 行与首屏行同尺寸，卡片不因滚动位置变形），截图按 object-cover 裁切填满。
 * 卡片内禁用阴影，工作区名用实色胶囊标签；页面背景透明，直接透出 App 根节点
 * 的窗口级统一渐变。
 *
 * 拖拽重排（用户指令 2026-11-15）：除默认工作区卡与「新建」卡固定原位外，
 * 其余卡片可拖拽换位——指针按下超过 6px 阈值进入拖拽（未越过阈值保持点击
 * 切换语义），悬停到其他可拖卡即交换位置（被拖卡落位到目标槽，自稳定不抖动），
 * 松手提交新顺序（workspace.reorder 持久化；默认工作区恒居首）。拖拽引擎与
 * 标签拖出（use-tab-drag）同一套约定：指针捕获 / 边缘自动滚动 / 拖后抑制 click。
 *
 * 数据全部由 App 推导注入；本组件只负责展示与交互（切换/新建/重排）。
 */
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Check, Pencil, Plus, Snowflake, Sun } from 'lucide-react';
import type { WorkspaceResourceMetrics } from '@urchin/ipc-contract';
import { suppressNextClick } from '../lib/suppress-next-click';
import { cn } from '../lib/utils';
import type { Workspace, WorkspaceColor } from './types';
import { WORKSPACE_COLORS, WORKSPACE_COLOR_KEYS } from './workspace-colors';
import { WorkspaceAvatar } from './WorkspaceAvatar';
import { WorkspaceIconPicker } from './WorkspaceIconPicker';
import { extractIpcMessage, INCOGNITO_WORKSPACE_ID } from './types';

/** 总览页网格列数：固定 3 列（单屏 9 卡 = 3×3，用户指令 2026-11-13）。 */
const GRID_COLUMNS = 3;
/** 总览页网格单屏行数：3 行 × 3 列 = 9 卡；「新建」卡恒居全部卡片末位。 */
const GRID_ROWS = 3;
/** 网格间距（对应 Tailwind gap-10），换算行高时需扣除行间空隙。
 *  2026-12-04 用户指令：卡片间距扩大一倍（20 → 40）。 */
const GRID_GAP = 40;
/** 页面滚动容器上下内边距（Tailwind py-8），换算网格可视高度时扣除。 */
const PAGE_PADDING_Y = 32;
/** 单卡最小高度：窗口过矮时行高不再收缩，改由页面滚动兜底。 */
const MIN_CARD_HEIGHT = 160;
/** 首帧实测前的行高兜底（useLayoutEffect 在绘制前完成实测并重渲染）。 */
const FALLBACK_ROW_HEIGHT = 180;

/** 单个工作区在总览页的展示数据（App 计算后注入）。 */
export interface WorkspaceOverviewItem {
  readonly workspace: Workspace;
  /** 整窗截图（JPEG data URL）；无快照时渲染占位色块。 */
  readonly snapshot?: string;
  /** 工作区关联进程的实时资源使用；首帧或采集不可用时字段为 null。 */
  readonly metrics?: WorkspaceResourceMetrics;
  /**
   * 该工作区当前页是否为浏览器主页（urchin://newtab）。
   * 为 true 时卡片忽略截图，直接用工作区图标铺满整卡（用户指令 2026-12-04）。
   */
  readonly homepageActive?: boolean;
  /**
   * 该工作区可冷冻标签是否已全部冷冻（2026-12-04 用户指令）：
   * 为 true 时卡片右键菜单的「冷冻工作区」切换为「解冻工作区」。
   */
  readonly allTabsFrozen?: boolean;
}

export interface WorkspaceOverviewPageProps {
  readonly items: readonly WorkspaceOverviewItem[];
  readonly currentWorkspaceId: string;
  /** 切换工作区并关闭本页（App 处理）。 */
  readonly onSwitch: (workspaceId: string) => void;
  /** 新建工作区（命名 + 颜色 + 可选自定义图标）。 */
  readonly onCreate: (name: string, color: WorkspaceColor, icon?: string) => Promise<void>;
  /** 拖拽重排提交：非默认工作区新顺序（App 乐观更新 + workspace.reorder 持久化）。 */
  readonly onReorder: (orderedIds: readonly string[]) => void;
  /** 卡片右键「编辑工作区」（2026-12-04 用户指令）：App 打开工作区管理对话框。 */
  readonly onEditWorkspace: (workspace: Workspace) => void;
  /** 卡片右键「冷冻工作区」：冷冻该工作区下全部标签（语义同标签冷冻）。 */
  readonly onFreezeWorkspace: (workspace: Workspace) => void;
  /** 卡片右键「解冻工作区」：解冻该工作区下全部已冷冻标签（与冷冻按状态二选一）。 */
  readonly onUnfreezeWorkspace: (workspace: Workspace) => void;
}

/** 卡片右键菜单位置与目标（视口相对坐标；fixed 定位，避免被网格滚动裁切）。 */
interface CardMenuState {
  readonly x: number;
  readonly y: number;
  readonly workspace: Workspace;
}

/** 右键菜单估算尺寸：仅用于把菜单夹在视口内，避免贴边溢出。 */
const CARD_MENU_WIDTH = 184;
const CARD_MENU_HEIGHT = 92;

/** 拖拽起止与悬停目标的会话状态（ref：纯拖拽协议状态，不参与渲染）。 */
interface DragSession {
  pointerId: number;
  workspaceId: string;
  captureEl: HTMLElement;
  startX: number;
  startY: number;
  /** 已越过拖拽阈值：未越过前保持点击语义（松手即切换工作区）。 */
  started: boolean;
  /** 拖拽起始时的顺序快照：松手时比对，顺序未变则不提交。 */
  originalIds: string[];
}

/** 拖拽启动阈值（px）：与标签拖出（use-tab-drag）一致，区分「点击」与「拖拽」。 */
const DRAG_START_THRESHOLD = 6;
/** 拖拽中指针接近滚动容器边缘的判定距离与每步滚动量（与 use-tab-drag 一致）。 */
const EDGE_SCROLL_ZONE = 24;
const EDGE_SCROLL_STEP = 16;

/**
 * 总览页卡片拖拽重排引擎（仅管可拖卡；默认工作区与「新建」卡不接入）。
 *
 * 为什么悬停交换而不是松手才落位：拖拽中预览重排让被拖卡即时落到目标槽位，
 * 指针下方永远是刚交换过来的被拖卡，后续 move 事件读到的还是它自身 → 不再触发
 * 交换，天然自稳定、无抖动；松手时顺序已与视觉一致，直接提交。
 * 为什么 commit 读 ref 而非 state：连续 pointermove 的 setState 批处理下，
 * 松手（discrete 事件）虽会先 flush，但以 ref 为准可彻底消除时序依赖。
 */
function useOverviewCardDrag({
  pageRef,
  others,
  onReorder,
}: {
  pageRef: React.RefObject<HTMLDivElement | null>;
  others: readonly WorkspaceOverviewItem[];
  onReorder: (orderedIds: readonly string[]) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [previewOthers, setPreviewOthers] = useState<readonly string[] | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  /** previewOthers 的同步镜像（applyPreview 维护；commit 读它，规避批处理时序）。 */
  const previewRef = useRef<readonly string[] | null>(null);
  const othersRef = useRef(others);
  useLayoutEffect(() => {
    othersRef.current = others;
  }, [others]);

  /** 更新拖拽预览顺序（值或 updater 均可；ref 同步写，commit 侧无时序依赖）。 */
  const applyPreview = useCallback(
    (
      next:
        readonly string[] | null | ((prev: readonly string[] | null) => readonly string[] | null),
    ): void => {
      const resolved = typeof next === 'function' ? next(previewRef.current) : next;
      previewRef.current = resolved;
      setPreviewOthers(resolved);
    },
    [],
  );

  const handleCardPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, workspaceId: string): void => {
      if (event.button !== 0) return;
      if (sessionRef.current) return; // 已有拖拽会话（多指针防御）
      const el = event.currentTarget;
      sessionRef.current = {
        pointerId: event.pointerId,
        workspaceId,
        captureEl: el,
        startX: event.clientX,
        startY: event.clientY,
        started: false,
        originalIds: [],
      };
      if (typeof el.setPointerCapture === 'function') {
        try {
          el.setPointerCapture(event.pointerId);
        } catch {
          /* 指针捕获失败忽略：仍可拖拽 */
        }
      }
    },
    [],
  );

  const handleCardPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      const session = sessionRef.current;
      if (!session) return;

      // 未越阈值：等待拖拽启动（点击语义不受影响）
      if (!session.started) {
        if (
          Math.hypot(event.clientX - session.startX, event.clientY - session.startY) <=
          DRAG_START_THRESHOLD
        ) {
          return;
        }
        session.started = true;
        session.originalIds = othersRef.current.map((it) => it.workspace.id);
        applyPreview(session.originalIds);
        setDraggingId(session.workspaceId);
      }

      // 边缘自动滚动（页面级滚动容器；与 use-tab-drag 同参数）
      const page = pageRef.current;
      if (page) {
        const rect = page.getBoundingClientRect();
        if (event.clientY < rect.top + EDGE_SCROLL_ZONE) page.scrollTop -= EDGE_SCROLL_STEP;
        if (event.clientY > rect.bottom - EDGE_SCROLL_ZONE) page.scrollTop += EDGE_SCROLL_STEP;
      }

      // 悬停交换：目标必须是另一个「可拖」工作区卡（默认卡 / 新建卡不在
      // preview 序列中，closest 命中后 findIndex < 0 自然跳过）
      const targetId = (
        document.elementFromPoint?.(event.clientX, event.clientY) as HTMLElement | null
      )?.closest<HTMLElement>('[data-workspace-card-id]')?.dataset.workspaceCardId;
      if (!targetId || targetId === session.workspaceId) return;
      applyPreview((prev) => {
        const arr = prev ?? [];
        const from = arr.indexOf(session.workspaceId);
        const to = arr.indexOf(targetId);
        if (from < 0 || to < 0 || from === to) return prev;
        const next = [...arr];
        const [moved] = next.splice(from, 1);
        if (moved === undefined) return prev;
        next.splice(to, 0, moved);
        return next;
      });
    },
    [pageRef, applyPreview],
  );

  const handleCardPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (!session) return;
      if (session.captureEl.hasPointerCapture?.(event.pointerId)) {
        session.captureEl.releasePointerCapture(event.pointerId);
      }
      setDraggingId(null);
      if (!session.started) {
        applyPreview(null);
        return;
      }
      // 拖拽发生过：抑制紧随的 click（否则松手会触发「切换工作区」）
      if (event.type !== 'pointercancel') {
        suppressNextClick(session.captureEl);
      }
      if (event.type === 'pointercancel') {
        applyPreview(null); // 取消：不提交，恢复原顺序
        return;
      }
      const preview = previewRef.current;
      const currentIds = othersRef.current.map((item) => item.workspace.id);
      const ids = preview ?? currentIds;
      const changed =
        currentIds.length === session.originalIds.length &&
        currentIds.every((id, i) => id === session.originalIds[i]) &&
        ids.some((id, i) => id !== session.originalIds[i]);
      applyPreview(null);
      if (changed) onReorder(ids);
    },
    [onReorder, applyPreview],
  );

  return {
    draggingId,
    previewOthers,
    handleCardPointerDown,
    handleCardPointerMove,
    handleCardPointerEnd,
  } as const;
}

/**
 * 量取滚动页面可视区内的网格可用高度并折算统一行高。
 *
 * 行高为什么取「可视高度 / 3」而不是按卡片宽度 × 窗口宽高比推：单页必须恰好
 * 铺满 3 行（9 卡），若按宽度推行高，窗口偏矮/过宽时第三行会被裁切，「单页
 * 9 卡」的约定就被打破；行高用固定 px 而非「首屏 1fr + 后续行 minmax」，是让
 * 滚动后出现的行与首屏行同尺寸，卡片不因滚动位置变形。
 *
 * 为什么不会测量循环：页面高度由 h-full 决定（overflow-y-auto 只在内容超出
 * 时出现滚动条，不改元素自身高度），ResizeObserver 回写行高不会反过来改变
 * 页面高度。clientHeight 含上下内边距，扣除后才是网格可视高度。
 */
function useGridRowHeight(pageRef: React.RefObject<HTMLDivElement | null>): number {
  const [rowHeight, setRowHeight] = useState(FALLBACK_ROW_HEIGHT);
  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const update = (): void => {
      const visibleHeight = el.clientHeight - PAGE_PADDING_Y * 2;
      if (visibleHeight <= 0) return;
      setRowHeight(
        Math.max(MIN_CARD_HEIGHT, (visibleHeight - GRID_GAP * (GRID_ROWS - 1)) / GRID_ROWS),
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageRef]);
  return rowHeight;
}

function formatMetricBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

function formatMetricRate(bytesPerSecond: number | null | undefined): string {
  const formatted = formatMetricBytes(bytesPerSecond);
  return formatted === '—' ? formatted : `${formatted}/s`;
}

const WorkspaceCardPreview = memo(function WorkspaceCardPreview({
  snapshot,
  name,
  color,
  icon,
  homepage = false,
}: {
  snapshot?: string;
  name: string;
  color: WorkspaceColor;
  icon?: string;
  /** 当前页是主页：忽略截图，工作区图标铺满整卡（用户指令 2026-12-04）。 */
  homepage?: boolean;
}): React.JSX.Element {
  if (homepage) {
    return (
      <WorkspaceAvatar
        workspace={{ name, color, icon }}
        className="absolute inset-0 h-full w-full rounded-none text-[72px]"
      />
    );
  }
  if (snapshot) {
    return (
      <img
        src={snapshot}
        alt=""
        className="absolute inset-0 h-full w-full object-cover"
        draggable={false}
      />
    );
  }
  return (
    <span
      className={cn(
        'absolute inset-0 flex items-center justify-center',
        WORKSPACE_COLORS[color].avatar,
      )}
    >
      <WorkspaceAvatar
        workspace={{ name, color, icon }}
        className="h-20 w-20 rounded-xl text-3xl"
      />
    </span>
  );
});

/**
 * 外层按钮固定命中范围，内层应用倾斜与悬浮变换，避免变换后指针离开命中区。
 * 默认卡固定原位。可拖卡将同一次指针移动同时用于倾斜和拖拽预览。
 */
const WorkspaceCard = memo(function WorkspaceCard({
  workspace,
  snapshot,
  metrics,
  homepage = false,
  active,
  onSwitch,
  onContextMenu,
  dragging = false,
  onCardPointerDown,
  onCardPointerMove,
  onCardPointerEnd,
}: {
  readonly workspace: Workspace;
  readonly snapshot?: string;
  readonly metrics?: WorkspaceResourceMetrics;
  /** 该工作区当前页是主页：图标铺满整卡，优先于截图。 */
  readonly homepage?: boolean;
  readonly active: boolean;
  readonly onSwitch: (workspaceId: string) => void;
  /** 右键：打开工作区卡片菜单（编辑 / 冷冻），阻止原生网页菜单。 */
  readonly onContextMenu?: (
    event: React.MouseEvent<HTMLButtonElement>,
    workspace: Workspace,
  ) => void;
  /** 拖拽中的卡片：视觉层加描边提示（顺序在预览中已生效）。 */
  readonly dragging?: boolean;
  /** 拖拽引擎三键（未注入 = 固定卡：默认工作区）。 */
  readonly onCardPointerDown?: (
    event: ReactPointerEvent<HTMLButtonElement>,
    workspaceId: string,
  ) => void;
  readonly onCardPointerMove?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  readonly onCardPointerEnd?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
}): React.JSX.Element {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const colorInfo = WORKSPACE_COLORS[workspace.color];

  const resetTilt = useCallback((): void => {
    const el = cardRef.current;
    if (!el) return;
    el.style.setProperty('--tilt-x', '0deg');
    el.style.setProperty('--tilt-y', '0deg');
    el.style.setProperty('--lift', '0px');
    el.style.setProperty('--scale', '1');
    el.style.setProperty('--glow-opacity', '0');
  }, []);

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>): void => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        resetTilt();
        return;
      }
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const offsetX = (event.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
      const offsetY = (event.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
      // 倾斜幅度 ±10°/±15°、抬升 20px、放大 6%：比上一版更明显的 3D 悬浮，
      // 但仍控制整窗截图的透视拉伸，避免文字与网页缩略图失真。
      el.style.setProperty('--tilt-x', `${(-offsetY * 10).toFixed(2)}deg`);
      el.style.setProperty('--tilt-y', `${(offsetX * 15).toFixed(2)}deg`);
      el.style.setProperty('--lift', '-20px');
      el.style.setProperty('--scale', '1.06');
      el.style.setProperty('--glow-x', `${((offsetX + 0.5) * 100).toFixed(1)}%`);
      el.style.setProperty('--glow-y', `${((offsetY + 0.5) * 100).toFixed(1)}%`);
      el.style.setProperty('--glow-opacity', '1');
    },
    [resetTilt],
  );

  return (
    <button
      ref={cardRef}
      type="button"
      title={`切换到工作区 ${workspace.name}`}
      data-workspace-card-id={workspace.id}
      data-workspace-card-fixed={
        workspace.isDefault || workspace.id === INCOGNITO_WORKSPACE_ID ? true : undefined
      }
      aria-pressed={active}
      data-workspace-card-dragging={dragging || undefined}
      onClick={() => onSwitch(workspace.id)}
      onContextMenu={
        onContextMenu
          ? (event) => onContextMenu(event, workspace)
          : (event) => event.preventDefault()
      }
      onPointerDown={
        onCardPointerDown ? (event) => onCardPointerDown(event, workspace.id) : undefined
      }
      onPointerMove={(event) => {
        handlePointerMove(event);
        onCardPointerMove?.(event);
      }}
      onPointerUp={onCardPointerEnd}
      onPointerCancel={onCardPointerEnd}
      onPointerLeave={resetTilt}
      onBlur={resetTilt}
      className={cn(
        'ui-workspace-card relative block h-full w-full rounded-xl text-left outline-none hover:z-10 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2',
        // 可拖卡给抓取光标提示；拖拽中握紧；固定卡（默认工作区）常规光标
        onCardPointerDown ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default',
      )}
    >
      <span
        data-workspace-card-visual="true"
        className={cn(
          'absolute inset-0 block overflow-hidden rounded-xl border bg-surface-secondary',
          // 3D 悬浮（2026-12-04 用户指令）：静态层保留一层浅投影作为「离面」基线，
          // 悬停时投影大幅加深并拉开，配合倾斜/抬升让卡片真正浮离网格。
          'shadow-[0_6px_18px_-10px_rgba(15,23,42,0.28)]',
          'hover:shadow-[0_28px_56px_-20px_rgba(15,23,42,0.55)]',
          'transition-[transform,border-color,box-shadow] duration-150 ease-out will-change-transform motion-reduce:transition-none',
          active
            ? 'border-primary/70 outline outline-2 outline-primary/50 outline-offset-2'
            : 'border-border hover:border-primary/60',
          dragging && 'ring-2 ring-primary/60 opacity-90',
        )}
        style={{
          transform:
            'perspective(900px) rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg)) translateY(var(--lift, 0px)) scale(var(--scale, 1))',
        }}
      >
        <WorkspaceCardPreview
          snapshot={snapshot}
          name={workspace.name}
          color={workspace.color}
          icon={workspace.icon}
          homepage={homepage}
        />
        {/* 指针跟随高光：只做受光提亮，不遮挡截图内容 */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 transition-opacity duration-200 motion-reduce:transition-none"
          style={{
            opacity: 'var(--glow-opacity, 0)',
            background:
              'radial-gradient(380px circle at var(--glow-x, 50%) var(--glow-y, 50%), rgba(255,255,255,0.4), transparent 64%)',
          }}
        />
        {/* 工作区名（2026-12-04 用户指令）：改为 3D 悬浮胶囊——全圆角 + 投影拉开
         *  悬浮高度 + 顶部 1px 高光，与标签页凸起样式同一套视觉语言。 */}
        <span
          data-workspace-card-name
          className="absolute bottom-2 left-2 z-20 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full border border-border/80 bg-surface/95 px-2.5 py-1 text-[13px] font-medium text-text shadow-[0_8px_18px_-8px_rgba(15,23,42,0.45)] backdrop-blur-sm before:pointer-events-none before:absolute before:inset-x-2.5 before:top-0 before:h-px before:bg-white/70"
        >
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', colorInfo.avatar)} />
          <span className="min-w-0 truncate">{workspace.name}</span>
        </span>
        {/* 内存/网络指标（2026-12-04 用户指令：展示框扩大一倍并优化排版）：
         *  字号 10→13px、内边距与圆角同步放大，等宽数字，数值用主文本色强调、
         *  单位随数值同行；展示框加投影与顶部高光形成 3D 悬浮立体感。
         *  内存行两端对齐：「内存」标签居左且加粗实色，数值居右（2026-12-04）。 */}
        <span
          data-workspace-card-metrics
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-col items-stretch gap-1 whitespace-nowrap rounded-xl border border-border/80 bg-surface/95 px-3 py-2 text-[13px] font-medium leading-tight text-text-secondary shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-sm tabular-nums before:pointer-events-none before:absolute before:inset-x-3 before:top-0 before:h-px before:bg-white/70"
        >
          <span data-workspace-memory className="flex w-full items-center justify-between gap-2">
            <span className="text-[12px] font-bold text-text">内存</span>
            <span className="font-semibold text-text tabular-nums">
              {formatMetricBytes(metrics?.memoryBytes)}
            </span>
          </span>
          <span className="flex items-center justify-end gap-3">
            <span data-workspace-upload className="flex items-center gap-1">
              <span className="text-[12px] font-normal opacity-70">↑</span>
              <span className="font-semibold text-text tabular-nums">
                {formatMetricRate(metrics?.uploadBytesPerSecond)}
              </span>
            </span>
            <span data-workspace-download className="flex items-center gap-1">
              <span className="text-[12px] font-normal opacity-70">↓</span>
              <span className="font-semibold text-text tabular-nums">
                {formatMetricRate(metrics?.downloadBytesPerSecond)}
              </span>
            </span>
          </span>
        </span>
      </span>
    </button>
  );
});

/** 新建工作区卡片（虚线边框 + 命名 + 色板），尺寸与工作区卡一致（网格单元铺满）。
 *  创建成功后留在总览页（2026-11-15 用户指令）：收起面板并清空表单，便于连续
 *  创建；失败时面板保持打开并显示错误。 */
function NewWorkspaceCard({
  onCreate,
}: {
  readonly onCreate: (name: string, color: WorkspaceColor, icon?: string) => Promise<void>;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<WorkspaceColor>('blue');
  const [icon, setIcon] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = useCallback(async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setError('');
    try {
      await onCreate(trimmed, color, icon ?? undefined);
      // 成功：留在总览页，收起面板并复位表单（连续创建不被上次输入干扰）
      setOpen(false);
      setName('');
      setColor('blue');
      setIcon(null);
      setSaving(false);
    } catch (err) {
      setError(extractIpcMessage(err));
      setSaving(false);
    }
  }, [name, color, icon, onCreate]);

  return (
    <div className="relative h-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-full w-full flex-col items-center justify-center rounded-xl border border-dashed border-border bg-black/[0.14] text-text-secondary transition-all duration-150 hover:-translate-y-1.5 hover:border-primary/50 hover:bg-black/20 hover:text-text dark:bg-black/30 dark:hover:bg-black/40"
        aria-label="新建工作区"
      >
        <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-surface-secondary">
          <Plus className="h-5 w-5" />
        </span>
      </button>

      {open && (
        <>
          <span
            className="fixed inset-0 z-40"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          />
          <span
            className="absolute left-1/2 top-1/2 z-50 w-64 -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-surface p-3 shadow-dropdown"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
                if (e.key === 'Escape') setOpen(false);
              }}
              placeholder="工作区名称"
              maxLength={32}
              className="w-full rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text outline-none focus:border-primary/50"
            />
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {WORKSPACE_COLOR_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-label={`颜色 ${key}`}
                  onClick={() => setColor(key)}
                  className={cn(
                    'flex h-5 w-5 items-center justify-center rounded-md transition-transform',
                    WORKSPACE_COLORS[key].avatar,
                    color === key
                      ? 'scale-110 ring-2 ring-primary/60'
                      : 'opacity-80 hover:opacity-100',
                  )}
                >
                  {color === key && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                </button>
              ))}
              <WorkspaceIconPicker value={icon} onChange={setIcon} />
            </div>
            {error && <p className="mt-2 text-xs text-error">{error}</p>}
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!name.trim() || saving}
              className="mt-3 w-full rounded-md bg-primary py-1.5 text-sm text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? '创建中…' : '创建工作区'}
            </button>
          </span>
        </>
      )}
    </div>
  );
}

export function WorkspaceOverviewPage({
  items,
  currentWorkspaceId,
  onSwitch,
  onCreate,
  onReorder,
  onEditWorkspace,
  onFreezeWorkspace,
  onUnfreezeWorkspace,
}: WorkspaceOverviewPageProps): React.JSX.Element {
  const pageRef = useRef<HTMLDivElement | null>(null);
  const rowHeight = useGridRowHeight(pageRef);
  const actions = useRef({ onSwitch, onReorder });
  useLayoutEffect(() => {
    actions.current = { onSwitch, onReorder };
  }, [onSwitch, onReorder]);
  const switchCard = useCallback((id: string) => actions.current.onSwitch(id), []);
  const reorderCards = useCallback((ids: readonly string[]) => actions.current.onReorder(ids), []);

  // 卡片右键菜单（2026-12-04 用户指令）：原生网页菜单（复制/粘贴/翻译/保存网页）
  // 在总览页毫无意义（主进程侧也对本页不再弹出），改由此处提供工作区动作。
  const [cardMenu, setCardMenu] = useState<CardMenuState | null>(null);
  const openCardMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, workspace: Workspace) => {
      event.preventDefault();
      event.stopPropagation();
      setCardMenu({
        x: Math.max(8, Math.min(event.clientX, window.innerWidth - CARD_MENU_WIDTH - 8)),
        y: Math.max(8, Math.min(event.clientY, window.innerHeight - CARD_MENU_HEIGHT - 8)),
        workspace,
      });
    },
    [],
  );
  const closeCardMenu = useCallback(() => setCardMenu(null), []);

  // 菜单目标的冷冻状态：该工作区可冷冻标签是否已全部冷冻（决定显示「冷冻/解冻工作区」）。
  // 打开菜单后状态可能被其它窗口改变，故每次渲染按 items 现算，不缓存进 CardMenuState。
  const cardMenuAllFrozen =
    cardMenu !== null &&
    items.find((item) => item.workspace.id === cardMenu.workspace.id)?.allTabsFrozen === true;

  // 固定卡集合 = 默认工作区 + 无痕工作区；其余卡片才参与拖拽重排。
  const defaultItem = items.find((it) => it.workspace.isDefault) ?? null;
  const incognitoItem = items.find((it) => it.workspace.id === INCOGNITO_WORKSPACE_ID) ?? null;
  const others = useMemo(
    () =>
      items.filter((it) => !it.workspace.isDefault && it.workspace.id !== INCOGNITO_WORKSPACE_ID),
    [items],
  );
  const {
    draggingId,
    previewOthers,
    handleCardPointerDown,
    handleCardPointerMove,
    handleCardPointerEnd,
  } = useOverviewCardDrag({ pageRef, others, onReorder: reorderCards });

  // 「新建」卡恒居全部卡片末位（用户指令 2026-11-15，原为固定第 9 格）：
  // 渲染序 = 默认卡 + 无痕卡 + 全部可拖卡 + 新建卡；工作区多时末位随滚动出现。
  const displayOthers = useMemo(() => {
    if (previewOthers?.length !== others.length) return others;
    const byId = new Map(others.map((item) => [item.workspace.id, item]));
    const ordered = previewOthers.map((id) => byId.get(id));
    return ordered.every((item) => item !== undefined) ? ordered : others;
  }, [others, previewOthers]);

  return (
    // 页面级滚动容器（与旧版同构）：卡片悬停的 3D 倾斜溢出（scale 1.05 ≈ 每侧
    // 2.5%）由 px-10 内边距吸收，避免触发水平滚动条；scrollbar-gutter: stable
    // 让垂直滑块出现/消失不引起列宽跳动。
    <div
      ref={pageRef}
      data-workspace-grid="true"
      className="h-full w-full overflow-y-auto bg-transparent px-10 py-8 text-text [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-button]:hidden [&::-webkit-scrollbar-corner]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-thumb:hover]:bg-primary/60 [&::-webkit-scrollbar-track]:bg-transparent"
      style={{ scrollbarGutter: 'stable' }}
      aria-label="工作区总览"
    >
      {/* 3×3 网格：3 行行高 = 可视高度/3，恰好铺满首屏；卡片总数超过 9 时内容
       *  超出页面可视区，由页面滚动条（可见滑块）承接滚动，「新建」卡恒居末位。 */}
      <div
        className="grid w-full gap-10"
        style={{
          gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${GRID_ROWS}, ${rowHeight}px)`,
          gridAutoRows: `${rowHeight}px`,
        }}
      >
        {defaultItem && (
          <WorkspaceCard
            key={defaultItem.workspace.id}
            workspace={defaultItem.workspace}
            snapshot={defaultItem.snapshot}
            metrics={defaultItem.metrics}
            homepage={defaultItem.homepageActive}
            active={defaultItem.workspace.id === currentWorkspaceId}
            onSwitch={switchCard}
            onContextMenu={openCardMenu}
          />
        )}

        {incognitoItem && (
          <WorkspaceCard
            key={incognitoItem.workspace.id}
            workspace={incognitoItem.workspace}
            snapshot={incognitoItem.snapshot}
            metrics={incognitoItem.metrics}
            homepage={incognitoItem.homepageActive}
            active={incognitoItem.workspace.id === currentWorkspaceId}
            onSwitch={switchCard}
            onContextMenu={openCardMenu}
          />
        )}

        {displayOthers.map((item) => (
          <WorkspaceCard
            key={item.workspace.id}
            workspace={item.workspace}
            snapshot={item.snapshot}
            metrics={item.metrics}
            homepage={item.homepageActive}
            active={item.workspace.id === currentWorkspaceId}
            onSwitch={switchCard}
            onContextMenu={openCardMenu}
            onCardPointerDown={handleCardPointerDown}
            onCardPointerMove={handleCardPointerMove}
            onCardPointerEnd={handleCardPointerEnd}
            dragging={draggingId === item.workspace.id}
          />
        ))}

        <NewWorkspaceCard onCreate={onCreate} />
      </div>

      {/* 卡片右键菜单（fixed 定位 + 遮罩关闭）：不占用网格布局，也不受滚动裁剪。
       *  菜单项按产品既有术语：标签侧称「冷冻」，此处同一语义延用到工作区。 */}
      {cardMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            aria-hidden
            onClick={closeCardMenu}
            onContextMenu={(event) => {
              event.preventDefault();
              closeCardMenu();
            }}
          />
          <div
            role="menu"
            aria-label={`工作区 ${cardMenu.workspace.name} 菜单`}
            className="fixed z-50 w-[184px] rounded-lg border border-border bg-surface p-1 shadow-dropdown"
            style={{ left: cardMenu.x, top: cardMenu.y }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onEditWorkspace(cardMenu.workspace);
                closeCardMenu();
              }}
              className="ui-interactive flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text hover:bg-surface-secondary"
            >
              <Pencil className="h-4 w-4 shrink-0 text-text-secondary" />
              <span>编辑工作区</span>
            </button>
            {/* 冷冻/解冻二选一（2026-12-04 用户指令）：该工作区可冷冻标签已全部
             *  冷冻时切换为「解冻工作区」，解冻后自动变回「冷冻工作区」。 */}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (cardMenuAllFrozen) onUnfreezeWorkspace(cardMenu.workspace);
                else onFreezeWorkspace(cardMenu.workspace);
                closeCardMenu();
              }}
              className="ui-interactive flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text hover:bg-surface-secondary"
            >
              {cardMenuAllFrozen ? (
                <Sun className="h-4 w-4 shrink-0 text-text-secondary" />
              ) : (
                <Snowflake className="h-4 w-4 shrink-0 text-text-secondary" />
              )}
              <span>{cardMenuAllFrozen ? '解冻工作区' : '冷冻工作区'}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
