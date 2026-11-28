/**
 * Backup 域 · 恢复标记读写单元测试（真实临时目录）
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKUP_FORMAT_VERSION, type BackupManifest } from '../../src/main/backup/scope';
import {
  clearPendingRestore,
  pendingRestorePath,
  readPendingRestore,
  writePendingRestore,
} from '../../src/main/backup/pending-restore';

let userData: string;

function manifest(): BackupManifest {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: '0.3.0',
    createdAt: '2026-11-29T00:00:00.000Z',
    includesAiConversations: false,
    scopeDirs: ['documents'],
  };
}

describe('pending-restore', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'urchin-backup-marker-'));
  });

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true });
  });

  it('写入后可读回（round-trip）', () => {
    const staging = join(userData, 'pending-restore-1');
    mkdirSync(staging, { recursive: true });
    writePendingRestore(userData, {
      version: 1,
      stagingDir: staging,
      createdAt: '2026-11-29T00:00:00.000Z',
      appVersion: '0.3.0',
      manifest: manifest(),
    });
    const marker = readPendingRestore(userData);
    expect(marker?.stagingDir).toBe(staging);
    expect(marker?.manifest.scopeDirs).toEqual(['documents']);
    // 标记文件真实落盘
    const raw = JSON.parse(readFileSync(pendingRestorePath(userData), 'utf8')) as {
      version: number;
    };
    expect(raw.version).toBe(1);
  });

  it('无标记时返回 null', () => {
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('标记损坏（非法 JSON / 字段漂移）按 null 处理，不抛错', () => {
    writeFileSync(pendingRestorePath(userData), '{not json', 'utf8');
    expect(readPendingRestore(userData)).toBeNull();
    writeFileSync(
      pendingRestorePath(userData),
      JSON.stringify({ version: 99, garbage: true }),
      'utf8',
    );
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('clearPendingRestore 同时删除标记与暂存目录', () => {
    const staging = join(userData, 'pending-restore-2');
    mkdirSync(join(staging, 'documents'), { recursive: true });
    writeFileSync(join(staging, 'documents', 'a.md'), 'x', 'utf8');
    writePendingRestore(userData, {
      version: 1,
      stagingDir: staging,
      createdAt: '2026-11-29T00:00:00.000Z',
      appVersion: '0.3.0',
      manifest: manifest(),
    });
    clearPendingRestore(userData);
    expect(existsSync(pendingRestorePath(userData))).toBe(false);
    expect(existsSync(staging)).toBe(false);
  });

  it('clearPendingRestore 幂等（无标记也不抛错）', () => {
    expect(() => clearPendingRestore(userData)).not.toThrow();
  });
});
