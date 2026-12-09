/**
 * 编辑历史栈（撤销 / 重做）
 *
 * 存的是**编辑状态**而不是像素快照：一张 4000×3000 的图存一份像素快照约 48MB，
 * 存 50 步历史就是 2.4GB；状态栈每步只有几十字节。
 */
import type { EditState } from './types';

export interface History {
  readonly past: readonly EditState[];
  readonly present: EditState;
  readonly future: readonly EditState[];
}

/** 历史步数上限：超出后丢弃最早的记录（防止长时间编辑无限增长）。 */
export const MAX_HISTORY = 100;

export function createHistory(initial: EditState): History {
  return { past: [], present: initial, future: [] };
}

/** 提交一次新状态：清空重做栈（redo 与新分支互斥）。 */
export function commit(history: History, next: EditState): History {
  if (next === history.present) return history;
  const past = [...history.past, history.present].slice(-MAX_HISTORY);
  return { past, present: next, future: [] };
}

/** 撤销：past 末尾回到 present，原 present 进入 future。无历史时原样返回。 */
export function undo(history: History): History {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

/** 重做：future 队首回到 present。无可重做时原样返回。 */
export function redo(history: History): History {
  if (history.future.length === 0) return history;
  const [next, ...rest] = history.future;
  return { past: [...history.past, history.present], present: next!, future: rest };
}

export function canUndo(history: History): boolean {
  return history.past.length > 0;
}

export function canRedo(history: History): boolean {
  return history.future.length > 0;
}

/** 状态是否与初始状态等价（用于「未保存的修改」判定）。 */
export function isPristine(history: History, initial: EditState): boolean {
  return JSON.stringify(history.present) === JSON.stringify(initial);
}
