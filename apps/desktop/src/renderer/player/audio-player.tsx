/**
 * 全局音频播放器（App 级）
 *
 * 背景：file-viewer 的音乐页此前把 <audio> 渲染在内部页 React 树里，
 * 切换标签时内部页卸载 → 播放中断。这里把播放元素提升到 App 根的
 * Provider，音乐页与迷你播放条都只操作同一个元素，切标签不再中断。
 *
 * 设计：
 * - <audio> 常驻 Provider（App 级不随标签切换卸载），页面卸载不影响播放；
 * - 媒体事件（timeupdate / durationchange / play / pause / ended / error）
 *   同步为 React 状态，供页面与播放条共享；
 * - 曲目、进度、音量跨标签保持；同一 src 重复 play 不重新加载。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/** 正在（或最近）播放的曲目。 */
export interface AudioTrack {
  readonly src: string;
  readonly title: string;
  /** 来源文件绝对路径（迷你播放条据此在曲目自己的查看页隐藏）。 */
  readonly path?: string;
}

export interface AudioPlayerContextValue {
  readonly track: AudioTrack | null;
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly volume: number;
  /** 当前曲目解码/加载失败（页面据此显示兜底出口）。 */
  readonly failed: boolean;
  play(track: AudioTrack): void;
  toggle(): void;
  stop(): void;
  seek(time: number): void;
  setVolume(volume: number): void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue | null>(null);

/** 秒 → m:ss / h:mm:ss。 */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

export function AudioPlayerProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<AudioTrack | null>(null);
  const [track, setTrackState] = useState<AudioTrack | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [failed, setFailed] = useState(false);

  const setTrack = useCallback((next: AudioTrack | null): void => {
    trackRef.current = next;
    setTrackState(next);
  }, []);

  // 媒体事件 → React 状态（事件绑在常驻元素上，只订阅一次）
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = (): void => setCurrentTime(el.currentTime);
    const onDuration = (): void => setDuration(Number.isFinite(el.duration) ? el.duration : 0);
    const onPlay = (): void => setPlaying(true);
    const onPause = (): void => setPlaying(false);
    const onEnded = (): void => {
      setPlaying(false);
      setCurrentTime(0);
    };
    const onError = (): void => {
      setFailed(true);
      setPlaying(false);
    };
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onDuration);
    el.addEventListener('loadedmetadata', onDuration);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onDuration);
      el.removeEventListener('loadedmetadata', onDuration);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };
  }, []);

  const play = useCallback(
    (next: AudioTrack): void => {
      const el = audioRef.current;
      if (!el) return;
      if (trackRef.current?.src !== next.src) {
        el.src = next.src;
        setCurrentTime(0);
        setDuration(0);
        setFailed(false);
      }
      setTrack(next);
      void el.play().catch(() => setPlaying(false));
    },
    [setTrack],
  );

  const toggle = useCallback((): void => {
    const el = audioRef.current;
    if (!el || !trackRef.current) return;
    if (playing) {
      el.pause();
      return;
    }
    void el.play().catch(() => setPlaying(false));
  }, [playing]);

  const stop = useCallback((): void => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      // 卸载媒体源，停止后台缓冲/解码
      el.removeAttribute('src');
      el.load();
    }
    setTrack(null);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setFailed(false);
  }, [setTrack]);

  const seek = useCallback((time: number): void => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = time;
    setCurrentTime(time);
  }, []);

  const setVolume = useCallback((next: number): void => {
    const el = audioRef.current;
    if (el) el.volume = next;
    setVolumeState(next);
  }, []);

  const value = useMemo<AudioPlayerContextValue>(
    () => ({
      track,
      playing,
      currentTime,
      duration,
      volume,
      failed,
      play,
      toggle,
      stop,
      seek,
      setVolume,
    }),
    [track, playing, currentTime, duration, volume, failed, play, toggle, stop, seek, setVolume],
  );

  return (
    <AudioPlayerContext.Provider value={value}>
      {children}
      {/* 播放元素常驻 App 根：内部页卸载 / 切换标签都不影响播放 */}
      <audio ref={audioRef} preload="metadata" className="hidden" />
    </AudioPlayerContext.Provider>
  );
}

/** 读取全局音频播放器；必须在 AudioPlayerProvider 内使用。 */
export function useAudioPlayer(): AudioPlayerContextValue {
  const value = useContext(AudioPlayerContext);
  if (!value) throw new Error('useAudioPlayer 必须在 AudioPlayerProvider 内使用');
  return value;
}
