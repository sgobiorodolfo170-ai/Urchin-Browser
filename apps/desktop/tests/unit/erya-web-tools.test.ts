// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  elementRefSchema,
  isEryaWriteTool,
  proposalSchema,
  toolIdSchema,
  webLocateArgsSchema,
  webLocateResultSchema,
  webObserveArgsSchema,
  webObserveResultSchema,
  webSelectorSchema,
  webWaitForArgsSchema,
  webWaitForResultSchema,
} from '../../src/shared/erya-contract';
import { ERYA_TOOL_REGISTRY, getEryaCapabilities } from '../../src/shared/erya-tool-registry';
import { getEryaToolSchemaDefinition } from '../../src/shared/erya-tool-schemas';

/** WEB-01 只读观察的 schema/登记验收（F003 第 2 步）。 */

const tabRef = {
  resourceType: 'tab' as const,
  resourceId: 'tab-1',
  resourceRevision: 'rev-1',
  scope: 'workspace' as const,
};
const captureId = '0f0e7d5a-6e4b-4b7f-8a2e-9f0a1b2c3d4e';
const container = 'el-abcdef1234567890';

const webTools = ['web.observe', 'web.locate', 'web.waitFor'] as const;

describe('WEB-01 工具登记与只读边界', () => {
  it('三个工具均登记为只读（R），不进入写工具分支', () => {
    expect(toolIdSchema.options).toEqual(expect.arrayContaining([...webTools]));
    for (const toolId of webTools) {
      const entry = ERYA_TOOL_REGISTRY.find((item) => item.toolId === toolId);
      expect(entry, toolId).toBeDefined();
      expect(entry?.access, toolId).toBe('read');
      expect(entry?.permissionPolicy, toolId).toBe('R');
      expect(entry?.scope, toolId).toBe('workspace');
      expect(entry?.receiptLookup, toolId).toBe(false);
      expect(entry?.schemas.receiptQuery, toolId).toBeNull();
      expect(entry?.actionIds, toolId).toEqual([
        `NF-WEB/${toolId === 'web.waitFor' ? 'waitFor' : toolId.split('.')[1]}`,
      ]);
      expect(isEryaWriteTool(toolId), toolId).toBe(false);
      expect(entry?.schemaReady, toolId).toBe(true);
    }
    for (const forbidden of ['web.click', 'web.fill', 'web.submit', 'web.upload', 'web.download'])
      expect(toolIdSchema.options).not.toContain(forbidden);
  });

  it('能力查询：未通过运行验收的工具不标记可用，且原因机器可读', () => {
    const capabilities = getEryaCapabilities().filter((item) =>
      (webTools as readonly string[]).includes(item.toolId),
    );
    expect(capabilities).toHaveLength(3);
    for (const capability of capabilities) {
      expect(capability.schemaReady).toBe(true);
      expect(capability.available).toBe(capability.verificationStatus === 'verified');
      expect(capability.unavailableReason).toBe(
        capability.verificationStatus === 'verified' ? null : 'not-verified',
      );
      expect(capability.riskReview).toBe('none');
      expect(capability.actionIds).toHaveLength(1);
    }
  });

  it('三个工具都注册了真实输入/输出 schema 与 tab 资源解析器', () => {
    for (const toolId of webTools) {
      const definition = getEryaToolSchemaDefinition(toolId);
      expect(definition, toolId).not.toBeNull();
      expect(definition?.outputStatus, toolId).toBe('defined');
      expect(definition?.resourceResolver(tabRef), toolId).toBe(true);
      expect(definition?.resourceResolver({ ...tabRef, resourceType: 'note' }), toolId).toBe(false);
    }
  });
});

describe('web.observe schema', () => {
  it('接受最小参数并为 limits 应用默认值', () => {
    const parsed = webObserveArgsSchema.parse({ resource: tabRef });
    expect(parsed.limits).toEqual({ maxNodes: 200, maxBytes: 24576 });
  });

  it('拒绝未知字段、非 tab 资源、越界 limit 与无 capture 的 container', () => {
    expect(webObserveArgsSchema.safeParse({ resource: tabRef, webContentsId: 1 }).success).toBe(
      false,
    );
    expect(
      webObserveArgsSchema.safeParse({
        resource: { ...tabRef, resourceType: 'note' },
      }).success,
    ).toBe(false);
    expect(
      webObserveArgsSchema.safeParse({
        resource: tabRef,
        limits: { maxNodes: 501 },
      }).success,
    ).toBe(false);
    expect(
      webObserveArgsSchema.safeParse({
        resource: tabRef,
        limits: { maxBytes: 512 },
      }).success,
    ).toBe(false);
    expect(webObserveArgsSchema.safeParse({ resource: tabRef, container }).success).toBe(false);
    expect(webObserveArgsSchema.safeParse({ resource: tabRef, container, captureId }).success).toBe(
      true,
    );
  });
});

