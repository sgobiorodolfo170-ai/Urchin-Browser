/**
 * 标签卡片右键菜单（TP7）：在另一工作区打开当前页 / 新建工作区 / 固定 / 冷冻 /
 * 关闭标签（2026-11-29 用户指令新增固定/冷冻）。
 * 固定/冷冻互斥且不可关闭：固定态显示「解除固定」、冷冻态显示「解除冷冻」，
 * 两种状态均隐藏「关闭标签」。纯渲染浮层，业务动作由父级回调处理。
 */
import { useEffect } from 'react';
import { ExternalLink, Pin, PinOff, Plus, Snowflake, X } from 'lucide-react';
import { cn } from '../lib/utils';
import type { Workspace } from './types';

/** 菜单消费的最小标签形状（无耦合 App 内部 TabSnapshot）。 */
export interface MenuTab {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly workspaceId: string;
  /** 固定态（决定菜单项形态；缺失按 false 处理） */
  readonly pinned?: boolean;
  /** 冷冻态（决定菜单项形态；缺失按 false 处理） */
  readonly frozen?: boolean;
  /** 维护豁免（2026-12-05 用户指令）：功能页不显示「冷冻」入口（主进程同样拒绝） */
  readonly maintenanceExempt?: boolean;
}

export interface TabCardContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly tab: MenuTab;
  readonly workspaces: readonly Workspace[];
  readonly onClose: () => void;
  /** 以当前 URL 在指定工作区新建标签并激活。 */
  readonly onOpenInWorkspace: (workspaceId: string, tab: MenuTab) => void;
  /** 新建工作区后再在其中打开当前 URL。 */
  readonly onOpenInNewWorkspace: (tab: MenuTab) => void;
  readonly onCloseTab: (tabId: number) => void;
  /** 设置固定态（true 固定 / false 解除固定；主进程负责清除互斥的冷冻态）。 */
  readonly onSetPinned: (tabId: number, pinned: boolean) => void;
  /** 设置冷冻态（true 冷冻 / false 解除冷冻；主进程负责清除互斥的固定态）。 */
  readonly onSetFrozen: (tabId: number, frozen: boolean) => void;
}

export function TabCardContextMenu({
  x,
  y,
  tab,
  workspaces,
  onClose,
  onOpenInWorkspace,
  onOpenInNewWorkspace,
  onCloseTab,
  onSetPinned,
  onSetFrozen,
}: TabCardContextMenuProps): React.JSX.Element {
  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const others = workspaces.filter((w) => w.id !== tab.workspaceId);
  // 固定/冷冻互斥（主进程强制），菜单按当前态二选一展示
  const closeable = !(tab.pinned ?? false) && !(tab.frozen ?? false);
  // 菜单尺寸 256x~430，简单防溢出（固定/冷冻项最多 +2 行，按 40px/项估算）
  const left = Math.max(8, Math.min(x, window.innerWidth - 264));
  const top = Math.max(
    8,
    Math.min(
      y,
      window.innerHeight - Math.min(430, 96 + others.length * 40 + (closeable ? 80 : 40)),
    ),
  );

  return (
    <>
      {/* 点击外部关闭 */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        className="fixed z-50 w-64 overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-dropdown"
        style={{ left, top }}
        role="menu"
      >
        <div className="px-3 pb-1 pt-1.5 text-xs text-text-secondary">在另一工作区打开当前页</div>
        <div className="max-h-56 overflow-y-auto">
          {others.length === 0 && (
            <div className="px-3 py-1.5 text-xs text-text-secondary/70">暂无可切换的工作区</div>
          )}
          {others.map((w) => (
            <button
              key={w.id}
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
              onClick={() => {
                onOpenInWorkspace(w.id, tab);
                onClose();
              }}
            >
              <span
                className={cn(
                  'flex h-4 w-4 shrink-0 items-center justify-center rounded-md text-[9px] font-semibold text-white',
                  w.color === 'blue' && 'bg-blue-500',
                  w.color === 'green' && 'bg-emerald-500',
                  w.color === 'amber' && 'bg-amber-500',
                  w.color === 'rose' && 'bg-rose-500',
                  w.color === 'violet' && 'bg-violet-500',
                  w.color === 'cyan' && 'bg-cyan-500',
                )}
              >
                {w.name.trim().charAt(0).toUpperCase() || '默'}
              </span>
              <span className="min-w-0 flex-1 truncate">{w.name}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-text-secondary" />
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
            onClick={() => {
              onOpenInNewWorkspace(tab);
              onClose();
            }}
          >
            <Plus className="h-4 w-4 shrink-0 text-text-secondary" />
            <span>新建工作区并在此打开…</span>
          </button>
        </div>
        <div className="my-1 border-t border-border" />
        {/* 固定（2026-11-29 用户指令）：固定态只显示「解除固定」（与冷冻互斥） */}
        {tab.pinned ? (
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
            onClick={() => {
              onSetPinned(tab.id, false);
              onClose();
            }}
          >
            <PinOff className="h-4 w-4 shrink-0 text-text-secondary" />
            <span>解除固定</span>
          </button>
        ) : (
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
            onClick={() => {
              onSetPinned(tab.id, true);
              onClose();
            }}
          >
            <Pin className="h-4 w-4 shrink-0 text-text-secondary" />
            <span>固定</span>
          </button>
        )}
        {/* 固定/冷冻（2026-11-29 用户指令）：普通标签显示两个动作；
         *  固定态只显示「解除固定」、冷冻态只显示「解除冷冻」（互斥）。
         *  维护豁免标签（功能页，2026-12-05 用户指令）不显示「冷冻」——
         *  主进程 setFrozen 同样拒绝；仅历史遗留 frozen 态保留「解除冷冻」。 */}
        {(tab.frozen === true || tab.maintenanceExempt !== true) &&
          (tab.frozen ? (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
              onClick={() => {
                onSetFrozen(tab.id, false);
                onClose();
              }}
            >
              <Snowflake className="h-4 w-4 shrink-0 text-primary" />
              <span>解除冷冻</span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text hover:bg-surface-secondary"
              onClick={() => {
                onSetFrozen(tab.id, true);
                onClose();
              }}
            >
              <Snowflake className="h-4 w-4 shrink-0 text-text-secondary" />
              <span>冷冻</span>
            </button>
          ))}
        {/* 固定/冷冻标签不可关闭：隐藏关闭入口（双击/X 已在 TabBar 拦截） */}
        {closeable && (
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-error hover:bg-error/10"
            onClick={() => {
              onCloseTab(tab.id);
              onClose();
            }}
          >
            <X className="h-4 w-4 shrink-0" />
            <span>关闭标签</span>
          </button>
        )}
      </div>
    </>
  );
}
