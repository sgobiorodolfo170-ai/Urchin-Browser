import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceRegistry } from '../../src/main/workspaces/workspace-registry';
import { WorkspacePartitionRecovery } from '../../src/main/workspaces/workspace-partition-recovery';
import {
  formatTimestamp,
  type CookieStats,
} from '../../src/main/workspaces/workspace-partition-summary';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup(
  raw: unknown,
  protectedIds: readonly string[] = [],
  cookieStats: CookieStats = { cookieCount: 0, sites: [] },
) {
  const root = mkdtempSync(join(tmpdir(), 'urchin-partitions-'));
  roots.push(root);
  const partitionsRoot = join(root, 'cookies', 'Partitions');
  mkdirSync(partitionsRoot, { recursive: true });
  const saved: unknown[] = [];
  const registry = new WorkspaceRegistry({
    load: () => raw,
    save: (record) => saved.push(record),
  });
  const recovery = new WorkspacePartitionRecovery({
    partitionsRoot,
    ledgerPath: join(root, 'workspace-partition-quarantine.json'),
    registry,
    getProtectedWorkspaceIds: () => new Set(protectedIds),
    readCookieStats: () => Promise.resolve(cookieStats),
  });
  return { root, partitionsRoot, registry, recovery, saved };
}

function validRecord() {
  return {
    version: 1,
    workspaces: [
      { id: 'default', name: '默认', color: 'amber', isDefault: true, createdAt: 0 },
      { id: 'ws-live', name: '保留', color: 'blue', isDefault: false, createdAt: 1 },
    ],
    order: ['ws-live'],
  };
}

function partition(root: string, workspaceId: string): string {
  const path = join(root, 'urchin-workspace-' + workspaceId);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'marker'), workspaceId);
  return path;
}

