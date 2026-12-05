import { describe, expect, it } from 'vitest';
import {
  isEryaWriteTool,
  proposalSchema,
  toolIdSchema,
  webClickArgsSchema,
  webClickResultSchema,
  webExpectDownloadArgsSchema,
  webExpectDownloadResultSchema,
  webFillArgsSchema,
  webFillResultSchema,
  webHandleDialogArgsSchema,
  webHandleDialogResultSchema,
  webScrollArgsSchema,
  webScrollResultSchema,
  webSelectArgsSchema,
  webSelectResultSchema,
  webSubmitArgsSchema,
  webSubmitResultSchema,
  webUploadArgsSchema,
  webUploadResultSchema,
  webVerifyArgsSchema,
  webVerifyResultSchema,
  type EryaResourceRef,
} from '../../src/shared/erya-contract';
import { ERYA_TOOL_REGISTRY, getEryaCapabilities } from '../../src/shared/erya-tool-registry';
import { getEryaToolSchemaDefinition } from '../../src/shared/erya-tool-schemas';

/** WEB-02 写操作的 schema/登记验收（F004 第 2 步）；本步不执行任何写操作。 */

const tabRef = {
  resourceType: 'tab' as const,
  resourceId: 'tab-1',
  resourceRevision: 'rev-1',
  scope: 'workspace' as const,
};
const noteRef: EryaResourceRef = {
  resourceType: 'note',
  resourceId: 'note-1',
  resourceRevision: 'rev-1',
  scope: 'profile',
};
const captureId = '0f0e7d5a-6e4b-4b7f-8a2e-9f0a1b2c3d4e';
const ref = 'el-abcdefgh';
const formRef = 'el-ijklmnop';
const submitterRef = 'el-qrstuvwx';
const dialogRef = 'dlg-abcdefgh';
const receipt = {
  operationId: '3f0e7d5a-6e4b-4b7f-8a2e-9f0a1b2c3d4e',
  resourceId: 'tab-1',
  beforeRevision: 'rev-1',
  afterRevision: 'w1-abcd',
};
const documentIdentity = {
  tabId: 'tab-1',
  origin: 'https://example.invalid',
  frameRef: 'main' as const,
  documentRevision: 'rev-1',
  captureId,
};
const documentSnapshot = {
  tabId: 'tab-1',
  origin: 'https://example.invalid',
  frameRef: 'main' as const,
  documentRevision: 'rev-2',
};

const toolCases = [
  {
    toolId: 'web.click' as const,
    operation: 'click',
    write: true,
    args: { resource: tabRef, captureId, ref },
  },
  {
    toolId: 'web.fill' as const,
    operation: 'fill',
    write: true,
    args: { resource: tabRef, captureId, ref, text: '合成文本' },
  },
  {
    toolId: 'web.select' as const,
    operation: 'select',
    write: true,
    args: { resource: tabRef, captureId, ref, option: { kind: 'value', value: 'a' } },
  },
  {
    toolId: 'web.scroll' as const,
    operation: 'scroll',
    write: false,
    args: { resource: tabRef, direction: 'down', distance: 100 },
  },
  {
    toolId: 'web.handleDialog' as const,
    operation: 'handleDialog',
    write: true,
    args: { resource: tabRef, captureId, dialogRef, decision: 'accept' },
  },
  {
    toolId: 'web.upload' as const,
    operation: 'upload',
    write: true,
    args: { resource: tabRef, captureId, ref },
  },
  {
    toolId: 'web.expectDownload' as const,
    operation: 'expectDownload',
    write: true,
    args: { resource: tabRef, captureId, ref },
  },
  {
    toolId: 'web.submitApproved' as const,
    operation: 'submitApproved',
    write: true,
    args: { resource: tabRef, captureId, formRef },
  },
  {
    toolId: 'web.verify' as const,
    operation: 'verify',
    write: false,
    args: {
      resource: tabRef,
      condition: { kind: 'url', mode: 'prefix', value: 'https://example.invalid/ok' },
    },
  },
];

