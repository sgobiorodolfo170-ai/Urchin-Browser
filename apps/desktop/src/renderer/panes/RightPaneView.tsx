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
import { RIGHT_COLLAPSED, RIGHT_EXPANDED } from '../lib/layout-constants';
import { PaneFocusRing } from './PaneFocusRing';
import { centerSidebarPointer } from './center-sidebar-pointer';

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
  readonly autoExpand: boolean;
  readonly hoverDelay: number;
  readonly bookmarksBar?: React.ReactNode;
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
    autoExpand,
    hoverDelay,
    bookmarksBar,
    onOpenWorkspacesPage,
    ...rest
  } = props;

  const [expanded, setExpanded] = useState(sessionSidebar?.expanded ?? false);
  const [expandedWidth, setExpandedWidth] = useState(sessionSidebar?.width ?? RIGHT_EXPANDED);
  const [hovered, setHovered] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [retracting, setRetracting] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const width = expanded || hovered ? expandedWidth : RIGHT_COLLAPSED;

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
    sync();
    return () => cancelAnimationFrame(raf);
  }, [width, expanded, hovered, expandedWidth, onLayoutChange]);

  useEffect(() => {
    if (autoExpand) return;
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    setHovered(false);
    setRetracting(false);
  }, [autoExpand]);

  useEffect(
    () => () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (retractTimerRef.current) clearTimeout(retractTimerRef.current);
    },
    [],
  );

  const handleToggle = useCallback(
    (event?: React.MouseEvent) => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
      if (retractTimerRef.current) clearTimeout(retractTimerRef.current);
      retractTimerRef.current = null;
      const next = !expanded;
      setExpanded(next);
      setHovered(false);
      setRetracting(false);
      if (next && event) {
        centerSidebarPointer(asideRef.current, expandedWidth, event.clientX, event.clientY);
      }
    },
    [expanded, expandedWidth],
  );

  const handleMouseEnter = useCallback(
    (event: React.MouseEvent) => {
      if (expanded || !autoExpand) return;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      const expand = () => {
        hoverTimerRef.current = null;
        setHovered(true);
        setRetracting(false);
        centerSidebarPointer(asideRef.current, expandedWidth, event.clientX, event.clientY);
      };
      if (hoverDelay <= 0) expand();
      else hoverTimerRef.current = setTimeout(expand, hoverDelay);
    },
    [autoExpand, expanded, expandedWidth, hoverDelay],
  );

  const handleMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    if (expanded || !hovered) return;
    setRetracting(true);
    setHovered(false);
    if (retractTimerRef.current) clearTimeout(retractTimerRef.current);
    retractTimerRef.current = setTimeout(() => {
      retractTimerRef.current = null;
      setRetracting(false);
    }, 320);
  }, [expanded, hovered]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as Element;
      if (target.closest('button, [role="separator"], [data-tab-card]')) return;
      handleToggle(e);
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
  const handleSwitcherClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (rest.switcherMode === 'cards') {
        onOpenWorkspacesPage?.();
        return;
      }
      handleToggle(event);
    },
    [rest.switcherMode, onOpenWorkspacesPage, handleToggle],
  );

  return (
    <div
      className="relative flex min-w-0 flex-1 overflow-hidden"
      onPointerDown={onFocusPane}
      data-pane="right"
      data-workspace-id={rest.currentWorkspaceId}
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {bookmarksBar}
        <ContentArea
          {...rest}
          contentAreaRef={contentAreaRef}
          activeTab={activeTab}
          activeTabId={activeTabId}
          tabCount={tabCount}
        />
      </div>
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
      {focused && <PaneFocusRing />}
    </div>
  );
}
