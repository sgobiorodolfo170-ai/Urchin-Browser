/**
 * F004 第 5 步：WEB-02 的宿主原生通道适配（弹窗 / 上传 / 下载）。
 *
 * - 只使用宿主持有的 `webContents.debugger` 固定窄 CDP：`Page.enable`、
 *   `Page.javascriptDialogOpening`、`Page.handleJavaScriptDialog`、
 *   `DOM.getDocument` / `DOM.querySelector` / `DOM.setFileInputFiles`；
 * - 模型无法指定 CDP 方法、参数或目标；本文件不向渲染层暴露；
 * - debugger 已被 DevTools/剪藏/指标占用时返回 false/未就绪，不抢占、不 detach 他人会话；
 * - 上传路径只在宿主内流转，模型与 journal 只看到 name/size。
 */
import { BrowserWindow, dialog } from 'electron';
import type { WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import type {
  WebDialogAdapter,
  WebDialogSnapshot,
  WebDialogWatch,
  WebDownloadAdapter,
  WebDownloadSnapshot,
  WebPickedFile,
  WebUploadAdapter,
} from './web-automation';

const PROTOCOL_VERSION = '1.3';
const DIALOG_MESSAGE_MAX = 400;
const DIALOG_REF_PATTERN = /^dlg-[a-z0-9]{8,40}$/;
const UPLOAD_MARKER_PATTERN = /^u-[a-f0-9]{16}$/;
const DOWNLOAD_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_BYTES = 1_000_000_000;

type CdpListener = (method: string, params: unknown) => void;

interface DebuggerState {
  attached: boolean;
  hooked: boolean;
}

export interface WebDebuggerHub {
  /** 尝试 attach；已被他人占用返回 false，绝不抢占。 */
  ensure(contents: WebContents): boolean;
  send(contents: WebContents, method: string, params?: object): Promise<unknown>;
  on(contents: WebContents, listener: CdpListener): () => void;
  /** 释放本次短租；没有待处理弹窗时由适配器调用，避免长期占用 DevTools。 */
  release(contents: WebContents): void;
  dispose(): void;
}

export function createWebDebuggerHub(): WebDebuggerHub {
  const states = new WeakMap<WebContents, DebuggerState>();
  const listeners = new WeakMap<WebContents, Set<CdpListener>>();
  const attached = new Set<WebContents>();
  let disposed = false;

  const emit = (contents: WebContents, method: string, params: unknown) => {
    const set = listeners.get(contents);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(method, params);
      } catch {
        // 适配器内部错误不得中断 CDP 事件分发。
      }
    }
  };

  const detach = (contents: WebContents) => {
    const state = states.get(contents);
    attached.delete(contents);
    if (!state?.attached) return;
    state.attached = false;
    try {
      if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
    } catch {
      // debugger 已随渲染进程销毁。
    }
    emit(contents, 'detach', null);
  };

  return {
    ensure(contents: WebContents): boolean {
      if (disposed || contents.isDestroyed()) return false;
      const current = states.get(contents);
      if (current?.attached) {
        try {
          if (contents.debugger.isAttached()) return true;
        } catch {
          // 回退到重新 attach。
        }
        current.attached = false;
      }
      try {
        contents.debugger.attach(PROTOCOL_VERSION);
      } catch {
        return false;
      }
      const state: DebuggerState = current ?? { attached: false, hooked: false };
      state.attached = true;
      states.set(contents, state);
      attached.add(contents);
      if (!state.hooked) {
        state.hooked = true;
        contents.debugger.on('message', (_event, method, params) => {
          if (!state.attached) return;
          emit(contents, method, params);
        });
        contents.debugger.on('detach', () => {
          if (!state.attached) return;
          state.attached = false;
          attached.delete(contents);
          emit(contents, 'detach', null);
        });
        contents.once('destroyed', () => {
          state.attached = false;
          attached.delete(contents);
        });
      }
      return true;
    },
    async send(contents: WebContents, method: string, params?: object): Promise<unknown> {
      if (!disposed && !contents.isDestroyed()) {
        if (contents.debugger.isAttached()) return contents.debugger.sendCommand(method, params);
      }
      throw new Error('debugger-busy');
    },
    on(contents: WebContents, listener: CdpListener): () => void {
      let set = listeners.get(contents);
      if (!set) {
        set = new Set();
        listeners.set(contents, set);
      }
      const target = set;
      target.add(listener);
      return () => {
        target.delete(listener);
      };
    },
    release(contents: WebContents): void {
      detach(contents);
    },
    dispose(): void {
      disposed = true;
      for (const contents of [...attached]) detach(contents);
      attached.clear();
    },
  };
}

