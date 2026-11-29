/**
 * 工作区恢复标签的自动播放守卫。
 *
 * Chromium 对 muted autoplay 有豁免：Electron 的三种 autoplayPolicy
 * （包括 user-gesture-required）都不能可靠阻止静音视频。恢复标签因此只在
 * 首个真实页面输入前安装本脚本，普通标签不经过此路径。
 *
 * 脚本运行在页面主世界（executeJavaScript，无 preload）：
 * - 同时暂停已有媒体，并拦截后续 play() / autoplay 事件；
 * - pointerdown / mousedown / keydown / click 等可信输入到达后解除守卫；
 * - 幂等安装，did-finish-load 与标签激活时重复注入不会重新封锁已解除的页面。
 */
export function buildRestoreAutoplayGuardScript(): string {
  return `(() => {
    const key = '__urchinRestoreAutoplayGuard';
    const existing = window[key];
    if (existing) {
      existing.pauseBlockedMedia();
      return;
    }

    const originalPlay = HTMLMediaElement.prototype.play;
    let released = false;

    const pauseBlockedMedia = () => {
      if (released) return;
      document.querySelectorAll('video, audio').forEach((media) => media.pause());
    };

    const onPlay = (event) => {
      if (released) return;
      const media = event.target;
      if (media instanceof HTMLMediaElement) media.pause();
    };

    const onTrustedGesture = (event) => {
      if (event.isTrusted) release();
    };

    const release = () => {
      if (released) return;
      released = true;
      HTMLMediaElement.prototype.play = originalPlay;
      document.removeEventListener('play', onPlay, true);
      document.removeEventListener('pointerdown', onTrustedGesture, true);
      document.removeEventListener('mousedown', onTrustedGesture, true);
      document.removeEventListener('keydown', onTrustedGesture, true);
      document.removeEventListener('click', onTrustedGesture, true);
    };

    HTMLMediaElement.prototype.play = function (...args) {
      if (!released && !navigator.userActivation?.isActive) {
        this.pause();
        return Promise.reject(
          new DOMException('Playback requires a user gesture', 'NotAllowedError'),
        );
      }
      return originalPlay.apply(this, args);
    };

    document.addEventListener('play', onPlay, true);
    document.addEventListener('pointerdown', onTrustedGesture, true);
    document.addEventListener('mousedown', onTrustedGesture, true);
    document.addEventListener('keydown', onTrustedGesture, true);
    document.addEventListener('click', onTrustedGesture, true);

    pauseBlockedMedia();
    window[key] = { release, pauseBlockedMedia };
  })();`;
}

/** 主进程确认真实输入后主动解除页面守卫，避免依赖 DOM 事件时序。 */
export function buildRestoreAutoplayGuardReleaseScript(): string {
  return `(() => {
    const guard = window.__urchinRestoreAutoplayGuard;
    if (guard) guard.release();
  })();`;
}
