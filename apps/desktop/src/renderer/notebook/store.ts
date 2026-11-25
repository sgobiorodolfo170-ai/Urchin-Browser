/**
 * 笔记 / 便利贴模块 · 状态加载与持久化
 *
 * 复用 settings 键 `notebook.state` 与 settings.get / settings.set IPC。
 * 主进程 SujiPersistence 将状态保存到 <数据目录>/documents/suji/state.json，
 * 正文保存为 nootbook/<笔记本名>/*.md；首次启动从旧 SQLite 键迁移。
 * 写入防抖 400ms，组件卸载时 flush 未写入的变更。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeNotebookState } from './normalize';
import { NotebookSaveQueue } from './save-queue';
import { NOTEBOOK_STATE_KEY, type NotebookState } from './types';

export const NOTEBOOK_SAVE_DEBOUNCE_MS = 400;

type StateUpdater = (prev: NotebookState) => NotebookState;

export interface NotebookStore {
  readonly state: NotebookState | null;
  readonly saveError: boolean;
  readonly update: (updater: StateUpdater) => void;
}

interface SettingsGetResult {
  readonly value?: unknown;
  readonly revision?: string;
}

function invokeSettingsGet(): Promise<SettingsGetResult> {
  return window.urchin.invoke('settings.get', {
    key: NOTEBOOK_STATE_KEY,
  }) as Promise<SettingsGetResult>;
}

export function useNotebookStore(): NotebookStore {
  const [state, setState] = useState<NotebookState | null>(null);
  const stateRef = useRef<NotebookState | null>(null);
  const queue = useRef<NotebookSaveQueue<NotebookState> | null>(null);
  const [saveError, setSaveError] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleSave = useCallback((next: NotebookState) => {
    queue.current?.enqueue(next);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      queue.current?.flush();
    }, NOTEBOOK_SAVE_DEBOUNCE_MS);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const result = await invokeSettingsGet();
        if (!alive) return;
        if (!result.revision) throw Error('MISSING_REVISION');
        queue.current = new NotebookSaveQueue(
          result.revision,
          async (value, expectedRevision) => {
            const saved = (await window.urchin.invoke('settings.set', {
              key: NOTEBOOK_STATE_KEY,
              value,
              expectedRevision,
            })) as { revision?: string };
            if (!saved.revision) throw Error('MISSING_REVISION');
            return saved.revision;
          },
          () => {
            if (alive) setSaveError(true);
          },
        );
        const normalized = normalizeNotebookState(result.value);
        stateRef.current = normalized;
        setState(normalized);
      } catch (error) {
        console.error('Failed to load notebook state:', error);
        if (!alive) return;
        setSaveError(true);
        const fallback = normalizeNotebookState(null);
        stateRef.current = fallback;
        setState(fallback);
      }
    })();

    return () => {
      alive = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      queue.current?.flush();
    };
  }, []);

  const update = useCallback(
    (updater: StateUpdater) => {
      const prev = stateRef.current;
      if (!prev) return;
      const next = updater(prev);
      if (next === prev) return;
      stateRef.current = next;
      setState(next);
      scheduleSave(next);
    },
    [scheduleSave],
  );

  return { state, update, saveError };
}
