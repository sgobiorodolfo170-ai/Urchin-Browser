import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ERYA_ROUTINE_TOOL_IDS,
  ERYA_TOOL_REGISTRY,
  getEryaCapabilities,
} from '../../src/shared/erya-tool-registry';
import { getEryaToolSchemaDefinition } from '../../src/shared/erya-tool-schemas';
import { toolIdSchema } from '../../src/shared/erya-contract';

interface ActionRow {
  actionId: string;
  policy: string;
  toolId: string | null;
  currentToolId: string | null;
}

const MANIFEST_REL = 'docs/erya(二丫)/assets/action-manifest.json';

function findRepoRoot(start: string): string {
  let dir = start;
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(resolve(dir, MANIFEST_REL))) return dir;
    dir = resolve(dir, '..');
  }
  throw new Error('无法定位仓库根目录（action-manifest.json）');
}

const repoRoot = findRepoRoot(process.cwd());
const manifest = JSON.parse(readFileSync(resolve(repoRoot, MANIFEST_REL), 'utf8')) as {
  actions: ActionRow[];
};

const actionsById = new Map(manifest.actions.map((action) => [action.actionId, action]));

/** F004 第 2 步登记但尚未运行验收；第 7 步收口时移除此例外。 */
const WEB_02_PENDING = new Set([
  'web.click',
  'web.fill',
  'web.select',
  'web.scroll',
  'web.handleDialog',
  'web.upload',
  'web.expectDownload',
  'web.submitApproved',
  'web.verify',
]);

describe('二丫工具登记（ALL-02 第 1 步）', () => {
  it('覆盖 toolIdSchema 的全部工具且不重复', () => {
    const registered = ERYA_TOOL_REGISTRY.map((item) => item.toolId).sort();
    const expected = [...toolIdSchema.options].sort();
    expect(registered).toEqual(expected);
    expect(new Set(registered).size).toBe(registered.length);
  });

  it('每个 actionId 都能在 ALL-01 manifest 中对账，且工具与策略一致', () => {
    for (const item of ERYA_TOOL_REGISTRY) {
      expect(item.actionIds.length).toBeGreaterThan(0);
      for (const actionId of item.actionIds) {
        const action = actionsById.get(actionId);
        expect(action, `${item.toolId} -> ${actionId}`).toBeDefined();
        expect([action?.toolId, action?.currentToolId]).toContain(item.toolId);
        expect(action?.policy).toBe(item.permissionPolicy);
      }
    }
  });

  it('测试引用必须在仓库中存在', () => {
    for (const item of ERYA_TOOL_REGISTRY) {
      expect(item.testRefs.length).toBeGreaterThan(0);
      for (const ref of item.testRefs) {
        expect(existsSync(resolve(repoRoot, ref)), `${item.toolId}: ${ref}`).toBe(true);
      }
    }
  });

  it('能力查询：全部登记工具已通过运行验收并标记可用', () => {
    const capabilities = getEryaCapabilities();
    expect(capabilities.length).toBe(ERYA_TOOL_REGISTRY.length);
    for (const capability of capabilities) {
      const entry = ERYA_TOOL_REGISTRY.find((item) => item.toolId === capability.toolId)!;
      expect(entry).toBeDefined();
      expect(capability.capabilityStatus).toBe('preview');
      if (WEB_02_PENDING.has(capability.toolId)) {
        expect(capability.available).toBe(false);
        expect(capability.unavailableReason).toBe('not-verified');
        expect(capability.verificationStatus).toBe('schema-verified');
      } else {
        expect(capability.available).toBe(true);
        expect(capability.unavailableReason).toBeNull();
        expect(capability.verificationStatus).toBe('verified');
      }
      expect(capability.actionIds.length).toBeGreaterThan(0);
      expect(capability.schemaVersion).toBe(1);
      expect(capability.adapterVersion).toBe(1);
      expect(capability.supportedPlatforms).toContain('win32');
      expect(capability.schemaReady).toBe(true);
      expect(capability.riskReview).toBe(
        entry.access === 'read'
          ? 'none'
          : ERYA_ROUTINE_TOOL_IDS.has(entry.toolId)
            ? 'routine'
            : 'reviewer',
      );
      expect(capability.schemas.input).toBe(`erya.tool.${capability.toolId}.args.v1`);
      expect(capability.schemas.output).toBe(`erya.tool.${capability.toolId}.result.v1`);
      expect(capability.schemas.resourceResolver).toMatch(/^erya\.resource\.(tab|profile)\.v1$/);
      if (capability.receiptLookup) {
        expect(capability.schemas.receiptQuery).toBe(`erya.tool.${capability.toolId}.receipt.v1`);
      } else {
        expect(capability.schemas.receiptQuery).toBeNull();
      }
    }
  });

  it('ALL-02 退出：回执、风险审核与测试引用闭合', () => {
    for (const item of ERYA_TOOL_REGISTRY) {
      expect(item.schemas.receiptQuery === null).toBe(item.access === 'read');
      expect(item.riskReview).toBe(
        item.access === 'read'
          ? 'none'
          : ERYA_ROUTINE_TOOL_IDS.has(item.toolId)
            ? 'routine'
            : 'reviewer',
      );
      if (item.permissionPolicy === 'H') expect(item.riskReview, item.toolId).toBe('reviewer');
      if (WEB_02_PENDING.has(item.toolId)) {
        expect(item.verificationStatus).toBe('schema-verified');
        expect(item.available).toBe(false);
        expect(item.unavailableReason).toBe('not-verified');
      } else {
        expect(item.verificationStatus).toBe('verified');
        expect(item.available).toBe(true);
      }
      expect(item.testRefs.length).toBeGreaterThan(0);
    }
    for (const toolId of ERYA_ROUTINE_TOOL_IDS) {
      const entry = ERYA_TOOL_REGISTRY.find((item) => item.toolId === toolId);
      expect(entry, toolId).toBeDefined();
      expect(entry?.access, toolId).toBe('write');
    }
  });

  it('工具注册真实 schema 与资源解析器', () => {
    const page = getEryaToolSchemaDefinition('page.read');
    expect(page).not.toBeNull();
    expect(
      page!.input.safeParse({
        resource: {
          resourceType: 'tab',
          resourceId: 'tab-1',
          resourceRevision: 'rev-1',
          scope: 'workspace',
        },
      }).success,
    ).toBe(true);
    expect(
      page!.input.safeParse({
        resource: {
          resourceType: 'note',
          resourceId: 'note-1',
          resourceRevision: 'rev-1',
          scope: 'profile',
        },
      }).success,
    ).toBe(false);
    expect(
      page!.resourceResolver({
        resourceType: 'tab',
        resourceId: 'tab-1',
        resourceRevision: 'rev-1',
        scope: 'workspace',
      }),
    ).toBe(true);
    expect(
      page!.resourceResolver({
        resourceType: 'note',
        resourceId: 'note-1',
        resourceRevision: 'rev-1',
        scope: 'profile',
      }),
    ).toBe(false);
    for (const toolId of toolIdSchema.options)
      expect(getEryaToolSchemaDefinition(toolId), toolId).not.toBeNull();
  });
});
