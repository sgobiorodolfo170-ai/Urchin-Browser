// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  EryaChatSession,
  type EryaConversationPersistence,
} from '../../src/main/erya/chat-session';
import type {
  ConversationRecord,
  ConversationState,
} from '../../src/main/erya/conversation-contract';
import { EryaModelSettingsStore } from '../../src/main/erya/model-settings';
import { EryaOutboundGate } from '../../src/main/erya/outbound-gate';
async function fixture(persistence?: EryaConversationPersistence, protocol?: 'responses') {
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
    headers: string[] = [],
    paths: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      bodies.push(body);
      headers.push(req.headers.authorization ?? '');
      paths.push(req.url ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          protocol === 'responses'
            ? {
                status: 'completed',
                output: [
                  {
                    type: 'message',
                    content: [{ type: 'output_text', text: '普通对话回复' }],
                  },
                ],
                usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
              }
            : {
                choices: [{ message: { content: '普通对话回复' } }],
                usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
              },
        ),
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
    ...(protocol ? { protocol } : {}),
  };
  await store.save(settings, 'synthetic-key', null);
  const gate = new EryaOutboundGate(),
    usage = vi.fn(),
    chat = new EryaChatSession(store, gate, usage, undefined, persistence);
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
    paths,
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
  it('persists separate conversations and restores their isolated context', async () => {
    const records = new Map<string, ConversationRecord>();
    const persistence: EryaConversationPersistence = {
      list: () =>
        Promise.resolve(
          [...records.values()]
            .map((record) => ({
              id: record.state.id,
              title: record.state.title,
              createdAt: record.state.createdAt,
              updatedAt: record.state.updatedAt,
              messageCount: record.state.messages.length,
              revision: record.revision,
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt),
        ),
      ensure: (id) => {
        const existing = [...records.values()].sort(
          (a, b) => b.state.updatedAt - a.state.updatedAt,
        )[0];
        if (existing) return Promise.resolve(existing);
        const now = Date.now();
        const record: ConversationRecord = {
          id,
          revision: 1,
          state: { id, title: '新会话', createdAt: now, updatedAt: now, messages: [] },
        };
        records.set(id, record);
        return Promise.resolve(record);
      },
      create: (id) => {
        const now = Date.now();
        const record: ConversationRecord = {
          id,
          revision: 1,
          state: { id, title: '新会话', createdAt: now, updatedAt: now, messages: [] },
        };
        records.set(id, record);
        return Promise.resolve(record);
      },
      load: (id) => Promise.resolve(records.get(id) ?? null),
      save: (id, expectedRevision, state: ConversationState) => {
        const prior = records.get(id);
        if (prior?.revision !== expectedRevision) throw Error('REVISION_CONFLICT');
        const record = { id, revision: expectedRevision + 1, state };
        records.set(id, record);
        return Promise.resolve(record);
      },
      remove: (id) => {
        records.delete(id);
        return Promise.resolve();
      },
      setPinned: () => Promise.resolve(),
    };
    const f = await fixture(persistence);
    try {
      await f.chat.ready();
      const firstId = f.chat.activeSessionId!;
      await f.chat.start('第一会话问题', randomUUID(), () => true);
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      const second = await f.chat.createSession();
      expect(second.id).not.toBe(firstId);
      expect(f.chat.messages).toEqual([]);
      await f.chat.start('第二会话问题', randomUUID(), () => true);
      expect(f.gate.pending?.body).toContain('第二会话问题');
      expect(f.gate.pending?.body).not.toContain('第一会话问题');
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      await f.chat.selectSession(firstId);
      expect(f.chat.messages.map((message) => message.prompt)).toEqual(['第一会话问题']);
      await expect(f.chat.selectSession(randomUUID())).rejects.toThrow('VALIDATION');
      expect((await f.chat.listSummaries()).map((item) => item.messageCount).sort()).toEqual([
        1, 1,
      ]);
    } finally {
      await f.close();
    }
  });
  it('uses the Responses endpoint and body when the provider selects that protocol', async () => {
    const f = await fixture(undefined, 'responses');
    try {
      await f.chat.start('协议问题', randomUUID(), () => true);
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      expect(f.chat.messages[0]?.response).toBe('普通对话回复');
      expect(f.paths).toEqual(['/v1/responses']);
      const body = JSON.parse(f.bodies[0]!) as {
        instructions: string;
        input: unknown;
        max_output_tokens: number;
      };
      expect(body.instructions).toEqual(expect.any(String));
      expect(body.instructions.length).toBeGreaterThan(0);
      expect(body.input).toEqual([{ role: 'user', content: '协议问题' }]);
      expect(body.max_output_tokens).toBe(1024);
      expect(body).not.toHaveProperty('messages');
      expect(f.usage).toHaveBeenCalledWith(10);
    } finally {
      await f.close();
    }
  });
  it('cancels a persisted send during initialization without creating an outbound request', async () => {
    const id = randomUUID(),
      now = Date.now();
    const record: ConversationRecord = {
      id,
      revision: 1,
      state: { id, title: '新会话', createdAt: now, updatedAt: now, messages: [] },
    };
    let finishEnsure!: (value: ConversationRecord) => void;
    const persistence: EryaConversationPersistence = {
      list: () => Promise.resolve([]),
      ensure: () =>
        new Promise<ConversationRecord>((resolve) => {
          finishEnsure = resolve;
        }),
      create: () => Promise.resolve(record),
      load: () => Promise.resolve(record),
      save: () => Promise.resolve(record),
      remove: () => Promise.resolve(),
      setPinned: () => Promise.resolve(),
    };
    const f = await fixture(persistence);
    try {
      const pending = f.chat.start('初始化中取消', randomUUID(), () => true);
      f.chat.abort();
      finishEnsure(record);
      await expect(pending).rejects.toThrow('STATE');
      expect(f.chat.busy).toBe(false);
      expect(f.chat.messages).toEqual([]);
      expect(f.gate.pending).toBeNull();
      expect(f.bodies).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it('does not launch the model when a persisted send is cancelled during its initial save', async () => {
    const id = randomUUID(),
      now = Date.now();
    const record: ConversationRecord = {
      id,
      revision: 1,
      state: { id, title: '新会话', createdAt: now, updatedAt: now, messages: [] },
    };
    let finishSave!: (value: ConversationRecord) => void;
    let firstState!: ConversationState;
    let saves = 0;
    const persistence: EryaConversationPersistence = {
      list: () => Promise.resolve([]),
      ensure: () => Promise.resolve(record),
      create: () => Promise.resolve(record),
      load: () => Promise.resolve(record),
      save: (_id, expectedRevision, state) => {
        saves++;
        if (saves === 1) {
          firstState = state;
          return new Promise<ConversationRecord>((resolve) => {
            finishSave = resolve;
          });
        }
        return Promise.resolve({ id, revision: expectedRevision + 1, state });
      },
      remove: () => Promise.resolve(),
      setPinned: () => Promise.resolve(),
    };
    const f = await fixture(persistence);
    try {
      const pending = f.chat.start('保存中取消', randomUUID(), () => true);
      await vi.waitFor(() => expect(saves).toBe(1));
      f.chat.abort();
      finishSave({ id, revision: 2, state: firstState });
      await pending;
      await vi.waitFor(() => expect(f.chat.busy).toBe(false));
      expect(f.chat.messages[0]?.state).toBe('cancelled');
      expect(f.gate.pending).toBeNull();
      expect(f.bodies).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it('includes attachment contents in the approved model payload and idempotency identity', async () => {
    const f = await fixture();
    try {
      const key = randomUUID();
      const attachments = [
        { name: 'screen.png', kind: 'image' as const, content: 'data:image/png;base64,ZmFrZQ==' },
        { name: 'note.txt', kind: 'text' as const, content: '附件资料' },
      ];
      void f.chat.start('分析附件', key, () => true, undefined, attachments);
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
      void f.chat.start('你好', key, () => true);
      expect(f.bodies).toHaveLength(0);
      expect(f.gate.pending?.body).toContain('你好');
      expect(f.gate.pending?.body).not.toContain('contextRefs');
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      expect(f.chat.messages[0]?.response).toBe('普通对话回复');
      expect(f.headers).toEqual(['Bearer synthetic-key']);
      expect(f.bodies[0]).not.toContain('synthetic-key');
      expect(f.usage).toHaveBeenCalledWith(10);
      void f.chat.start('你好', key, () => true);
      expect(f.bodies).toHaveLength(1);
      expect(() => f.chat.start('改过的输入', key, () => true)).toThrow('IDEMPOTENCY_CONFLICT');
      void f.chat.start('继续解释', randomUUID(), () => true);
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
      void f.chat.start('不要发送', randomUUID(), () => true);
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
      void f.chat.start('旧配置', randomUUID(), () => true);
      await f.store.save(f.settings, 'replacement', f.store.read()!.revision);
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('cancelled'));
      expect(f.bodies).toHaveLength(0);
      let live = true;
      void f.chat.start('旧窗口', randomUUID(), () => live);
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
      void f.chat.start('new question', randomUUID(), () => true);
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
      void f.chat.start('关闭', randomUUID(), () => true);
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
  it('asks about selected text with the Q&A prompt and keeps ask history separate from plain chat', async () => {
    const f = await fixture();
    const decide = (approve: boolean) =>
      f.gate.decide(f.gate.pending!.ticketId, f.gate.pending!.payloadHash, approve);
    try {
      // 对照：先完成一轮普通对话
      void f.chat.start('你好', randomUUID(), () => true);
      f.approve();
      await vi.waitFor(() => expect(f.chat.messages[0]?.state).toBe('completed'));
      // 问答：确认外发前不发请求；票据 purpose 为 ask，正文为问答专用系统提示词且无工具
      void f.chat.start('HTTP', randomUUID(), () => true, undefined, [], 'ask');
      expect(f.bodies).toHaveLength(1);
      expect(f.gate.pending?.purpose).toBe('ask');
      const askBody = f.gate.pending!.body;
      expect(askBody).toContain('问二丫');
      expect(askBody).toContain('"content":"HTTP"');
      expect(askBody).not.toContain('你好');
      expect(askBody).not.toContain('"tools"');
      decide(true);
      await vi.waitFor(() => expect(f.chat.messages[1]?.state).toBe('completed'));
      expect(f.bodies[1]).toBe(askBody);
      // 第二次问答只携带同轨道的上一问，不携带普通对话
      void f.chat.start('TLS', randomUUID(), () => true, undefined, [], 'ask');
      expect(f.gate.pending?.body).toContain('"content":"HTTP"');
      expect(f.gate.pending?.body).toContain('"content":"TLS"');
      expect(f.gate.pending?.body).not.toContain('"content":"你好"');
      decide(false);
      await vi.waitFor(() => expect(f.chat.messages[2]?.state).toBe('cancelled'));
      await vi.waitFor(() => expect(f.chat.busy).toBe(false));
      // 普通对话的历史也不混入问答轮次
      void f.chat.start('继续聊', randomUUID(), () => true);
      expect(f.gate.pending?.purpose).toBe('chat');
      expect(f.gate.pending?.body).toContain('"content":"你好"');
      expect(f.gate.pending?.body).not.toContain('"content":"HTTP"');
    } finally {
      await f.close();
    }
  });
});
