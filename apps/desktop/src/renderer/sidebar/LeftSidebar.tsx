/**
 * 左侧边栏
 *
 * 结构：顶部折叠/展开按钮 → 中转区（TransitPanel）→ 底部功能入口
 * （DeepSeek Harness / pi / 笔记 / GenOffice / 邮箱 / 手机互传 / 主题 / 设置）。
 *
 * 尺寸与悬停展开状态由 App 持有（leftWidth 同时驱动主进程 BrowserView bounds），
 * 本组件只消费状态并通过回调上抛动作，避免布局真源分裂。
 */
import {
  Moon,
  Sun,
  Settings as SettingsIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Mail as MailIcon,
  PenLine,
  Smartphone,
} from 'lucide-react';
import { cn } from '../lib/utils';
import type { DoubleTapHandlers } from '../lib/use-double-tap';
import { useTheme } from '../theme/theme-provider';
import { useWindowDrag } from '../lib/use-window-drag';
import { TransitPanel } from '../transit/TransitPanel';

export type PiServiceState = 'stopped' | 'starting' | 'running' | 'error';

export interface LeftSidebarProps {
  readonly expanded: boolean;
  readonly hovered: boolean;
  readonly retracting: boolean;
  readonly width: number;
  readonly resizing: boolean;
  readonly onResizeStart: (event: React.PointerEvent) => void;
  readonly onResizeMove: (event: React.PointerEvent) => void;
  readonly onResizeEnd: () => void;
  readonly asideRef: React.RefObject<HTMLElement>;
  readonly piServiceState: PiServiceState;
  readonly dshServiceState: PiServiceState;
  readonly onToggle: () => void;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  /** 双击展开/折叠（自研 pointer 双击检测，见 lib/double-tap.ts 顶部说明） */
  readonly doubleTap: DoubleTapHandlers;
  readonly onOpenDeepSeekHarness: () => void;
  readonly onOpenPi: () => void;
  readonly onOpenNotebook: () => void;
  readonly onOpenGenOfficeHome: () => void;
  readonly onOpenMail: () => void;
  /** 手机互传：手机扫码通过局域网与浏览器互传文件（2026-12-10）。 */
  readonly onOpenPhoneLink: () => void;
  readonly onOpenSettings: () => void;
}

