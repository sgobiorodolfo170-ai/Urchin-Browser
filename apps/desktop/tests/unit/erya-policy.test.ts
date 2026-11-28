// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { EryaPolicy } from '../../src/main/erya/policy';
import { eryaChatTools } from '../../src/main/erya/chat-tools';
import { searchEryaWeb } from '../../src/main/erya/web-search';
import { assertEryaOutboundSafe } from '../../src/main/erya/outbound-safety';
import type { EryaPolicyConfig } from '../../src/shared/erya-policy';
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
      scope: 'session',
      resources: [ref],
      ...overrides,
    },
    policy.revision(),
    catalog,
    'https://api.example/v1/',
  );
}
describe('二丫权限程序边界', () => {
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
  it('expires task scope, prevents overlapping tasks and permits explicit session scope', () => {
    let now = 1000;
    const policy = new EryaPolicy(null, () => now);
    grant(policy, { scope: 'task', durationMinutes: 1 });
    policy.begin('first');
    expect(() => policy.begin('second')).toThrow('STATE');
    policy.finish();
    expect(() => policy.begin('second')).toThrow('POLICY_EXPIRED');
    grant(policy);
    policy.begin('first');
    policy.finish();
    policy.begin('second');
    now += 900001;
    expect(() => policy.check([ref])).toThrow('APPROVAL_EXPIRED');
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
