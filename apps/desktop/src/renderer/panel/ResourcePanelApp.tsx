import { useEffect, useRef, useState } from 'react';
import {
  resourceScanResSchema,
  resourcePreviewResSchema,
  resourceStartResSchema,
  type PageResource,
  type MediaComponentState,
  mediaComponentStateSchema,
} from '@urchin/ipc-contract';
import { DownloadsTab } from './DownloadsTab';

type PanelTab = 'resources' | 'downloads';

/**
 * 主进程 → 面板页面的选项卡切换推送（与 src/main/clipper/panel.ts 的
 * CLIPPER_PANEL_SELECT_TAB_CHANNEL 同名）：下载动作发生时若面板已打开，
 * 主进程原地推 tab 而不重建窗口，避免闪动与批量下载反复重建。
 */
const SELECT_TAB_CHANNEL = 'clipper:select-tab';

/** 面板初始选项卡：下载动作自动弹出时主进程以 ?tab=downloads 打开。 */
function initialTab(): PanelTab {
  return new URLSearchParams(location.search).get('tab') === 'downloads'
    ? 'downloads'
    : 'resources';
}

const LABELS = {
  video: '视频',
  picture: '图片',
  music: '音乐',
  app: '软件',
  documents: '文档',
  other: '其他',
};
function ResourceThumbnail({
  resource,
  tabId,
  onOpen,
}: {
  resource: PageResource;
  tabId: number;
  onOpen: (preview: { name: string; url: string }) => void;
}) {
  const root = useRef<HTMLButtonElement>(null);
  const [dataUrl, setDataUrl] = useState<string>();
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true,
      started = false;
    const load = () => {
      if (started) return;
      started = true;
      setState('loading');
      void window.urchin
        .invoke('download.preview', { tabId, id: resource.id })
        .then((raw) => {
          if (!alive) return;
          const result = resourcePreviewResSchema.parse(raw);
          setDataUrl(result.dataUrl);
          setState(result.dataUrl ? 'ready' : 'failed');
        })
        .catch(() => {
          if (alive) setState('failed');
        });
    };
    if (typeof IntersectionObserver === 'undefined') load();
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) {
                observer?.disconnect();
                load();
              }
            },
            { rootMargin: '160px' },
          );
    if (root.current) observer?.observe(root.current);
    return () => {
      alive = false;
      observer?.disconnect();
    };
  }, [resource.id, tabId, attempt]);
  return (
    <button
      type="button"
      ref={root}
      className="resource-thumbnail"
      aria-label={`${state === 'failed' ? '重试预览' : '预览'} ${resource.name}`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (dataUrl && state === 'ready') onOpen({ name: resource.name, url: dataUrl });
        else if (state === 'failed') setAttempt((value) => value + 1);
      }}
    >
      {dataUrl && state === 'ready' ? (
        <img src={dataUrl} alt={resource.name} onError={() => setState('failed')} />
      ) : (
        <span>{state === 'loading' ? '预览中…' : '重试预览'}</span>
      )}
    </button>
  );
}
export function ResourcePanelApp() {
  const tabId = Number(new URLSearchParams(location.search).get('tabId'));
  const [tab, setTab] = useState<PanelTab>(initialTab);
  const [showFiltered, setShowFiltered] = useState(false);
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (preview) previewRef.current?.focus();
  }, [preview]);
  const [resources, setResources] = useState<PageResource[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [media, setMedia] = useState<MediaComponentState | null>(null);
  useEffect(() => {
    let disposed = false;
    const refresh = async (): Promise<void> => {
      try {
        const value = mediaComponentStateSchema.parse(
          await window.urchin.invoke('download.mediaState', {}),
        );
        if (!disposed) setMedia(value);
      } catch (e) {
        if (!disposed) setError(String(e));
      }
    };
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 1500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, []);
  const installMedia = async (): Promise<void> => {
    try {
      setMedia(
        mediaComponentStateSchema.parse(await window.urchin.invoke('download.installMedia', {})),
      );
    } catch (e) {
      setError(String(e));
    }
  };
  const canSelect = (resource: PageResource): boolean =>
    !resource.stream || media?.state === 'ready';
  const generation = useRef(0);
  const scan = async (): Promise<void> => {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    setSelected(new Set());
    setPreview(null);
    try {
      const result = resourceScanResSchema.parse(
        await window.urchin.invoke('download.scan', { tabId }),
      );
      if (request === generation.current) setResources(result.resources);
    } catch (e) {
      if (request === generation.current) setError(String(e));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };
  /**
   * 资源列表首次可见时才探查网页。
   *
   * 下载动作自动弹出面板（?tab=downloads）时首屏是下载列表，此时不必也
   * 不应立即探查网页：既不浪费一次全框架 executeJavaScript，也避免挂靠标签
   * 已失效时在下载列表上方闪出「网页已关闭」错误条。
   */
  const scannedTabId = useRef<number | null>(null);
  useEffect(() => {
    if (tab !== 'resources' || scannedTabId.current === tabId) return;
    scannedTabId.current = tabId;
    const scanGeneration = generation;
    void scan();
    return () => {
      scanGeneration.current++;
    };
  }, [tab, tabId]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 主进程推送的选项卡切换（下载动作发生时面板已打开 → 原地切到下载列表，
   * 主进程不重建窗口）。preload 未提供 on（单测/极旧壳）时静默跳过。
   */
  useEffect(() => {
    const unsubscribe = window.urchin.on?.(SELECT_TAB_CHANNEL, (payload) => {
      const next = (payload as { tab?: unknown } | undefined)?.tab;
      if (next === 'resources' || next === 'downloads') setTab(next);
    });
    return () => unsubscribe?.();
  }, []);
  const available = resources.filter((resource) => showFiltered || !resource.excludedReason);
  const filteredCount = resources.filter((resource) => resource.excludedReason).length;
  const visible = available.filter((resource) => filter === 'all' || resource.category === filter);
  const selectable = visible.filter(canSelect);
  const allSelected =
    selectable.length > 0 && selectable.every((resource) => selected.has(resource.id));
  const start = async (): Promise<void> => {
    setStarting(true);
    setError('');
    try {
      const result = resourceStartResSchema.parse(
        await window.urchin.invoke('download.start', { tabId, ids: [...selected] }),
      );
      setNotice(
        `已加入 ${result.accepted} 个下载任务${result.skipped ? `，跳过 ${result.skipped} 个重复或不支持的资源` : ''}`,
      );
      setSelected(new Set());
      setTab('downloads');
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="resource-panel">
      <div className="tabs" role="tablist" aria-label="下载管理">
        <button
          className={'tab' + (tab === 'resources' ? ' active' : '')}
          role="tab"
          aria-selected={tab === 'resources'}
          onClick={() => setTab('resources')}
        >
          资源列表
        </button>
        <button
          className={'tab' + (tab === 'downloads' ? ' active' : '')}
          role="tab"
          aria-selected={tab === 'downloads'}
          onClick={() => setTab('downloads')}
        >
          下载列表
        </button>
        <button
          type="button"
          className="resource-close"
          aria-label="关闭下载窗口"
          onClick={() => void window.urchin.invoke('download.close', {})}
        >
          ×
        </button>
      </div>
      {notice && (
        <div className="resource-notice" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="resource-notice" role="alert">
          {error}
        </div>
      )}
      <div
        className={tab === 'resources' ? 'resource-body' : 'hidden'}
        role="tabpanel"
        aria-label="资源列表"
      >
        <div className="resource-toolbar">
          <select aria-label="资源分类" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">全部资源（{available.length}）</option>
            {Object.entries(LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}（{available.filter((r) => r.category === key).length}）
              </option>
            ))}
          </select>
          <button disabled={loading || starting} onClick={() => void scan()}>
            {loading ? '探索中…' : '重新探索'}
          </button>
        </div>
        <label className="resource-filter-toggle">
          <input
            type="checkbox"
            checked={showFiltered}
            onChange={(event) => {
              setShowFiltered(event.target.checked);
              if (!event.target.checked)
                setSelected(
                  (previous) =>
                    new Set(
                      [...previous].filter(
                        (id) => !resources.find((r) => r.id === id)?.excludedReason,
                      ),
                    ),
                );
            }}
          />
          显示被过滤资源（{filteredCount}）
        </label>
        <p className="resource-hint">
          保存到数据存储 / downloads / 分类目录。HLS/DASH 点播按原编码合并，不转码。
        </p>
        <div className="resource-media-component" role="status">
          {media?.state === 'ready' ? (
            <span>媒体下载组件已就绪 · FFmpeg {media.version}</span>
          ) : media?.state === 'installing' ? (
            <span>
              正在安装媒体下载组件… {Math.round(media.receivedBytes / 1024 / 1024)} /{' '}
              {media.totalBytes ? Math.round(media.totalBytes / 1024 / 1024) : '…'} MB
            </span>
          ) : media?.state === 'unsupported' ? (
            <span>媒体组件当前支持 Windows x64</span>
          ) : (
            <>
              <span>
                下载 HLS/DASH 点播需安装可选组件（约 114 MB，来自 Gyan FFmpeg，安装后约 250 MB）。
              </span>
              <button disabled={!media} onClick={() => void installMedia()}>
                安装媒体下载组件
              </button>
              {media?.error && <span role="alert">{media.error}</span>}
            </>
          )}
        </div>
        <label className="resource-select-all">
          <input
            type="checkbox"
            checked={allSelected}
            disabled={loading || starting || !selectable.length}
            onChange={() =>
              setSelected((previous) => {
                const next = new Set(previous);
                for (const r of selectable) {
                  if (allSelected) next.delete(r.id);
                  else if (next.size < 100) next.add(r.id);
                }
                return next;
              })
            }
          />
          选择当前分类（单批最多 100 项）
        </label>
        <div className="resource-list">
          {loading ? (
            <div className="empty" role="status">
              正在探索当前网页资源…
            </div>
          ) : !visible.length ? (
            <div className="empty">未发现可下载资源。可先播放媒体或滚动网页，再重新探索。</div>
          ) : (
            visible.map((r) => (
              <label className="resource-row" key={r.id}>
                <input
                  type="checkbox"
                  aria-label={`选择 ${r.name}`}
                  checked={selected.has(r.id)}
                  disabled={
                    !canSelect(r) || starting || (!selected.has(r.id) && selected.size >= 100)
                  }
                  onChange={() =>
                    setSelected((previous) => {
                      const next = new Set(previous);
                      if (next.has(r.id)) next.delete(r.id);
                      else next.add(r.id);
                      return next;
                    })
                  }
                />
                {r.category === 'picture' ? (
                  <ResourceThumbnail resource={r} tabId={tabId} onOpen={setPreview} />
                ) : (
                  <div className="resource-thumbnail">
                    <span>{LABELS[r.category]}</span>
                  </div>
                )}
                <div className="resource-details">
                  <div className="resource-name" title={r.name}>
                    {r.name}
                  </div>
                  <div className="resource-url" title={r.url}>
                    {r.url}
                  </div>
                  <small>
                    {LABELS[r.category]}
                    {r.excludedReason ? ` · 已过滤：${r.excludedReason}` : ''}
                    {r.stream
                      ? media?.state === 'ready'
                        ? ' · HLS/DASH 点播'
                        : ' · 需安装媒体组件'
                      : r.url.startsWith('blob:')
                        ? ' · 页面临时文件'
                        : ''}
                  </small>
                </div>
              </label>
            ))
          )}
        </div>
        <div className="resource-footer">
          <span>已选 {selected.size} 项</span>
          <button disabled={loading || starting || !selected.size} onClick={() => void start()}>
            {starting ? '正在加入…' : '下载所选资源'}
          </button>
        </div>
      </div>
      {preview && (
        <div
          className="resource-preview-backdrop"
          role="presentation"
          onClick={() => setPreview(null)}
        >
          <section
            className="resource-preview-dialog"
            role="dialog"
            aria-label="图片预览"
            aria-modal="true"
            tabIndex={-1}
            ref={previewRef}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setPreview(null);
              }
            }}
          >
            <header>
              <strong>{preview.name}</strong>
              <button type="button" aria-label="关闭图片预览" onClick={() => setPreview(null)}>
                ×
              </button>
            </header>
            <img src={preview.url} alt={preview.name} />
          </section>
        </div>
      )}
      <div
        className={tab === 'downloads' ? 'content resource-downloads' : 'hidden'}
        role="tabpanel"
        aria-label="下载列表"
      >
        <DownloadsTab active={tab === 'downloads'} />
      </div>
    </div>
  );
}
