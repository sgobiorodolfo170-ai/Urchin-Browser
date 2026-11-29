import { describe, expect, it, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import { createTabTransfer } from '../../src/main/workspaces/tab-transfer';
import {
  cookieKey,
  type TransferCookie,
  type TransferCookieStore,
} from '../../src/main/workspaces/transfer-cookie-store';

const URL = 'https://shop.example.com/account';
const REQUEST = { tabId: 1, paneId: 'right', workspaceId: 'work' } as const;

function cookie(changes: Partial<TransferCookie> = {}): TransferCookie {
  return {
    name: 'fixture',
    value: 'synthetic',
    domain: 'shop.example.com',
    path: '/',
    expires: -1,
    session: true,
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
    priority: 'Medium',
    sourceScheme: 'Secure',
    sourcePort: 443,
    ...changes,
  };
}

function mockStore(cookies: TransferCookie[]) {
  const rows = new Map(cookies.map((row) => [cookieKey(row), row]));
  const put = vi.fn<TransferCookieStore['put']>((_url, row) => {
    rows.set(cookieKey(row), row);
    return Promise.resolve();
  });
  const remove = vi.fn<TransferCookieStore['remove']>((row) => {
    rows.delete(cookieKey(row));
    return Promise.resolve();
  });
  return {
    rows,
    list: vi.fn(() => Promise.resolve([...rows.values()])),
    put,
    remove,
    flush: vi.fn<TransferCookieStore['flush']>().mockResolvedValue(undefined),
    close: vi.fn(),
  };
}

function setup(
  sourceCookies: TransferCookie[] = [cookie()],
  targetCookies: TransferCookie[] = [],
  sourceWorkspaceId = 'default',
  targetWorkspaceId = 'work',
) {
  const from = mockStore(sourceCookies);
  const to = mockStore(targetCookies);
  const beforeNavigation = vi
    .fn<(url: string, workspaceId: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const tabs = new TabManager((workspaceId) => {
    let url = 'about:blank';
    return {
      setBounds: vi.fn(),
      webContents: {
        loadURL: async (next) => {
          url = next;
          await beforeNavigation(next, workspaceId);
        },
        getURL: () => url,
        reload: vi.fn(),
        reloadIgnoringCache: vi.fn(),
        stop: vi.fn(),
        goBack: vi.fn(),
        goForward: vi.fn(),
        canGoBack: () => false,
        canGoForward: () => false,
        on: vi.fn(),
        once: vi.fn(),
        executeJavaScript: <T>() => Promise.resolve(null as T),
        destroy: vi.fn(),
      },
    };
  });
  const source = tabs.create({
    windowId: 1,
    workspaceId: sourceWorkspaceId,
    paneId: 'left',
    url: URL,
  });
  const previousTarget = tabs.create({
    windowId: 1,
    workspaceId: targetWorkspaceId,
    paneId: 'right',
    active: true,
  });
  const transfer = createTabTransfer({
    tabs,
    getWorkspaceName: (id) =>
      ({ default: 'Source', work: 'Target', incognito: 'Incognito' })[
        id as 'default' | 'work' | 'incognito'
      ],
    openStore: (id) => (id === sourceWorkspaceId ? from : to),
  });
  const confirm = vi.fn<Parameters<typeof transfer>[1]['confirm']>().mockResolvedValue(true);
  const scope = { windowId: 1, isCurrent: () => true, confirm };
  return { from, to, tabs, source, previousTarget, confirm, beforeNavigation, transfer, scope };
}

describe('cross-workspace tab transfer', () => {
  it('blocks incognito tab transfer without opening cookie stores', async () => {
    const { transfer, tabs, scope, from, to, confirm } = setup([cookie()], [], 'incognito', 'work');

    await expect(transfer(REQUEST, scope)).resolves.toEqual({
      status: 'unavailable',
      copied: 0,
      remaining: 0,
      skipped: 0,
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(from.list).not.toHaveBeenCalled();
    expect(to.list).not.toHaveBeenCalled();
    expect(tabs.getTab(REQUEST.tabId)).toBeDefined();
  });

  it('preserves Cookie identity, reports parent-domain scope, and skips unrelated site partitions', async () => {
    const host = cookie();
    const parent = cookie({ domain: '.example.com', path: '/other' });
    const partitioned = cookie({
      partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false },
    });
    const thirdParty = cookie({
      partitionKey: { topLevelSite: 'https://outside.test', hasCrossSiteAncestor: true },
    });
    const lookalike = cookie({ domain: '.notexample.com' });
    const parentHostOnly = cookie({ domain: 'example.com' });
    const { transfer, tabs, scope, from, to, confirm } = setup([
      host,
      parent,
      partitioned,
      thirdParty,
      lookalike,
      parentHostOnly,
    ]);
    tabs.create({ windowId: 2, workspaceId: 'default', url: 'https://another.example.com/' });
    expect(await transfer(REQUEST, scope)).toEqual({
      status: 'moved',
      copied: 3,
      remaining: 0,
      skipped: 1,
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Source',
        to: 'Target',
        host: 'shop.example.com',
        domains: ['.example.com', 'shop.example.com'],
        count: 3,
        skipped: 1,
        sourceTabs: [expect.stringContaining('another.example.com')],
      }),
    );
    expect(await to.list()).toEqual(expect.arrayContaining([host, parent, partitioned]));
    expect(await from.list()).toEqual([thirdParty, lookalike, parentHostOnly]);
    expect(tabs.getTab(REQUEST.tabId)).toBeUndefined();
    expect(tabs.getActiveTabInPane(1, 'right')?.workspaceId).toBe('work');
  });

  it('cancels without writes and rejects a duplicate request while confirmation is open', async () => {
    const { transfer, tabs, scope, from, to, confirm } = setup();
    let reply!: (value: boolean) => void;
    confirm.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const first = transfer(REQUEST, scope);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'busy' });
    reply(false);
    await expect(first).resolves.toMatchObject({ status: 'cancelled' });
    expect(tabs.getTab(1)).toBeDefined();
    expect(from.remove).not.toHaveBeenCalled();
    expect(to.put).not.toHaveBeenCalled();
  });

  it('blocks an overlapping target session without modifying either workspace', async () => {
    const { transfer, scope, from, to, confirm } = setup(
      [cookie()],
      [cookie({ path: '/target', domain: '.example.com', value: 'existing' })],
    );
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'conflict' });
    expect(confirm).not.toHaveBeenCalled();
    expect(from.remove).not.toHaveBeenCalled();
    expect(to.put).not.toHaveBeenCalled();
  });

  it('checks both the cookie values and the original tab URL again after confirmation', async () => {
    const { transfer, scope, from, to, source, confirm } = setup();
    confirm.mockImplementationOnce(() => {
      const changed = cookie({ value: 'rotated' });
      from.rows.set(cookieKey(changed), changed);
      return Promise.resolve(true);
    });
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'changed' });
    confirm.mockImplementationOnce(() => {
      source.url = 'https://shop.example.com/changed';
      return Promise.resolve(true);
    });
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'changed' });
    expect(from.remove).not.toHaveBeenCalled();
    expect(to.put).not.toHaveBeenCalled();
  });

  it('rolls back target writes after a later write fails', async () => {
    const { transfer, scope, tabs, from, to } = setup([cookie(), cookie({ path: '/second' })]);
    to.put.mockImplementation((_url, row) => {
      if (row.path === '/second') return Promise.reject(new Error('write failed'));
      to.rows.set(cookieKey(row), row);
      return Promise.resolve();
    });
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'failed' });
    expect(await to.list()).toEqual([]);
    expect(from.remove).not.toHaveBeenCalled();
    expect(tabs.getTab(1)).toBeDefined();
  });

  it('removes the incomplete target tab and rolls back after navigation fails', async () => {
    const retained = cookie({ name: 'unrelated' });
    const { transfer, scope, tabs, from, to, beforeNavigation, previousTarget } = setup(
      [cookie()],
      [retained],
    );
    beforeNavigation.mockRejectedValueOnce(new Error('navigation failed'));
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'failed' });
    expect(await to.list()).toEqual([retained]);
    expect(from.remove).not.toHaveBeenCalled();
    expect(tabs.query({ windowId: 1 })).toHaveLength(2);
    expect(tabs.getActiveTabInPane(1, 'right')).toBe(previousTarget);
  });

  it('preserves a target Cookie changed by the site while navigation was in progress', async () => {
    const { transfer, scope, tabs, from, to, beforeNavigation } = setup();
    const changed = cookie({ value: 'site-updated' });
    beforeNavigation.mockImplementationOnce(() => {
      to.rows.set(cookieKey(changed), changed);
      return Promise.reject(new Error('navigation failed'));
    });
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({
      status: 'rollback-incomplete',
      remaining: 1,
    });
    expect(await to.list()).toEqual([changed]);
    expect(to.remove).not.toHaveBeenCalled();
    expect(from.remove).not.toHaveBeenCalled();
    expect(tabs.getTab(1)).toBeDefined();
  });

  it('keeps both tabs open and retries only the unfinished source cleanup', async () => {
    const { transfer, scope, tabs, from, to, confirm } = setup([
      cookie(),
      cookie({ path: '/second' }),
    ]);
    from.remove.mockRejectedValueOnce(new Error('temporary failure'));
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({
      status: 'partial',
      copied: 2,
      remaining: 1,
    });
    const reloaded = tabs.getActiveTabInPane(1, 'right');
    expect(reloaded?.url).toBe(URL);
    expect(tabs.getTab(1)).toBeDefined();
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'moved', copied: 2 });
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ retry: true, count: 1 }));
    expect(to.put).toHaveBeenCalledTimes(2);
    expect(tabs.getActiveTabInPane(1, 'right')).toBe(reloaded);
    expect(tabs.getTab(1)).toBeUndefined();
  });

  it('finishes saving source cleanup on retry without writing the target again', async () => {
    const { transfer, scope, tabs, from, to } = setup();
    from.flush.mockRejectedValueOnce(new Error('save failed'));
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({
      status: 'partial',
      remaining: 0,
    });
    expect(tabs.getTab(1)).toBeDefined();
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'moved', copied: 1 });
    expect(from.remove).toHaveBeenCalledTimes(1);
    expect(to.put).toHaveBeenCalledTimes(1);
    expect(tabs.getTab(1)).toBeUndefined();
  });

  it('moves and reloads a page with no cookies', async () => {
    const { transfer, scope, tabs, from, to } = setup([]);
    await expect(transfer(REQUEST, scope)).resolves.toMatchObject({ status: 'moved', copied: 0 });
    expect(from.remove).not.toHaveBeenCalled();
    expect(to.put).not.toHaveBeenCalled();
    expect(tabs.getActiveTabInPane(1, 'right')?.url).toBe(URL);
  });
});
