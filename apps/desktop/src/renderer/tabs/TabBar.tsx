/**
 * 标签列表（右侧栏展开态卡片 / 折叠态图标）
 *
 * 仅负责标签列表渲染与滚轮滚动；标签数据、激活态、开关动作均由 App
 * 通过 props 注入（状态单一真源仍在 App，避免列表组件持有可失同步的副本）。
 * 固定/冷冻标签（2026-11-29 用户指令）在本层拦截关闭与激活入口并渲染状态徽标，
 * 主进程 tab.close / setActive / reorder 另有兜底守卫（渲染层拦截只为省无效 IPC）。
 * 新建标签按钮不在本组件：展开态/折叠态均由 RightSidebar 渲染（2026-11-13
 * 用户指令，展开态从底部移到顶部工作区条下方、折叠态顶部加「+」）。
 */
import { Pin, Snowflake, X } from 'lucide-react';
import { cn } from '../lib/utils';

import { TabFavicon } from './TabFavicon';
import type { TabSnapshot } from './types';

export interface TabBarProps {
  /** true = 展开态卡片列表；false = 折叠态图标列表 */
  readonly expanded: boolean;
  readonly tabs: readonly TabSnapshot[];
  readonly activeTabId: number | null;
  readonly onSelectTab: (tabId: number) => void;
  readonly onCloseTab: (tabId: number) => void;
  readonly onTabPointerDown: (e: React.PointerEvent, tab: TabSnapshot) => void;
  readonly onTabPointerMove: (e: React.PointerEvent) => void;
  readonly onTabPointerEnd: (e: React.PointerEvent) => void;
  readonly onTabContextMenu: (e: React.MouseEvent, tab: TabSnapshot) => void;
}

