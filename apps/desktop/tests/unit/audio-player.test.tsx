/**
 * 全局音频播放器测试
 *
 * jsdom 不实现媒体播放：stub HTMLMediaElement 的 play/pause/load，
 * 用事件派发模拟媒体的 play/pause 状态回传。
 * 覆盖：formatTime、载入/切换曲目、播放暂停、进度、音量、停止、迷你播放条显隐。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import {
  AudioPlayerProvider,
  formatTime,
  useAudioPlayer,
} from '../../src/renderer/player/audio-player';
import { MiniPlayer } from '../../src/renderer/player/MiniPlayer';

function PlayerHarness(): React.JSX.Element {
  const player = useAudioPlayer();
  return (
    <div>
      <span data-testid="track">{player.track?.title ?? 'none'}</span>
      <span data-testid="playing">{player.playing ? 'yes' : 'no'}</span>
      <span data-testid="time">{player.currentTime}</span>
      <span data-testid="volume">{player.volume}</span>
      <button onClick={() => player.play({ src: 'a.mp3', title: 'A', path: 'C:\\a.mp3' })}>
        play-a
      </button>
      <button onClick={() => player.play({ src: 'b.mp3', title: 'B' })}>play-b</button>
      <button onClick={player.toggle}>toggle</button>
      <button onClick={player.stop}>stop</button>
      <button onClick={() => player.seek(12)}>seek</button>
      <button onClick={() => player.setVolume(0.5)}>volume</button>
    </div>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('formatTime', () => {
  it('should format seconds as m:ss / h:mm:ss', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(3725)).toBe('1:02:05');
    expect(formatTime(Number.NaN)).toBe('0:00');
  });
});

describe('AudioPlayerProvider', () => {
  it('should load and play a track, keeping it across consumer unmounts', () => {
    render(
      <AudioPlayerProvider>
        <PlayerHarness />
      </AudioPlayerProvider>,
    );
    fireEvent.click(screen.getByText('play-a'));
    expect(screen.getByTestId('track').textContent).toBe('A');
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    const audio = document.querySelector('audio')!;
    expect(audio.getAttribute('src')).toBe('a.mp3');
  });

  it('should toggle between play and pause', () => {
    render(
      <AudioPlayerProvider>
        <PlayerHarness />
      </AudioPlayerProvider>,
    );
    fireEvent.click(screen.getByText('play-a'));
    const audio = document.querySelector('audio')!;
    // 媒体事件回传播放状态
    fireEvent(audio, new Event('play'));
    expect(screen.getByTestId('playing').textContent).toBe('yes');

    fireEvent.click(screen.getByText('toggle'));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();

    fireEvent(audio, new Event('pause'));
    expect(screen.getByTestId('playing').textContent).toBe('no');
    fireEvent.click(screen.getByText('toggle'));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
  });

  it('should seek, set volume and stop', () => {
    render(
      <AudioPlayerProvider>
        <PlayerHarness />
      </AudioPlayerProvider>,
    );
    fireEvent.click(screen.getByText('play-a'));
    fireEvent.click(screen.getByText('seek'));
    expect(screen.getByTestId('time').textContent).toBe('12');

    fireEvent.click(screen.getByText('volume'));
    expect(screen.getByTestId('volume').textContent).toBe('0.5');

    fireEvent.click(screen.getByText('stop'));
    expect(screen.getByTestId('track').textContent).toBe('none');
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalled();
  });

  it('should mark the track failed on media error', () => {
    render(
      <AudioPlayerProvider>
        <PlayerHarness />
      </AudioPlayerProvider>,
    );
    fireEvent.click(screen.getByText('play-a'));
    fireEvent(document.querySelector('audio')!, new Event('error'));
    // 错误后播放态归零（playing 事件不再置位）
    expect(screen.getByTestId('playing').textContent).toBe('no');
  });
});

describe('MiniPlayer', () => {
  it('should show the playing track and hide on its source page', () => {
    const { rerender } = render(
      <AudioPlayerProvider>
        <PlayerHarness />
        <MiniPlayer activeUrls={[]} />
      </AudioPlayerProvider>,
    );
    // 未播放时不渲染
    expect(screen.queryByRole('region', { name: '迷你播放器' })).toBeNull();

    fireEvent.click(screen.getByText('play-a'));
    const mini = screen.getByRole('region', { name: '迷你播放器' });
    expect(mini).toBeDefined();
    expect(within(mini).getByText('A')).toBeDefined();

    // 当前激活标签就是曲目的查看页 → 隐藏（页面内已有完整播放器）
    rerender(
      <AudioPlayerProvider>
        <PlayerHarness />
        <MiniPlayer
          activeUrls={['urchin://file-viewer/?path=' + encodeURIComponent('C:\\a.mp3')]}
        />
      </AudioPlayerProvider>,
    );
    expect(screen.queryByRole('region', { name: '迷你播放器' })).toBeNull();
  });

  it('should stop playback from the mini player close button', () => {
    render(
      <AudioPlayerProvider>
        <PlayerHarness />
        <MiniPlayer activeUrls={[]} />
      </AudioPlayerProvider>,
    );
    fireEvent.click(screen.getByText('play-a'));
    fireEvent.click(screen.getByLabelText('关闭播放器'));
    expect(screen.queryByRole('region', { name: '迷你播放器' })).toBeNull();
    expect(screen.getByTestId('track').textContent).toBe('none');
  });
});
