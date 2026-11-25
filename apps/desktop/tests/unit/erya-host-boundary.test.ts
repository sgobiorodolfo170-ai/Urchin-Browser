// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { WebContents, IpcMainInvokeEvent } from 'electron';
import { EryaElectronAuthority } from '../../src/main/erya/electron-authority';
import { EryaPageDomain } from '../../src/main/erya/page-domain';
class Contents extends EventEmitter {
  mainFrame = {};
  url = 'file:///trusted/ui.html';
  destroyed = false;
  getURL() {
    return this.url;
  }
  isDestroyed() {
    return this.destroyed;
  }
  executeJavaScript = vi.fn(() => Promise.resolve('Untrusted synthetic page'));
  native() {
    return this as unknown as WebContents;
  }
}
function fixture() {
  const ui = new Contents();
  const page = new Contents();
  page.url = 'https://example.invalid/page';
  let profile = 'profile',
    workspace = 'workspace',
    known = true,
    privateWindow = false;
  const authority = new EryaElectronAuthority({
    uiUrl: ui.url,
    profileId: () => profile,
    workspaceFor: () => workspace,
    windowFor: (sender) =>
      known && sender === ui.native() ? { id: 1, isIncognito: privateWindow } : undefined,
  });
  const event = () =>
    ({ sender: ui.native(), senderFrame: ui.mainFrame }) as Pick<
      IpcMainInvokeEvent,
      'sender' | 'senderFrame'
    >;
  const pages = new EryaPageDomain(
    {
      profileId: () => profile,
      tabFor: (id) =>
        id === 'tab'
          ? { webContents: page.native(), kind: 'web', workspaceId: workspace, windowId: '1' }
          : undefined,
    },
    20,
  );
  return {
    ui,
    page,
    authority,
    event,
    pages,
    setProfile: (value: string) => {
      profile = value;
    },
    setWorkspace: (value: string) => {
      workspace = value;
    },
    forget: () => {
      known = false;
    },
    incognito: () => {
      privateWindow = true;
    },
  };
}
describe('Erya trusted Electron boundaries', () => {
  it('accepts only a registered shell main frame and opaque bound handles', () => {
    const s = fixture();
    const binding = s.authority.capture(s.event());
    expect(s.authority.resolve(binding)).toMatchObject({
      profileId: 'profile',
      workspaceId: 'workspace',
      windowId: '1',
    });
    expect(s.authority.resolve({})).toBeNull();
    expect(() =>
      s.authority.capture({ ...s.event(), senderFrame: {} as IpcMainInvokeEvent['senderFrame'] }),
    ).toThrow('PERMISSION_DENIED');
    expect(() =>
      s.authority.capture({ sender: s.page.native(), senderFrame: s.page.mainFrame } as Pick<
        IpcMainInvokeEvent,
        'sender' | 'senderFrame'
      >),
    ).toThrow('PERMISSION_DENIED');
  });
  it.each(['navigation', 'crash', 'destroy', 'frame', 'url', 'removed', 'incognito'] as const)(
    'invalidates the old shell binding after %s',
    (kind) => {
      const s = fixture();
      const binding = s.authority.capture(s.event());
      if (kind === 'navigation') s.ui.emit('did-start-navigation', { isMainFrame: true });
      if (kind === 'crash') s.ui.emit('render-process-gone', {});
      if (kind === 'destroy') s.ui.destroyed = true;
      if (kind === 'frame') s.ui.mainFrame = {};
      if (kind === 'url') s.ui.url = 'https://attacker.invalid/ui.html';
      if (kind === 'removed') s.forget();
      if (kind === 'incognito') s.incognito();
      expect(s.authority.resolve(binding)).toBeNull();
    },
  );
  it('preserves binding on subframe navigation but changes trusted profile/workspace values', () => {
    const s = fixture();
    const binding = s.authority.capture(s.event());
    const old = s.authority.resolve(binding);
    s.ui.emit('did-start-navigation', { isMainFrame: false });
    expect(s.authority.resolve(binding)).toEqual(old);
    s.setProfile('other');
    s.setWorkspace('other');
    expect(s.authority.resolve(binding)).not.toEqual(old);
  });
  it('extracts bounded data with a fixed script and attaches actual window/workspace revision', async () => {
    const s = fixture();
    const resource = s.pages.resource('tab')!;
    expect(resource).toMatchObject({ windowId: '1', workspaceId: 'workspace' });
    expect(await s.pages.readPage(resource.ref, new AbortController().signal)).toEqual({
      resource: resource.ref,
      text: 'Untrusted synthetic page',
    });
    expect(s.page.executeJavaScript.mock.calls[0]).toHaveLength(2);
    expect(s.pages.resource('unknown')).toBeNull();
  });
  it.each(['navigation', 'fragment', 'crash', 'destroy', 'workspace'] as const)(
    'rejects stale in-flight page data after %s',
    async (kind) => {
      const s = fixture();
      const ref = s.pages.resource('tab')!.ref;
      let release!: (text: string) => void;
      s.page.executeJavaScript = vi.fn(
        () =>
          new Promise((r) => {
            release = r;
          }),
      );
      const reading = s.pages.readPage(ref, new AbortController().signal);
      if (kind === 'navigation') s.page.emit('did-start-navigation', { isMainFrame: true });
      if (kind === 'fragment') s.page.emit('did-navigate-in-page', {}, 'url', true);
      if (kind === 'crash') s.page.emit('render-process-gone', {});
      if (kind === 'destroy') s.page.destroyed = true;
      if (kind === 'workspace') s.setWorkspace('other');
      release('late private page');
      await expect(reading).rejects.toThrow('REVISION_CONFLICT');
    },
  );
  it.each(['file:///secret', 'urchin://newtab', 'about:blank', 'javascript:alert(1)'])(
    'does not treat %s as a web page resource',
    (url) => {
      const s = fixture();
      s.page.url = url;
      expect(s.pages.resource('tab')).toBeNull();
    },
  );
  it('stops delivery on abort or extraction timeout', async () => {
    const s = fixture();
    const ref = s.pages.resource('tab')!.ref;
    s.page.executeJavaScript = vi.fn(
      () =>
        new Promise(() => {
          /* 页面执行挂起。 */
        }),
    );
    const controller = new AbortController();
    const result = s.pages.readPage(ref, controller.signal);
    controller.abort();
    await expect(result).rejects.toThrow('CANCELLED');
    await expect(s.pages.readPage(ref, new AbortController().signal)).rejects.toThrow(
      'TOOL_FAILED',
    );
  });
  it('rejects oversized or non-string page values', async () => {
    const s = fixture();
    const ref = s.pages.resource('tab')!.ref;
    s.page.executeJavaScript = vi.fn(() => Promise.resolve('x'.repeat(16001)));
    await expect(s.pages.readPage(ref, new AbortController().signal)).rejects.toThrow(
      'TOOL_FAILED',
    );
  });
});
