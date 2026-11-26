/**
 * M8 Storage Layer · 迁移机制
 *
 * 依据：契约 H §3 / §4 / §6 / ST4 决策
 * 职责：
 * 1. 定义主库（urchin.db）schema 迁移
 * 2. 定义 Pi 库（pi.db）schema 迁移
 * 3. 提供 runMigrations 函数，基于 schema_migrations 表做版本追踪
 *
 * ST4 决策：自定义 schema_migrations + raw SQL，不引入额外依赖。
 */

import type { Migration, IDatabase } from './types';

/** 主库迁移列表（windows/tabs/bookmarks/history/settings） */
export const MIGRATIONS_MAIN: readonly Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE IF NOT EXISTS windows (
        id TEXT PRIMARY KEY,
        bounds TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tabs (
        id TEXT PRIMARY KEY,
        window_id TEXT NOT NULL REFERENCES windows(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title TEXT,
        index_in_window INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tabs_window ON tabs(window_id);

      CREATE TABLE IF NOT EXISTS bookmarks (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES bookmarks(id) ON DELETE CASCADE,
        url TEXT,
        title TEXT NOT NULL,
        type TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bookmarks_parent ON bookmarks(parent_id);

      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL,
        title TEXT,
        visited_at INTEGER NOT NULL,
        visit_count INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_history_url ON history(url);
      CREATE INDEX IF NOT EXISTS idx_history_visited ON history(visited_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  // M25 邮箱模块：账户/文件夹/邮件缓存。密码不落 SQLite，走 safeStorage。
  // 表名以 mail_ 前缀隔离，与其他模块无外键关联（ON DELETE CASCADE 仅在 mail_ 表间生效）。
  {
    version: 2,
    up: `
      CREATE TABLE IF NOT EXISTS mail_accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        imap_host TEXT NOT NULL,
        imap_port INTEGER NOT NULL,
        imap_secure INTEGER NOT NULL DEFAULT 1,
        smtp_host TEXT,
        smtp_port INTEGER,
        smtp_secure INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mail_folders (
        account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        delimiter TEXT NOT NULL DEFAULT '/',
        flags TEXT NOT NULL DEFAULT '[]',
        msg_count INTEGER NOT NULL DEFAULT 0,
        unseen INTEGER NOT NULL DEFAULT 0,
        last_synced_at INTEGER,
        PRIMARY KEY (account_id, path)
      );

      CREATE TABLE IF NOT EXISTS mail_messages (
        account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
        folder TEXT NOT NULL,
        uid INTEGER NOT NULL,
        subject TEXT,
        from_addr TEXT,
        to_addrs TEXT,
        date TEXT,
        size INTEGER,
        flags TEXT NOT NULL DEFAULT '[]',
        fetched_at INTEGER,
        PRIMARY KEY (account_id, folder, uid)
      );
      CREATE INDEX IF NOT EXISTS idx_mail_messages_folder
        ON mail_messages(account_id, folder, date DESC);
    `,
  },
  // M25 邮箱缓存持久化（Phase 1）：正文缓存列——已读过的邮件正文不重新拉取
  {
    version: 3,
    up: `
      ALTER TABLE mail_messages ADD COLUMN body_html TEXT;
      ALTER TABLE mail_messages ADD COLUMN body_text TEXT;
    `,
  },
  // M2/M5/M6 favicon 持久化：图标由主进程缓存为 urchin://favicon/<hash>，
  // 书签/历史只存协议 URL，重启后无需重新抓取即可显示。
  {
    version: 4,
    up: `
      ALTER TABLE bookmarks ADD COLUMN favicon TEXT;
      ALTER TABLE history ADD COLUMN favicon TEXT;
    `,
  },
  {
    version: 5,
    up: `
      CREATE TABLE calendar_calendars (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE calendar_requests (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE calendar_events (
        id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendar_calendars(id),
        start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, version INTEGER NOT NULL,
        deleted_at TEXT, payload TEXT NOT NULL, idempotency_key TEXT UNIQUE
      );
      CREATE INDEX idx_calendar_range ON calendar_events(calendar_id, start_at, end_at);
      CREATE TABLE calendar_audit_log (id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
        action TEXT NOT NULL, at TEXT NOT NULL, version INTEGER NOT NULL, actor TEXT NOT NULL);
    `,
  },
  {
    version: 6,
    up: `
      CREATE TABLE calendar_event_exceptions (series_id TEXT NOT NULL REFERENCES calendar_events(id), occurrence_date TEXT NOT NULL, payload TEXT, deleted_at TEXT, PRIMARY KEY(series_id, occurrence_date));
      CREATE TABLE calendar_reminder_deliveries (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE INDEX idx_calendar_delivery_due ON calendar_reminder_deliveries(json_extract(payload,'$.dismissed'), json_extract(payload,'$.dueAt'));
      CREATE TABLE calendar_restore_snapshots (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    `,
  },
  { version: 7, up: `ALTER TABLE mail_accounts ADD COLUMN auth_provider TEXT;` },
  {
    version: 8,
    up: `
      CREATE TABLE bookmark_revision (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision TEXT NOT NULL);
      INSERT INTO bookmark_revision VALUES (1, lower(hex(randomblob(16))));
      CREATE TRIGGER bookmark_revision_insert AFTER INSERT ON bookmarks BEGIN
        UPDATE bookmark_revision SET revision=lower(hex(randomblob(16))) WHERE singleton=1;
      END;
      CREATE TRIGGER bookmark_revision_update AFTER UPDATE ON bookmarks BEGIN
        UPDATE bookmark_revision SET revision=lower(hex(randomblob(16))) WHERE singleton=1;
      END;
      CREATE TRIGGER bookmark_revision_delete AFTER DELETE ON bookmarks BEGIN
        UPDATE bookmark_revision SET revision=lower(hex(randomblob(16))) WHERE singleton=1;
      END;
      CREATE TABLE bookmark_operations (
        operation_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
        request_hash TEXT NOT NULL, receipt_json TEXT NOT NULL
      );
    `,
  },
  {
    version: 9,
    up: `
    CREATE TABLE mail_resource_refs (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE, folder TEXT NOT NULL, uid INTEGER NOT NULL, uid_validity TEXT NOT NULL, message_id TEXT NOT NULL, payload TEXT NOT NULL, cached_at INTEGER NOT NULL, UNIQUE(account_id,folder,uid,uid_validity,message_id));
    CREATE TABLE mail_local_drafts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE, revision TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE mail_send_attempts (operation_id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, request_hash TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('reserved','accepted','partial','failed','unknown')), payload TEXT NOT NULL);
    CREATE TABLE erya_collaboration_workflows (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE mail_collaboration_operations (operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, receipt TEXT NOT NULL);
  `,
  },
];

/** Pi 库迁移列表（conversations/messages/providers/secrets_index） */
export const MIGRATIONS_PI: readonly Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        tab_id TEXT,
        provider_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        streaming_state TEXT NOT NULL DEFAULT 'idle'
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_tab ON conversations(tab_id);

      CREATE TABLE IF NOT EXISTS conversation_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conv ON conversation_messages(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        package_path TEXT NOT NULL,
        manifest TEXT NOT NULL,
        config TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        installed_at INTEGER NOT NULL,
        last_used_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS provider_secrets_index (
        provider_id TEXT NOT NULL,
        key_name TEXT NOT NULL,
        PRIMARY KEY (provider_id, key_name)
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
];

/**
 * 运行数据库迁移。
 *
 * @param db better-sqlite3 Database 实例
 * @param migrations 迁移列表（按 version 升序）
 *
 * ST4 决策：基于 schema_migrations 表追踪已应用版本，每个迁移在事务内执行。
 */
export function runMigrations(db: IDatabase, migrations: readonly Migration[]): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as
    { v: number | null } | undefined;
  const current = row?.v ?? 0;

  for (const m of migrations) {
    if (m.version <= current) continue;
    const tx = db.transaction(() => {
      db.exec(m.up);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        m.version,
        Date.now(),
      );
    });
    tx();
  }
}