describe('web.locate schema', () => {
  it('接受 role+name 与受控 selector 两种定位', () => {
    expect(
      webLocateArgsSchema.safeParse({
        resource: tabRef,
        locator: { kind: 'role-name', role: 'button', name: '保存' },
      }).success,
    ).toBe(true);
    expect(
      webLocateArgsSchema.safeParse({
        resource: tabRef,
        locator: { kind: 'selector', selector: 'form#login button[type="submit"]' },
      }).success,
    ).toBe(true);
  });

  it('拒绝伪类、通配、逗号、子代/兄弟组合符与超长选择器', () => {
    const invalid = [
      '*',
      'button:hover',
      'button, a',
      'div > span',
      'div + span',
      'div ~ span',
      'a:nth-child(2)',
      'div[class~="x"]',
      'a b c d e',
      ' ',
      'button ',
    ];
    for (const selector of invalid)
      expect(webSelectorSchema.safeParse(selector).success, selector).toBe(false);
    expect(webSelectorSchema.safeParse('a'.repeat(201)).success).toBe(false);
  });

  it('container 必须伴随 captureId，且不允许附加任意定位字段', () => {
    expect(
      webLocateArgsSchema.safeParse({
        resource: tabRef,
        container,
        locator: { kind: 'role-name', role: 'link', name: '详情' },
      }).success,
    ).toBe(false);
    expect(
      webLocateArgsSchema.safeParse({
        resource: tabRef,
        container,
        captureId,
        locator: { kind: 'role-name', role: 'link', name: '详情' },
      }).success,
    ).toBe(true);
    expect(
      webLocateArgsSchema.safeParse({
        resource: tabRef,
        locator: { kind: 'role-name', role: 'link', name: '详情', selector: 'a' },
      }).success,
    ).toBe(false);
  });
});

describe('web.waitFor schema', () => {
  it('接受 document-ready 与元素条件，并限制 timeoutMs', () => {
    expect(
      webWaitForArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'document-ready' },
        timeoutMs: 1000,
      }).success,
    ).toBe(true);
    expect(
      webWaitForArgsSchema.safeParse({
        resource: tabRef,
        condition: {
          kind: 'element-visible',
          locator: { kind: 'role-name', role: 'dialog', name: '确认' },
        },
        timeoutMs: 5000,
      }).success,
    ).toBe(true);
    for (const timeoutMs of [0, 99, 10001])
      expect(
        webWaitForArgsSchema.safeParse({
          resource: tabRef,
          condition: { kind: 'document-ready' },
          timeoutMs,
        }).success,
        String(timeoutMs),
      ).toBe(false);
  });

  it('ref 条件必须伴随 captureId，且拒绝未知条件类型', () => {
    expect(
      webWaitForArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'element-present', ref: container },
        timeoutMs: 1000,
      }).success,
    ).toBe(false);
    expect(
      webWaitForArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        condition: { kind: 'element-present', ref: container },
        timeoutMs: 1000,
      }).success,
    ).toBe(true);
    expect(
      webWaitForArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'network-idle' },
        timeoutMs: 1000,
      }).success,
    ).toBe(false);
  });
});

