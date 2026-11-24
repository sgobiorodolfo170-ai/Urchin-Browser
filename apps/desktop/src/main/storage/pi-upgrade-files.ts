/** 升级状态文件和合作式锁；gate只保护锁的取得/归档，不持有数据库连接。 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  lstatSync,
  fstatSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PI_UPGRADE_ID } from './pi-upgrade-plan';
import {
  checkedUpgradePath,
  upgradeHash,
  type UpgradePaths,
  type UpgradeSession,
} from './pi-upgrade-inspect';

export const upgradeLockSchema = z
  .object({
    version: z.literal(1),
    migrationId: z.literal(PI_UPGRADE_ID),
    token: z.string().uuid(),
    pid: z.number().int().positive(),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type UpgradeLock = z.infer<typeof upgradeLockSchema>;
export const upgradeScope = (paths: UpgradePaths) =>
  upgradeHash(JSON.stringify([paths.userData, paths.data]));
export function readBoundedUpgradeFile(paths: UpgradePaths, path: string): string {
  checkedUpgradePath(paths.userData, path);
  if (lstatSync(path).size > 256_000) throw new Error('state-file-too-large');
  return readFileSync(path, 'utf8');
}
export function writeUpgradeSession(paths: UpgradePaths, session: UpgradeSession): void {
  const temp = checkedUpgradePath(
    paths.userData,
    join(paths.stateDir, `journal-${randomUUID()}.tmp`),
  );
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(session));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  checkedUpgradePath(paths.userData, paths.journal);
  renameSync(temp, paths.journal);
}
function createLease(paths: UpgradePaths, path: string): UpgradeLock {
  checkedUpgradePath(paths.userData, path);
  const owner: UpgradeLock = {
    version: 1,
    migrationId: PI_UPGRADE_ID,
    token: randomUUID(),
    pid: process.pid,
    scope: upgradeScope(paths),
  };
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(owner));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return owner;
}
function releaseLease(paths: UpgradePaths, path: string, owner: UpgradeLock): void {
  const current = upgradeLockSchema.parse(JSON.parse(readBoundedUpgradeFile(paths, path)));
  if (current.token !== owner.token || current.scope !== owner.scope)
    throw new Error('lock-owner-changed');
  unlinkSync(path);
}
/** 所有新协议的获取/恢复路径均通过同一gate，避免恢复者抢走刚创建的新锁。 */
export function withUpgradeGate<T>(paths: UpgradePaths, action: () => T): T {
  mkdirSync(paths.stateDir, { recursive: true });
  checkedUpgradePath(paths.userData, paths.stateDir);
  const gate = checkedUpgradePath(paths.userData, join(paths.stateDir, 'gate.json'));
  const owner = createLease(paths, gate);
  try {
    return action();
  } finally {
    releaseLease(paths, gate, owner);
  }
}
export function acquireUpgradeLock(paths: UpgradePaths): UpgradeLock {
  return withUpgradeGate(paths, () => createLease(paths, paths.lock));
}
export function releaseUpgradeLock(paths: UpgradePaths, owner: UpgradeLock): void {
  withUpgradeGate(paths, () => releaseLease(paths, paths.lock, owner));
}
export function reserveUpgradeStage(paths: UpgradePaths, session: UpgradeSession): UpgradeSession {
  checkedUpgradePath(paths.userData, paths.stage);
  const fd = openSync(paths.stage, 'wx', 0o600);
  let stageIdentity: string;
  try {
    const stat = fstatSync(fd, { bigint: true });
    stageIdentity = `${stat.dev}:${stat.ino}`;
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const next = { ...session, stageIdentity };
  writeUpgradeSession(paths, next);
  return next;
}
