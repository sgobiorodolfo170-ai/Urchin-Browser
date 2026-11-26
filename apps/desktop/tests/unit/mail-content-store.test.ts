// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MailContentStore } from '../../src/main/mail/mail-content-store';
import { normalizeMailLinkTargets } from '../../src/main/mail/mail-html';
describe('mail content links for cached and translated HTML', () => {
  it('normalizes already cached HTML at the shared serving boundary', () => {
    const store = new MailContentStore();
    const token = store.put(
      '<p>Existing mail</p><a href="https://example.invalid/?a=1&amp;b=2" target="_blank">Open</a>',
    );
    expect(store.get(token)).toBe(
      '<p>Existing mail</p><a href="urchin://mail-link/#https://example.invalid/?a=1&amp;b=2" target="_self">Open</a>',
    );
  });
  it('does not double wrap prepared or translated links', () => {
    const html = normalizeMailLinkTargets('<a href="https://example.invalid/a#section">Open</a>');
    const store = new MailContentStore();
    expect(store.get(store.put(html))).toBe(html);
  });
});
