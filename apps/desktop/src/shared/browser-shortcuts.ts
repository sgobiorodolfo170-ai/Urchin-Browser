/** 浏览器快捷键的纯分类逻辑；主进程与渲染层共享同一动作类型。 */
export type BrowserShortcutAction =
  | { type: 'new-tab' }
  | { type: 'close-tab' }
  | { type: 'next-tab' }
  | { type: 'previous-tab' }
  | { type: 'select-tab'; index: number }
  | { type: 'next-workspace' }
  | { type: 'previous-workspace' }
  | { type: 'select-workspace'; index: number };

export interface BrowserShortcutInput {
  key?: string;
  type?: string;
  control?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  isAutoRepeat?: boolean;
}

/**
 * Windows/Linux 使用 Ctrl，macOS 使用 Cmd。
 * 标签：Ctrl+T/W/Tab/1..8；工作区：Ctrl+Alt+左右方向键或 Ctrl+Alt+1..8。
 * Ctrl+F 由主进程直接打开查找框，不进入渲染层动作列表。
 */
export function classifyBrowserShortcut(
  input: BrowserShortcutInput,
): BrowserShortcutAction | 'find' | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return null;
  if (!input.control && !input.meta) return null;
  const key = (input.key ?? '').toLowerCase();
  if (input.alt) {
    if (input.shift) return null;
    if (key === 'arrowright') return { type: 'next-workspace' };
    if (key === 'arrowleft') return { type: 'previous-workspace' };
    if (/^[1-8]$/.test(key)) return { type: 'select-workspace', index: Number(key) - 1 };
    return null;
  }
  if (key === 'f' && !input.shift) return 'find';
  if (input.shift) {
    if (key === 'tab') return { type: 'previous-tab' };
    return null;
  }
  if (key === 't') return { type: 'new-tab' };
  if (key === 'w') return { type: 'close-tab' };
  if (key === 'tab') return { type: 'next-tab' };
  if (/^[1-8]$/.test(key)) return { type: 'select-tab', index: Number(key) - 1 };
  return null;
}