export function TabBar({
  expanded,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onTabPointerDown,
  onTabPointerMove,
  onTabPointerEnd,
  onTabContextMenu,
}: TabBarProps): React.JSX.Element {
  if (expanded) {
    return (
      <div className="min-h-0 flex-1 overflow-hidden flex flex-col">
        <div className="min-h-0 flex-1 select-none overflow-y-auto p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.length === 0 && (
            <p className="px-2 py-4 text-center text-xs text-text-secondary">暂无标签页</p>
          )}
          {tabs.map((tab) => {
            // 固定/冷冻标签（2026-11-29 用户指令）：不可关闭（关闭按钮隐藏 +
            // 双击关闭拦截）；冷冻标签额外不可激活（点击不切换）。
            const closeable = !(tab.pinned ?? false) && !(tab.frozen ?? false);
            const selectable = !(tab.frozen ?? false);
            return (
              <div
                key={tab.id}
                data-tab-card
                data-tab-id={tab.id}
                aria-current={tab.id === activeTabId ? 'page' : undefined}
                draggable={false}
                onPointerDown={(e) => onTabPointerDown(e, tab)}
                onPointerMove={onTabPointerMove}
                onPointerUp={onTabPointerEnd}
                onPointerCancel={onTabPointerEnd}
                onContextMenu={(e) => onTabContextMenu(e, tab)}
                className={cn(
                  // 仅激活标签保留投影、边框和顶部高光；
                  // 未激活标签使用平面背景。
                  // 卡片高度 ≈48px（2026-11-13 用户指令较原 54px 收窄约 10%：
                  // py-2 → py-[5px]，图标 36px 不变仍铺满标签高度）
                  'ui-tab-card group relative mb-1.5 flex cursor-default items-center gap-2 rounded-lg border px-2.5 py-[5px] text-sm',
                  'border-transparent',

                  tab.id === activeTabId
                    ? 'before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-white/70 border-primary/40 bg-surface text-text shadow-[0_2px_8px_-2px_rgba(37,99,235,0.35)]'
                    : 'bg-transparent text-text-secondary hover:bg-surface-secondary hover:text-text',
                  // 冷冻标签降透明度：与可交互标签在视觉上区分
                  tab.frozen && 'opacity-60',
                )}
                onClick={() => {
                  if (selectable) onSelectTab(tab.id);
                }}
                onDoubleClick={() => {
                  if (closeable) onCloseTab(tab.id);
                }}
              >
                {/* 图标铺满标签高度：36px 与折叠态一致，items-center 垂直居中，
                 *  object-contain 保持比例不变形 */}
                <TabFavicon tab={tab} className="h-9 w-9" />
                <button
                  type="button"
                  className="ui-interactive min-w-0 flex-1 truncate rounded text-left"
                  title={tab.title || tab.url || '新标签页'}
                  aria-label={`切换到标签 ${tab.title || tab.url || '新标签页'}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectable) onSelectTab(tab.id);
                  }}
                >
                  {tab.title || tab.url || '新标签页'}
                </button>
                {/* 固定/冷冻状态徽标（2026-11-29）：两者互斥，至多显示一个；可与 dirty 脏点并存 */}
                {tab.pinned && (
                  <Pin className="h-3 w-3 shrink-0 text-text-secondary" aria-label="已固定" />
                )}
                {tab.frozen && (
                  <Snowflake className="h-3 w-3 shrink-0 text-primary/80" aria-label="已冷冻" />
                )}
                {/* GenOffice 编辑器未保存修改标记（阶段 2） */}
                {tab.dirty && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                    title="有未保存的修改"
                    aria-label="有未保存的修改"
                  />
                )}
                {closeable && (
                  <button
                    type="button"
                    className="ui-interactive flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-0 hover:bg-error/10 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label="关闭标签"
                  >
                    <X className="h-3 w-3 text-error" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1 flex min-h-0 w-full flex-1 select-none flex-col items-center gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map((tab) => {
        // 与展开态同一约束（2026-11-29 用户指令）：固定/冷冻不可关闭，冷冻不可激活
        const closeable = !(tab.pinned ?? false) && !(tab.frozen ?? false);
        const selectable = !(tab.frozen ?? false);
        return (
          <button
            key={tab.id}
            data-tab-id={tab.id}
            aria-current={tab.id === activeTabId ? 'page' : undefined}
            draggable={false}
            onPointerDown={(e) => onTabPointerDown(e, tab)}
            onPointerMove={onTabPointerMove}
            onPointerUp={onTabPointerEnd}
            onPointerCancel={onTabPointerEnd}
            onContextMenu={(e) => onTabContextMenu(e, tab)}
            className={cn(
              // 折叠态图标：方形小圆角（区别于展开态卡片的圆角更大），激活态带主色描边。
              // 尺寸 40px = 折叠栏宽 44px - 左右各留 2px 边界空隙
              'ui-tab-icon ui-interactive relative flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-transparent',

              tab.id === activeTabId
                ? 'bg-surface before:pointer-events-none before:absolute before:inset-x-1 before:top-0 before:h-px before:bg-white/70 border-primary/50 text-text shadow-[0_2px_6px_-1px_rgba(37,99,235,0.4)]'
                : 'text-text-secondary hover:bg-surface-secondary hover:text-text',
              // 冷冻标签降透明度：与可交互标签在视觉上区分
              tab.frozen && 'opacity-60',
            )}
            onClick={() => {
              if (selectable) onSelectTab(tab.id);
            }}
            onDoubleClick={() => {
              if (closeable) onCloseTab(tab.id);
            }}
            aria-label={`切换到标签 ${tab.title || tab.url || '新标签页'}`}
            title={tab.title || tab.url || '新标签页'}
          >
            <TabFavicon tab={tab} className="h-9 w-9" />
            {/* 固定/冷冻状态角标（2026-11-29）：两者互斥，占同一角位；
             *  带底色圆片保证叠在 favicon 上仍可辨 */}
            {((tab.pinned ?? false) || (tab.frozen ?? false)) && (
              <span
                className="absolute bottom-0 right-0 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-surface shadow-sm"
                aria-label={tab.pinned ? '已固定' : '已冷冻'}
                title={tab.pinned ? '已固定' : '已冷冻'}
              >
                {tab.pinned ? (
                  <Pin className="h-2.5 w-2.5 text-text-secondary" />
                ) : (
                  <Snowflake className="h-2.5 w-2.5 text-primary/80" />
                )}
              </span>
            )}
            {/* GenOffice 编辑器未保存修改标记（折叠态角标） */}
            {tab.dirty && (
              <span
                className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-primary"
                aria-label="有未保存的修改"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
