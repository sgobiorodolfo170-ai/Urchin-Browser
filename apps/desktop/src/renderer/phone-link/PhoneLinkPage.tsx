/**
 * 手机互传页（urchin://phone-link，2026-12-10 用户指令；2026-12-11 用户指令改为标签页）。
 *
 * 左侧栏手机按钮打开本页：主进程在局域网启动临时 HTTP + WebSocket 服务，
 * 页内展示配对二维码与双向传输列表：
 * - 已接收（手机 → 电脑）：打开 / 在文件夹中显示 / 移除；
 * - 待发送（电脑 → 手机）：选择或拖拽文件登记，手机端下载。
 *
 * 服务生命周期跟随**标签页**，不跟随页面可见性：切到别的标签不停止（手机保持
 * 连接），标签被关闭时主进程收掉监听（bootstrap 里订阅 tabManager removed）。
 * 页面也提供「断开」按钮供用户主动停止。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
  Unplug,
} from 'lucide-react';
import type { PhoneLinkFile, PhoneLinkSession } from '@urchin/ipc-contract';
import { CompactErrorText } from '../lib/error-text';
import { extractIpcMessage } from '../lib/ipc-error';
import { cn } from '../lib/utils';
import { parseTransitDrag } from '../transit/drag-utils';
import { resolveDroppedFilePath } from '../transit/file-path';

/**
 * 从拖拽数据收集可发送的本地文件路径：
 * - OS 文件（桌面 / 资源管理器）经 preload 的 pathForFile 解析；
 * - 中转区文件项携带 filePath，同样可拖入；
 * 去重后返回；纯文本 / 链接不参与文件传输。
 */
