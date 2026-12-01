/**
 * Backup 域 · 打包 → 暂存 完整往返测试（真实临时目录 + 真实 yazl/yauzl）
 *
 * 验证 createBackupArchive 产出的档案可被 stageRestoreFromArchive 消费：
 * manifest 自洽、库快照字节一致、文档树完整、favicons 图标缓存随备份
 * （2026-12-01 用户指令）、`.tmp` 中间态不入包、白名单外目录（secrets）不入包。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAIN_DB_ENTRY, PI_DB_ENTRY } from '../../src/main/backup/scope';
import type { SnapshotDatabaseFactory } from '../../src/main/backup/prod-sqlite';
import { createBackupArchive } from '../../src/main/backup/create-backup';
import { stageRestoreFromArchive } from '../../src/main/backup/stage-restore';
import { readPendingRestore } from '../../src/main/backup/pending-restore';

let userData: string;
let dataDir: string;

/** 测试用快照工厂：模拟 backup()（源缺失时报错，对齐 fileMustExist 语义）。 */
const copySnapshotFactory: SnapshotDatabaseFactory = (source: string) => ({
  backup: (destination) => {
    if (!existsSync(source)) throw new Error('source missing: ' + source);
    // 快照内容为占位可检文本（真实 backup() 语义由生产端 better-sqlite3 保证）
    writeFileSync(destination, 'snapshot-of-source', 'utf8');
  },
  exec: () => undefined,
  prepare: () => ({ get: () => undefined }),
  close: () => undefined,
});

describe('createBackupArchive → stageRestoreFromArchive 往返', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'urchin-backup-rt-user-'));
    dataDir = mkdtempSync(join(tmpdir(), 'urchin-backup-rt-data-'));
  });

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('档案可被恢复暂存消费，内容一致；密钥库不入包', async () => {
    // 在线数据：主库 + pi 库 + documents/pages 文档树 + favicons 图标缓存 +
    // 不应入包的 secrets/ 与 .tmp 写盘中间态
    writeFileSync(join(dataDir, MAIN_DB_ENTRY), 'ONLINE-MAIN');
    const piDbPath = join(userData, 'pi', 'ai.db');
    mkdirSync(join(userData, 'pi'), { recursive: true });
    writeFileSync(piDbPath, 'ONLINE-PI');
    mkdirSync(join(dataDir, 'documents', 'clipper'), { recursive: true });
    writeFileSync(join(dataDir, 'documents', 'clipper', 'a.html'), '<html>a</html>');
    mkdirSync(join(dataDir, 'pages'), { recursive: true });
    writeFileSync(join(dataDir, 'pages', 'p.md'), '# page');
    mkdirSync(join(dataDir, 'favicons'), { recursive: true });
    writeFileSync(join(dataDir, 'favicons', 'a'.repeat(64) + '.bin'), 'png-bytes');
    writeFileSync(join(dataDir, 'favicons', 'b'.repeat(64) + '.partial.tmp'), 'half-written');
    mkdirSync(join(dataDir, 'secrets'), { recursive: true });
    writeFileSync(join(dataDir, 'secrets', 'mail.enc'), 'ciphertext');

    const target = join(userData, 'out.zip');
    const result = await createBackupArchive({
      dataDir,
      userDataPath: userData,
      piDatabasePath: piDbPath,
      targetPath: target,
      appVersion: '0.3.0',
      now: new Date('2026-11-29T00:00:00.000Z'),
      snapshotDatabaseFactory: copySnapshotFactory,
    });
    expect(result.piIncluded).toBe(true);
    expect(result.scopeDirs).toEqual(['documents', 'pages', 'favicons']);
    expect(existsSync(target)).toBe(true);

    // 暂存消费
    const { stagingDir, manifest: parsed } = await stageRestoreFromArchive({
      archivePath: target,
      userDataPath: userData,
    });
    expect(parsed.includesAiConversations).toBe(true);
    expect(parsed.scopeDirs).toEqual(['documents', 'pages', 'favicons']);
    expect(parsed.appVersion).toBe('0.3.0');
    expect(parsed.createdAt).toBe('2026-11-29T00:00:00.000Z');
    expect(readFileSync(join(stagingDir, MAIN_DB_ENTRY), 'utf8')).toBe('snapshot-of-source');
    expect(readFileSync(join(stagingDir, PI_DB_ENTRY), 'utf8')).toBe('snapshot-of-source');
    expect(readFileSync(join(stagingDir, 'documents', 'clipper', 'a.html'), 'utf8')).toBe(
      '<html>a</html>',
    );
    expect(readFileSync(join(stagingDir, 'pages', 'p.md'), 'utf8')).toBe('# page');
    // favicons 图标缓存随备份；.tmp 写盘中间态不入包
    expect(readFileSync(join(stagingDir, 'favicons', 'a'.repeat(64) + '.bin'), 'utf8')).toBe(
      'png-bytes',
    );
    expect(existsSync(join(stagingDir, 'favicons', 'b'.repeat(64) + '.partial.tmp'))).toBe(false);
    // 白名单外目录（secrets）不入包
    expect(existsSync(join(stagingDir, 'secrets'))).toBe(false);
    // 恢复标记已就位
    expect(readPendingRestore(userData)?.stagingDir).toBe(stagingDir);
  });

  it('pi 库缺失/快照失败 → 降级为不含 AI 对话的备份', async () => {
    writeFileSync(join(dataDir, MAIN_DB_ENTRY), 'ONLINE-MAIN');
    mkdirSync(join(dataDir, 'documents'), { recursive: true });
    writeFileSync(join(dataDir, 'documents', 'n.md'), 'note');

    const target = join(userData, 'out.zip');
    const result = await createBackupArchive({
      dataDir,
      userDataPath: userData,
      piDatabasePath: null,
      targetPath: target,
      appVersion: '0.3.0',
      snapshotDatabaseFactory: copySnapshotFactory,
    });
    expect(result.piIncluded).toBe(false);
    const { manifest: parsed } = await stageRestoreFromArchive({
      archivePath: target,
      userDataPath: userData,
    });
    expect(parsed.includesAiConversations).toBe(false);
    expect(parsed.scopeDirs).toEqual(['documents']);
  });

  it('主库快照失败 → 整体失败且不留半成品目标文件', async () => {
    // 数据目录没有 urchin.db：快照（fileMustExist）应失败
    const target = join(userData, 'out.zip');
    await expect(
      createBackupArchive({
        dataDir,
        userDataPath: userData,
        piDatabasePath: null,
        targetPath: target,
        appVersion: '0.3.0',
        snapshotDatabaseFactory: copySnapshotFactory,
      }),
    ).rejects.toThrow();
    expect(existsSync(target)).toBe(false);
  });
});
