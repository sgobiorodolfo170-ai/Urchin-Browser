/**
 * 布局 IPC 去重器（T1.2）。
 *
 * 右侧栏拖拽 / 展开动画期间 notifyLayout 每帧触发，主进程每次全量刷新视图并
 * 同步写日志，是卡顿根因。渲染进程在发送前按布局五元组 key 去重：
 * 值未变直接跳过；发送失败后 reset，允许下一次同值重试。
 */
export interface LayoutDeduper {
  /** key 与上次成功入队的不同则返回 true 并记录；相同返回 false。 */
  shouldSend(key: string): boolean;
  /** 发送失败后调用，清空记录使同值可重试。 */
  reset(): void;
}

export function createLayoutDeduper(): LayoutDeduper {
  let lastKey: string | null = null;
  return {
    shouldSend(key: string): boolean {
      if (lastKey === key) return false;
      lastKey = key;
      return true;
    },
    reset(): void {
      lastKey = null;
    },
  };
}