export function collectDroppedPaths(dataTransfer: DataTransfer): string[] {
  const paths = new Set<string>();
  for (const file of Array.from(dataTransfer.files ?? [])) {
    const path = resolveDroppedFilePath(file);
    if (path) paths.add(path);
  }
  const transit = parseTransitDrag(dataTransfer);
  if (transit?.filePath) paths.add(transit.filePath);
  return [...paths];
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 会话事件不带二维码：合并时保留 start 返回的那份 data URL。 */
function mergeSession(prev: PhoneLinkSession | null, next: PhoneLinkSession): PhoneLinkSession {
  return { ...next, ...(prev?.qrDataUrl ? { qrDataUrl: prev.qrDataUrl } : {}) };
}

export function PhoneLinkPage(): React.JSX.Element {
  const [session, setSession] = useState<PhoneLinkSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const start = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const result = (await window.urchin.invoke('phone-link.start', {})) as PhoneLinkSession;
      setSession(result);
    } catch (err) {
      setError(extractIpcMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void start();
    const unsubscribe = window.urchin.on('phone-link:changed', (payload) => {
      setSession((prev) => mergeSession(prev, payload as PhoneLinkSession));
    });
    // 不在这里 stop：服务跟随标签页生命周期，标签关闭时由主进程停止。
    return unsubscribe;
  }, [start]);

  const run = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(extractIpcMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const pickFiles = useCallback(
    (paths?: readonly string[]): void => {
      setNotice('');
      void run(async () => {
        const result = (await window.urchin.invoke(
          'phone-link.pickFiles',
          paths && paths.length > 0 ? { paths: [...paths] } : {},
        )) as { offered: PhoneLinkFile[] };
        setSession((prev) => (prev ? { ...prev, offered: result.offered } : prev));
      });
    },
    [run],
  );

  const fileAction = (
    direction: 'received' | 'offered',
    file: PhoneLinkFile,
    action: 'open' | 'reveal' | 'remove',
  ): void => {
    if (action === 'remove') {
      const message =
        direction === 'received'
          ? `移除「${file.name}」并删除电脑上的副本？此操作不可恢复。`
          : `从发送列表移除「${file.name}」？`;
      if (!window.confirm(message)) return;
    }
    void run(async () => {
      const next = (await window.urchin.invoke('phone-link.fileAction', {
        direction,
        id: file.id,
        action,
      })) as PhoneLinkSession;
      setSession((prev) => mergeSession(prev, next));
    });
  };

  const disconnect = (): void => {
    void run(async () => {
      await window.urchin.invoke('phone-link.stop', {});
      setNotice('已断开手机互传服务');
    });
  };

  const copyUrl = (): void => {
    const url = session?.url;
    if (!url) return;
    void navigator.clipboard
      .writeText(url)
      .then(() => setNotice('地址已复制'))
      .catch(() => setNotice('复制失败，请手动选择地址'));
  };

  const running = session?.running === true;

  return (
    <div
      className="h-full overflow-y-auto bg-surface text-text"
      aria-label="手机互传"
      data-phone-link-page
    >
      <div className="mx-auto w-full max-w-3xl px-6 py-6">
        <header className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Smartphone className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold">手机互传</h1>
            <p className="text-xs text-text-secondary">
              手机扫码后经局域网 WebSocket 与浏览器互传文件，不经过互联网。
            </p>
          </div>
          <span
            className={cn(
              'rounded-full px-2.5 py-1 text-[11px]',
              session?.connected
                ? 'bg-green-500/10 text-green-600 dark:text-green-400'
                : 'bg-surface-secondary text-text-secondary',
            )}
          >
            {session?.connected
              ? `已连接${session.deviceName ? ` · ${session.deviceName}` : ''}`
              : '等待连接'}
          </span>
        </header>

        {error && <CompactErrorText message={error} className="mt-4" />}
        {notice && <p className="mt-4 text-xs text-text-secondary">{notice}</p>}

        {loading && (
          <p className="flex items-center gap-2 py-8 text-sm text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在启动局域网服务…
          </p>
        )}

        {!loading && running && session && (
          <>
            <section className="mt-4 flex gap-5 rounded-xl border border-border bg-surface-secondary/30 p-4">
              {session.qrDataUrl ? (
                <img
                  src={session.qrDataUrl}
                  alt="手机互传二维码"
                  className="h-[200px] w-[200px] shrink-0 rounded-md bg-white p-1"
                />
              ) : (
                <div className="flex h-[200px] w-[200px] shrink-0 items-center justify-center rounded-md bg-surface-secondary text-xs text-text-secondary">
                  二维码生成中…
                </div>
              )}
              <div className="min-w-0 flex-1 text-xs leading-relaxed text-text-secondary">
                <p className="text-sm font-medium text-text">手机扫码连接</p>
                <p className="mt-1">用手机相机或浏览器扫描左侧二维码；手机与电脑需在同一局域网。</p>
                <p className="mt-2 break-all rounded bg-surface-secondary px-2 py-1 font-mono text-[11px] text-text">
                  {session.url}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={copyUrl}
                    className="rounded border border-border px-2 py-1 hover:bg-surface-secondary hover:text-text"
                  >
                    复制地址
                  </button>
                  <button
                    type="button"
                    onClick={disconnect}
                    disabled={busy}
                    className="flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-surface-secondary hover:text-text disabled:opacity-40"
                  >
                    <Unplug className="h-3 w-3" />
                    断开
                  </button>
                </div>
              </div>
            </section>

            <section className="mt-4" aria-label="发送到手机">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-medium">发送到手机</h2>
                <button
                  type="button"
                  onClick={() => pickFiles()}
                  disabled={busy}
                  className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-text-secondary hover:bg-surface-secondary hover:text-text disabled:opacity-40"
                >
                  <Send className="h-3 w-3" />
                  选择文件
                </button>
              </div>
              <div
                data-phone-dropzone
                onDragEnter={(event) => {
                  event.preventDefault();
                  dragDepth.current += 1;
                  setDragging(true);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                }}
                onDragLeave={(event) => {
                  event.preventDefault();
                  dragDepth.current = Math.max(0, dragDepth.current - 1);
                  if (dragDepth.current === 0) setDragging(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  dragDepth.current = 0;
                  setDragging(false);
                  const paths = collectDroppedPaths(event.dataTransfer);
                  if (paths.length === 0) {
                    setNotice('只支持拖入本地文件或中转区文件项');
                    return;
                  }
                  pickFiles(paths);
                }}
                className={cn(
                  'flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-5 text-center text-xs transition-colors',
                  dragging
                    ? 'border-primary bg-primary/5 text-text'
                    : 'border-border text-text-secondary',
                )}
              >
                <Send className="mb-1 h-4 w-4" />
                把文件拖到这里，或从左侧中转区拖入
              </div>
              {session.offered.length === 0 ? (
                <p className="mt-2 text-xs text-text-secondary">尚未选择文件。</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {session.offered.map((file) => (
                    <FileRow
                      key={file.id}
                      file={file}
                      onReveal={() => fileAction('offered', file, 'reveal')}
                      onRemove={() => fileAction('offered', file, 'remove')}
                    />
                  ))}
                </ul>
              )}
            </section>

            <section className="mt-5" aria-label="接收自手机">
              <h2 className="mb-2 text-sm font-medium">接收自手机</h2>
              {session.received.length === 0 ? (
                <p className="text-xs text-text-secondary">暂无文件，手机端发送后会出现在这里。</p>
              ) : (
                <ul className="space-y-1">
                  {session.received.map((file) => (
                    <FileRow
                      key={file.id}
                      file={file}
                      onOpen={() => fileAction('received', file, 'open')}
                      onReveal={() => fileAction('received', file, 'reveal')}
                      onRemove={() => fileAction('received', file, 'remove')}
                    />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {!loading && !running && (
          <div className="mt-6 flex flex-col items-center gap-3 py-10 text-sm text-text-secondary">
            <RefreshCw className="h-5 w-5" />
            <p>互传服务未运行。</p>
            <button
              type="button"
              onClick={() => void start()}
              className="rounded-md bg-primary px-3 py-1.5 text-sm text-white hover:opacity-90"
            >
              重新连接
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 文件行：名称 + 大小 + 动作按钮（按可用动作渲染）。 */
function FileRow({
  file,
  onOpen,
  onReveal,
  onRemove,
}: {
  readonly file: PhoneLinkFile;
  readonly onOpen?: () => void;
  readonly onReveal?: () => void;
  readonly onRemove?: () => void;
}): React.JSX.Element {
  const actionClass = 'rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text';
  return (
    <li className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-xs">
      <span className="min-w-0 flex-1 truncate" title={file.name}>
        {file.name}
      </span>
      <span className="shrink-0 tabular-nums text-text-secondary">{formatSize(file.size)}</span>
      {onOpen && (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`打开 ${file.name}`}
          className={actionClass}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      )}
      {onReveal && (
        <button
          type="button"
          onClick={onReveal}
          aria-label={`在文件夹中显示 ${file.name}`}
          className={actionClass}
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`移除 ${file.name}`}
          className={cn(actionClass, 'hover:text-error')}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}
