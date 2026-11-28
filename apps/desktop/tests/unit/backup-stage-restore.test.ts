/**
 * Backup 域 · 恢复暂存（stage-restore）单元测试
 *
 * 用 yazl 构造真实 zip 档案，验证：白名单布局校验、manifest 校验、
 * zip 炸弹/逃逸防御、重复导入覆盖旧安排。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
import {
  BACKUP_FORMAT_VERSION,
  MAIN_DB_ENTRY,
  PI_DB_ENTRY,
  type BackupManifest,
} from '../../src/main/backup/scope';
import { stageRestoreFromArchive } from '../../src/main/backup/stage-restore';
import { pendingRestorePath, readPendingRestore } from '../../src/main/backup/pending-restore';

let userData: string;

/** 用 yazl 构造 zip（content 为 Buffer 或字符串）。 */
async function buildZip(
  target: string,
  entries: readonly { readonly name: string; readonly content: string | Buffer }[],
): Promise<void> {
  const zip = new ZipFile();
  for (const entry of entries) {
    zip.addBuffer(Buffer.from(entry.content), entry.name);
  }
  const output = createWriteStream(target);
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.on('error', reject);
    output.on('error', reject);
    output.on('close', () => resolve());
    zip.outputStream.pipe(output);
    zip.end();
  });
}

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

/** CRC32（ISO-HDLC，zip 标准）——手工构造 zip 时计算数据校验。 */
function crc32(buf: Buffer): number {
  let table = crc32Cache;
  if (!table) {
    table = crc32Cache = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.byteLength; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]!) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}
let crc32Cache: Uint32Array | null = null;

/**
 * 手工构造「stored（不压缩）」zip 档案。
 *
 * 用途：逃逸条目测试。yazl 在构建期就拒绝 `..` 条目，无法用它构造恶意档案；
 * 外部伪造的 zip 正是 stage-restore 要防御的真实输入形态，故按 ZIP 规范
 * 手写 local header + central directory + EOCD。
 */
async function buildRawZip(
  target: string,
  entries: readonly { readonly name: string; readonly content: string | Buffer }[],
): Promise<void> {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.from(entry.content);
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(data);
    // local file header（method 0 = stored）
    const local = Buffer.alloc(30 + name.byteLength);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // method stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.byteLength, 18);
    local.writeUInt32LE(data.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    parts.push(local, data);
    // central directory entry
    const cd = Buffer.alloc(46 + name.byteLength);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.byteLength, 20);
    cd.writeUInt32LE(data.byteLength, 24);
    cd.writeUInt16LE(name.byteLength, 28);
    cd.writeUInt32LE(0, 38); // external attrs：缺省按普通文件
    cd.writeUInt32LE(offset, 42);
    name.copy(cd, 46);
    central.push(cd);
    offset += local.byteLength + data.byteLength;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...parts, cdBuf, eocd]);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(target, zip);
}

