import type { WebContents, WebContentsWillFrameNavigateEventParams } from 'electron';

/** 仅接管可信主窗口内、由邮箱标签承载的直接子框架；不放宽邮件 sandbox。 */
export function installMailLinkNavigation(
  contents: WebContents,
  open: (tabId: number, url: string) => void,
  onError: () => void,
) {
  const navigate = (event: Electron.Event<WebContentsWillFrameNavigateEventParams>) => {
    const frame = event.frame;
    if (event.isMainFrame || frame?.parent !== contents.mainFrame) return;
    let source: URL;
    try {
      source = new URL(frame.url);
    } catch {
      return;
    }
    if (source.protocol !== 'urchin:' || source.hostname !== 'mail-content') return;
    // 邮件框架不得导航到外部站点或本地/特权协议，始终保留原邮件。
    event.preventDefault();
    const match = /^urchin-mail-tab-([1-9]\d*)$/.exec(frame.name);
    if (!match) return;
    const tabId = Number(match[1]);
    if (!Number.isSafeInteger(tabId)) return;
    let target: URL;
    try {
      target = new URL(event.url);
      if (target.protocol === 'urchin:' && target.hostname === 'mail-link')
        target = new URL(target.hash.slice(1));
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(target.protocol)) return;
    try {
      open(tabId, target.href);
    } catch {
      onError();
    }
  };
  contents.on('will-frame-navigate', navigate);
  return () => contents.removeListener('will-frame-navigate', navigate);
}
