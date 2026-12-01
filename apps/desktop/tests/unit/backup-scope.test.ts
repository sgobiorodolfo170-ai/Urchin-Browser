/**
 * Backup 域 · 范围/档案格式纯函数单元测试
 */
import { describe, it, expect } from 'vitest';
import {
  BACKUP_FORMAT_VERSION,
  backupManifestSchema,
  defaultBackupFileName,
  MAIN_DB_SANITIZE_SQL,
  PI_DB_SANITIZE_SQL,
  pendingRestoreSchema,
  safeEntryTarget,
} from '../../src/main/backup/scope';

describe('defaultBackupFileName', () => {
  it('按本机时区生成 UrchinBackup-YYYYMMDD-HHmmss.zip', () => {
    const name = defaultBackupFileName(new Date(2026, 10, 29, 9, 5, 3));
    expect(name).toBe('UrchinBackup-20261129-090503.zip');
  });

  it('月/日/时/分/秒补零', () => {
    const name = defaultBackupFileName(new Date(2026, 0, 3, 1, 2, 3));
    expect(name).toBe('UrchinBackup-20260103-010203.zip');
  });
});

describe('safeEntryTarget', () => {
  const staging = 'D:\\tmp\\staging';

  it('放行档案白名单布局内的条目', () => {
    expect(safeEntryTarget(staging, 'manifest.json')).not.toBeNull();
    expect(safeEntryTarget(staging, 'urchin.db')).not.toBeNull();
    expect(safeEntryTarget(staging, 'pi.db')).not.toBeNull();
    expect(safeEntryTarget(staging, 'documents/clipper/a.html')).not.toBeNull();
    expect(safeEntryTarget(staging, 'pages/x/y.md')).not.toBeNull();
    expect(safeEntryTarget(staging, 'favicons/0a1b.bin')).not.toBeNull();
  });

  it('拒绝逃逸与非法写法', () => {
    expect(safeEntryTarget(staging, '../evil.txt')).toBeNull();
    expect(safeEntryTarget(staging, 'documents/../../evil.txt')).toBeNull();
    expect(safeEntryTarget(staging, '/abs/path.txt')).toBeNull();
    expect(safeEntryTarget(staging, 'C:/evil.txt')).toBeNull();
    expect(safeEntryTarget(staging, 'a\\b.txt')).toBeNull();
    expect(safeEntryTarget(staging, '')).toBeNull();
    expect(safeEntryTarget(staging, 'documents//a.txt')).toBeNull();
    expect(safeEntryTarget(staging, './a.txt')).toBeNull();
  });

  it('拒绝白名单之外的根目录', () => {
    expect(safeEntryTarget(staging, 'downloads/big.zip')).toBeNull();
    expect(safeEntryTarget(staging, 'secrets/mail.enc')).toBeNull();
    expect(safeEntryTarget(staging, 'random.txt')).toBeNull();
  });
});

describe('backupManifestSchema', () => {
  it('接受合法 manifest', () => {
    const parsed = backupManifestSchema.parse({
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: '0.3.0',
      createdAt: '2026-11-29T00:00:00.000Z',
      includesAiConversations: true,
      scopeDirs: ['documents', 'pages'],
    });
    expect(parsed.scopeDirs).toEqual(['documents', 'pages']);
  });

  it('拒绝未知格式版本（前向防线）', () => {
    expect(() =>
      backupManifestSchema.parse({
        formatVersion: BACKUP_FORMAT_VERSION + 1,
        appVersion: '9.0.0',
        createdAt: '2026-11-29T00:00:00.000Z',
        includesAiConversations: false,
        scopeDirs: [],
      }),
    ).toThrow();
  });

  it('strict 拒绝未知字段', () => {
    expect(() =>
      backupManifestSchema.parse({
        formatVersion: BACKUP_FORMAT_VERSION,
        appVersion: '0.3.0',
        createdAt: '2026-11-29T00:00:00.000Z',
        includesAiConversations: false,
        scopeDirs: [],
        extra: true,
      }),
    ).toThrow();
  });

  it('拒绝白名单外的 scope 目录', () => {
    expect(() =>
      backupManifestSchema.parse({
        formatVersion: BACKUP_FORMAT_VERSION,
        appVersion: '0.3.0',
        createdAt: '2026-11-29T00:00:00.000Z',
        includesAiConversations: false,
        scopeDirs: ['secrets'],
      }),
    ).toThrow();
  });

  it('接受 favicons 作为 scope 目录（2026-12-01 站点图标随备份）', () => {
    const parsed = backupManifestSchema.parse({
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: '0.3.0',
      createdAt: '2026-12-01T00:00:00.000Z',
      includesAiConversations: false,
      scopeDirs: ['favicons'],
    });
    expect(parsed.scopeDirs).toEqual(['favicons']);
  });
});

describe('pendingRestoreSchema', () => {
  const manifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: '0.3.0',
    createdAt: '2026-11-29T00:00:00.000Z',
    includesAiConversations: false,
    scopeDirs: ['documents'],
  };

  it('接受合法标记', () => {
    expect(
      pendingRestoreSchema.parse({
        version: 1,
        stagingDir: 'D:\\tmp\\staging',
        createdAt: '2026-11-29T00:00:00.000Z',
        appVersion: '0.3.0',
        manifest,
      }).stagingDir,
    ).toBe('D:\\tmp\\staging');
  });

  it('拒绝缺字段 / 错版本', () => {
    expect(() => pendingRestoreSchema.parse({ version: 1 })).toThrow();
    expect(() =>
      pendingRestoreSchema.parse({
        version: 2,
        stagingDir: 'x',
        createdAt: 'x',
        appVersion: 'x',
        manifest,
      }),
    ).toThrow();
  });
});

describe('净化 SQL', () => {
  it('主库净化只删数据目录指针（其余目录类设置保留）', () => {
    expect(MAIN_DB_SANITIZE_SQL).toHaveLength(1);
    expect(MAIN_DB_SANITIZE_SQL[0]).toContain("key = 'settings:data.directory'");
  });

  it('pi 库净化覆盖 provider_config / pi.apiKey / 密钥索引 / providers.config', () => {
    const sql = PI_DB_SANITIZE_SQL.join('\n');
    expect(sql).toContain("key LIKE 'provider_config:%'");
    expect(sql).toContain("key = 'pi.apiKey'");
    expect(sql).toContain('DELETE FROM provider_secrets_index');
    expect(sql).toContain("UPDATE providers SET config = '{}'");
  });
});
