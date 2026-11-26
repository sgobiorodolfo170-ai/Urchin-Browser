// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { installMailLinkNavigation } from '../../src/main/mail/mail-link-navigation';
function fixture() {
  const emitter = new EventEmitter(),
    mainFrame = {};
  const contents = Object.assign(emitter, { mainFrame }) as unknown as WebContents;
  const open = vi.fn(),
    error = vi.fn();
  const dispose = installMailLinkNavigation(contents, open, error);
  const event = (url = 'https://example.invalid/path') => ({
    url,
    isMainFrame: false,
    frame: { url: 'urchin://mail-content/token', name: 'urchin-mail-tab-12', parent: mainFrame },
    preventDefault: vi.fn(),
  });
  return { emitter, open, error, dispose, event };
}
describe('HTML mail navigation', () => {
  it.each(['https://example.invalid/a', 'http://example.invalid/b'])(
    'opens %s from the exact mail tab without replacing the iframe',
    (url) => {
      const f = fixture(),
        event = f.event(url);
      f.emitter.emit('will-frame-navigate', event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(f.open).toHaveBeenCalledWith(12, url);
      f.dispose();
      expect(f.emitter.listenerCount('will-frame-navigate')).toBe(0);
    },
  );
  it.each([
    'file:///C:/private.txt',
    'javascript:alert(1)',
    'urchin://settings',
    'data:text/html,x',
  ])('blocks non-web destination %s', (url) => {
    const f = fixture(),
      event = f.event(url);
    f.emitter.emit('will-frame-navigate', event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });
  it('unwraps the CSP-compatible internal bridge and preserves URL query and fragment', () => {
    const f = fixture(),
      event = f.event('urchin://mail-link/#https://example.invalid/a?x=1&y=2#section');
    f.emitter.emit('will-frame-navigate', event);
    expect(f.open).toHaveBeenCalledWith(12, 'https://example.invalid/a?x=1&y=2#section');
    f.emitter.emit('will-frame-navigate', f.event('urchin://mail-link/#javascript:alert(1)'));
    expect(f.open).toHaveBeenCalledTimes(1);
  });
  it('ignores unrelated frames and refuses unbound mail frames', () => {
    const f = fixture(),
      unrelated = f.event();
    unrelated.frame.url = 'https://external.invalid/';
    f.emitter.emit('will-frame-navigate', unrelated);
    expect(unrelated.preventDefault).not.toHaveBeenCalled();
    const unbound = f.event();
    unbound.frame.name = 'other';
    f.emitter.emit('will-frame-navigate', unbound);
    expect(unbound.preventDefault).toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });
});