const expectedPolicy: Record<string, string> = {
  'web.click': 'W',
  'web.fill': 'W',
  'web.select': 'W',
  'web.scroll': 'N',
  'web.handleDialog': 'W',
  'web.upload': 'H',
  'web.expectDownload': 'W',
  'web.submitApproved': 'H',
  'web.verify': 'R',
};

describe('WEB-02 工具登记与写边界', () => {
  it('九个工具全部进入 toolIdSchema，且写/读边界正确', () => {
    for (const item of toolCases) {
      expect(toolIdSchema.options, item.toolId).toContain(item.toolId);
      expect(isEryaWriteTool(item.toolId), item.toolId).toBe(item.write);
    }
  });

  it('每个工具都有真实输入/输出 schema，且只解析 tab 资源', () => {
    for (const item of toolCases) {
      const definition = getEryaToolSchemaDefinition(item.toolId);
      expect(definition, item.toolId).not.toBeNull();
      expect(definition!.input.safeParse(item.args).success, item.toolId).toBe(true);
      expect(definition!.input.safeParse({}).success, item.toolId).toBe(false);
      expect(definition!.resourceResolver(tabRef), item.toolId).toBe(true);
      expect(definition!.resourceResolver(noteRef), item.toolId).toBe(false);
      expect(definition!.outputStatus, item.toolId).toBe('defined');
    }
  });

  it('registry 以 schema-verified / 不可用登记新增工具，写工具可查回执', () => {
    for (const item of toolCases) {
      const entry = ERYA_TOOL_REGISTRY.find((candidate) => candidate.toolId === item.toolId);
      expect(entry, item.toolId).toBeDefined();
      expect(entry!.access, item.toolId).toBe(item.write ? 'write' : 'read');
      expect(entry!.permissionPolicy, item.toolId).toBe(expectedPolicy[item.toolId]);
      expect(entry!.receiptLookup, item.toolId).toBe(item.write);
      expect(entry!.riskReview, item.toolId).toBe(item.write ? 'reviewer' : 'none');
      expect(entry!.verificationStatus, item.toolId).toBe('schema-verified');
      expect(entry!.available, item.toolId).toBe(false);
      expect(entry!.unavailableReason, item.toolId).toBe('not-verified');
      expect(entry!.actionIds, item.toolId).toEqual([`NF-WEB/${item.operation}`]);
    }
  });

  it('能力查询不把未验收的 WEB-02 工具标记为可用', () => {
    const ids = new Set<string>(toolCases.map((item) => item.toolId));
    const capabilities = getEryaCapabilities().filter((item) => ids.has(item.toolId));
    expect(capabilities).toHaveLength(toolCases.length);
    for (const capability of capabilities) {
      expect(capability.available, capability.toolId).toBe(false);
      expect(capability.unavailableReason, capability.toolId).toBe('not-verified');
      expect(capability.verificationStatus, capability.toolId).toBe('schema-verified');
      expect(capability.schemaReady, capability.toolId).toBe(true);
    }
  });
});

