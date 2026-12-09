// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { EryaModelSettingsStore } from '../../src/main/erya/model-settings';
import { EryaNetworkModel } from '../../src/main/erya/network-model';
import type { SecretStore } from '../../src/main/storage/types';
import { EryaPrototypeRuntime } from '../../src/main/erya/runtime';
import { createEryaPrototype } from '../helpers/erya-prototype';
const input = {
  goal: 'Read the selected page',
  contextRefs: [
    {
      resourceType: 'tab' as const,
      resourceId: 'tab',
      scope: 'workspace' as const,
      resourceRevision: 'nav-1',
    },
  ],
};
const plan = {
  schemaVersion: 1,
  steps: [{ toolId: 'page.read', toolVersion: 1, arguments: { resource: input.contextRefs[0] } }],
};
const result = () => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
});
function storage() {
  const records = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const secretStore: SecretStore = {
    get: (n) => Promise.resolve(secrets.get(n) ?? null),
    set: (n, v) => {
      secrets.set(n, v);
      return Promise.resolve();
    },
    delete: (n) => {
      secrets.delete(n);
      return Promise.resolve();
    },
    has: (n) => secrets.has(n),
  };
  const settings = new EryaModelSettingsStore(
    {
      get: <T>(n: string) => (records.get(n) ?? null) as T | null,
      set: <T>(n: string, v: T) => {
        records.set(n, v);
      },
    },
    secretStore,
  );
  return { records, secrets, secretStore, settings };
}
async function fixture(
  handler?: (req: IncomingMessage, res: ServerResponse) => void,
  protocol?: 'responses',
) {
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    if (handler) handler(req, res);
    else {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(result()));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('fixture');
  const s = storage();
  const config = {
    endpoint: `http://127.0.0.1:${addr.port}/v1/`,
    model: 'fixture-model',
    ...(protocol ? { protocol } : {}),
    allowLoopbackHttp: true,
    maxOutputTokens: 128,
    timeoutMs: 300,
  };
  await s.settings.save(config, 'synthetic-key', null);
  const confirm = vi.fn().mockResolvedValue(() => true);
  const usage = vi.fn();
  const model = new EryaNetworkModel({ settings: s.settings, confirm, recordUsage: usage });
  return {
    ...s,
    config,
    model,
    confirm,
    usage,
    requests: () => requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    },
  };
}
describe('Erya isolated model configuration', () => {
  it('rechecks CAS after asynchronous secret storage and never publishes a stale target', async () => {
    const s = storage();
    const settings = {
      endpoint: 'https://example.invalid/v1/',
      model: 'm',
      allowLoopbackHttp: false,
      maxOutputTokens: 128,
      timeoutMs: 1000,
    };
    const first = await s.settings.save(settings, 'first-key', null);
    const persist = s.secretStore.set;
    s.secretStore.set = async (name, value) => {
      await persist(name, value);
      s.records.set('erya.model', { ...first, revision: '00000000-0000-4000-8000-000000000099' });
    };
    await expect(
      s.settings.save({ ...settings, model: 'stale' }, 'second-key', first.revision),
    ).rejects.toThrow('REVISION_CONFLICT');
    expect(s.settings.read()?.settings.model).toBe('m');
  });
  it('keeps credentials out of ordinary settings and uses only its own namespace', async () => {
    const s = storage();
    s.secrets.set('settings/pi_apiKey', 'pi-secret');
    expect(s.settings.read()).toBeNull();
    const cfg = await s.settings.save(
      {
        endpoint: 'https://example.invalid/v1/',
        model: 'selected',
        allowLoopbackHttp: false,
        maxOutputTokens: 128,
        timeoutMs: 1000,
      },
      'erya-secret',
      null,
    );
    expect(JSON.stringify([...s.records])).not.toContain('secret');
    expect([...s.secrets.keys()]).toContain('erya/model-' + cfg.revision);
    expect(await s.settings.credential(cfg.revision)).toBe('erya-secret');
    await expect(s.settings.save(cfg.settings, 'replacement', null)).rejects.toThrow(
      'REVISION_CONFLICT',
    );
  });
  it.each([
    'http://example.invalid/v1/',
    'http://localhost/v1/',
    'https://user:pass@example.invalid/v1/',
    'https://example.invalid/v1/?token=x',
    'https://example.invalid/v1/#x',
    'https://example.invalid/v1',
  ])('rejects unsafe or ambiguous endpoint %s', async (endpoint) => {
    const s = storage();
    await expect(
      s.settings.save(
        { endpoint, model: 'm', allowLoopbackHttp: false, maxOutputTokens: 128, timeoutMs: 1000 },
        'key',
        null,
      ),
    ).rejects.toThrow();
    expect(s.secrets.size).toBe(0);
  });
  it('does not publish a config after secret persistence failure', async () => {
    const s = storage();
    s.secretStore.set = vi.fn().mockRejectedValue(Error('encrypt unavailable'));
    await expect(
      s.settings.save(
        {
          endpoint: 'https://example.invalid/v1/',
          model: 'm',
          allowLoopbackHttp: false,
          maxOutputTokens: 128,
          timeoutMs: 1000,
        },
        'key',
        null,
      ),
    ).rejects.toThrow();
    expect(s.settings.read()).toBeNull();
  });
});
describe('Erya bounded network planning over real HTTP', () => {
  it('rechecks host authorization after confirmation and refuses dispatch if it was revoked', async () => {
    const f = await fixture();
    try {
      let checks = 0;
      await expect(
        f.model.plan(input, new AbortController().signal, () => {
          if (++checks > 1) throw Error('REVOKED');
        }),
      ).rejects.toThrow('MODEL_REQUEST_FAILED');
      expect(f.requests()).toBe(0);
    } finally {
      await f.close();
    }
  });
  it('rejects page URLs containing credentials before requesting outbound confirmation', async () => {
    const f = await fixture();
    try {
      const confirm = vi.fn();
      const model = new EryaNetworkModel({
        settings: f.settings,
        confirm,
        recordUsage: vi.fn(),
        pageContext: () => ({ title: 'page', url: 'https://user:private@example.invalid/' }),
      });
      await expect(model.plan(input, new AbortController().signal)).rejects.toThrow(
        'MODEL_REQUEST_FAILED',
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(f.requests()).toBe(0);
    } finally {
      await f.close();
    }
  });
  it('binds explicit confirmation to the exact payload, target and config, and records usage', async () => {
    let body = '';
    let auth = '';
    let path = '';
    const f = await fixture((req, res) => {
      auth = req.headers.authorization ?? '';
      path = req.url ?? '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(result()));
      });
    });
    try {
      expect(await f.model.plan(input, new AbortController().signal)).toEqual(plan);
      const ticket = f.confirm.mock.calls[0]![0] as { body: string; payloadHash: string };
      expect(ticket.body).toBe(body);
      expect(ticket.payloadHash).toBe(createHash('sha256').update(body).digest('hex'));
      expect(auth).toBe('Bearer synthetic-key');
      expect(path).toBe('/v1/chat/completions');
      expect(body).not.toContain('synthetic-key');
      expect(body).not.toContain('pi-secret');
      expect(f.usage).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: 30 }));
      expect(f.requests()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it('uses the Responses endpoint and normalized body when the provider selects that protocol', async () => {
    let path = '';
    let body = '';
    const f = await fixture((req, res) => {
      path = req.url ?? '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            status: 'completed',
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: JSON.stringify(plan) }],
              },
            ],
            usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
          }),
        );
      });
    }, 'responses');
    try {
      expect(await f.model.plan(input, new AbortController().signal)).toEqual(plan);
      expect(path).toBe('/v1/responses');
      const sent = JSON.parse(body) as {
        instructions: string;
        text: unknown;
        max_output_tokens: number;
      };
      expect(sent.instructions).toContain('toolId');
      expect(sent.text).toEqual({ format: { type: 'json_object' } });
      expect(sent.max_output_tokens).toBe(128);
      expect(sent).not.toHaveProperty('messages');
      expect(f.usage).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: 30 }));
    } finally {
      await f.close();
    }
  });
  it('states the exact step field names so real models need not guess the plan contract', async () => {
    // 2026-12-03 真实云模型验证发现：原文只写 {"schemaVersion":1,"steps":[...]}，
    // 未给出步骤字段名，真实模型（DeepSeek V4.1）自行猜成 tool / version，被
    // modelPlanSchema 拒绝后只暴露 MODEL_REQUEST_FAILED。
    const f = await fixture();
    try {
      await f.model.plan(input, new AbortController().signal);
      const ticket = f.confirm.mock.calls[0]![0] as { body: string };
      // 正文是 JSON 序列化后的字符串，字段名带转义引号，按裸名断言即可
      expect(ticket.body).toContain('toolId');
      expect(ticket.body).toContain('toolVersion');
      expect(ticket.body).toContain('verbatim copy of one supplied contextRef');
    } finally {
      await f.close();
    }
  });
  it.each(['deny', 'revoke', 'change', 'abort'] as const)(
    'makes zero requests when confirmation fails: %s',
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      try {
        f.confirm.mockImplementation(async () => {
          if (kind === 'change')
            await f.settings.save(
              { ...f.config, model: 'changed' },
              'new-key',
              f.settings.read()!.revision,
            );
          if (kind === 'abort') controller.abort();
          return kind === 'deny' ? null : () => kind !== 'revoke';
        });
        await expect(f.model.plan(input, controller.signal)).rejects.toThrow();
        expect(f.requests()).toBe(0);
      } finally {
        await f.close();
      }
    },
  );
  it.each([
    'redirect',
    'oversize',
    'malformed',
    'tool',
    'scope',
    'usage',
    'truncated',
    'status',
  ] as const)('fails closed without retry for %s', async (kind) => {
    const f = await fixture((_req, res) => {
      res.setHeader('content-type', 'application/json');
      const output = result();
      if (kind === 'redirect') {
        res.writeHead(302, { location: '/other' });
        res.end();
        return;
      }
      if (kind === 'status') {
        res.statusCode = 401;
        res.end('private provider error');
        return;
      }
      if (kind === 'oversize') {
        res.write('x'.repeat(140000));
        res.end();
        return;
      }
      if (kind === 'malformed') {
        res.end('private invalid JSON');
        return;
      }
      if (kind === 'tool')
        output.choices[0]!.message.content = JSON.stringify({
          schemaVersion: 1,
          steps: [{ toolId: 'shell.exec' }],
        });
      if (kind === 'scope')
        output.choices[0]!.message.content = JSON.stringify({
          ...plan,
          steps: [
            {
              ...plan.steps[0],
              arguments: { resource: { ...input.contextRefs[0], resourceId: 'foreign' } },
            },
          ],
        });
      if (kind === 'usage') output.usage.total_tokens = 99;
      if (kind === 'truncated') output.choices[0]!.finish_reason = 'length';
      res.end(JSON.stringify(output));
    });
    try {
      await expect(f.model.plan(input, new AbortController().signal)).rejects.toThrow(
        'MODEL_REQUEST_FAILED',
      );
      expect(f.requests()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it.each(['cancel', 'timeout'] as const)('aborts an in-flight response for %s', async (kind) => {
    let arrived!: () => void;
    const ready = new Promise<void>((r) => {
      arrived = r;
    });
    const f = await fixture((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.write('{');
      arrived();
    });
    try {
      const c = new AbortController();
      const pending = f.model.plan(input, c.signal);
      const assertion = expect(pending).rejects.toThrow(
        kind === 'cancel' ? 'CANCELLED' : 'MODEL_REQUEST_FAILED',
      );
      await ready;
      if (kind === 'cancel') c.abort();
      await assertion;
      expect(f.requests()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it('feeds the actual runtime without allowing a model to execute a domain action', async () => {
    const s = createEryaPrototype();
    const f = await fixture((_req, res) => {
      const output = result();
      output.choices[0]!.message.content = JSON.stringify({
        schemaVersion: 1,
        steps: [
          plan.steps[0],
          {
            toolId: 'bookmark.create',
            toolVersion: 1,
            arguments: {
              resource: s.folder,
              title: 'Network proposed bookmark',
              url: 'https://example.invalid/',
            },
          },
        ],
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(output));
    });
    try {
      const runtime = new EryaPrototypeRuntime({
        resolveUi: (sender) =>
          typeof sender === 'object' && sender !== null ? s.senders.get(sender) : undefined,
        domains: s.domains,
        model: f.model,
        now: () => 1000,
      });
      const ui = runtime.bindUi(s.sender);
      const g = runtime.createGrant(
        ui,
        s.request({
          level: 'L2',
          tools: ['page.read', 'bookmark.create'],
          resources: [s.page, s.folder],
          maxToolCalls: 2,
          expiresAt: 9000,
          idempotencyKey: 'network-grant',
        }),
      );
      const task = runtime.createTask(
        ui,
        s.request({
          goal: input.goal,
          contextRefs: [s.page, s.folder],
          grantIds: [g.grantId],
          budget: { maxToolCalls: 2, maxModelCalls: 1 },
          idempotencyKey: 'network-task',
        }),
      );
      const planned = await runtime.plan(ui, task.id, task.revision);
      expect(planned.state).toBe('running');
      expect(s.readCalls()).toBe(0);
      expect(s.calls()).toBe(0);
      const read = await runtime.runNext(ui, planned.id, planned.revision);
      const waiting = await runtime.runNext(ui, read.id, read.revision);
      expect(waiting.state).toBe('awaiting_approval');
      expect(s.readCalls()).toBe(1);
      expect(s.calls()).toBe(0);
      const approval = waiting.steps[1]!.approval!;
      const approved = runtime.decide(
        ui,
        s.request({
          approvalId: approval.id,
          expectedRevision: approval.revision,
          decision: 'approve',
          idempotencyKey: 'network-approval',
        }),
      );
      const done = await runtime.runNext(ui, approved.id, approved.revision);
      expect(done.state).toBe('completed');
      expect(s.calls()).toBe(1);
    } finally {
      await f.close();
    }
  });
});
