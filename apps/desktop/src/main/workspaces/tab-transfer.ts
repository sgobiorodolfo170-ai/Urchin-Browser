import { INCOGNITO_WORKSPACE_ID, type IpcReq, type IpcRes } from '@urchin/ipc-contract';
import type { TabManager } from '../tabs/tab-manager';
import type { Tab } from '../tabs/types';
import {
  cookieKey,
  cookieMatchesHost,
  cookieMatchesSite,
  sameCookie,
  schemefulSite,
  type TransferCookie,
  type TransferCookieStore,
} from './transfer-cookie-store';

export type TabTransferRequest = IpcReq<'tab.transferToPane'>;
export type TabTransferResult = IpcRes<'tab.transferToPane'>;

interface TransferPreview {
  readonly from: string;
  readonly to: string;
  readonly host: string;
  readonly domains: readonly string[];
  readonly count: number;
  readonly skipped: number;
  readonly sourceTabs: readonly string[];
  readonly targetTabs: readonly string[];
  readonly retry: boolean;
}

interface TransferScope {
  readonly windowId: number;
  readonly isCurrent: () => boolean;
  readonly confirm: (preview: TransferPreview) => Promise<boolean>;
}

interface TransferContext {
  readonly source: Tab;
  readonly destination: Tab;
  readonly url: URL;
  readonly from: string;
  readonly to: string;
}

interface CookiePlan {
  readonly cookies: Map<string, TransferCookie>;
  readonly skipped: number;
  readonly conflict: boolean;
}

interface PendingCleanup {
  readonly url: string;
  readonly workspaceId: string;
  readonly paneId: TabTransferRequest['paneId'];
  readonly destinationId: number;
  readonly copied: number;
  readonly skipped: number;
  readonly remaining: readonly TransferCookie[];
}

export function transferResult(
  status: TabTransferResult['status'],
  copied = 0,
  remaining = 0,
  skipped = 0,
): TabTransferResult {
  return { status, copied, remaining, skipped };
}

function webUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function tabLabel(tab: { title: string; url: string }): string {
  const hostname = webUrl(tab.url)?.hostname ?? '';
  const title = tab.title
    .replace(/[\p{Cf}\s]+/gu, ' ')
    .trim()
    .slice(0, 60);
  return title && title !== hostname ? `${title}（${hostname}）` : hostname;
}

function byKey(cookies: readonly TransferCookie[]): Map<string, TransferCookie | null> {
  const indexed = new Map<string, TransferCookie | null>();
  for (const cookie of cookies) {
    const key = cookieKey(cookie);
    indexed.set(key, indexed.has(key) ? null : cookie);
  }
  return indexed;
}

function planCookies(
  url: URL,
  source: readonly TransferCookie[],
  target: readonly TransferCookie[],
): CookiePlan {
  const candidates = source.filter((cookie) => cookieMatchesHost(cookie, url.hostname));
  const cookies = new Map<string, TransferCookie>();
  for (const [key, cookie] of byKey(candidates)) {
    if (cookie && cookieMatchesSite(cookie, url)) cookies.set(key, cookie);
  }
  const names = new Set([...cookies.values()].map((cookie) => cookie.name));
  return {
    cookies,
    skipped: candidates.length - cookies.size,
    conflict: target.some(
      (cookie) => names.has(cookie.name) && cookieMatchesHost(cookie, url.hostname),
    ),
  };
}

async function rollback(target: TransferCookieStore, attempted: Iterable<TransferCookie>) {
  let remaining = 0;
  for (const cookie of attempted) {
    const key = cookieKey(cookie);
    try {
      const actual = byKey(await target.list()).get(key);
      if (actual === undefined) continue;
      if (actual && sameCookie(actual, cookie)) await target.remove(cookie);
      if (byKey(await target.list()).has(key)) remaining++;
    } catch {
      remaining++;
    }
  }
  return remaining;
}

async function loadTarget(tab: Tab, url: URL): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      tab.webContents.loadURL(url.href),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Target navigation timed out')), 20_000);
      }),
    ]);
    const loaded = webUrl(tab.webContents.getURL());
    if (!loaded || schemefulSite(loaded) !== schemefulSite(url)) {
      throw new Error('Target navigation left the original site');
    }
  } finally {
    clearTimeout(timer);
  }
}

