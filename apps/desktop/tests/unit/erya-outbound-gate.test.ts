// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EryaOutboundGate } from '../../src/main/erya/outbound-gate';
const request = {
  revision: 'revision',
  endpoint: 'https://example.invalid/v1/chat/completions',
  model: 'model',
  payloadHash: 'a'.repeat(64),
  bytes: 2,
  body: '{}',
};
describe('Erya transient outbound consent', () => {
  it('never approves automatically; consumes an exact ticket once', async () => {
    const g = new EryaOutboundGate(),
      c = new AbortController();
    const pending = g.confirm(request, c.signal, () => true);
    const t = g.pending!;
    expect(() => g.decide('foreign', t.payloadHash, true)).toThrow('REVISION_CONFLICT');
    expect(() => g.decide(t.ticketId, 'b'.repeat(64), true)).toThrow('REVISION_CONFLICT');
    g.decide(t.ticketId, t.payloadHash, true);
    const live = await pending;
    expect(live?.()).toBe(true);
    expect(g.pending).toBeNull();
    expect(() => g.decide(t.ticketId, t.payloadHash, true)).toThrow();
    g.invalidate();
    expect(live?.()).toBe(false);
  });
  it.each(['deny', 'abort', 'invalidate'] as const)(
    'resolves without authority after %s',
    async (kind) => {
      const g = new EryaOutboundGate(),
        c = new AbortController();
      const pending = g.confirm(request, c.signal, () => true);
      const t = g.pending!;
      if (kind === 'deny') g.decide(t.ticketId, t.payloadHash, false);
      if (kind === 'abort') c.abort();
      if (kind === 'invalidate') g.invalidate();
      expect(await pending).toBeNull();
      expect(g.pending).toBeNull();
    },
  );
  it('expires pending consent and does not restore it', async () => {
    vi.useFakeTimers();
    try {
      const g = new EryaOutboundGate();
      const p = g.confirm(request, new AbortController().signal, () => true);
      await vi.advanceTimersByTimeAsync(60000);
      expect(await p).toBeNull();
      expect(g.pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it('rechecks caller liveness after approval', async () => {
    let live = true;
    const g = new EryaOutboundGate();
    const p = g.confirm(request, new AbortController().signal, () => live);
    const t = g.pending!;
    g.decide(t.ticketId, t.payloadHash, true);
    const validate = await p;
    live = false;
    expect(validate?.()).toBe(false);
  });
});
