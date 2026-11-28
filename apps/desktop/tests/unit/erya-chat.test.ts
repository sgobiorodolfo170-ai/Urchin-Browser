// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { EryaChatSession } from '../../src/main/erya/chat-session';
import { EryaModelSettingsStore } from '../../src/main/erya/model-settings';
import { EryaOutboundGate } from '../../src/main/erya/outbound-gate';
async function fixture() {
  const records = new Map<string, unknown>(),
    secrets = new Map<string, string>();
  const store = new EryaModelSettingsStore(
    {
      get: <T>(k: string) => (records.get(k) ?? null) as T | null,
      set: (k, v) => {
        records.set(k, v);
      },
    },
    {
      get: (k) => Promise.resolve(secrets.get(k) ?? null),
      set: (k, v) => {
        secrets.set(k, v);
        return Promise.resolve();
      },
      delete: (k) => {
        secrets.delete(k);
        return Promise.resolve();
      },
      has: (k) => secrets.has(k),
    },
  );
  const bodies: string[] = [],
    headers: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      bodies.push(body);
      headers.push(req.headers.authorization ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '普通对话回复' } }],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('server');
  const settings = {
    endpoint: `http://127.0.0.1:${address.port}/v1/`,
    model: 'chat-model',
    allowLoopbackHttp: true,
    maxOutputTokens: 1024,
    timeoutMs: 2000,
  };
  await store.save(settings, 'synthetic-key', null);
  const gate = new EryaOutboundGate(),
    usage = vi.fn(),
    chat = new EryaChatSession(store, gate, usage);
  const approve = () => {
    expect(gate.pending?.purpose).toBe('chat');
    gate.decide(gate.pending!.ticketId, gate.pending!.payloadHash, true);
  };
  return {
    chat,
    gate,
    store,
    settings,
    bodies,
    headers,
    usage,
    approve,
    close: async () => {
      chat.abort();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
describe('二丫普通对话', () => {
  it('includes attachment contents in the approved model payload and idempotency identity', async () => {
    const f = await fixture();
    try {
      const key = randomUUID();
      const attachments = [
        { name: 'screen.png', kind: 'image' as const, content: 'data:image/png;base64,ZmFrZQ==' },
        { name: 'note.txt', kind: 'text' as const, content: '附件资料' },
      ];
      f.chat.start('分析附件', key, () => true, undefined, attachments);
      expect(f.gate.pending?.body).toContain('image_url');
      expect(f.gate.pending?.body).toContain('附件资料');
      expect(f.bodies).toHaveLength(0);
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      expect(f.bodies[0]).toContain('data:image/png;base64,ZmFrZQ==');
      expect(() => f.chat.start('分析附件', key, () => true, undefined, [])).toThrow(
        'IDEMPOTENCY_CONFLICT',
      );
    } finally {
      await f.close();
    }
  });
  it('sends a plain prompt with no page or write target only after exact outbound approval', async () => {
    const f = await fixture();
    try {
      const key = randomUUID();
      f.chat.start('你好', key, () => true);
      expect(f.bodies).toHaveLength(0);
      expect(f.gate.pending?.body).toContain('你好');
      expect(f.gate.pending?.body).not.toContain('contextRefs');
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      expect(f.chat.messages[0]?.response).toBe('普通对话回复');
      expect(f.headers).toEqual(['Bearer synthetic-key']);
      expect(f.bodies[0]).not.toContain('synthetic-key');
      expect(f.usage).toHaveBeenCalledWith(10);
      f.chat.start('你好', key, () => true);
      expect(f.bodies).toHaveLength(1);
      expect(() => f.chat.start('改过的输入', key, () => true)).toThrow('IDEMPOTENCY_CONFLICT');
      f.chat.start('继续解释', randomUUID(), () => true);
      expect(f.gate.pending?.body).toContain('普通对话回复');
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[1]?.state).toBe('completed'));
    } finally {
      await f.close();
    }
  });
  it('does not send denied content and prevents a second pending request', async () => {
    const f = await fixture();
    try {
      f.chat.start('不要发送', randomUUID(), () => true);
      expect(() => f.chat.start('并发', randomUUID(), () => true)).toThrow('STATE');
      f.gate.decide(f.gate.pending!.ticketId, f.gate.pending!.payloadHash, false);
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('cancelled'));
      expect(f.bodies).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it('invalidates consent after changing model settings or losing the owner', async () => {
    const f = await fixture();
    try {
      f.chat.start('旧配置', randomUUID(), () => true);
      await f.store.save(f.settings, 'replacement', f.store.read()!.revision);
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('cancelled'));
      expect(f.bodies).toHaveLength(0);
      let live = true;
      f.chat.start('旧窗口', randomUUID(), () => live);
      live = false;
      await vi.waitFor(() => expect(f.chat.messages[1]?.state).toBe('cancelled'));
      expect(f.bodies).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it('retains earlier turns beyond 32 while sending only the recent four completed turns', async () => {
    const f = await fixture();
    try {
      for (let i = 0; i < 40; i++)
        f.chat.messages.push({
          id: randomUUID(),
          prompt: 'question-' + i,
          response: 'answer-' + i,
          state: 'completed',
        });
      f.chat.start('new question', randomUUID(), () => true);
      expect(f.chat.messages).toHaveLength(41);
      expect(f.chat.messages[0]?.prompt).toBe('question-0');
      expect(f.gate.pending?.body).toContain('question-36');
      expect(f.gate.pending?.body).not.toContain('question-35');
      f.chat.abort();
      await vi.waitFor(() => expect(f.chat.messages.at(-1)?.state).toBe('cancelled'));
    } finally {
      await f.close();
    }
  });
  it('refuses missing model setup and cancels safely on close', async () => {
    const f = await fixture();
    try {
      f.chat.start('关闭', randomUUID(), () => true);
      f.chat.abort();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('cancelled'));
      await f.store.saveCatalog({ providers: [], selection: null }, [], f.store.catalog().revision);
      expect(() => f.chat.start('未配置', randomUUID(), () => true)).toThrow(
        'MODEL_NOT_CONFIGURED',
      );
      expect(f.bodies).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
});