describe('WEB-02 输入 schema 的边界', () => {
  it('click 只接受 captureId + ElementRef，不接受 selector/坐标/内部 ID', () => {
    expect(webClickArgsSchema.safeParse({ resource: tabRef, captureId, ref }).success).toBe(true);
    expect(
      webClickArgsSchema.safeParse({ resource: tabRef, captureId, ref, selector: '#submit' })
        .success,
    ).toBe(false);
    expect(
      webClickArgsSchema.safeParse({ resource: tabRef, captureId, ref, x: 10, y: 20 }).success,
    ).toBe(false);
    expect(
      webClickArgsSchema.safeParse({ resource: tabRef, captureId, ref, webContentsId: 1 }).success,
    ).toBe(false);
    expect(webClickArgsSchema.safeParse({ resource: tabRef, ref }).success).toBe(false);
  });

  it('fill 只接受 replace 文本，拒绝超长、NUL 与额外字段', () => {
    expect(
      webFillArgsSchema.safeParse({ resource: tabRef, captureId, ref, text: '' }).success,
    ).toBe(true);
    expect(
      webFillArgsSchema.safeParse({ resource: tabRef, captureId, ref, text: 'a'.repeat(2001) })
        .success,
    ).toBe(false);
    expect(
      webFillArgsSchema.safeParse({ resource: tabRef, captureId, ref, text: 'a\0b' }).success,
    ).toBe(false);
    expect(
      webFillArgsSchema.safeParse({ resource: tabRef, captureId, ref, text: 'a', append: true })
        .success,
    ).toBe(false);
  });

  it('select 只接受 value 或 label 二选一', () => {
    expect(
      webSelectArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        option: { kind: 'label', label: '合成选项' },
      }).success,
    ).toBe(true);
    expect(
      webSelectArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        option: { kind: 'value', value: 'a', label: 'A' },
      }).success,
    ).toBe(false);
    expect(
      webSelectArgsSchema.safeParse({ resource: tabRef, captureId, ref, option: { kind: 'value' } })
        .success,
    ).toBe(false);
  });

  it('scroll 允许文档滚动；容器滚动必须带 captureId，距离有上限', () => {
    expect(
      webScrollArgsSchema.safeParse({ resource: tabRef, direction: 'down', distance: 1 }).success,
    ).toBe(true);
    expect(
      webScrollArgsSchema.safeParse({ resource: tabRef, ref, direction: 'down', distance: 100 })
        .success,
    ).toBe(false);
    expect(
      webScrollArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        direction: 'down',
        distance: 100,
      }).success,
    ).toBe(true);
    expect(
      webScrollArgsSchema.safeParse({ resource: tabRef, direction: 'down', distance: 0 }).success,
    ).toBe(false);
    expect(
      webScrollArgsSchema.safeParse({ resource: tabRef, direction: 'down', distance: 2001 })
        .success,
    ).toBe(false);
  });

  it('handleDialog 不接受模型 prompt 文本，dialogRef 必须是宿主形状', () => {
    expect(
      webHandleDialogArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        dialogRef,
        decision: 'dismiss',
      }).success,
    ).toBe(true);
    expect(
      webHandleDialogArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        dialogRef,
        decision: 'accept',
        promptText: '合成输入',
      }).success,
    ).toBe(false);
    expect(
      webHandleDialogArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        dialogRef: 'dialog-1',
        decision: 'accept',
      }).success,
    ).toBe(false);
  });

  it('upload 不接受模型文件路径或文件列表', () => {
    expect(webUploadArgsSchema.safeParse({ resource: tabRef, captureId, ref }).success).toBe(true);
    expect(
      webUploadArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        files: ['C:\\secret.txt'],
      }).success,
    ).toBe(false);
    expect(
      webUploadArgsSchema.safeParse({ resource: tabRef, captureId, ref, path: 'C:\\secret.txt' })
        .success,
    ).toBe(false);
  });

  it('expectDownload 的等待上限被限制在 1–30 秒', () => {
    expect(
      webExpectDownloadArgsSchema.safeParse({ resource: tabRef, captureId, ref }).success,
    ).toBe(true);
    expect(
      webExpectDownloadArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        timeoutMs: 999,
      }).success,
    ).toBe(false);
    expect(
      webExpectDownloadArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        ref,
        timeoutMs: 30001,
      }).success,
    ).toBe(false);
  });

  it('submit 只接受 formRef/submitterRef，form digest 由宿主计算', () => {
    expect(
      webSubmitArgsSchema.safeParse({ resource: tabRef, captureId, formRef, submitterRef }).success,
    ).toBe(true);
    expect(
      webSubmitArgsSchema.safeParse({
        resource: tabRef,
        captureId,
        formRef,
        expectedFormDigest: 'a'.repeat(64),
      }).success,
    ).toBe(false);
    expect(
      webSubmitArgsSchema.safeParse({ resource: tabRef, captureId, formRef, fields: [] }).success,
    ).toBe(false);
  });

  it('verify 只接受 URL/element/text 三类有界判据', () => {
    expect(
      webVerifyArgsSchema.safeParse({
        resource: tabRef,
        condition: {
          kind: 'element',
          locator: { kind: 'role-name', role: 'heading', name: '完成' },
        },
      }).success,
    ).toBe(true);
    expect(
      webVerifyArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'text', text: '提交成功' },
      }).success,
    ).toBe(true);
    expect(
      webVerifyArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'url', mode: 'exact', value: 'javascript:alert(1)' },
      }).success,
    ).toBe(false);
    expect(
      webVerifyArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'text', text: '' },
      }).success,
    ).toBe(false);
    expect(
      webVerifyArgsSchema.safeParse({
        resource: tabRef,
        condition: { kind: 'text', text: '完成', script: 'alert(1)' },
      }).success,
    ).toBe(false);
  });

  it('proposalSchema 接受九个新工具并拒绝额外字段', () => {
    for (const item of toolCases) {
      expect(
        proposalSchema.safeParse({
          toolId: item.toolId,
          toolVersion: 1,
          arguments: item.args,
        }).success,
        item.toolId,
      ).toBe(true);
    }
    expect(
      proposalSchema.safeParse({
        toolId: 'web.click',
        toolVersion: 1,
        arguments: {
          resource: tabRef,
          captureId,
          ref,
          code: 'location.href="https://evil.invalid"',
        },
      }).success,
    ).toBe(false);
  });
});

