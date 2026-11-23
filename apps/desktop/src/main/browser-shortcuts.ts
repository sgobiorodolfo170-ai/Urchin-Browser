/** 主进程浏览器快捷键安装：覆盖原生网页、Shell 和未来新建窗口。 */
import { classifyBrowserShortcut } from '../shared/browser-shortcuts';
import type { TabManager } from './tabs/tab-manager';
import type { TabSnapshot } from './tabs/types';
import type { WindowManager } from './windows/window-manager';
import type { StatusBarWindowRegistry } from './status-bar/window-registry';

const SHORTCUT_EVENT = 'urchin:browser-shortcut';
type Listener = (...args: unknown[]) => void;
interface EventSource {
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
}

function eventSource(value: unknown): value is EventSource {
  return (
    !!value &&
    typeof (value as Partial<EventSource>).on === 'function' &&
    typeof (value as Partial<EventSource>).removeListener === 'function'
  );
}

export function installBrowserShortcuts(
  tabs: TabManager,
  windows: WindowManager,
  statusBars: Pick<StatusBarWindowRegistry, 'openFind'>,
): () => void {
  const tabDisposers = new Map<number, () => void>();
  const windowDisposers = new Map<number, () => void>();
  let disposed = false;

  const attach = (source: unknown, windowId: number): (() => void) | undefined => {
    if (!eventSource(source)) return undefined;
    const listener: Listener = (rawEvent, rawInput) => {
      if (disposed) return;
      const action = classifyBrowserShortcut(rawInput ?? {});
      if (!action) return;
      (rawEvent as { preventDefault(): void }).preventDefault();
      if (action === 'find') {
        statusBars.openFind(windowId);
        return;
      }
      const owner = windows.getWindow(windowId)?.browserWindow;
      owner?.webContents.send(SHORTCUT_EVENT, action);
    };
    source.on('before-input-event', listener);
    return () => source.removeListener('before-input-event', listener);
  };

  const installTab = (snapshot: TabSnapshot): void => {
    if (tabDisposers.has(snapshot.id)) return;
    const dispose = attach(tabs.getTab(snapshot.id)?.webContents, snapshot.windowId);
    if (dispose) tabDisposers.set(snapshot.id, dispose);
  };
  const removeTab = (snapshot: TabSnapshot): void => {
    tabDisposers.get(snapshot.id)?.();
    tabDisposers.delete(snapshot.id);
  };
  const installWindow = (windowId: number): void => {
    if (windowDisposers.has(windowId)) return;
    const dispose = attach(windows.getWindow(windowId)?.browserWindow.webContents, windowId);
    if (dispose) windowDisposers.set(windowId, dispose);
  };
  const removeWindow = (windowId: number): void => {
    windowDisposers.get(windowId)?.();
    windowDisposers.delete(windowId);
    for (const snapshot of tabs.query({ windowId })) removeTab(snapshot);
  };

  tabs.on('created', installTab);
  tabs.on('removed', removeTab);
  windows.on('window-created', installWindow);
  windows.on('window-closed', removeWindow);
  for (const snapshot of tabs.query({})) installTab(snapshot);
  for (const window of windows.getAllWindows()) installWindow(window.id);

  return () => {
    if (disposed) return;
    disposed = true;
    tabs.off('created', installTab);
    tabs.off('removed', removeTab);
    windows.off('window-created', installWindow);
    windows.off('window-closed', removeWindow);
    for (const dispose of tabDisposers.values()) dispose();
    for (const dispose of windowDisposers.values()) dispose();
    tabDisposers.clear();
    windowDisposers.clear();
  };
}
