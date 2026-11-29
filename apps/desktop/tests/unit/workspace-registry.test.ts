/**
 * WorkspaceRegistry 单元测试。
 *
 * 覆盖内置固定席位、旧记录迁移、CRUD 与自定义工作区拖拽顺序。
 */
import { describe, it, expect } from 'vitest';
import { WorkspaceRegistry } from '../../src/main/workspaces/workspace-registry';
import type { WorkspacePersistence } from '../../src/main/workspaces/workspace-registry';
import { DEFAULT_WORKSPACE_ID, INCOGNITO_WORKSPACE_ID } from '@urchin/ipc-contract';

function createPersistence(initial: unknown = null): WorkspacePersistence & {
  saved: unknown[];
} {
  const saved: unknown[] = [];
  return {
    load: () => initial,
    save: (record) => {
      saved.push(record);
    },
    saved,
  };
}

describe('WorkspaceRegistry', () => {
  it('should seed default and incognito workspaces on first run and persist', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);

    const list = registry.list();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: DEFAULT_WORKSPACE_ID,
      isDefault: true,
      name: '默认工作区',
    });
    expect(list[1]).toMatchObject({
      id: INCOGNITO_WORKSPACE_ID,
      isDefault: false,
      name: '无痕工作区',
    });
    expect(persistence.saved.length).toBeGreaterThan(0);
  });

  it('should normalize corrupted stored records and guarantee both fixed workspaces', () => {
    const persistence = createPersistence({
      version: 1,
      workspaces: [
        { id: 'bad-id!invalid', name: '非法 id', color: 'blue', isDefault: false, createdAt: 1 },
        null,
        'garbage',
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    const list = registry.list();
    expect(list.map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
    ]);
    expect(list.some((workspace) => workspace.id === 'bad-id!invalid')).toBe(false);
  });

  it('should migrate an existing valid record and keep custom workspaces', () => {
    const persistence = createPersistence({
      version: 1,
      workspaces: [
        { id: 'default', name: '默认工作区', color: 'amber', isDefault: true, createdAt: 0 },
        { id: 'ws-1', name: '工作', color: 'violet', isDefault: false, createdAt: 1 },
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      'ws-1',
    ]);
  });

  it('should enforce a single default workspace and keep incognito second', () => {
    const persistence = createPersistence({
      version: 1,
      workspaces: [
        { id: DEFAULT_WORKSPACE_ID, name: '默认', color: 'blue', isDefault: false, createdAt: 10 },
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    expect(registry.get(DEFAULT_WORKSPACE_ID)?.isDefault).toBe(true);
    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
    ]);
  });

  it('should create custom workspaces after the two fixed slots', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);

    registry.create({ name: '  工作甲  ', color: 'green' });
    registry.create({ name: '工作乙', color: 'rose' });

    const list = registry.list();
    expect(list.map((workspace) => workspace.id).slice(0, 2)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
    ]);
    expect(list).toHaveLength(4);
    expect(list[2]?.name).toBe('工作甲');
    expect(list[2]?.isDefault).toBe(false);
  });

  it('persists a custom icon with the workspace metadata', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';

    const workspace = registry.create({ name: '带图标', color: 'cyan', icon });
    expect(registry.get(workspace.id)?.icon).toBe(icon);
    const reloaded = new WorkspaceRegistry(createPersistence(persistence.saved.at(-1)));
    expect(reloaded.get(workspace.id)?.icon).toBe(icon);
  });

  it('updates and persists icons for both fixed workspaces', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';

    registry.update(DEFAULT_WORKSPACE_ID, { icon });
    registry.update(INCOGNITO_WORKSPACE_ID, { icon });
    const reloaded = new WorkspaceRegistry(createPersistence(persistence.saved.at(-1)));
    expect(reloaded.get(DEFAULT_WORKSPACE_ID)?.icon).toBe(icon);
    expect(reloaded.get(INCOGNITO_WORKSPACE_ID)?.icon).toBe(icon);
  });

  it('should update name and color', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const workspace = registry.create({ name: '待改', color: 'green' });

    const updated = registry.update(workspace.id, { name: ' 改名 ', color: 'cyan' });
    expect(updated.name).toBe('改名');
    expect(updated.color).toBe('cyan');
    expect(registry.get(workspace.id)?.color).toBe('cyan');
    expect(() => registry.update(workspace.id, { name: '   ' })).toThrow('工作区名称不能为空');
  });

  it('should reject renaming both fixed workspaces', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);

    expect(() => registry.update(DEFAULT_WORKSPACE_ID, { name: '主要账号' })).toThrow(
      '默认工作区名称不可修改',
    );
    expect(() => registry.update(INCOGNITO_WORKSPACE_ID, { name: '隐私浏览' })).toThrow(
      '无痕工作区名称不可修改',
    );
    expect(registry.get(DEFAULT_WORKSPACE_ID)?.name).toBe('默认工作区');
    expect(registry.get(INCOGNITO_WORKSPACE_ID)?.name).toBe('无痕工作区');
  });

  it('should normalize previously renamed fixed workspace names on load', () => {
    const persistence = createPersistence({
      version: 1,
      workspaces: [
        { id: 'default', name: '主要账号', color: 'amber', isDefault: true, createdAt: 0 },
        { id: 'incognito', name: '隐私浏览', color: 'violet', isDefault: false, createdAt: 0 },
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    expect(registry.get(DEFAULT_WORKSPACE_ID)?.name).toBe('默认工作区');
    expect(registry.get(INCOGNITO_WORKSPACE_ID)?.name).toBe('无痕工作区');
    const last = persistence.saved.at(-1) as { workspaces: { id: string; name: string }[] };
    expect(last.workspaces.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: DEFAULT_WORKSPACE_ID, name: '默认工作区' },
      { id: INCOGNITO_WORKSPACE_ID, name: '无痕工作区' },
    ]);
  });

  it('should reject blank names on create', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    expect(() => registry.create({ name: '   ', color: 'blue' })).toThrow('工作区名称不能为空');
  });

  it('should remove a custom workspace and persist', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const workspace = registry.create({ name: '临时', color: 'amber' });

    registry.remove(workspace.id);
    expect(registry.get(workspace.id)).toBeUndefined();
    expect(registry.list()).toHaveLength(2);
  });

  it('should reject removing either fixed workspace', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    expect(() => registry.remove(DEFAULT_WORKSPACE_ID)).toThrow('默认工作区不可删除');
    expect(() => registry.remove(INCOGNITO_WORKSPACE_ID)).toThrow('无痕工作区不可删除');
  });

  it('should reject removing unknown workspace', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    expect(() => registry.remove('nope')).toThrow('工作区不存在');
  });

  it('should persist fixed workspaces but only custom ids in order', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    registry.create({ name: '工作', color: 'violet' });

    const last = persistence.saved.at(-1) as {
      version: number;
      workspaces: unknown[];
      order: string[];
    };
    expect(last.version).toBe(1);
    expect(last.workspaces).toHaveLength(3);
    expect(last.order).toHaveLength(1);
    expect(last.order[0]).not.toBe(DEFAULT_WORKSPACE_ID);
    expect(last.order[0]).not.toBe(INCOGNITO_WORKSPACE_ID);
  });

  it('should reorder custom workspaces and persist the order', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const jia = registry.create({ name: '工作甲', color: 'green' });
    const yi = registry.create({ name: '工作乙', color: 'rose' });
    const bing = registry.create({ name: '工作丙', color: 'cyan' });

    registry.reorder([bing.id, jia.id, yi.id]);

    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      bing.id,
      jia.id,
      yi.id,
    ]);
    const last = persistence.saved.at(-1) as { order: string[] };
    expect(last.order).toEqual([bing.id, jia.id, yi.id]);
  });

  it('should append newly created workspace after the custom order', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const jia = registry.create({ name: '工作甲', color: 'green' });
    const yi = registry.create({ name: '工作乙', color: 'rose' });
    registry.reorder([yi.id, jia.id]);
    const bing = registry.create({ name: '工作丙', color: 'cyan' });

    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      yi.id,
      jia.id,
      bing.id,
    ]);
  });

  it('should reject invalid reorder payloads without moving fixed slots', () => {
    const persistence = createPersistence();
    const registry = new WorkspaceRegistry(persistence);
    const jia = registry.create({ name: '工作甲', color: 'green' });
    const yi = registry.create({ name: '工作乙', color: 'rose' });

    expect(() => registry.reorder(['nope', yi.id, jia.id])).toThrow('工作区不存在');
    expect(() => registry.reorder([jia.id, jia.id, yi.id])).toThrow('工作区顺序重复');
    expect(() => registry.reorder([DEFAULT_WORKSPACE_ID, yi.id, jia.id])).toThrow(
      '默认工作区恒居首，不接受重排',
    );
    expect(() => registry.reorder([INCOGNITO_WORKSPACE_ID, yi.id, jia.id])).toThrow(
      '无痕工作区恒居第二，不接受重排',
    );
    expect(() => registry.reorder([jia.id])).toThrow('工作区顺序缺少部分工作区');
    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      jia.id,
      yi.id,
    ]);
  });

  it('should migrate legacy records without order field using createdAt order', () => {
    const persistence = createPersistence({
      version: 1,
      workspaces: [
        { id: 'default', name: '默认工作区', color: 'amber', isDefault: true, createdAt: 0 },
        { id: 'ws-late', name: '晚建', color: 'blue', isDefault: false, createdAt: 20 },
        { id: 'ws-early', name: '早建', color: 'rose', isDefault: false, createdAt: 10 },
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      'ws-early',
      'ws-late',
    ]);
    const last = persistence.saved.at(-1) as { order: string[] };
    expect(last.order).toEqual(['ws-early', 'ws-late']);
  });

  it('should apply stored custom order and ignore stale or fixed entries', () => {
    const persistence = createPersistence({
      version: 1,
      order: ['ws-late', 'gone', 'incognito', 'ws-early'],
      workspaces: [
        { id: 'default', name: '默认工作区', color: 'amber', isDefault: true, createdAt: 0 },
        { id: 'ws-early', name: '早建', color: 'rose', isDefault: false, createdAt: 10 },
        { id: 'ws-late', name: '晚建', color: 'blue', isDefault: false, createdAt: 20 },
      ],
    });
    const registry = new WorkspaceRegistry(persistence);

    expect(registry.list().map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      INCOGNITO_WORKSPACE_ID,
      'ws-late',
      'ws-early',
    ]);
  });
});