interface DialogState {
  current: WebDialogSnapshot | null;
  waiters: Set<(event: WebDialogSnapshot | null) => void>;
}

const DIALOG_TYPES = new Set(['alert', 'confirm', 'prompt', 'beforeunload']);

function dialogTypeOf(value: unknown): WebDialogSnapshot['type'] | null {
  const type = typeof value === 'string' ? value : '';
  return DIALOG_TYPES.has(type) ? (type as WebDialogSnapshot['type']) : null;
}

export function createWebDialogAdapter(
  hub: WebDebuggerHub,
  contentsFor: (tabId: string) => WebContents | null,
  maxWatchMs = 8000,
): WebDialogAdapter {
  const states = new WeakMap<WebContents, DialogState>();
  const bound = new WeakSet<WebContents>();

  const stateOf = (contents: WebContents): DialogState => {
    let state = states.get(contents);
    if (!state) {
      state = { current: null, waiters: new Set() };
      states.set(contents, state);
    }
    return state;
  };

  const bind = (contents: WebContents, state: DialogState) => {
    if (bound.has(contents)) return;
    bound.add(contents);
    hub.on(contents, (method, params) => {
      if (method === 'detach') {
        state.current = null;
        for (const waiter of [...state.waiters]) waiter(null);
        state.waiters.clear();
        return;
      }
      if (method === 'Page.javascriptDialogOpening') {
        const raw = (params ?? {}) as { message?: unknown; type?: unknown };
        const type = dialogTypeOf(raw.type);
        if (!type) return;
        const event: WebDialogSnapshot = {
          dialogRef: `dlg-${randomBytes(8).toString('hex')}`,
          type,
          message: typeof raw.message === 'string' ? raw.message.slice(0, DIALOG_MESSAGE_MAX) : '',
        };
        state.current = event;
        for (const waiter of [...state.waiters]) waiter(event);
        state.waiters.clear();
        return;
      }
      if (method === 'Page.javascriptDialogClosed') state.current = null;
    });
  };

  return {
    watch(tabId: string, signal: AbortSignal): WebDialogWatch | null {
      if (signal.aborted)
        return {
          event: Promise.resolve(null),
          ready: Promise.resolve(true),
          cancel: () => undefined,
        };
      const contents = contentsFor(tabId);
      if (!contents) return null;
      const state = stateOf(contents);
      bind(contents, state);
      const ensured = hub.ensure(contents);
      const ready = ensured
        ? hub.send(contents, 'Page.enable').then(
            () => true,
            () => false,
          )
        : Promise.resolve(false);
      let finished = false;
      let finish: (event: WebDialogSnapshot | null) => void = () => undefined;
      const event = new Promise<WebDialogSnapshot | null>((resolve) => {
        finish = (value) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          state.waiters.delete(waiter);
          resolve(value);
        };
        const waiter = (value: WebDialogSnapshot | null) => finish(value);
        const abort = () => finish(null);
        const timer = setTimeout(() => finish(null), maxWatchMs);
        signal.addEventListener('abort', abort, { once: true });
        if (state.current) {
          finish(state.current);
          return;
        }
        state.waiters.add(waiter);
      });
      return {
        event,
        ready,
        cancel: () => {
          finish(null);
          // 没有待处理弹窗时释放短租，避免长期占用 DevTools。
          if (!state.current) hub.release(contents);
        },
      };
    },
    pending(tabId: string): WebDialogSnapshot | null {
      const contents = contentsFor(tabId);
      if (!contents) return null;
      const state = states.get(contents);
      if (!state?.current) return null;
      return { ...state.current };
    },
    async handle(
      tabId: string,
      dialogRef: string,
      decision: 'accept' | 'dismiss',
    ): Promise<boolean> {
      if (!DIALOG_REF_PATTERN.test(dialogRef)) return false;
      const contents = contentsFor(tabId);
      if (!contents) return false;
      const state = states.get(contents);
      if (state?.current?.dialogRef !== dialogRef) return false;
      try {
        await hub.send(contents, 'Page.handleJavaScriptDialog', {
          accept: decision === 'accept',
        });
      } catch {
        return false;
      }
      state.current = null;
      hub.release(contents);
      return true;
    },
  };
}