describe('WEB 结果合同', () => {
  const document = {
    tabId: 'tab-1',
    origin: 'https://example.invalid',
    frameRef: 'main' as const,
    documentRevision: 'rev-1',
    captureId,
  };
  const node = {
    ref: container,
    role: 'button' as const,
    name: '保存',
    tag: 'button',
    interactive: true,
    disabled: false,
  };

  it('observe 输出必须带截断标志、能力声明与缺口计数', () => {
    expect(
      webObserveResultSchema.safeParse({
        resource: tabRef,
        document,
        nodes: [node],
        truncated: false,
        limits: { maxNodes: 200, maxBytes: 24576 },
        capabilities: {
          frameScope: 'main',
          shadowDom: 'open-only',
          canvas: 'unsupported',
          crossOriginFrame: 'unsupported',
          pdfViewer: 'unsupported',
        },
        gaps: [{ kind: 'iframe-cross-origin', count: 1 }],
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webObserveResultSchema.safeParse({
        resource: tabRef,
        document,
        nodes: [node],
        truncated: false,
        limits: { maxNodes: 200, maxBytes: 24576 },
        capabilities: {
          frameScope: 'main',
          shadowDom: 'open-only',
          canvas: 'unsupported',
          crossOriginFrame: 'unsupported',
          pdfViewer: 'unsupported',
        },
        gaps: [],
        observedAt: 1,
        cookie: 'secret',
      }).success,
    ).toBe(false);
  });

  it('locate 多义时不得携带 ElementRef，唯一时才必须携带', () => {
    const ambiguous = {
      resource: tabRef,
      document,
      status: 'ambiguous',
      matchCount: 2,
      capped: false,
      matches: [
        { role: 'button' as const, name: '保存', tag: 'button' },
        { role: 'button' as const, name: '保存', tag: 'button' },
      ],
    };
    expect(webLocateResultSchema.safeParse(ambiguous).success).toBe(true);
    expect(webLocateResultSchema.safeParse({ ...ambiguous, element: node }).success).toBe(false);
    expect(
      webLocateResultSchema.safeParse({ ...ambiguous, matches: ambiguous.matches.slice(0, 1) })
        .success,
    ).toBe(false);
    expect(
      webLocateResultSchema.safeParse({
        resource: tabRef,
        document,
        status: 'unique',
        matchCount: 1,
        capped: false,
        element: node,
      }).success,
    ).toBe(true);
    expect(
      webLocateResultSchema.safeParse({
        resource: tabRef,
        document,
        status: 'not_found',
        matchCount: 0,
        capped: false,
      }).success,
    ).toBe(true);
  });

  it('waitFor 超时必须有证据缺口；满足元素条件必须带元素', () => {
    const evidence = {
      probes: 3,
      lastMatchCount: 0,
      lastReadyState: 'complete' as const,
      gaps: [],
    };
    expect(
      webWaitForResultSchema.safeParse({
        resource: tabRef,
        document,
        condition: 'element-visible',
        status: 'timed_out',
        elapsedMs: 1000,
        evidence,
      }).success,
    ).toBe(true);
    expect(
      webWaitForResultSchema.safeParse({
        resource: tabRef,
        document,
        condition: 'element-visible',
        status: 'satisfied',
        elapsedMs: 200,
        evidence: { ...evidence, lastMatchCount: 1 },
      }).success,
    ).toBe(false);
    expect(
      webWaitForResultSchema.safeParse({
        resource: tabRef,
        document,
        condition: 'document-ready',
        status: 'satisfied',
        elapsedMs: 200,
        evidence,
      }).success,
    ).toBe(true);
  });
});

describe('ElementRef 与工具提案', () => {
  it('ElementRef 只接受宿主形状，不接受坐标或选择器', () => {
    expect(elementRefSchema.safeParse(container).success).toBe(true);
    for (const value of ['button', '#save', 'el-ABC', 'el-短', '12,34', 'el-'])
      expect(elementRefSchema.safeParse(value).success, value).toBe(false);
  });

  it('提案只接受三个只读工具，参数严格', () => {
    expect(
      proposalSchema.safeParse({
        toolId: 'web.observe',
        toolVersion: 1,
        arguments: { resource: tabRef },
      }).success,
    ).toBe(true);
    expect(
      proposalSchema.safeParse({
        toolId: 'web.waitFor',
        toolVersion: 1,
        arguments: {
          resource: tabRef,
          condition: { kind: 'document-ready' },
          timeoutMs: 1000,
        },
      }).success,
    ).toBe(true);
    expect(
      proposalSchema.safeParse({
        toolId: 'web.click',
        toolVersion: 1,
        arguments: { resource: tabRef },
      }).success,
    ).toBe(false);
    expect(
      proposalSchema.safeParse({
        toolId: 'web.observe',
        toolVersion: 1,
        arguments: { resource: tabRef, script: 'document.cookie' },
      }).success,
    ).toBe(false);
  });
});
