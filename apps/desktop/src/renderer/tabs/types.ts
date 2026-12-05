/** 标签快照类型（与主进程 TabSnapshot 对齐） */
export interface TabSnapshot {
  readonly id: number;
  readonly windowId: number;
  readonly url: string;
  readonly title: string;
  readonly favicon?: string;
  readonly active: boolean;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly crashed: boolean;
  readonly indexInWindow: number;
  /** 视图类型（阶段 2 GenOffice 融合）：genoffice = 编辑器视图，隐藏地址栏 */
  readonly viewKind?: 'browser' | 'genoffice';
  /** 编辑器未保存修改标记（侧栏脏点） */
  readonly dirty?: boolean;
  /** 所属工作区（TP7）：决定 session 分区；缺失时按 'default' 处理 */
  readonly workspaceId?: string;
  /** 所属栏（双栏布局；缺失时按 'left' 处理，单栏等价） */
  readonly paneId?: 'left' | 'right';
  /** 是否固定（不可拖拽/不可关闭；与 frozen 互斥；缺失按 false 处理） */
  readonly pinned?: boolean;
  /** 是否冷冻（已休眠释放内存；不可拖拽/关闭/激活，解冻时恢复并激活；与 pinned 互斥） */
  readonly frozen?: boolean;
  /** 维护豁免（功能页）：豁免冷冻与内存释放，右键菜单不显示「冷冻」入口 */
  readonly maintenanceExempt?: boolean;
  /** 冷冻前静态快照：加载期间显示占位图，加载完成后清空 */
  readonly frozenSnapshot?: string;
}

/** 主进程 tab:event 推送载荷 */
export interface TabEventPayload {
  readonly type: 'created' | 'updated' | 'removed' | 'activated' | 'crashed' | 'focused';
  readonly snapshot: TabSnapshot;
}