describe('WorkspacePartitionRecovery', () => {
  it('only reports orphan directories and protects registered or pending workspaces', async () => {
    const { partitionsRoot, recovery } = setup(validRecord(), ['ws-pending']);
    partition(partitionsRoot, 'ws-live');
    partition(partitionsRoot, 'ws-pending');
    const orphan = partition(partitionsRoot, 'ws-orphan');
    mkdirSync(join(partitionsRoot, 'urchin-workspace-bad!'));
    writeFileSync(join(partitionsRoot, 'urchin-workspace-file'), 'not a directory');

    const result = await recovery.inspect();
    expect(result.trust).toBe('valid');
    expect(result.canQuarantine).toBe(true);
    expect(result.candidates.map((item) => item.workspaceId)).toEqual(['ws-orphan']);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { name: 'urchin-workspace-ws-live', reason: 'protected' },
        { name: 'urchin-workspace-ws-pending', reason: 'protected' },
        { name: 'urchin-workspace-bad!', reason: 'invalid-name' },
        { name: 'urchin-workspace-file', reason: 'unsafe-entry' },
      ]),
    );
    expect(existsSync(orphan)).toBe(true);
  });

  it('never moves partitions when the registry is corrupt and preserves the raw record', async () => {
    const { partitionsRoot, recovery, registry, saved } = setup({ version: 1, workspaces: null });
    const orphan = partition(partitionsRoot, 'ws-orphan');

    expect(registry.trust).toBe('invalid');
    expect(saved).toHaveLength(0);
    expect((await recovery.inspect()).canQuarantine).toBe(false);
    await expect(recovery.quarantine(['ws-orphan'])).rejects.toThrow('注册表不可信');
    expect(existsSync(orphan)).toBe(true);
  });

  it('skips unknown registry versions and first-run state', async () => {
    const unknown = setup({ ...validRecord(), version: 2 });
    expect(unknown.registry.trust).toBe('unsupported');
    expect(unknown.saved).toHaveLength(0);
    expect((await unknown.recovery.inspect()).canQuarantine).toBe(false);

    const first = setup(null);
    expect(first.registry.trust).toBe('first-run');
    expect(first.saved).toHaveLength(1);
    expect((await first.recovery.inspect()).canQuarantine).toBe(false);
  });

  it('moves an orphan to same-disk quarantine and restores it without overwriting', async () => {
    const { root, partitionsRoot, recovery } = setup(validRecord());
    const orphan = partition(partitionsRoot, 'ws-orphan');

    await expect(recovery.quarantine(['ws-orphan', 'ws-orphan'])).resolves.toEqual({
      quarantined: 1,
    });
    expect(existsSync(orphan)).toBe(false);
    const inspection = await recovery.inspect();
    expect(inspection.quarantined).toHaveLength(1);
    expect(inspection.quarantined[0]).toMatchObject({
      workspaceId: 'ws-orphan',
      status: 'quarantined',
      conflict: false,
    });
    const ledger = JSON.parse(
      readFileSync(join(root, 'workspace-partition-quarantine.json'), 'utf8'),
    ) as { entries: { quarantineName: string }[] };
    expect(
      existsSync(join(partitionsRoot, '.urchin-quarantine', ledger.entries[0]!.quarantineName)),
    ).toBe(true);

    await expect(recovery.restore('ws-orphan')).resolves.toEqual({ restored: true });
    expect(readFileSync(join(orphan, 'marker'), 'utf8')).toBe('ws-orphan');
    expect((await recovery.inspect()).quarantined).toHaveLength(0);
  });

  it('stops restore when the original path has new data', async () => {
    const { partitionsRoot, recovery } = setup(validRecord());
    partition(partitionsRoot, 'ws-orphan');
    await recovery.quarantine(['ws-orphan']);
    const replacement = partition(partitionsRoot, 'ws-orphan');
    writeFileSync(join(replacement, 'marker'), 'new-data');

    await expect(recovery.restore('ws-orphan')).rejects.toThrow('已有数据');
    expect(readFileSync(join(replacement, 'marker'), 'utf8')).toBe('new-data');
    expect((await recovery.inspect()).quarantined[0]?.conflict).toBe(true);
  });

  it('rejects non-candidates and malformed ids without changing the filesystem', async () => {
    const { partitionsRoot, recovery } = setup(validRecord());
    const live = partition(partitionsRoot, 'ws-live');
    await expect(recovery.quarantine(['../escape'])).rejects.toThrow('不是可隔离');
    await expect(recovery.quarantine(['ws-live'])).rejects.toThrow('不是可隔离');
    expect(existsSync(live)).toBe(true);
  });

  it('names a partition by second-precision mtime and cookie count, with sites for hover', async () => {
    const stats: CookieStats = { cookieCount: 56, sites: ['.example.com', 'www.test.cn'] };
    const { partitionsRoot, recovery } = setup(validRecord(), [], stats);
    const orphan = partition(partitionsRoot, 'ws-orphan');
    const modifiedAt = statSync(orphan).mtimeMs;

    const result = await recovery.inspect();
    expect(result.candidates[0]).toMatchObject({
      cookieCount: 56,
      sites: ['.example.com', 'www.test.cn'],
      modifiedAt,
      displayName: `${formatTimestamp(modifiedAt)} · cookie-56`,
    });
  });

  it('permanently deletes an orphan candidate and a quarantined partition with its ledger entry', async () => {
    const { partitionsRoot, recovery } = setup(validRecord());
    const orphan = partition(partitionsRoot, 'ws-orphan');
    await expect(recovery.delete('ws-orphan', 'candidate')).resolves.toBeUndefined();
    expect(existsSync(orphan)).toBe(false);
    expect((await recovery.inspect()).candidates).toHaveLength(0);

    partition(partitionsRoot, 'ws-quarantine-me');
    await recovery.quarantine(['ws-quarantine-me']);
    await expect(recovery.delete('ws-quarantine-me', 'quarantined')).resolves.toBeUndefined();
    expect((await recovery.inspect()).quarantined).toHaveLength(0);
  });

  it('refuses deletion when the registry is untrusted, the id is invalid, or the target is not an orphan', async () => {
    const corrupt = setup({ version: 1, workspaces: null });
    const orphan = partition(corrupt.partitionsRoot, 'ws-orphan');
    await expect(corrupt.recovery.delete('ws-orphan', 'candidate')).rejects.toThrow('不可信');
    expect(existsSync(orphan)).toBe(true);

    const { partitionsRoot, recovery } = setup(validRecord());
    const live = partition(partitionsRoot, 'ws-live');
    await expect(recovery.delete('../escape', 'candidate')).rejects.toThrow('非法');
    await expect(recovery.delete('ws-live', 'candidate')).rejects.toThrow('不是可删除');
    await expect(recovery.delete('ws-missing', 'quarantined')).rejects.toThrow('没有可删除');
    expect(existsSync(live)).toBe(true);
  });
});