export function LeftSidebar({
  expanded,
  hovered,
  retracting,
  width,
  resizing,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  asideRef,
  piServiceState,
  dshServiceState,
  onToggle,
  onMouseEnter,
  onMouseLeave,
  doubleTap,
  onOpenDeepSeekHarness,
  onOpenPi,
  onOpenNotebook,
  onOpenGenOfficeHome,
  onOpenMail,
  onOpenPhoneLink,
  onOpenSettings,
}: LeftSidebarProps): React.JSX.Element {
  // 注意：toggleTheme 以 context 对象方法形式调用（不解构），避免 @typescript-eslint/unbound-method
  const themeContext = useTheme();
  const { theme } = themeContext;
  const windowDrag = useWindowDrag();

  const effectiveExpanded = expanded || hovered;

  return (
    /* === 左侧栏 ===
     *  背景透明，透出窗口级统一渐变（顶部与 OS 原生标题栏同色）；
     *  border-r 保留：这是"左侧边栏与网页区"之间的分割线
     *  （网页区左上角圆角的夹角边之一）。 */
    <aside
      ref={asideRef}
      className={cn(
        'relative flex min-h-0 shrink-0 flex-col border-r border-border bg-transparent',
        resizing
          ? ''
          : retracting
            ? 'transition-[width] duration-300 [transition-timing-function:cubic-bezier(0.34,1.56,0.64,1)]'
            : 'transition-[width] duration-150 ease-out',
      )}
      style={{ width }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={(event) => {
        windowDrag.startDrag(event);
        doubleTap.onPointerDown(event);
      }}
      onPointerMove={windowDrag.moveDrag}
      onPointerUp={(event) => {
        windowDrag.endDrag();
        doubleTap.onPointerUp(event);
      }}
      onPointerCancel={(event) => {
        windowDrag.endDrag();
        doubleTap.onPointerCancel(event);
      }}
      aria-label="左侧边栏"
    >
      {effectiveExpanded && (
        <div
          className="absolute inset-y-0 right-0 z-10 w-1.5 touch-none cursor-col-resize hover:bg-primary/20"
          role="separator"
          aria-label="调节左侧栏宽度"
          aria-orientation="vertical"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          onLostPointerCapture={onResizeEnd}
        />
      )}
      {/* 顶部：折叠/展开按钮 */}
      <button
        className="ui-icon-button flex shrink-0 w-full items-center justify-center text-text-secondary hover:bg-surface-secondary hover:text-text"
        style={{ height: effectiveExpanded ? width * 0.3 : 44 }}
        onClick={onToggle}
        aria-label={expanded ? '折叠左侧栏' : '展开左侧栏'}
      >
        {expanded ? (
          <PanelLeftClose style={{ width: width * 0.14, height: width * 0.14 }} />
        ) : (
          <PanelLeftOpen
            style={{
              width: effectiveExpanded ? width * 0.14 : 16,
              height: effectiveExpanded ? width * 0.14 : 16,
            }}
          />
        )}
      </button>

      {/* 中转区：折叠按钮下方、功能区上方。展开态列表 / 折叠态迷你图标 */}
      <TransitPanel expanded={expanded || hovered} />

      {/* 底部：DeepSeek Harness / pi / GenOffice 文档 / 邮箱 / 功能扩展占位 / 主题切换 / 设置入口
       *（GenOffice 入口打开模块主页：打开文件 / 格式说明 / 原生 AI 设置） */}
      <div
        aria-label="功能入口"
        className={cn(
          'mt-auto shrink-0 select-none border-t border-border [&_img]:pointer-events-none',
          effectiveExpanded
            ? 'grid grid-cols-2 [&>button]:h-auto [&>button]:w-full [&>button]:aspect-square [&>button]:rounded-none [&>button>svg]:h-[var(--entry-icon)] [&>button>svg]:w-[var(--entry-icon)] [&>button>img]:h-[var(--entry-icon)] [&>button>img]:w-[var(--entry-icon)]'
            : 'flex flex-col items-center gap-1 p-1',
        )}
        style={{ '--entry-icon': `${width * 0.16}px` } as React.CSSProperties}
      >
        {/* DeepSeek Harness 入口（用户指令：pi 按钮上方新增） */}
        <button
          className={cn(
            effectiveExpanded && 'order-2',
            'relative ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenDeepSeekHarness}
          aria-label="DeepSeek Harness"
          title={`DeepSeek Harness（${dshServiceState === 'running' ? '运行中' : dshServiceState === 'starting' ? '启动中…' : dshServiceState === 'error' ? '故障' : '未启动'}）`}
        >
          <img
            src="./dsh-icon.svg"
            alt=""
            draggable={false}
            className="h-5 w-5 rounded object-contain"
          />
          <span
            aria-hidden
            data-service-state={dshServiceState}
            className={cn(
              'absolute right-1 top-1 h-2 w-2 rounded-full border border-surface',
              dshServiceState === 'running'
                ? 'bg-green-500'
                : dshServiceState === 'starting'
                  ? 'bg-amber-500'
                  : dshServiceState === 'error'
                    ? 'bg-red-500'
                    : 'bg-transparent',
            )}
          />
        </button>
        {/* pi 入口（ADR-014：点击确保服务运行并直接打开 pi 聊天页；服务常驻） */}
        <button
          className={cn(
            effectiveExpanded && 'order-1',
            'relative ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenPi}
          aria-label="pi"
          title={
            piServiceState === 'running'
              ? 'pi（运行中）'
              : piServiceState === 'starting'
                ? 'pi（启动中…）'
                : piServiceState === 'error'
                  ? 'pi（故障）'
                  : 'pi（未启动）'
          }
        >
          {/* pi 模块入口图标（用户指定素材，public/pi-icon.png，白底深蓝 π 方形图标） */}
          <img
            src="./pi-icon.png"
            alt=""
            draggable={false}
            className="h-5 w-5 rounded object-contain"
          />
          {/* ADR-014 状态灯：运行绿/启动黄/故障红/未启动熄灭 */}
          <span
            className={cn(
              'absolute right-1 top-1 h-2 w-2 rounded-full border border-surface',
              piServiceState === 'running'
                ? 'bg-green-500'
                : piServiceState === 'starting'
                  ? 'bg-amber-500'
                  : piServiceState === 'error'
                    ? 'bg-red-500'
                    : 'bg-transparent',
            )}
            aria-hidden
          />
        </button>
        {/* 笔记 / 便利贴入口（M27）：位于 pi 与 GenOffice 之间，
         *  打开 urchin://notebook 内部页（三区：导航 / 笔记任务 / 无限画布） */}
        <button
          className={cn(
            effectiveExpanded && 'order-4',
            'ui-icon-button ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenNotebook}
          aria-label="速记"
          title="速记"
        >
          <PenLine className="h-4 w-4" />
        </button>
        {/* GenOffice 文档入口（阶段 4.5，用户指令：由「打开文件」按钮改为
         *  嵌入的 GenOffice 前端入口；打开文件动作收敛到主页/Ctrl+O/拖放）
         *  图标（2026-12-07 用户指令）：改用 GenOffice 官方图标——取自 vendor genoffice
         *  shell 主页左上角 logo（assets/genoffice-logo.svg）的图形标记部分，去字标保留
         *  240×240 圆角方块 + 双页纸叠，落到 public/genoffice-icon.svg。
         *  该 logo 为纯黑白，官方主页在暗色主题对其整体反相（home.css --logo-invert=1），
         *  此处沿用同一策略（dark:invert），避免暗色下黑块糊在深色侧栏上。 */}
        <button
          className={cn(
            effectiveExpanded && 'order-3',
            'ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenGenOfficeHome}
          aria-label="GenOffice 文档"
          title="GenOffice 文档（Word / PDF / Markdown / HTML）"
        >
          <img
            src="./genoffice-icon.svg"
            alt=""
            draggable={false}
            className="h-5 w-5 rounded object-contain dark:invert"
          />
        </button>
        <button
          className={cn(
            effectiveExpanded && 'order-5',
            'ui-icon-button ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenMail}
          aria-label="邮箱"
          title="邮箱"
        >
          <MailIcon className="h-4 w-4" />
        </button>
        {/* 手机互传（2026-12-10 用户指令）：原「功能扩展」占位按钮启用为手机图标，
         *  打开二维码弹窗，手机扫码后经局域网 WebSocket 与电脑互传文件。 */}
        <button
          type="button"
          className={cn(
            effectiveExpanded && 'order-6',
            'ui-icon-button ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenPhoneLink}
          aria-label="手机互传"
          title="手机互传（手机扫码连接）"
        >
          <Smartphone className="h-4 w-4" />
        </button>
        <button
          className={cn(
            effectiveExpanded && 'order-7',
            'ui-icon-button ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={() => themeContext.toggleTheme()}
          aria-label="切换主题"
          title="切换主题"
        >
          {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>
        <button
          className={cn(
            effectiveExpanded && 'order-8',
            'ui-icon-button ui-press-inset flex h-9 w-9 items-center justify-center rounded-md text-text-secondary hover:bg-surface-secondary hover:text-text',
          )}
          onClick={onOpenSettings}
          aria-label="设置"
          title="设置"
        >
          <SettingsIcon className="h-4 w-4" />
        </button>
      </div>
    </aside>
  );
}
