/**
 * Backup 域 · better-sqlite3 生产实现（在线快照 + 快照净化）
 *
 * 设计理由：原生模块保持**按需 dynamic import**（dev.176 事故教训，同
 * import/sqlite-readonly.ts 先例）——备份功能首次使用才加载，缺失时只影响
 * 备份功能，不拖垮主进程启动。
 *
 * 快照采用 better-sqlite3 `db.backup(destination)`（SQLite Online Backup API）：
 * 在 WAL 模式下也能得到包含已写 WAL 内容的页级一致快照，且不阻塞在线库读写；
 * 输出为独立单文件库，净化（删除凭据类行）只作用于快照副本。
 */

/** 快照 + 净化所需的最小接口（不泄漏 better-sqlite3 类型，便于单测注入）。 */
export interface SnapshotDatabase {
  /** 在线快照；同步实现允许（单测用文件复制模拟） */
  backup(destination: string): void | Promise<void>;
  exec(sql: string): void;
  prepare(sql: string): { get(...params: readonly unknown[]): unknown };
  close(): void;
}

/** 工厂允许异步实现（生产按需加载 better-sqlite3；单测注入 stub）。 */
export type SnapshotDatabaseFactory = (
  path: string,
  options?: { fileMustExist?: boolean },
) => SnapshotDatabase | Promise<SnapshotDatabase>;

/** 生产默认工厂：按需加载 better-sqlite3。 */
export async function defaultSnapshotDatabaseFactory(): Promise<SnapshotDatabaseFactory> {
  const { default: SqliteCtor } = await import('better-sqlite3');
  return (path, options) =>
    new SqliteCtor(path, {
      fileMustExist: options?.fileMustExist ?? false,
    }) as unknown as SnapshotDatabase;
}

/**
 * 在线快照：source → dest（dest 必须不存在，backup() 语义要求）。
 * 打开普通连接（非 readonly）：Online Backup 从连接读页即可，WAL 场景下
 * 第二连接与在线库并发读写是 SQLite 支持的常规形态。
 */
export async function snapshotDatabase(
  factory: SnapshotDatabaseFactory,
  sourcePath: string,
  destPath: string,
): Promise<void> {
  const db = await factory(sourcePath, { fileMustExist: true });
  try {
    await db.backup(destPath);
  } finally {
    db.close();
  }
}

/**
 * 在快照副本上逐条执行净化 SQL（容错：pi 旧槽位库可能缺表/缺列，
 * 单条失败仅记录，不影响其余净化与整体备份）。
 */
export async function sanitizeSnapshot(
  factory: SnapshotDatabaseFactory,
  snapshotPath: string,
  statements: readonly string[],
  onSkipped?: (sql: string, error: unknown) => void,
): Promise<void> {
  const db = await factory(snapshotPath);
  try {
    for (const sql of statements) {
      try {
        db.exec(sql);
      } catch (error) {
        onSkipped?.(sql, error);
      }
    }
  } finally {
    // close() 会把 WAL 内容 checkpoint 回主文件，zip 只收主文件
    db.close();
  }
}
