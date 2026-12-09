/**
 * 工作区折叠态切换器（TP7）：折叠栏顶部单工作区首字图标。
 *
 * 两种模式（由设置 ui.workspaceSwitcherMode 决定，参考 ego-lite Space 卡片设计）：
 * - 'wheel'：鼠标停放在图标上滚动滚轮 = 切换工作区（默认，非循环）
 * - 'cards'：点击图标 = 打开工作区总览页（urchin://workspaces，卡片网格 + 网页缩略图），
 *   Cards 模式滚轮不拦截
 * 两种模式均保留悬停抑制侧栏自动展开（由父级处理）。
 *
 * wheel 模式使用原生非被动 wheel 监听（addEventListener { passive: false }）：
 * React onWheel 在 17+ 为 passive，preventDefault 无效并产生 console 警告。
 */
import { useEffect, useRef } from 'react';
import { cn } from '../lib/utils';
import type { Workspace } from './types';
import { WorkspaceAvatar } from './WorkspaceAvatar';

/** 折叠态工作区切换模式（与设置 ui.workspaceSwitcherMode 的值对齐）。 */
export type WorkspaceSwitcherMode = 'wheel' | 'cards';

export interface WorkspaceSwitcherProps {
  readonly workspace: Workspace | undefined;
  /** 切换模式：wheel=滚轮循环；cards=点击打开工作区总览页。 */
  readonly mode: WorkspaceSwitcherMode;
  /** dir=1 下一个 / -1 上一个（滚轮向下=next，向上=prev）。仅 wheel 模式使用。 */
  readonly onCycle: (dir: 1 | -1) => void;
  /** wheel 模式=切换侧栏展开；cards 模式=打开工作区总览页。 */
  readonly onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  /**
   * 右键菜单（2026-12-08 用户指令）：原悬浮球右键菜单迁入此处，
   * 由父级经 IPC 触发主进程原生菜单（一键关闭 / 一键冷冻 / 一键解冻 / 一键释放）。
   */
  readonly onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export function WorkspaceSwitcher({
  workspace,
  mode,
  onCycle,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onContextMenu,
}: WorkspaceSwitcherProps): React.JSX.Element {
  const cardsMode = mode === 'cards';
  const btnRef = useRef<HTMLButtonElement>(null);

  // 原生非被动 wheel 监听（仅 wheel 模式）：确保 preventDefault 生效
  useEffect(() => {
    if (cardsMode) return;
    const el = btnRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent): void => {
      e.preventDefault();
      if (e.deltaY === 0 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      onCycle(e.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [cardsMode, onCycle]);

  return (
    <button
      ref={btnRef}
      type="button"
      className={cn(
        // 自定义图标须铺满整个图形框（2026-12-04 用户指令：原图标 32px 小于 40px 按钮，
        // 四周露出按钮底色形成白边）：overflow-hidden 裁掉图标溢出圆角的部分，
        // 图标层按按钮同尺寸铺满。
        'ui-interactive ui-lift-3d group relative flex h-10 w-10 shrink-0 select-none items-center justify-center overflow-hidden rounded-md border shadow-sm',
        'border-border/60 bg-surface hover:border-primary/40',
      )}
      title={
        workspace
          ? cardsMode
            ? `${workspace.name}（点击打开工作区总览）`
            : `${workspace.name}（滚轮切换工作区）`
          : '无工作区'
      }
      aria-label={workspace ? `切换工作区：${workspace.name}` : '无工作区'}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e);
      }}
    >
      {workspace ? (
        <WorkspaceAvatar workspace={workspace} className="h-10 w-10 rounded-md text-sm" />
      ) : (
        <span className="text-text-secondary">—</span>
      )}
      {/* 多工作区提示点：图标右下角的小色点 */}
      {workspace && (
        <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-md bg-primary/70" aria-hidden />
      )}
    </button>
  );
}
