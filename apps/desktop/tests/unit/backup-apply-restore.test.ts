/**
 * Backup 域 · 恢复应用（apply-restore）单元测试（真实临时目录）
 *
 * 验证启动应用点语义：文件替换、scope 目录整目录替换、pi 槽位计划执行/跳过、
 * 失败路径清标记防启动循环。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BACKUP_FORMAT_VERSION,
  MAIN_DB_ENTRY,
  PI_DB_ENTRY,
  type BackupManifest,
} from '../../src/main/backup/scope';
import { writePendingRestore, readPendingRestore } from '../../src/main/backup/pending-restore';
import { applyPendingRestore, type PlanPiRestoreFn } from '../../src/main/backup/apply-restore';

let userData: string;
let dataDir: string;

function manifest(partial: Partial<BackupManifest> = {}): BackupManifest {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: '0.3.0',
    createdAt: '2026-11-29T00:00:00.000Z',
    includesAiConversations: false,
    scopeDirs: ['documents'],
    ...partial,
  };
}

function stageRestore(staging: string, manifestValue: BackupManifest): void {
  writePendingRestore(userData, {
    version: 1,
    stagingDir: staging,
    createdAt: '2026-11-29T00:00:00.000Z',
    appVersion: '0.3.0',
    manifest: manifestValue,
  });
}

describe('applyPendingRestore', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'urchin-backup-apply-user-'));
    dataDir = mkdtempSync(join(tmpdir(), 'urchin-backup-apply-data-'));
  });

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('无标记时 no-op', async () => {
    const outcome = await applyPendingRestore({ userDataPath: userData, dataDir });
    expect(outcome.applied).toBe(false);
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('主库原子替换并清掉 WAL 残留；scope 目录整目录替换', async () => {
    const staging = join(userData, 'pending-restore-a');
    mkdirSync(join(staging, 'documents', 'clipper'), { recursive: true });
    writeFileSync(join(staging, MAIN_DB_ENTRY), 'NEW-MAIN-DB');
    writeFileSync(join(staging, 'documents', 'clipper', 'a.html'), '<html>a</html>');
    stageRestore(staging, manifest());

    // 当前在线数据：主库 + WAL 残留 + documents 里多一个备份中没有的旧文件
    writeFileSync(join(dataDir, MAIN_DB_ENTRY), 'OLD-MAIN-DB');
    writeFileSync(join(dataDir, MAIN_DB_ENTRY + '-wal'), 'OLD-WAL');
    mkdirSync(join(dataDir, 'documents', 'clipper'), { recursive: true });
    writeFileSync(join(dataDir, 'documents', 'old-only.md'), 'stale');

    const outcome = await applyPendingRestore({ userDataPath: userData, dataDir });
    expect(outcome.applied).toBe(true);
    expect(outcome.mainRestored).toBe(true);
    expect(outcome.scopeDirsRestored).toEqual(['documents']);
    expect(readFileSync(join(dataDir, MAIN_DB_ENTRY), 'utf8')).toBe('NEW-MAIN-DB');
    expect(existsSync(join(dataDir, MAIN_DB_ENTRY + '-wal'))).toBe(false);
    expect(existsSync(join(dataDir, 'documents', 'old-only.md'))).toBe(false);
    expect(readFileSync(join(dataDir, 'documents', 'clipper', 'a.html'), 'utf8')).toBe(
      '<html>a</html>',
    );
    // 标记与暂存目录均已清理
    expect(readPendingRestore(userData)).toBeNull();
    expect(existsSync(staging)).toBe(false);
  });

  it('pi 部分：按计划写入槽位并执行 postCopy', async () => {
    const staging = join(userData, 'pending-restore-b');
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, MAIN_DB_ENTRY), 'NEW-MAIN-DB');
    writeFileSync(join(staging, PI_DB_ENTRY), 'NEW-PI-DB');
    const slotPath = join(userData, 'pi', 'ai.db');
    mkdirSync(join(userData, 'pi'), { recursive: true });
    writeFileSync(slotPath, 'OLD-PI-DB');
    writeFileSync(slotPath + '-wal', 'OLD-PI-WAL');
    stageRestore(staging, manifest({ includesAiConversations: true }));

    const postCopied: string[] = [];
    const plan: PlanPiRestoreFn = () => ({
      action: 'copy',
      slotPath,
      postCopy: (target) => {
        postCopied.push(target);
      },
    });
    const outcome = await applyPendingRestore({
      userDataPath: userData,
      dataDir,
      planPiRestore: plan,
    });
    expect(outcome.piRestored).toBe(true);
    expect(readFileSync(slotPath, 'utf8')).toBe('NEW-PI-DB');
    expect(existsSync(slotPath + '-wal')).toBe(false);
    expect(postCopied).toEqual([slotPath]);
  });

  it('pi 部分：计划跳过时槽位不动且带说明', async () => {
    const staging = join(userData, 'pending-restore-c');
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, MAIN_DB_ENTRY), 'NEW-MAIN-DB');
    writeFileSync(join(staging, PI_DB_ENTRY), 'NEW-PI-DB');
    const slotPath = join(userData, 'pi', 'ai.db');
    mkdirSync(join(userData, 'pi'), { recursive: true });
    writeFileSync(slotPath, 'OLD-PI-DB');
    stageRestore(staging, manifest({ includesAiConversations: true }));

    const plan: PlanPiRestoreFn = () => ({ action: 'skip', reason: 'pi 存储处于维护流程中' });
    const outcome = await applyPendingRestore({
      userDataPath: userData,
      dataDir,
      planPiRestore: plan,
    });
    expect(outcome.piRestored).toBe(false);
    expect(outcome.piNote).toContain('维护流程');
    expect(readFileSync(slotPath, 'utf8')).toBe('OLD-PI-DB');
  });

  it('备份不含 AI 对话时 pi 说明「备份不含 AI 对话」', async () => {
    const staging = join(userData, 'pending-restore-d');
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, MAIN_DB_ENTRY), 'NEW-MAIN-DB');
    stageRestore(staging, manifest({ includesAiConversations: false }));
    const outcome = await applyPendingRestore({ userDataPath: userData, dataDir });
    expect(outcome.piRestored).toBe(false);
    expect(outcome.piNote).toBe('备份不含 AI 对话');
  });

  it('favicons 图标缓存整目录替换：恢复后无需重新联网获取已备份图标', async () => {
    const staging = join(userData, 'pending-restore-g');
    mkdirSync(join(staging, 'favicons'), { recursive: true });
    writeFileSync(join(staging, MAIN_DB_ENTRY), 'NEW-MAIN-DB');
    writeFileSync(join(staging, 'favicons', 'c'.repeat(64) + '.bin'), 'icon-from-backup');
    stageRestore(staging, manifest({ scopeDirs: ['favicons'] }));

    // 当前在线缓存：备份之后又新拿到的图标（整目录替换语义下会被覆盖掉）
    mkdirSync(join(dataDir, 'favicons'), { recursive: true });
    writeFileSync(join(dataDir, 'favicons', 'd'.repeat(64) + '.bin'), 'cached-after-backup');

    const outcome = await applyPendingRestore({ userDataPath: userData, dataDir });
    expect(outcome.applied).toBe(true);
    expect(outcome.scopeDirsRestored).toEqual(['favicons']);
    expect(readFileSync(join(dataDir, 'favicons', 'c'.repeat(64) + '.bin'), 'utf8')).toBe(
      'icon-from-backup',
    );
    expect(existsSync(join(dataDir, 'favicons', 'd'.repeat(64) + '.bin'))).toBe(false);
  });

  it('暂存内容损坏时走失败路径：清标记、暂存改名 -failed、弹窗提示、不抛错', async () => {
    const staging = join(userData, 'pending-restore-e');
    // 暂存目录存在但缺主库快照（档案被外部破坏的模拟）
    mkdirSync(staging, { recursive: true });
    stageRestore(staging, manifest());

    const dialogs: string[] = [];
    const outcome = await applyPendingRestore({
      userDataPath: userData,
      dataDir,
      showErrorBox: (title) => dialogs.push(title),
    });
    expect(outcome.applied).toBe(false);
    expect(outcome.error).toBeTruthy();
    expect(dialogs).toHaveLength(1);
    expect(readPendingRestore(userData)).toBeNull();
    expect(existsSync(staging + '-failed')).toBe(true);
    expect(existsSync(staging)).toBe(false);
  });

  it('暂存目录整体丢失时同样走失败路径（无现场可保留也不抛错）', async () => {
    const staging = join(userData, 'pending-restore-f');
    stageRestore(staging, manifest()); // 目录从未创建

    const dialogs: string[] = [];
    const outcome = await applyPendingRestore({
      userDataPath: userData,
      dataDir,
      showErrorBox: (title) => dialogs.push(title),
    });
    expect(outcome.applied).toBe(false);
    expect(outcome.error).toBeTruthy();
    expect(dialogs).toHaveLength(1);
    expect(readPendingRestore(userData)).toBeNull();
  });
});
