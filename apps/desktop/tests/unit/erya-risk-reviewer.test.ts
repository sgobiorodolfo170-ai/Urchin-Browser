// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { EryaModelSettingsStore } from '../../src/main/erya/model-settings';
import { reviewEryaRisk } from '../../src/main/erya/risk-reviewer';
import type { EryaProposal } from '../../src/shared/erya-contract';

describe('二丫风险审核协议', () => {
  it('routes the independent review call through the Responses endpoint', async () => {
    let path = '';
    let body = '';
    const server = createServer((req, res) => {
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
                content: [
                  {
                    type: 'output_text',
                    text: JSON.stringify({ decision: 'approve', reason: '范围明确' }),
                  },
                ],
              },
            ],
            usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('server');
    const records = new Map<string, unknown>(),
      secrets = new Map<string, string>();
    const store = new EryaModelSettingsStore(
      {
        get: <T>(name: string) => (records.get(name) ?? null) as T | null,
        set: (name, value) => {
          records.set(name, value);
        },
      },
      {
        get: (name) => Promise.resolve(secrets.get(name) ?? null),
        set: (name, value) => {
          secrets.set(name, value);
          return Promise.resolve();
        },
        delete: (name) => {
          secrets.delete(name);
          return Promise.resolve();
        },
        has: (name) => secrets.has(name),
      },
    );
    await store.save(
      {
        endpoint: `http://127.0.0.1:${address.port}/v1/`,
        model: 'm',
        protocol: 'responses',
        allowLoopbackHttp: true,
        maxOutputTokens: 512,
        timeoutMs: 1000,
      },
      'synthetic-key',
      null,
    );
    try {
      const decision = await reviewEryaRisk(
        store,
        { toolId: 'page.read', toolVersion: 1, arguments: {} } as unknown as EryaProposal,
        'hash',
        () => true,
        {},
      );
      expect(decision).toEqual({ decision: 'approve', reason: '范围明确' });
      expect(path).toBe('/v1/responses');
      const sent = JSON.parse(body) as { text: unknown };
      expect(sent.text).toEqual({ format: { type: 'json_object' } });
      expect(sent).not.toHaveProperty('messages');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