describe('WEB-02 结果 schema 的不变量', () => {
  it('blocked 表示未产生效果，不允许携带回执；效果结果必须携带回执', () => {
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'blocked',
        blockedReason: 'stale-target',
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'blocked',
        blockedReason: 'stale-target',
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
  });

  it('click 要求 dialog/openedTab/documentAfter/blockedReason 与状态匹配', () => {
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'applied',
        effect: 'none',
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'dialog_open',
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'navigated',
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      webClickResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'blocked',
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
  });

  it('fill/select/upload 的 filled/selected/attached 必须带可核对证据', () => {
    expect(
      webFillResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'filled',
        valueLength: 4,
        matched: true,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webFillResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'filled',
        valueLength: 4,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      webSelectResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'selected',
        selectedValue: 'a',
        selectedLabel: 'A',
        optionCount: 2,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webUploadResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'attached',
        files: [],
        fileCount: 0,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
  });

  it('scroll/handleDialog/download/submit/verify 的最小合法结果可解析', () => {
    expect(
      webScrollResultSchema.safeParse({
        resource: tabRef,
        document: documentSnapshot,
        status: 'scrolled',
        scrollTop: 100,
        scrollLeft: 0,
        scrollHeight: 1000,
        scrollWidth: 800,
        clientHeight: 600,
        clientWidth: 800,
        atTop: false,
        atBottom: false,
        atLeft: true,
        atRight: true,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webHandleDialogResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'closed',
        dialogType: 'confirm',
        accepted: true,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webExpectDownloadResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'started',
        download: {
          downloadId: 'download-1',
          filename: 'report.pdf',
          state: 'progressing',
          receivedBytes: 0,
          totalBytes: 1024,
        },
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webSubmitResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        documentAfter: documentSnapshot,
        status: 'submitted',
        navigated: true,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(true);
    expect(
      webSubmitResultSchema.safeParse({
        resource: tabRef,
        document: documentIdentity,
        status: 'submitted',
        navigated: true,
        receipt,
        observedAt: 1,
      }).success,
    ).toBe(false);
    expect(
      webVerifyResultSchema.safeParse({
        resource: tabRef,
        document: documentSnapshot,
        status: 'passed',
        condition: 'element',
        evidence: {
          matchCount: 1,
          element: {
            ref: 'el-abcdefgh',
            role: 'heading',
            name: '完成',
            tag: 'h1',
            interactive: false,
          },
        },
        observedAt: 1,
      }).success,
    ).toBe(true);
  });
});
