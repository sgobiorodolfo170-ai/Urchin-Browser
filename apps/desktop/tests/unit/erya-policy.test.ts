// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createEryaPrototype } from '../helpers/erya-prototype';
import { EryaPolicy } from '../../src/main/erya/policy';
import { policyCatalog } from '../../src/main/erya/policy-catalog';
import { eryaChatTools } from '../../src/main/erya/chat-tools';
import { searchEryaWeb } from '../../src/main/erya/web-search';
import { assertEryaOutboundSafe } from '../../src/main/erya/outbound-safety';
import { webDebugRef, type EryaPolicyConfig } from '../../src/shared/erya-policy';
import type { EryaProposal } from '../../src/shared/erya-contract';

const ref = {
  resourceType: 'bookmark-folder' as const,
  resourceId: 'folder',
  resourceRevision: 'a'.repeat(64),
  scope: 'profile' as const,
};
const catalog = [{ category: 'bookmark-folder', label: 'Folder', resource: ref }];
const bookmark: EryaProposal = {
  toolId: 'bookmark.create',
  toolVersion: 1,
  arguments: { resource: ref, title: 'Example', url: 'https://example.org/' },
};
function grant(policy: EryaPolicy, overrides: Partial<EryaPolicyConfig> = {}) {
  return policy.update(
    {
      ...policy.snapshot().config,
      mode: 'autonomous',
      resources: [ref],
      ...overrides,
    },
    policy.revision(),
    catalog,
    'https://api.example/v1/',
  );
}
describe('二丫权限程序边界', () => {
  it('lists a separate web-debug grant for the current tab', () => {
    const catalog = policyCatalog(
      { page: { title: 'Page', revision: 'rev' }, folders: [] } as unknown as Parameters<
        typeof policyCatalog
      >[0],
      'tab-1',
    );
    expect(catalog).toContainEqual({
      category: 'web-debug',
      label: '调试当前网页：Page',
      resource: {
        resourceType: 'web-debug',
        resourceId: 'tab-1',
        resourceRevision: 'rev',
        scope: 'workspace',
      },
    });
  });
  it('rejects timeless grants without the current-policy gateway', () => {
    const standalone = createEryaPrototype();
    expect(() => standalone.grant({ expiresAt: null })).toThrow('VALIDATION');
  });
  it('starts with chat and empty scopes, and never advertises project tools in chat', () => {
    const policy = new EryaPolicy(null);
    expect(policy.snapshot().config).toMatchObject({
      mode: 'chat',
      resources: [],
      allowOutbound: true,
    });
    expect(() => policy.check([ref])).toThrow('PERMISSION_DENIED');
    expect(eryaChatTools('chat', true).map((t) => t.function.name)).toEqual(['search_web']);
    expect(eryaChatTools('read', true).map((t) => t.function.name)).not.toContain(
      'operate_project',
    );
  });
  it('keeps business object grants across versions, binds webpage versions and blocks read-mode writes', () => {
    const policy = new EryaPolicy(null);
    grant(policy, { mode: 'read' });
    policy.check([ref]);
    policy.check([{ ...ref, resourceRevision: 'b'.repeat(64) }]);
    const page = { ...ref, resourceType: 'tab' as const, scope: 'workspace' as const };
    const web = new EryaPolicy(null);
    web.update(
      { ...web.snapshot().config, mode: 'read', resources: [page] },
      web.revision(),
      [{ category: 'tab', label: 'page', resource: page }],
      null,
    );
    expect(() => web.check([{ ...page, resourceRevision: 'b'.repeat(64) }])).toThrow(
      'PERMISSION_DENIED',
    );
    expect(() => policy.tool(bookmark, [ref])).toThrow('PERMISSION_DENIED');
    for (const other of [
      { ...ref, resourceId: 'other' },
      { ...ref, scope: 'workspace' as const },
    ])
      expect(() => policy.check([other])).toThrow('PERMISSION_DENIED');
  });
  it('does not inherit newly added children and permits revoking stale references', () => {
    const policy = new EryaPolicy(null);
    grant(policy);
    expect(() => policy.check([{ ...ref, resourceId: 'new-child' }])).toThrow('PERMISSION_DENIED');
    const old = policy.revision();
    policy.update({ ...policy.snapshot().config, mode: 'chat' }, old, [], null);
    expect(policy.live(old)).toBe(false);
    expect(() => policy.check([ref])).toThrow('PERMISSION_DENIED');
  });
  it('retains grants across elapsed time and task changes until explicitly revoked', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const policy = new EryaPolicy(null);
      const snapshot = grant(policy);
      policy.begin('first');
      policy.check([ref], true);
      clock.mockReturnValue(1000 + 90 * 86400000);
      policy.begin('second');
      expect(policy.live(snapshot.revision)).toBe(true);
      policy.check([ref], true);
      expect(policy.snapshot().config).not.toHaveProperty('durationMinutes');
      expect(policy.snapshot().config).not.toHaveProperty('scope');
      expect(policy.snapshot()).not.toHaveProperty('expiresAt');
      expect(policy.snapshot()).not.toHaveProperty('used');
      grant(policy, { mode: 'read' });
      expect(policy.live(snapshot.revision)).toBe(false);
      expect(() => policy.check([ref], true)).toThrow('PERMISSION_DENIED');
      grant(policy, { mode: 'chat', resources: [] });
      expect(() => policy.check([ref])).toThrow('PERMISSION_DENIED');
    } finally {
      clock.mockRestore();
    }
  });
  it('keeps continuation budgets and renews them for a new task without reauthorization', () => {
    const policy = new EryaPolicy(null);
    const snapshot = grant(policy);
    policy.begin('first');
    for (let i = 0; i < 8; i++) policy.outbound('https://api.example/v1/', snapshot.revision);
    for (let i = 0; i < 16; i++) policy.consumeTool();
    policy.bindTask('runtime-task');
    policy.begin('first');
    expect(() => policy.outbound('https://api.example/v1/', snapshot.revision)).toThrow(
      'BUDGET_EXCEEDED',
    );
    expect(() => policy.tool(bookmark, [ref])).toThrow('BUDGET_EXCEEDED');
    policy.begin('second');
    expect(policy.snapshot()).toMatchObject({
      revision: snapshot.revision,
      modelCalls: 0,
      toolCalls: 0,
    });
    policy.outbound('https://api.example/v1/', snapshot.revision);
    policy.tool(bookmark, [ref]);
    policy.begin('runtime-task');
    expect(() => policy.outbound('https://api.example/v1/', snapshot.revision)).toThrow(
      'BUDGET_EXCEEDED',
    );
    expect(() => policy.tool(bookmark, [ref])).toThrow('BUDGET_EXCEEDED');
  });
  it('allows default model egress but requires explicit confirmation of a changed provider', () => {
    const policy = new EryaPolicy(null);
    const snapshot = grant(policy);
    policy.outbound('https://api.example/v1/', snapshot.revision);
    expect(() => policy.outbound('https://other.example/v1/', snapshot.revision)).toThrow(
      'PROVIDER_CONFIRMATION_REQUIRED',
    );
    grant(policy, { allowOutbound: false });
    expect(() => policy.outbound('https://api.example/v1/', policy.revision())).toThrow(
      'OUTBOUND_DENIED',
    );
  });
  it('caps model calls and tool calls independently', () => {
    const policy = new EryaPolicy(null);
    grant(policy);
    for (let i = 0; i < 8; i++) policy.outbound('https://api.example/v1/', policy.revision());
    expect(() => policy.outbound('https://api.example/v1/', policy.revision())).toThrow(
      'BUDGET_EXCEEDED',
    );
    for (let i = 0; i < 16; i++) {
      policy.tool(bookmark, [ref]);
      policy.consumeTool();
    }
    expect(() => policy.tool(bookmark, [ref])).toThrow('BUDGET_EXCEEDED');
  });
  it('runs routine bounded writes automatically and never calls the reviewer for them', async () => {
    const policy = new EryaPolicy(null);
    grant(policy);
    const reviewer = vi.fn();
    expect(await policy.automatic(bookmark, reviewer)).toBe(true);
    expect(reviewer).not.toHaveBeenCalled();
    expect(() =>
      policy.tool({ ...bookmark, toolId: 'shell.run' } as unknown as EryaProposal, [ref]),
    ).toThrow('PERMISSION_DENIED');
  });
  it.each(['web.upload', 'web.cdp'] as const)(
    'never auto-approves H web tool %s and does not call the reviewer',
    async (toolId) => {
      const policy = new EryaPolicy(null);
      const page = { ...ref, resourceType: 'tab' as const, scope: 'workspace' as const };
      const debug = toolId === 'web.cdp' ? webDebugRef(page) : null;
      policy.update(
        {
          ...policy.snapshot().config,
          mode: 'full',
          resources: debug ? [page, debug] : [page],
        },
        policy.revision(),
        [
          { category: 'tab', label: 'Page', resource: page },
          ...(debug ? [{ category: 'web-debug', label: 'Debug', resource: debug }] : []),
        ],
        null,
      );
      const captureId = '0f0e7d5a-6e4b-4b7f-8a2e-9f0a1b2c3d4e';
      const proposal: EryaProposal =
        toolId === 'web.cdp'
          ? {
              toolId,
              toolVersion: 1,
              arguments: {
                resource: page,
                captureId,
                method: 'DOM.getDocument',
                params: {},
                timeoutMs: 5000,
              },
            }
          : {
              toolId,
              toolVersion: 1,
              arguments: { resource: page, captureId, ref: 'el-abcdefgh' },
            };
      const reviewer = vi.fn();
      expect(await policy.automatic(proposal, reviewer)).toBe(false);
      expect(reviewer).not.toHaveBeenCalled();
    },
  );
  it('denies generic CDP when only the current tab is granted', () => {
    const policy = new EryaPolicy(null);
    const page = { ...ref, resourceType: 'tab' as const, scope: 'workspace' as const };
    policy.update(
      { ...policy.snapshot().config, mode: 'full', resources: [page] },
      policy.revision(),
      [{ category: 'tab', label: 'Page', resource: page }],
      null,
    );
    const proposal: EryaProposal = {
      toolId: 'web.cdp',
      toolVersion: 1,
      arguments: {
        resource: page,
        captureId: '0f0e7d5a-6e4b-4b7f-8a2e-9f0a1b2c3d4e',
        method: 'DOM.getDocument',
        params: {},
        timeoutMs: 5000,
      },
    };
    expect(() => policy.tool(proposal, [page])).toThrow('PERMISSION_DENIED');
  });
  it.each(['ask', 'deny', 'unavailable', 'revoked'] as const)(
    'fails closed on risk review: %s',
    async (kind) => {
      const policy = new EryaPolicy(null);
      const calendar = { ...ref, resourceType: 'calendar' as const };
      policy.update(
        { ...policy.snapshot().config, mode: 'autonomous', resources: [calendar] },
        policy.revision(),
        [{ category: 'calendar', label: 'Calendar', resource: calendar }],
        null,
      );
      const proposal: EryaProposal = {
        toolId: 'calendar_delete_event',
        toolVersion: 1,
        arguments: { resource: calendar, request: { eventId: 'event', expectedVersion: 1 } },
      };
      const run = policy.automatic(proposal, async () => {
        await Promise.resolve();
        if (kind === 'unavailable') throw Error('offline');
        if (kind === 'revoked')
          policy.update(
            { ...policy.snapshot().config, mode: 'chat', resources: [] },
            policy.revision(),
            [],
            null,
          );
        return { decision: kind === 'revoked' ? 'approve' : kind, reason: '需要核实删除范围' };
      });
      if (kind === 'deny' || kind === 'revoked')
        await expect(run).rejects.toThrow(
          kind === 'deny' ? 'PERMISSION_DENIED' : 'REVISION_CONFLICT',
        );
      else {
        expect(await run).toBe(false);
        expect(policy.snapshot().review?.decision).toBe('ask');
      }
    },
  );
  it('distinguishes full mode through explicit bounded layout preauthorization', async () => {
    const policy = new EryaPolicy(null),
      canvas = { ...ref, resourceType: 'canvas' as const };
    const children = [1, 2].map((n) => ({
      ...ref,
      resourceType: 'sticky' as const,
      resourceId: String(n),
    }));
    const layoutCatalog = [canvas, ...children].map((resource) => ({
      category: 'canvas',
      label: 'Canvas',
      resource,
    }));
    const config = {
      ...policy.snapshot().config,
      mode: 'full' as const,
      preauthorizeBatch: true,
      resources: [canvas, ...children],
    };
    policy.update(config, policy.revision(), layoutCatalog, null);
    const layout: EryaProposal = {
      toolId: 'sticky.layout',
      toolVersion: 1,
      arguments: {
        resource: canvas,
        items: [1, 2].map((n) => ({
          resource: { ...ref, resourceType: 'sticky', resourceId: String(n) },
          x: n,
          y: n,
        })),
      },
    };
    const reviewer = vi.fn(() =>
      Promise.resolve({
        decision: 'ask' as const,
        reason: '未预授权批量位置调整',
      }),
    );
    expect(await policy.automatic(layout, reviewer)).toBe(true);
    policy.update({ ...config, mode: 'autonomous' }, policy.revision(), layoutCatalog, null);
    expect(await policy.automatic(layout, reviewer)).toBe(false);
  });
  it('authorizes whole project categories ahead of objects, including future ones and any page version', () => {
    const policy = new EryaPolicy(null);
    policy.update(
      { ...policy.snapshot().config, mode: 'read', projects: ['bookmark-folder', 'tab'] },
      policy.revision(),
      [],
      null,
    );
    policy.check([{ ...ref, resourceId: 'future-folder' }]);
    const page = { ...ref, resourceType: 'tab' as const, scope: 'workspace' as const };
    policy.check([page]);
    policy.check([{ ...page, resourceRevision: 'b'.repeat(64) }]);
    expect(() => policy.check([{ ...ref, resourceType: 'note' as const }])).toThrow(
      'PERMISSION_DENIED',
    );
  });
  it('rejects unknown project categories', () => {
    const policy = new EryaPolicy(null);
    expect(() =>
      policy.update(
        { ...policy.snapshot().config, projects: ['unknown'] },
        policy.revision(),
        [],
        null,
      ),
    ).toThrow();
  });
});
describe('二丫公开搜索与外发', () => {
  it('uses only the fixed public endpoint, no cookies/redirects, filters unsafe links and bounds results', async () => {
    const transport = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          '<rss><channel><item><title>A &amp; B</title><link>https://example.org/a</link><description>Result</description></item><item><title>Bad</title><link>file:///secret</link></item></channel></rss>',
        ),
      ),
    );
    const result = await searchEryaWeb('二丫 浏览器', new AbortController().signal, transport);
    expect(result).toEqual([{ title: 'A & B', url: 'https://example.org/a', summary: 'Result' }]);
    expect((transport.mock.calls[0]![0] as URL).href).toContain(
      'https://www.bing.com/search?format=rss&q=',
    );
    expect(transport.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', credentials: 'omit' });
  });
  it('reports search failures and oversized responses instead of fabricating results', async () => {
    await expect(
      searchEryaWeb('x', new AbortController().signal, () =>
        Promise.resolve(new Response('bad', { status: 503 })),
      ),
    ).rejects.toThrow('TOOL_FAILED');
    await expect(
      searchEryaWeb('x', new AbortController().signal, () =>
        Promise.resolve(new Response('x'.repeat(131073))),
      ),
    ).rejects.toThrow('BUDGET_EXCEEDED');
  });
  it.each([
    'api_key=abcdefghi',
    '密码：abcdefgh',
    'Cookie: session=abcdefghi',
    'Bearer abcdefghijklmnopqrst',
    'sk-abcdefghijklmnopqrst',
  ])('blocks credential-shaped outbound data: %s', (value) => {
    expect(() => assertEryaOutboundSafe(value)).toThrow('OUTBOUND_DENIED');
  });
});
