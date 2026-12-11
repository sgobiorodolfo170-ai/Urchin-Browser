/**
 * 迷你播放条（App 级）
 *
 * 音乐跨标签播放时的全局控制条：标题 + 播放/暂停 + 进度 + 关闭。
 * 当当前激活标签就是该曲目的 file-viewer 页面时隐藏（页面内自带完整播放器）。
 */
import { Music, Pause, Play, X } from 'lucide-react';
import { formatTime, useAudioPlayer } from './audio-player';

/** 从 file-viewer URL 取 path 参数（判断当前页是否就是播放曲目的查看页）。 */
function viewerPathOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'file-viewer') return null;
    return parsed.searchParams.get('path');
  } catch {
    return null;
  }
}

export function MiniPlayer({
  activeUrls,
}: {
  /** 当前各栏激活标签 URL（双栏时两栏都在）。 */
  readonly activeUrls: readonly string[];
}): React.JSX.Element | null {
  const player = useAudioPlayer();
  if (!player.track) return null;
  // 曲目自己的查看页已展示完整播放器，不再重复渲染控制条
  const onSourcePage =
    player.track.path !== undefined &&
    activeUrls.some((url) => viewerPathOf(url) === player.track?.path);
  if (onSourcePage) return null;

  const progressMax = player.duration > 0 ? player.duration : 0;
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-t border-border bg-surface-secondary px-3 py-1.5 text-sm"
      role="region"
      aria-label="迷你播放器"
    >
      <Music className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate" title={player.track.title}>
        {player.track.title}
      </span>
      <button
        type="button"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text"
        onClick={() => player.toggle()}
        aria-label={player.playing ? '暂停' : '播放'}
      >
        {player.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </button>
      <span className="shrink-0 text-xs tabular-nums text-text-secondary">
        {formatTime(player.currentTime)}
      </span>
      <input
        type="range"
        min={0}
        max={progressMax}
        step={0.1}
        value={Math.min(player.currentTime, progressMax)}
        onChange={(e) => player.seek(Number(e.target.value))}
        aria-label="播放进度"
        className="w-32 shrink-0"
        disabled={progressMax <= 0}
      />
      <span className="shrink-0 text-xs tabular-nums text-text-secondary">
        {formatTime(player.duration)}
      </span>
      <button
        type="button"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface hover:text-text"
        onClick={() => player.stop()}
        aria-label="关闭播放器"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
