import { test, electron } from './helpers/electron-test';
import { expect, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { prepareMailHtml } from '../../src/main/mail/mail-html';
interface TabRow {
  id: number;
  url: string;
  active: boolean;
  workspaceId: string;
  paneId: string;
}
import { waitForShellReady } from './helpers/status-bar';

test('HTML mail iframe opens ordinary and targeted links in browser tabs while retaining isolation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'urchin-mail-links-'));
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>Mail link destination</title><p>Opened</p>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('server');
  const base = `http://127.0.0.1:${address.port}`;
  const html = prepareMailHtml(
    `<p>HTML mail fixture</p><a href="${base}/plain">普通链接</a><a href="${base}/blank?a=1&amp;b=2" target="_blank">新窗口链接</a><a href="${base}/named" target="another-frame">命名链接</a><a href="${base}/top" target="_top">顶层链接</a><a href="file:///C:/private.txt">本地链接</a><script>window.mailScriptExecuted=true</script>`,
    [],
  );
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      cwd: resolve(import.meta.dirname, '../..'),
      args: ['.'],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PLAYWRIGHT: '1',
        URCHIN_TEST_USER_DATA: join(root, 'profile'),
        URCHIN_TEST_DATA_DIR: join(root, 'data'),
        NODE_OPTIONS: '',
      },
    });
    const main = await app.firstWindow();
    await waitForShellReady(main);
    // 只替换离线邮件数据源与内容响应；实际 MailView、sandbox 和主进程导航处理保持生产实现。
    await app.evaluate(({ BrowserWindow, ipcMain }, content) => {
      const window = BrowserWindow.getAllWindows().find(
        (w) =>
          w.webContents.getURL().includes('/renderer/index.html') &&
          !w.webContents.getURL().includes('view='),
      )!;
      const protocol = window.webContents.session.protocol;
      protocol.unhandle('urchin');
      protocol.handle('urchin', (req) => {
        return new URL(req.url).hostname === 'mail-content'
          ? new Response(content, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
              },
            })
          : new Response('', { status: 404 });
      });
      const account = {
        id: '00000000-0000-4000-8000-000000000001',
        name: 'Fixture',
        email: 'fixture@example.invalid',
        imapHost: 'offline.invalid',
        imapPort: 993,
        imapSecure: true,
        hasPassword: true,
        createdAt: 1,
      };
      const handlers: Record<string, unknown> = {
        'mail.account.list': { accounts: [account] },
        'mail.folder.list': {
          folders: [
            { path: 'INBOX', name: 'INBOX', delimiter: '/', flags: [], exists: 1, unseen: 0 },
          ],
          fromCache: true,
        },
        'mail.message.list': {
          messages: [
            {
              uid: 1,
              folder: 'INBOX',
              flags: ['\\Seen'],
              envelope: {
                subject: 'HTML 链接验收',
                from: account.email,
                to: [],
                date: '',
                size: 100,
              },
            },
          ],
          total: 1,
          fromCache: true,
        },
        'mail.message.fetch': {
          uid: 1,
          contentUrl: 'urchin://mail-content/00000000-0000-4000-8000-000000000002',
          attachments: [],
        },
      };
      for (const [channel, value] of Object.entries(handlers)) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => value);
      }
    }, html);
    const source = await main.evaluate(async () => {
      const owner = (await window.urchin.invoke('window.getCurrent', {})) as { windowId: number };
      const { tab } = (await window.urchin.invoke('tab.create', {
        windowId: owner.windowId,
        url: 'urchin://mail',
        active: true,
        workspaceId: 'default',
        paneId: 'left',
      })) as { tab: TabRow };
      return { tab, windowId: owner.windowId };
    });
    const list = () =>
      main.evaluate(
        async (id) =>
          ((await window.urchin.invoke('tab.list', { windowId: id })) as { tabs: TabRow[] }).tabs,
        source.windowId,
      );
    const selectMail = async () => {
      await main.evaluate(
        (id) => window.urchin.invoke('tab.setActive', { tabId: id }),
        source.tab.id,
      );
      await main.getByRole('button', { name: /HTML 链接验收/ }).click();
      await expect(main.locator('iframe[title="邮件内容"]')).toHaveAttribute(
        'name',
        `urchin-mail-tab-${source.tab.id}`,
      );
    };
    for (const [label, path] of [
      ['普通链接', '/plain'],
      ['新窗口链接', '/blank?a=1&b=2'],
      ['命名链接', '/named'],
      ['顶层链接', '/top'],
    ]) {
      await selectMail();
      await expect(main.frameLocator('iframe[title="邮件内容"]').locator('body')).toContainText(
        'HTML mail fixture',
        { timeout: 5000 },
      );
      const before = (await list()).length;
      await main
        .frameLocator('iframe[title="邮件内容"]')
        .getByRole('link', { name: label, exact: true })
        .click();
      await expect.poll(list).toContainEqual(
        expect.objectContaining({
          url: base + path!,
          workspaceId: 'default',
          paneId: 'left',
          active: true,
        }),
      );
      expect((await list()).length).toBe(before + 1);
      expect((await list()).find((t) => t.id === source.tab.id)?.url).toMatch(
        /^urchin:\/\/mail\/?$/,
      );
    }
    await selectMail();
    const iframe = main.locator('iframe[title="邮件内容"]');
    await expect(iframe).toHaveAttribute('sandbox', '');
    const before = (await list()).length;
    await main
      .frameLocator('iframe[title="邮件内容"]')
      .getByRole('link', { name: '本地链接' })
      .click();
    await expect(iframe).toHaveAttribute('src', /urchin:\/\/mail-content\//);
    expect((await list()).length).toBe(before);
    expect(
      await main
        .frameLocator('iframe[title="邮件内容"]')
        .locator('body')
        .evaluate(() => {
          try {
            void window.top!.document;
            return false;
          } catch {
            return true;
          }
        }),
    ).toBe(true);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