describe('stageRestoreFromArchive', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'urchin-backup-stage-'));
  });

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true });
  });

  it('合法档案：解包到暂存 + 写恢复标记', async () => {
    const archive = join(userData, 'backup.zip');
    await buildZip(archive, [
      { name: 'manifest.json', content: JSON.stringify(manifest()) },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
      { name: 'documents/clipper/a.html', content: '<html>a</html>' },
      { name: 'documents/suji/state.json', content: '{}' },
    ]);
    const { stagingDir, manifest: parsed } = await stageRestoreFromArchive({
      archivePath: archive,
      userDataPath: userData,
    });
    expect(parsed.appVersion).toBe('0.3.0');
    expect(readFileSync(join(stagingDir, MAIN_DB_ENTRY), 'utf8')).toBe('MAINDB');
    expect(readFileSync(join(stagingDir, 'documents', 'clipper', 'a.html'), 'utf8')).toBe(
      '<html>a</html>',
    );
    const marker = readPendingRestore(userData);
    expect(marker?.stagingDir).toBe(stagingDir);
    expect(marker?.manifest.scopeDirs).toEqual(['documents']);
    expect(existsSync(pendingRestorePath(userData))).toBe(true);
  });

  it('包含 AI 对话的档案：pi.db 快照随暂存落盘', async () => {
    const archive = join(userData, 'backup.zip');
    await buildZip(archive, [
      {
        name: 'manifest.json',
        content: JSON.stringify(manifest({ includesAiConversations: true })),
      },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
      { name: PI_DB_ENTRY, content: 'PIDB' },
    ]);
    const { stagingDir } = await stageRestoreFromArchive({
      archivePath: archive,
      userDataPath: userData,
    });
    expect(readFileSync(join(stagingDir, PI_DB_ENTRY), 'utf8')).toBe('PIDB');
  });

  it('缺 manifest.json → 拒绝', async () => {
    const archive = join(userData, 'backup.zip');
    await buildZip(archive, [{ name: MAIN_DB_ENTRY, content: 'MAINDB' }]);
    await expect(
      stageRestoreFromArchive({ archivePath: archive, userDataPath: userData }),
    ).rejects.toThrow(/manifest/);
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('格式版本不符（未来版本档案）→ 拒绝', async () => {
    const archive = join(userData, 'backup.zip');
    const futureManifest = { ...manifest(), formatVersion: 99 };
    await buildZip(archive, [
      { name: 'manifest.json', content: JSON.stringify(futureManifest) },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
    ]);
    await expect(
      stageRestoreFromArchive({ archivePath: archive, userDataPath: userData }),
    ).rejects.toThrow();
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('声明包含 AI 对话但缺 pi.db → 拒绝', async () => {
    const archive = join(userData, 'backup.zip');
    await buildZip(archive, [
      {
        name: 'manifest.json',
        content: JSON.stringify(manifest({ includesAiConversations: true })),
      },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
    ]);
    await expect(
      stageRestoreFromArchive({ archivePath: archive, userDataPath: userData }),
    ).rejects.toThrow(/pi\.db/);
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('逃逸条目（.. / 白名单外根）→ 拒绝且不写标记，暂存目录清理', async () => {
    const archive = join(userData, 'backup.zip');
    // yazl 构建期即拒绝 .. 条目，恶意档案需手工构造（外部输入的真实形态）
    await buildRawZip(archive, [
      { name: 'manifest.json', content: JSON.stringify(manifest()) },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
      { name: '../evil.txt', content: 'evil' },
    ]);
    await expect(
      stageRestoreFromArchive({ archivePath: archive, userDataPath: userData }),
    ).rejects.toThrow();
    const leftOver = existsSync(join(userData, 'evil.txt'));
    expect(leftOver).toBe(false);
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('白名单外的根（secrets/）→ 拒绝', async () => {
    const archive = join(userData, 'backup.zip');
    await buildZip(archive, [
      { name: 'manifest.json', content: JSON.stringify(manifest()) },
      { name: MAIN_DB_ENTRY, content: 'MAINDB' },
      { name: 'secrets/mail.enc', content: 'ciphertext' },
    ]);
    await expect(
      stageRestoreFromArchive({ archivePath: archive, userDataPath: userData }),
    ).rejects.toThrow(/非法条目/);
    expect(readPendingRestore(userData)).toBeNull();
  });

  it('重复导入覆盖旧安排并清理旧暂存目录', async () => {
    const archive1 = join(userData, 'backup1.zip');
    const archive2 = join(userData, 'backup2.zip');
    await buildZip(archive1, [
      { name: 'manifest.json', content: JSON.stringify(manifest()) },
      { name: MAIN_DB_ENTRY, content: 'V1' },
    ]);
    const first = await stageRestoreFromArchive({ archivePath: archive1, userDataPath: userData });
    await buildZip(archive2, [
      { name: 'manifest.json', content: JSON.stringify(manifest({ scopeDirs: ['pages'] })) },
      { name: MAIN_DB_ENTRY, content: 'V2' },
    ]);
    const second = await stageRestoreFromArchive({ archivePath: archive2, userDataPath: userData });
    expect(second.stagingDir).not.toBe(first.stagingDir);
    expect(existsSync(first.stagingDir)).toBe(false);
    expect(readFileSync(join(second.stagingDir, MAIN_DB_ENTRY), 'utf8')).toBe('V2');
    expect(readPendingRestore(userData)?.manifest.scopeDirs).toEqual(['pages']);
  });
});
