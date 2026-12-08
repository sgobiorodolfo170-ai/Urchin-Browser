/**
 * 右侧边栏
 *
 * 结构：宽度拖拽手柄（展开态）+ 展开态（工作区图标 + 布局切换 + 新建标签行 + 标签卡片列表）/
 * 折叠态（工作区图标 + 新建标签「+」+ 当前工作区标签图标列）。
 * 新建标签入口在两态均位于顶部（2026-11-13 用户指令，原底部按钮移除）。
 * 工作区入口两态统一为**单个**当前工作区图标（2026-12-04 用户指令：展开态不再
 * 平铺全部工作区图标，原多图标选项卡条 / 横向滚动 / 「+ 新建工作区」一并移除；
 * 新建与管理工作区改由总览页卡片完成）。
 *
 * 与 LeftSidebar 同一模式：尺寸与悬停展开状态由 App 持有（rightWidth 同时
 * 驱动主进程 BrowserView bounds），本组件只消费状态并通过回调上抛动作，
 * 避免布局真源分裂。（refactor-plan-p2 §2.3 步骤 3，JSX 自 App.tsx 原样迁出）
 */
import { Columns2, Plus } from 'lucide-react';
import { TabBar } from '../tabs/TabBar';
import type { TabSnapshot } from '../tabs/types';
import { WorkspaceSwitcher, type WorkspaceSwitcherMode } from '../workspaces/WorkspaceSwitcher';
import type { Workspace } from '../workspaces/types';
import type { DoubleTapHandlers } from '../lib/use-double-tap';
import type { useWindowDrag } from '../lib/use-window-drag';
import { cn } from '../lib/utils';

export interface RightSidebarProps {
  readonly asideRef: React.RefObject<HTMLElement>;
  /** 展开宽度（App 由 rightExpandedWidth/rightHovered 计算后的实际渲染宽度） */
  readonly width: number;
  /** 展开 or 悬停预览展开（控制拖拽手柄与内容分支） */
  readonly effectiveExpanded: boolean;
  /** 拖拽调节中：禁用宽度 transition 保证跟手 */
  readonly resizing: boolean;
  /** 回弹动画标记：true 时使用带过冲的弹性缓动 */
  readonly retracting: boolean;
  /** 外框拖窗（App 持有唯一 useWindowDrag 实例，侧栏与外框共用） */
  readonly windowDrag: ReturnType<typeof useWindowDrag>;
  readonly onMouseEnter: (event: React.MouseEvent) => void;
  readonly onMouseLeave: () => void;
  /** 双击展开/折叠（自研 pointer 双击检测，见 lib/double-tap.ts 顶部说明） */
  readonly doubleTap: DoubleTapHandlers;
  readonly onResizeStart: (e: React.PointerEvent) => void;
  readonly onResizeMove: (e: React.PointerEvent) => void;
  readonly onResizeEnd: (e: React.PointerEvent) => void;
  // 工作区图标（两态共用同一个切换器：展开态不再平铺全部工作区）
  readonly workspaces: readonly Workspace[];
  readonly currentWorkspaceId: string;
  readonly onCycleWorkspace: (direction: 1 | -1) => void;
  // TabBar（展开/折叠两态共用）
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  readonly onSelectTab: (tabId: number) => void;
  readonly onCloseTab: (tabId: number) => void;
  /** 新建标签（展开态顶部行 / 折叠态顶部「+」共用，2026-11-13 从底部移到顶部） */
  readonly onNewTab: () => void;
  readonly onTabPointerDown: (e: React.PointerEvent, tab: TabSnapshot) => void;
  readonly onTabPointerMove: (e: React.PointerEvent) => void;
  /** 指针松手/取消（拖出看护需读取松手坐标判定窗内拖回取消） */
  readonly onTabPointerEnd: (e: React.PointerEvent) => void;
  readonly onTabContextMenu: (e: React.MouseEvent, tab: TabSnapshot) => void;
  // WorkspaceSwitcher（折叠态图标）
  readonly switcherMode: WorkspaceSwitcherMode;
  readonly onSwitcherCycle: (direction: 1 | -1) => void;
  readonly onSwitcherClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onSwitcherPointerEnter: () => void;
  readonly onSwitcherPointerLeave: () => void;
  /** 工作区图标右键菜单（2026-12-08 用户指令：原悬浮球右键维护菜单迁入） */
  readonly onSwitcherContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** 单/双栏布局切换（位于工作区按钮下方、新建标签上方） */
  readonly onToggleSplit: () => void;
  readonly splitEnabled: boolean;
}

