import { WebContentsView, type Session } from 'electron';
import { getDomain } from 'tldts';
import { z } from 'zod';

const partitionKey = z.object({ topLevelSite: z.string(), hasCrossSiteAncestor: z.boolean() });
const cookieSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  expires: z.number().finite(),
  session: z.boolean(),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
  priority: z.enum(['Low', 'Medium', 'High']),
  sourceScheme: z.enum(['Unset', 'NonSecure', 'Secure']),
  sourcePort: z.number().int(),
  partitionKey: partitionKey.optional(),
  partitionKeyOpaque: z.boolean().optional(),
});
const cookieListSchema = z.object({ cookies: z.array(cookieSchema) });
const writeResultSchema = z.object({ success: z.boolean() });

export type TransferCookie = z.infer<typeof cookieSchema>;

export interface TransferCookieStore {
  list(): Promise<TransferCookie[]>;
  put(url: URL, cookie: TransferCookie): Promise<void>;
  remove(cookie: TransferCookie): Promise<void>;
  flush(): Promise<void>;
  close(): void;
}

export function schemefulSite(url: URL): string {
  const domain = getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname;
  return `${url.protocol}//${domain}`;
}

export function cookieMatchesHost(cookie: TransferCookie, host: string): boolean {
  const domain = cookie.domain.replace(/^\./, '');
  return host === domain || (cookie.domain.startsWith('.') && host.endsWith(`.${domain}`));
}

export function cookieMatchesSite(cookie: TransferCookie, url: URL): boolean {
  if (!cookieMatchesHost(cookie, url.hostname)) return false;
  return (
    !cookie.partitionKeyOpaque &&
    (!cookie.partitionKey ||
      (!cookie.partitionKey.hasCrossSiteAncestor &&
        cookie.partitionKey.topLevelSite === schemefulSite(url)))
  );
}

export function cookieKey(cookie: TransferCookie): string {
  return JSON.stringify([
    cookie.domain,
    cookie.path,
    cookie.name,
    cookie.partitionKey?.topLevelSite,
    cookie.partitionKey?.hasCrossSiteAncestor,
    cookie.partitionKeyOpaque === true,
  ]);
}

/** Compare the stored payload as well as its scope before overwriting or removing it. */
export function sameCookie(left: TransferCookie | undefined, right: TransferCookie): boolean {
  if (!left || cookieKey(left) !== cookieKey(right)) return false;
  return (
    left.value === right.value &&
    left.session === right.session &&
    (left.session || Math.abs(left.expires - right.expires) < 1) &&
    left.secure === right.secure &&
    left.httpOnly === right.httpOnly &&
    left.sameSite === right.sameSite &&
    left.priority === right.priority &&
    left.sourceScheme === right.sourceScheme &&
    left.sourcePort === right.sourcePort
  );
}

/** The unattached, blank view scopes the CDP Network commands to exactly one Electron Session. */
export function openTransferCookieStore(session: Session): TransferCookieStore {
  const view = new WebContentsView({
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = view.webContents;
  const protocol = contents.debugger;
  try {
    protocol.attach();
  } catch {
    contents.close();
    throw new Error('Cookie inspection unavailable');
  }

  return {
    async list() {
      // Storage.getCookies from a page target reads the default context in Electron 43.
      const result: unknown = await protocol.sendCommand('Network.getAllCookies');
      return cookieListSchema.parse(result).cookies;
    },
    async put(url, cookie) {
      const result: unknown = await protocol.sendCommand('Network.setCookie', {
        url: url.origin,
        name: cookie.name,
        value: cookie.value,
        // Supplying domain for a host-only cookie converts it into a domain cookie.
        domain: cookie.domain.startsWith('.') ? cookie.domain : undefined,
        path: cookie.path,
        expires: cookie.session ? undefined : cookie.expires,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        priority: cookie.priority,
        sourceScheme: cookie.sourceScheme,
        sourcePort: cookie.sourcePort,
        partitionKey: cookie.partitionKey,
      });
      if (!writeResultSchema.parse(result).success) throw new Error('Cookie write rejected');
    },
    async remove(cookie) {
      await protocol.sendCommand('Network.deleteCookies', {
        name: cookie.name,
        domain: cookie.domain,
        path: cookie.path,
        partitionKey: cookie.partitionKey,
      });
    },
    flush: () => session.cookies.flushStore(),
    close() {
      // 必须经 view 取 webContents：view 若不可达会被 GC 回收并连带销毁其
      // webContents，调试目标随机关闭（实测 "target closed while handling
      // command"，移交在删除分区 Cookie 时误判残留）。此处的引用同时让 view
      // 在整个 store 生命周期内保持强可达。
      if (!view.webContents.isDestroyed()) view.webContents.close();
    },
  };
}
