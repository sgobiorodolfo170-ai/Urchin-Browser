import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRestoreAutoplayGuardReleaseScript,
  buildRestoreAutoplayGuardScript,
} from '../../src/main/tabs/restore-autoplay-guard';

interface GuardHandle {
  release(): void;
  pauseBlockedMedia(): void;
}

interface GuardWindow extends Window {
  __urchinRestoreAutoplayGuard?: GuardHandle;
}

function setPaused(media: HTMLMediaElement, paused: boolean): void {
  Object.defineProperty(media, 'paused', { configurable: true, value: paused });
}

function installGuard(): GuardHandle {
  window.eval(buildRestoreAutoplayGuardScript());
  return (window as GuardWindow).__urchinRestoreAutoplayGuard!;
}

function mockMediaMethods() {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    setPaused(this, false);
    return Promise.resolve();
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    setPaused(this, true);
  });
  return { play, pause };
}

afterEach(() => {
  const guardWindow = window as GuardWindow;
  guardWindow.__urchinRestoreAutoplayGuard?.release();
  delete guardWindow.__urchinRestoreAutoplayGuard;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('restore autoplay guard', () => {
  it('pauses existing media and rejects untrusted play() calls', async () => {
    const { play, pause } = mockMediaMethods();
    const video = document.createElement('video');
    setPaused(video, false);
    document.body.append(video);

    installGuard();

    expect(video.paused).toBe(true);
    expect(pause).toHaveBeenCalled();
    play.mockClear();
    await expect(video.play()).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(play).not.toHaveBeenCalled();
    expect(video.paused).toBe(true);
  });

  it('also blocks native autoplay play events that bypass the play() method', () => {
    mockMediaMethods();
    const video = document.createElement('video');
    setPaused(video, false);
    document.body.append(video);
    installGuard();

    video.dispatchEvent(new Event('play'));

    expect(video.paused).toBe(true);
  });

  it('is idempotent and does not re-arm after release', async () => {
    const { play } = mockMediaMethods();
    const video = document.createElement('video');
    document.body.append(video);
    const first = installGuard();

    expect(installGuard()).toBe(first);
    first.release();
    expect(installGuard()).toBe(first);

    await expect(video.play()).resolves.toBeUndefined();
    expect(play).toHaveBeenCalledOnce();
  });

  it('can be released explicitly by the main process', async () => {
    const { play } = mockMediaMethods();
    const video = document.createElement('video');
    document.body.append(video);
    installGuard();

    window.eval(buildRestoreAutoplayGuardReleaseScript());

    await expect(video.play()).resolves.toBeUndefined();
    expect(play).toHaveBeenCalledOnce();
  });
});
