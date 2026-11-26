// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({
  validity: 123n,
  source: '',
  calls: [] as string[],
  sent: null as Record<string, unknown> | null,
}));
vi.mock('imapflow', () => ({
  ImapFlow: class {
    usable = true;
    mailbox = { uidValidity: h.validity };
    connect() {
      return Promise.resolve();
    }
    getMailboxLock() {
      this.mailbox.uidValidity = h.validity;
      h.calls.push('lock');
      return Promise.resolve({ release: () => h.calls.push('release') });
    }
    fetchOne() {
      h.calls.push('fetch');
      return Promise.resolve({ uid: 7, source: Buffer.from(h.source) });
    }
    messageFlagsAdd() {
      h.calls.push('mark-read');
      return Promise.resolve();
    }
  },
}));
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    verify: () => Promise.resolve(),
    sendMail: (p: Record<string, unknown>) => {
      h.sent = p;
      return Promise.resolve({
        messageId: p.messageId,
        accepted: ['recipient@example.invalid'],
        rejected: [],
      });
    },
    close: () => undefined,
  }),
}));
import { ImapClient } from '../../src/main/mail/imap-client';
import { SmtpClient } from '../../src/main/mail/smtp-client';
describe('mail collaboration wire identity and headers', () => {
  beforeEach(() => {
    h.validity = 123n;
    h.calls = [];
    h.sent = null;
    h.source =
      'Message-ID: <source@example.invalid>\r\nReferences: <previous@example.invalid>\r\nFrom: Author <author@example.invalid>\r\nTo: reader@example.invalid\r\nSubject: Synthetic\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nStable source facts.';
  });
  async function client() {
    const c = new ImapClient();
    await c.connect({
      host: '127.0.0.1',
      port: 143,
      secure: false,
      auth: { user: 'synthetic', pass: 'synthetic' },
    });
    return c;
  }
  it('verifies UIDVALIDITY and raw Message-ID under the same mailbox lock without marking read', async () => {
    const c = await client();
    const body = await c.fetchMessage('INBOX', 7, {
      uidValidity: '123',
      messageId: '<source@example.invalid>',
    });
    expect(body).toMatchObject({
      uid: 7,
      uidValidity: '123',
      messageId: '<source@example.invalid>',
      references: '<previous@example.invalid>',
    });
    expect(body.text).toContain('Stable source facts.');
    expect(h.calls).toEqual(['lock', 'fetch', 'release']);
  });
  it('rejects reused UID before fetching and releases lock', async () => {
    const c = await client();
    h.validity = 124n;
    await expect(
      c.fetchMessage('INBOX', 7, { uidValidity: '123', messageId: '<source@example.invalid>' }),
    ).rejects.toThrow('身份已变化');
    expect(h.calls).toEqual(['lock', 'release']);
  });
  it('rejects a different Message-ID without leaking its body', async () => {
    const c = await client();
    await expect(
      c.fetchMessage('INBOX', 7, { uidValidity: '123', messageId: '<different@example.invalid>' }),
    ).rejects.toThrow('身份已变化');
    expect(h.calls.at(-1)).toBe('release');
  });
  it('rejects oversized controlled MIME before parsing', async () => {
    const c = await client();
    h.source = 'x'.repeat(2 * 1024 * 1024 + 1);
    await expect(
      c.fetchMessage('INBOX', 7, { uidValidity: '123', messageId: '<source@example.invalid>' }),
    ).rejects.toThrow('2MiB');
    expect(h.calls.at(-1)).toBe('release');
  });
  it('uses original reply headers and predetermined outbound Message-ID and reports SMTP acceptance separately', async () => {
    const c = new SmtpClient();
    await c.connect({
      host: '127.0.0.1',
      port: 25,
      secure: false,
      auth: { user: 'synthetic', pass: 'synthetic' },
    });
    const result = await c.sendMailDetailed({
      from: 'sender@example.invalid',
      to: ['recipient@example.invalid'],
      subject: 'Synthetic',
      text: 'Approved text',
      inReplyTo: '<source@example.invalid>',
      references: '<previous@example.invalid> <source@example.invalid>',
      messageId: '<operation@urchin.local>',
    });
    expect(result).toEqual({
      messageId: '<operation@urchin.local>',
      accepted: ['recipient@example.invalid'],
      rejected: [],
    });
    expect(h.sent).toMatchObject({
      inReplyTo: '<source@example.invalid>',
      references: '<previous@example.invalid> <source@example.invalid>',
      messageId: '<operation@urchin.local>',
    });
  });
});
