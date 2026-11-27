import { useEffect, useRef, useState } from 'react';
import {
  resourceScanResSchema,
  resourceStartResSchema,
  type PageResource,
  type MediaComponentState,
  mediaComponentStateSchema,
} from '@urchin/ipc-contract';
import { DownloadsTab } from './DownloadsTab';

const LABELS = {
  video: '视频',
  picture: '图片',
  music: '音乐',
  app: '软件',
  documents: '文档',
  other: '其他',
};
export function ResourcePanelApp() {
  const tabId = Number(new URLSearchParams(location.search).get('tabId'));
  const [tab, setTab] = useState<'resources' | 'downloads'>('resources');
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
  useEffect(() => {
    const scanGeneration = generation;
    void scan();
    return () => {
      scanGeneration.current++;
    };
  }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = resources.filter((resource) => filter === 'all' || resource.category === filter);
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
            <option value="all">全部资源（{resources.length}）</option>
            {Object.entries(LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}（{resources.filter((r) => r.category === key).length}）
              </option>
            ))}
          </select>
          <button disabled={loading || starting} onClick={() => void scan()}>
            {loading ? '探索中…' : '重新探索'}
          </button>
        </div>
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
                <div className="resource-thumbnail">
                  {r.thumbnail ? (
                    <img
                      src={r.thumbnail}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : (
                    <span>{LABELS[r.category]}</span>
                  )}
                </div>
                <div className="resource-details">
                  <div className="resource-name" title={r.name}>
                    {r.name}
                  </div>
                  <div className="resource-url" title={r.url}>
                    {r.url}
                  </div>
                  <small>
                    {LABELS[r.category]}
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
