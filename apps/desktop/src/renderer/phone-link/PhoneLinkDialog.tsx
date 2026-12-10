/**
 * 手机互传弹窗（2026-12-10 用户指令）。
 *
 * 左侧栏手机按钮打开：主进程起局域网 HTTP+WebSocket 服务，这里展示
 * 二维码与配对地址，并列出双向传输的文件：
 * - 已接收（手机 → 电脑）：打开 / 在文件夹中显示 / 移除；
 * - 待发送（电脑 → 手机）：选择文件 / 移除。
 *
 * 弹窗关闭即停止服务（主进程 lifecycle 由本组件的 open 状态驱动），
 * 会话变化经 `phone-link:changed` 事件刷新。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import type { PhoneLinkFile, PhoneLinkSession } from '@urchin/ipc-contract';
import { CompactErrorText } from '../lib/error-text';
import { extractIpcMessage } from '../lib/ipc-error';
import { cn } from '../lib/utils';

export interface PhoneLinkDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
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

export function PhoneLinkDialog({ open, onClose }: PhoneLinkDialogProps): React.JSX.Element | null {
  const [session, setSession] = useState<PhoneLinkSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const applyResult = useCallback((next: PhoneLinkSession) => {
    setSession((prev) => mergeSession(prev, next));
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setNotice('');
    void (async () => {
      try {
        const result = (await window.urchin.invoke('phone-link.start', {})) as PhoneLinkSession;
        if (!cancelled) setSession(result);
      } catch (err) {
        if (!cancelled) setError(extractIpcMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    const unsubscribe = window.urchin.on('phone-link:changed', (payload) => {
      if (!cancelled) setSession((prev) => mergeSession(prev, payload as PhoneLinkSession));
    });
    return () => {
      cancelled = true;
      unsubscribe();
      void window.urchin.invoke('phone-link.stop', {}).catch(() => undefined);
    };
  }, [open]);

  const run = useCallback(
    async (action: () => Promise<PhoneLinkSession | void>) => {
      setBusy(true);
      setError('');
      try {
        const next = await action();
        if (next) applyResult(next);
      } catch (err) {
        setError(extractIpcMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [applyResult],
  );

  const pickFiles = (): void => {
    setNotice('');
    void run(async () => {
      const result = (await window.urchin.invoke('phone-link.pickFiles', {})) as {
        offered: PhoneLinkFile[];
      };
      setSession((prev) => (prev ? { ...prev, offered: result.offered } : prev));
    });
  };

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
      return next;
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

  if (!open) return null;

  const running = session?.running === true;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="手机互传"
        className="flex max-h-[82vh] w-[440px] flex-col overflow-hidden rounded-lg border border-border bg-surface text-text shadow-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Smartphone className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">手机互传</span>
          <span
            className={cn(
              'ml-auto rounded-full px-2 py-0.5 text-[11px]',
              session?.connected
                ? 'bg-green-500/10 text-green-600 dark:text-green-400'
                : 'bg-surface-secondary text-text-secondary',
            )}
          >
            {session?.connected
              ? `已连接${session.deviceName ? ` · ${session.deviceName}` : ''}`
              : '等待连接'}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭手机互传"
            className="rounded p-1 text-text-secondary hover:bg-surface-secondary hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading && (
            <p className="flex items-center gap-2 py-6 text-sm text-text-secondary">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在启动局域网服务…
            </p>
          )}
          {error && <CompactErrorText message={error} className="mb-3" />}
          {notice && <p className="mb-3 text-xs text-text-secondary">{notice}</p>}

          {running && session && (
            <>
              <div className="flex gap-4">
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
                  <p className="font-medium text-text">手机扫码连接</p>
                  <p className="mt-1">
                    用手机相机或浏览器扫描左侧二维码，与电脑保持同一局域网即可互传文件。
                  </p>
                  <p className="mt-2 break-all rounded bg-surface-secondary px-2 py-1 font-mono text-[11px] text-text">
                    {session.url}
                  </p>
                  <button
                    type="button"
                    onClick={copyUrl}
                    className="mt-2 rounded border border-border px-2 py-1 hover:bg-surface-secondary hover:text-text"
                  >
                    复制地址
                  </button>
                </div>
              </div>

              <section className="mt-4" aria-label="发送到手机">
                <div className="mb-1 flex items-center justify-between">
                  <h3 className="text-xs font-medium text-text">发送到手机</h3>
                  <button
                    type="button"
                    onClick={pickFiles}
                    disabled={busy}
                    className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-text-secondary hover:bg-surface-secondary hover:text-text disabled:opacity-40"
                  >
                    <Send className="h-3 w-3" />
                    选择文件
                  </button>
                </div>
                {session.offered.length === 0 ? (
                  <p className="text-xs text-text-secondary">尚未选择文件。</p>
                ) : (
                  <ul className="space-y-1">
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

              <section className="mt-4" aria-label="接收自手机">
                <h3 className="mb-1 text-xs font-medium text-text">接收自手机</h3>
                {session.received.length === 0 ? (
                  <p className="text-xs text-text-secondary">
                    暂无文件，手机端发送后会出现在这里。
                  </p>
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

          {!loading && !running && !error && (
            <p className="flex items-center gap-2 py-6 text-sm text-text-secondary">
              <RefreshCw className="h-4 w-4" />
              服务未运行，关闭后重新打开弹窗即可重试。
            </p>
          )}
        </div>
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