export function createTabTransfer({
  tabs,
  getWorkspaceName,
  openStore,
}: {
  tabs: Pick<
    TabManager,
    'getTab' | 'getActiveTabInPane' | 'query' | 'create' | 'setActive' | 'remove' | 'on'
  >;
  getWorkspaceName: (workspaceId: string) => string | undefined;
  openStore: (workspaceId: string) => TransferCookieStore;
}) {
  const locked = new Set<string>();
  const pending = new Map<number, PendingCleanup>();
  tabs.on('removed', (tab) => {
    pending.delete(tab.id);
    for (const [sourceId, entry] of pending) {
      if (entry.destinationId === tab.id) pending.delete(sourceId);
    }
  });

  const resolve = (request: TabTransferRequest, scope: TransferScope): TransferContext | null => {
    if (!scope.isCurrent()) return null;
    const { windowId } = scope;
    const source = tabs.getTab(request.tabId);
    const destination = tabs.getActiveTabInPane(windowId, request.paneId);
    const origin = tabs.getActiveTabInPane(windowId, request.paneId === 'left' ? 'right' : 'left');
    if (
      source?.windowId !== windowId ||
      source.viewKind !== 'browser' ||
      source.loading ||
      source.crashed ||
      origin?.workspaceId !== source.workspaceId ||
      (source.active && origin.id !== source.id) ||
      destination?.workspaceId !== request.workspaceId ||
      destination.workspaceId === source.workspaceId
    ) {
      return null;
    }
    const url = webUrl(source.url);
    const from = getWorkspaceName(source.workspaceId);
    const to = getWorkspaceName(destination.workspaceId);
    if (!url || !from || !to || source.webContents.getURL() !== url.href) return null;
    return { source, destination, url, from, to };
  };

  const affected = (context: TransferContext, cookies: readonly TransferCookie[]) =>
    tabs.query({}).filter((tab) => {
      if (tab.id === context.source.id) return false;
      if (
        tab.workspaceId !== context.source.workspaceId &&
        tab.workspaceId !== context.destination.workspaceId
      )
        return false;
      const url = webUrl(tab.url);
      return !!url && cookies.some((cookie) => cookieMatchesSite(cookie, url));
    });

  const confirm = (
    scope: TransferScope,
    context: TransferContext,
    cookies: readonly TransferCookie[],
    skipped: number,
    retry: boolean,
    affectedTabs: ReturnType<typeof affected>,
  ) =>
    scope.confirm({
      from: context.from,
      to: context.to,
      host: context.url.host,
      domains: [...new Set(cookies.map((cookie) => cookie.domain))].sort(),
      count: cookies.length,
      skipped,
      sourceTabs: affectedTabs
        .filter((tab) => tab.workspaceId === context.source.workspaceId)
        .map(tabLabel),
      targetTabs: retry
        ? []
        : affectedTabs
            .filter((tab) => tab.workspaceId === context.destination.workspaceId)
            .map(tabLabel),
      retry,
    });

  return async (request: TabTransferRequest, scope: TransferScope): Promise<TabTransferResult> => {
    const context = resolve(request, scope);
    if (!context) return transferResult('unavailable');
    const { source, destination, url } = context;
    const fromId = source.workspaceId;
    const toId = destination.workspaceId;
    if (fromId === INCOGNITO_WORKSPACE_ID || toId === INCOGNITO_WORKSPACE_ID)
      return transferResult('unavailable');
    if (locked.has(fromId) || locked.has(toId)) return transferResult('busy');
    locked.add(fromId);
    locked.add(toId);

    const isSameRequest = () => {
      const current = resolve(request, scope);
      return (
        current?.source === source &&
        current.destination === destination &&
        current.url.href === url.href &&
        current.from === context.from &&
        current.to === context.to
      );
    };

    let from: TransferCookieStore | undefined;
    let to: TransferCookieStore | undefined;
    let newTab: Tab | undefined;
    let committed: TabTransferResult | undefined;
    const attempted = new Map<string, TransferCookie>();
    try {
      const sourceStore = (from = openStore(fromId));
      const targetStore = (to = openStore(toId));
      const existing = pending.get(source.id);
      const targetIsReady = (tab: Tab): boolean => {
        if (tabs.getTab(tab.id) !== tab || tab.webContents.isDestroyed?.()) return false;
        const currentUrl = webUrl(tab.webContents.getURL());
        return !!currentUrl && schemefulSite(currentUrl) === schemefulSite(url);
      };
      const finish = async (
        destinationTab: Tab,
        cookies: readonly TransferCookie[],
        copied: number,
        skipped: number,
      ): Promise<TabTransferResult> => {
        // After the first source deletion, keeping the destination is the safe recovery path.
        committed = transferResult('partial', copied, cookies.length, skipped);
        const remaining: TransferCookie[] = [];
        for (const cookie of cookies) {
          const key = cookieKey(cookie);
          try {
            const [sourceCookies, targetCookies] = await Promise.all([
              sourceStore.list().then(byKey),
              targetStore.list().then(byKey),
            ]);
            const actual = sourceCookies.get(key);
            const target = targetCookies.get(key);
            if (actual === undefined) continue;
            if (
              !isSameRequest() ||
              !targetIsReady(destinationTab) ||
              !actual ||
              !sameCookie(actual, cookie) ||
              !target ||
              !sameCookie(target, cookie)
            ) {
              remaining.push(cookie);
              continue;
            }
            await sourceStore.remove(cookie);
            if (byKey(await sourceStore.list()).has(key)) remaining.push(cookie);
          } catch {
            remaining.push(cookie);
          }
        }
        committed = transferResult('partial', copied, remaining.length, skipped);
        const saved =
          copied === 0 ||
          (await sourceStore.flush().then(
            () => true,
            () => false,
          ));
        const canActivate = isSameRequest() && targetIsReady(destinationTab);
        if (
          tabs.getTab(source.id) === source &&
          tabs.getTab(destinationTab.id) === destinationTab
        ) {
          pending.set(source.id, {
            url: url.href,
            workspaceId: toId,
            paneId: request.paneId,
            destinationId: destinationTab.id,
            copied,
            skipped,
            remaining,
          });
        }
        if (canActivate) tabs.setActive(destinationTab.id, request.paneId);
        if (remaining.length || !saved || !canActivate) return committed;
        tabs.remove(source.id);
        destinationTab.webContents.focus?.();
        return transferResult('moved', copied, 0, skipped);
      };

      if (existing) {
        const destinationTab = tabs.getTab(existing.destinationId);
        if (
          existing.workspaceId !== toId ||
          existing.paneId !== request.paneId ||
          existing.url !== url.href ||
          !destinationTab ||
          !targetIsReady(destinationTab)
        )
          return transferResult('changed');
        const affectedTabs = affected(context, existing.remaining);
        if (
          !(await confirm(scope, context, existing.remaining, existing.skipped, true, affectedTabs))
        ) {
          return transferResult('cancelled');
        }
        if (!isSameRequest()) return transferResult('changed');
        return await finish(destinationTab, existing.remaining, existing.copied, existing.skipped);
      }

      const [initialSource, initialTarget] = await Promise.all([from.list(), to.list()]);
      const plan = planCookies(url, initialSource, initialTarget);
      if (plan.conflict) return transferResult('conflict');
      const cookies = [...plan.cookies.values()];
      const affectedTabs = affected(context, cookies);
      if (!isSameRequest()) return transferResult('changed');
      if (!(await confirm(scope, context, cookies, plan.skipped, false, affectedTabs))) {
        return transferResult('cancelled');
      }

      const [currentSource, currentTarget] = await Promise.all([from.list(), to.list()]);
      const current = planCookies(url, currentSource, currentTarget);
      if (current.conflict) return transferResult('conflict');
      if (
        !isSameRequest() ||
        current.skipped !== plan.skipped ||
        current.cookies.size !== cookies.length ||
        cookies.some((cookie) => !sameCookie(current.cookies.get(cookieKey(cookie)), cookie)) ||
        affected(context, cookies)
          .map((tab) => tab.id)
          .sort()
          .join() !==
          affectedTabs
            .map((tab) => tab.id)
            .sort()
            .join()
      )
        return transferResult('changed');

      for (const cookie of cookies) {
        const actual = await to.list();
        // Earlier writes in this transaction may share a name across paths or partition keys.
        if (
          !isSameRequest() ||
          actual.some(
            (c) =>
              c.name === cookie.name &&
              cookieMatchesHost(c, url.hostname) &&
              !sameCookie(attempted.get(cookieKey(c)), c),
          )
        )
          throw new Error('Destination cookies changed');
        attempted.set(cookieKey(cookie), cookie);
        await to.put(url, cookie);
      }
      const written = byKey(await to.list());
      if (
        cookies.some((cookie) => !sameCookie(written.get(cookieKey(cookie)) ?? undefined, cookie))
      ) {
        throw new Error('Target cookies failed verification');
      }
      if (!isSameRequest()) throw new Error('Transfer context changed');
      newTab = tabs.create({
        windowId: scope.windowId,
        paneId: request.paneId,
        workspaceId: toId,
        url: url.href,
        active: false,
        deferInitialLoad: true,
      });
      await loadTarget(newTab, url);
      if (cookies.length) await to.flush();
      if (!isSameRequest() || tabs.getTab(newTab.id) !== newTab)
        throw new Error('Transfer context changed');
      return await finish(newTab, cookies, cookies.length, plan.skipped);
    } catch {
      if (committed) return committed;
      if (newTab && tabs.getTab(newTab.id) === newTab) tabs.remove(newTab.id);
      const remaining = to ? await rollback(to, attempted.values()) : 0;
      return transferResult(remaining ? 'rollback-incomplete' : 'failed', 0, remaining);
    } finally {
      from?.close();
      to?.close();
      locked.delete(fromId);
      locked.delete(toId);
    }
  };
}
