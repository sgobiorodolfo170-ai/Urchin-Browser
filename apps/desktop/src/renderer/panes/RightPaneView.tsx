/**
 * 双栏布局 · 右栏容器（批 2）
 *
 * 每栏 = 内容区（ContentArea）+ 独立右侧边栏（RightSidebar）。
 * 右栏的右侧栏尺寸状态（展开/折叠、宽度拖拽、悬停预览）由本组件自持，
 * 与 App 左栏互不影响（J2：每栏各自独立）；宽度变化经 onLayoutChange 上抛，
 * 由 App 统一走 ui.layout.setState(paneId='right') 通知主进程网页矩形。
 * 点击栏内任意处经 onFocusPane 上抛设为焦点栏（J3 单例功能跟随焦点栏）。
 */
import type { SessionSidebar } from '@urchin/ipc-contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ContentArea } from '../content/ContentArea';
import { RightSidebar } from '../sidebar/RightSidebar';
import type { ContentAreaProps } from '../content/ContentArea';
import type { RightSidebarProps } from '../sidebar/RightSidebar';
import { cn } from '../lib/utils';

const RIGHT_COLLAPSED = 44;
const RIGHT_EXPANDED_DEFAULT = 132;

export interface RightPaneViewProps
  extends
    Omit<ContentAreaProps, 'contentAreaRef' | 'activeTab' | 'activeTabId' | 'tabCount'>,
    Omit<
      RightSidebarProps,
      | 'asideRef'
      | 'width'
      | 'effectiveExpanded'
      | 'resizing'
      | 'retracting'
      | 'onMouseEnter'
      | 'onMouseLeave'
      | 'onDoubleClick'
      | 'onResizeStart'
      | 'onResizeMove'
      | 'onResizeEnd'
      | 'onSwitcherClick'
    > {
  readonly contentAreaRef: React.RefObject<HTMLDivElement>;
  readonly activeTab: ContentAreaProps['activeTab'];
  readonly activeTabId: number | null;
  readonly tabCount: number;
  /** 右栏宽度变化（展开/折叠/拖拽/悬停），App 据此通知主进程 right pane 布局 */
  readonly sessionSidebar?: SessionSidebar;
  readonly onSessionSidebarChange: (sidebar: SessionSidebar) => void;
  readonly onLayoutChange: (rightWidth: number) => void;
  /** 点击栏内任意处：设为焦点栏 */
  readonly onFocusPane: () => void;
  /** 是否焦点栏（可见标识：边框高亮） */
  readonly focused: boolean;
  /** cards 模式点击工作区图标：打开总览页；缺省时点击展开/折叠本栏右侧栏 */
  readonly onOpenWorkspacesPage?: () => void;
}

export function RightPaneView(props: RightPaneViewProps) {
  const {
    contentAreaRef,
    activeTab,
    activeTabId,
    tabCount,
    onLayoutChange,
    sessionSidebar,
    onSessionSidebarChange,
    onFocusPane,
    focused,
    onOpenWorkspacesPage,
    ...rest
  } = props;

  const [expanded, setExpanded] = useState(sessionSidebar?.expanded ?? false);
  const [expandedWidth, setExpandedWidth] = useState(
    sessionSidebar?.width ?? RIGHT_EXPANDED_DEFAULT,
  );
  const [hovered, setHovered] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [retracting, setRetracting] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const width = expanded || hovered ? expandedWidth : RIGHT_COLLAPSED;

  useEffect(() => {
    onLayoutChange(width);
  }, [width, onLayoutChange]);

  useEffect(() => {
    if (!resizing) onSessionSidebarChange({ expanded, width: Math.round(expandedWidth) });
  }, [expanded, expandedWidth, onSessionSidebarChange, resizing]);

  // 宽度过渡期间按实际 DOM 宽度逐帧同步主进程网页矩形（与 App 左栏同一模式）
  useEffect(() => {
    let raf = 0;
    let last = -1;
    let stable = 0;
    const stopAt = Date.now() + 450;
    const sync = () => {
      const w = asideRef.current ? Math.round(asideRef.current.offsetWidth) : width;
      if (w !== last) {
        last = w;
        stable = 0;
        onLayoutChange(w);
      } else {
        stable += 1;
      }
      if (Date.now() < stopAt && stable < 6) raf = requestAnimationFrame(sync);
    };
    raf = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(raf);
  }, [width, expanded, hovered, expandedWidth, onLayoutChange]);

  const handleToggle = useCallback(() => {
    setExpanded((v) => !v);
    setHovered(false);
    setRetracting(false);
  }, []);

  const handleMouseEnter = useCallback(() => {
    if (!expanded) setHovered(true);
  }, [expanded]);
  const handleMouseLeave = useCallback(() => {
    if (!expanded) {
      setRetracting(true);
      setHovered(false);
      window.setTimeout(() => setRetracting(false), 320);
    }
  }, [expanded]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as Element;
      if (target.closest('button, [role="separator"], [data-tab-card]')) return;
      handleToggle();
    },
    [handleToggle],
  );

  const handleResizeStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      setResizing(true);
      dragRef.current = { startX: e.clientX, startWidth: expandedWidth };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [expandedWidth],
  );
  const handleResizeMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const next = Math.min(600, Math.max(120, d.startWidth - (e.clientX - d.startX)));
    setExpandedWidth(next);
  }, []);
  const handleResizeEnd = useCallback(() => {
    dragRef.current = null;
    setResizing(false);
  }, []);

  // cards 模式：打开总览页；wheel 模式：展开/折叠本栏右侧栏（不再误触左栏）
  const handleSwitcherClick = useCallback(() => {
    if (rest.switcherMode === 'cards') {
      onOpenWorkspacesPage?.();
      return;
    }
    handleToggle();
  }, [rest.switcherMode, onOpenWorkspacesPage, handleToggle]);

  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 overflow-hidden',
        focused && 'ring-2 ring-inset ring-primary/40',
      )}
      onPointerDown={onFocusPane}
      data-pane="right"
      data-workspace-id={rest.currentWorkspaceId}
    >
      <ContentArea
        {...rest}
        contentAreaRef={contentAreaRef}
        activeTab={activeTab}
        activeTabId={activeTabId}
        tabCount={tabCount}
      />
      <RightSidebar
        {...rest}
        asideRef={asideRef}
        width={width}
        activeTabId={activeTabId}
        effectiveExpanded={expanded || hovered}
        resizing={resizing}
        retracting={retracting}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onDoubleClick={handleDoubleClick}
        onResizeStart={handleResizeStart}
        onResizeMove={handleResizeMove}
        onResizeEnd={handleResizeEnd}
        onSwitcherClick={handleSwitcherClick}
      />
    </div>
  );
}
