-- Frozen from MIGRATIONS_AI version 1 at f6c1066f; only synthetic records are seeded.
CREATE TABLE conversations (
  id TEXT PRIMARY KEY, tab_id TEXT, provider_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  streaming_state TEXT NOT NULL DEFAULT 'idle'
);
CREATE INDEX idx_conversations_tab ON conversations(tab_id);
CREATE TABLE conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, metadata TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX idx_messages_conv ON conversation_messages(conversation_id, created_at);
CREATE TABLE providers (
  id TEXT PRIMARY KEY, package_path TEXT NOT NULL, manifest TEXT NOT NULL,
  config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  installed_at INTEGER NOT NULL, last_used_at INTEGER
);
CREATE TABLE provider_secrets_index (
  provider_id TEXT NOT NULL, key_name TEXT NOT NULL, PRIMARY KEY (provider_id, key_name)
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