export function RightSidebar({
  asideRef,
  width,
  effectiveExpanded,
  resizing,
  retracting,
  windowDrag,
  onMouseEnter,
  onMouseLeave,
  doubleTap,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  workspaces,
  currentWorkspaceId,
  onCycleWorkspace,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onTabPointerDown,
  onTabPointerMove,
  onTabPointerEnd,
  onTabContextMenu,
  switcherMode,
  onSwitcherCycle,
  onSwitcherClick,
  onSwitcherPointerEnter,
  onSwitcherPointerLeave,
  onSwitcherContextMenu,
  onToggleSplit,
  splitEnabled,
}: RightSidebarProps) {
  return (
    <aside
      ref={asideRef}
      className={cn(
        'relative flex min-h-0 shrink-0 flex-col border-l border-border bg-transparent',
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
      aria-label="右侧边栏"
    >
      {/* 宽度调节手柄：展开态下渲染于栏左缘内侧（避免与 BrowserView 重叠），
       *  鼠标移入手柄区域变横向调节光标，按住左右拖动调宽 */}
      {effectiveExpanded && (
        <div
          className="absolute top-0 bottom-0 left-0 z-10 w-1.5 cursor-col-resize"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          aria-label="调节右侧栏宽度"
          role="separator"
        />
      )}
      {effectiveExpanded ? (
        <>
          {/* 工作区入口（2026-12-04 用户指令）：展开态与折叠态一致，只显示当前
           *  工作区的一个图标；切换/总览页入口沿用同一 WorkspaceSwitcher 语义。
           *  2026-12-05 用户指令：图标在该行居中（撤销此前的靠左排列）。 */}
          <div className="flex h-11 shrink-0 items-center justify-center border-b border-border px-2">
            <WorkspaceSwitcher
              workspace={workspaces.find((w) => w.id === currentWorkspaceId)}
              mode={switcherMode}
              onCycle={onCycleWorkspace}
              onClick={onSwitcherClick}
              onPointerEnter={onSwitcherPointerEnter}
              onPointerLeave={onSwitcherPointerLeave}
              onContextMenu={onSwitcherContextMenu}
            />
          </div>

          {/* 单/双栏布局切换（双栏布局批 2）：工作区选项卡条下方、新建标签上方。
           *  2026-12-05 用户指令：图标放大，按钮 3D 悬浮 + 按压反馈。 */}
          <div className="shrink-0 px-2 pb-1 pt-1">
            <button
              type="button"
              className="ui-icon-button ui-lift-3d flex w-full items-center justify-center gap-1.5 rounded-md border border-border/60 bg-surface py-1.5 text-sm text-text-secondary shadow-sm hover:text-text"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={onToggleSplit}
              aria-label={splitEnabled ? '切换为单栏布局' : '切换为双栏布局'}
              title={splitEnabled ? '切换为单栏布局' : '切换为双栏布局'}
            >
              <Columns2 className="h-5 w-5" />
              {splitEnabled ? '单栏布局' : '双栏布局'}
            </button>
          </div>

          {/* 新建标签（2026-11-13 用户指令）：从底部移到顶部，紧贴工作区图标条下方 */}
          <div className="shrink-0 px-2 pb-1 pt-1.5">
            <button
              type="button"
              className="ui-icon-button ui-press flex w-full items-center justify-center gap-1.5 rounded-md py-1.5 text-sm text-text-secondary hover:bg-surface hover:text-text"
              onClick={onNewTab}
              aria-label="新建标签"
            >
              <Plus className="h-4 w-4" />
              新建标签
            </button>
          </div>

          {/* 标签列表：凸起悬浮感（卡片浮于底色之上，带阴影 + 微光边框 + 顶部高光） */}
          <TabBar
            expanded
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={onSelectTab}
            onCloseTab={onCloseTab}
            onTabPointerDown={onTabPointerDown}
            onTabPointerMove={onTabPointerMove}
            onTabPointerEnd={onTabPointerEnd}
            onTabContextMenu={onTabContextMenu}
          />
        </>
      ) : (
        // 折叠状态：顶部单工作区图标（滚轮切换）+ 新建标签「+」+ 当前工作区的标签图标。
        // 悬停工作区图标时抑制侧栏自动展开，滚轮切换不被打断。
        <div className="flex flex-1 flex-col items-center overflow-hidden pb-2">
          {/* 工作区图标固定在最顶部（无上方留白，用户指令 2026-10-23） */}
          <WorkspaceSwitcher
            workspace={workspaces.find((w) => w.id === currentWorkspaceId)}
            mode={switcherMode}
            onCycle={onSwitcherCycle}
            onClick={onSwitcherClick}
            onPointerEnter={onSwitcherPointerEnter}
            onPointerLeave={onSwitcherPointerLeave}
            onContextMenu={onSwitcherContextMenu}
          />
          {/* 单/双栏布局切换图标（双栏布局批 2）：工作区图标下方、新建标签上方。
           *  2026-12-05 用户指令：图标放大，按钮 3D 悬浮 + 按压反馈。 */}
          <button
            type="button"
            className="ui-icon-button ui-lift-3d mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border/60 bg-surface text-text-secondary shadow-sm hover:text-text"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onToggleSplit}
            aria-label={splitEnabled ? '切换为单栏布局' : '切换为双栏布局'}
            title={splitEnabled ? '切换为单栏布局' : '切换为双栏布局'}
          >
            <Columns2 className="h-5 w-5" />
          </button>
          {/* 新建标签「+」（2026-11-13 用户指令）：置于工作区图标下方、标签图标列上方，
           *  功能与展开态「+ 新建标签」完全一致。虚线边框区别于实底标签图标。 */}
          <button
            type="button"
            className="ui-icon-button ui-press mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-dashed border-border/70 text-text-secondary hover:bg-surface-secondary hover:text-text"
            onClick={onNewTab}
            aria-label="新建标签"
            title="新建标签"
          >
            <Plus className="h-4 w-4" />
          </button>
          <TabBar
            expanded={false}
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={onSelectTab}
            onCloseTab={onCloseTab}
            onTabPointerDown={onTabPointerDown}
            onTabPointerMove={onTabPointerMove}
            onTabPointerEnd={onTabPointerEnd}
            onTabContextMenu={onTabContextMenu}
          />
        </div>
      )}

      <div data-sidebar-blank className="h-14 w-full shrink-0" title="双击展开/折叠右侧边栏" />

      {/* 底部折叠/展开按钮已移除（2026-08-14）：改为双击右侧边栏空白处展开/折叠，
       *  由 doubleTap（自研 pointer 双击检测）处理；与悬停自动展开互斥（设置开关控制）。 */}
    </aside>
  );
}