/** 原生文件选择器 + 窄 CDP 文件设置；用户取消或 debugger 冲突返回 false/null。 */
export function createWebUploadAdapter(
  hub: WebDebuggerHub,
  contentsFor: (tabId: string) => WebContents | null,
): WebUploadAdapter {
  return {
    async pickFiles(): Promise<readonly WebPickedFile[] | null> {
      const options: Electron.OpenDialogOptions = {
        title: '选择要上传的文件',
        properties: ['openFile', 'multiSelections'],
      };
      let result: Electron.OpenDialogReturnValue;
      try {
        const window = BrowserWindow.getFocusedWindow();
        result = window
          ? await dialog.showOpenDialog(window, options)
          : await dialog.showOpenDialog(options);
      } catch {
        return null;
      }
      if (result.canceled) return null;
      const paths = result.filePaths.filter((path) => typeof path === 'string' && path);
      if (!paths.length) return null;
      return paths.slice(0, 10).map((path) => {
        let size = 0;
        try {
          size = Math.max(0, Math.min(MAX_BYTES, statSync(path).size));
        } catch {
          size = 0;
        }
        return { name: basename(path).slice(0, 255), size, path };
      });
    },
    async setFiles(tabId, marker, files): Promise<boolean> {
      if (!UPLOAD_MARKER_PATTERN.test(marker) || files.length === 0) return false;
      const contents = contentsFor(tabId);
      if (!contents) return false;
      try {
        if (!hub.ensure(contents)) return false;
        await hub.send(contents, 'DOM.enable');
        const document = (await hub.send(contents, 'DOM.getDocument', { depth: 0 })) as {
          root?: { nodeId?: unknown };
        } | null;
        const rootId = document?.root?.nodeId;
        if (typeof rootId !== 'number') return false;
        const found = (await hub.send(contents, 'DOM.querySelector', {
          nodeId: rootId,
          selector: `input[data-urchin-upload="${marker}"]`,
        })) as { nodeId?: unknown } | null;
        const nodeId = found?.nodeId;
        if (typeof nodeId !== 'number' || nodeId === 0) return false;
        await hub.send(contents, 'DOM.setFileInputFiles', {
          nodeId,
          files: files.map((file) => file.path),
        });
        return true;
      } catch {
        return false;
      } finally {
        // 上传的 CDP 操作是短租；弹窗监听若仍需观察会再次 attach。
        hub.release(contents);
      }
    },
  };
}

/** 既有 DownloadManager 的只读映射：去掉 savePath/url，只保留可核对字段。 */
export function createWebDownloadAdapter(
  list: () => readonly {
    readonly id: string;
    readonly filename: string;
    readonly state: string;
    readonly receivedBytes: number;
    readonly totalBytes: number;
  }[],
): WebDownloadAdapter {
  const normalizeState = (state: string): WebDownloadSnapshot['state'] =>
    state === 'completed' || state === 'cancelled' || state === 'interrupted'
      ? state
      : 'progressing';
  const bytes = (value: number) =>
    Math.min(MAX_BYTES, Math.max(0, Number.isFinite(value) ? Math.floor(value) : 0));
  return {
    list(): readonly WebDownloadSnapshot[] {
      const out: WebDownloadSnapshot[] = [];
      for (const item of list()) {
        if (!DOWNLOAD_ID_PATTERN.test(item.id) || !item.filename) continue;
        out.push({
          downloadId: item.id,
          filename: item.filename.slice(0, 255),
          state: normalizeState(item.state),
          receivedBytes: bytes(item.receivedBytes),
          totalBytes: bytes(item.totalBytes),
        });
        if (out.length >= 200) break;
      }
      return out;
    },
  };
}

/**
 * 通用 CDP：方法名与参数由模型给出，但目标只能是宿主按授权 tab 解析出的 webContents。
 * 模型不能传 sessionId / targetId / browserContextId 等跨目标参数。
 */
export interface WebCdpAdapter {
  send(
    tabId: string,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown>;
}

const CDP_METHOD_PATTERN = /^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;
const CDP_FORBIDDEN_PARAMS = new Set([
  'sessionId',
  'targetId',
  'browserContextId',
  'webContentsId',
]);

export function createWebCdpAdapter(
  hub: WebDebuggerHub,
  contentsFor: (tabId: string) => WebContents | null,
): WebCdpAdapter {
  return {
    async send(tabId, method, params, timeoutMs) {
      if (!CDP_METHOD_PATTERN.test(method)) throw new Error('BAD_METHOD');
      const serialized = JSON.stringify(params ?? {});
      if (serialized.length > 16384) throw new Error('PARAMS_TOO_LARGE');
      if (Object.keys(params ?? {}).some((key) => CDP_FORBIDDEN_PARAMS.has(key)))
        throw new Error('BAD_PARAMS');
      const contents = contentsFor(tabId);
      if (!contents || !hub.ensure(contents)) throw new Error('debugger-busy');
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          hub.send(contents, method, params ?? {}),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        hub.release(contents);
      }
    },
  };
}
