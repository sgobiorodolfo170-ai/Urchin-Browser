import type { IDatabase } from '../storage/types';
import {
  conversationActionSchema,
  conversationRecordSchema,
  summarizeConversation,
  type ConversationAction,
  type ConversationRecord,
  type ConversationSummary,
} from './conversation-contract';
import { eryaConversationSummarySchema } from '../../shared/erya-chat';

const ownerKey = (owner: { profileId: string; workspaceId: string }) =>
  JSON.stringify({ profileId: owner.profileId, workspaceId: owner.workspaceId });

function readRecord(row: {
  conversation_id: string;
  owner_key: string;
  revision: number;
  state_json: string;
}): ConversationRecord {
  const state: unknown = JSON.parse(row.state_json);
  return conversationRecordSchema.parse({
    id: row.conversation_id,
    revision: row.revision,
    state,
  });
}
/** 置顶会话优先，其次按更新时间与创建时间倒序。 */
function listSummaries(db: IDatabase, scope: string): ConversationSummary[] {
  return db
    .prepare(
      "SELECT summary_json FROM erya_conversations WHERE owner_key=? ORDER BY COALESCE(json_extract(summary_json,'$.pinned'),0) DESC, json_extract(summary_json,'$.updatedAt') DESC, json_extract(summary_json,'$.createdAt') DESC LIMIT 100",
    )
    .all(scope)
    .map((row) =>
      eryaConversationSummarySchema.parse(
        JSON.parse((row as { summary_json: string }).summary_json),
      ),
    );
}

export function handleEryaConversation(
  db: IDatabase,
  profileId: string,
  raw: ConversationAction,
): ConversationSummary[] | ConversationRecord | null {
  const action = conversationActionSchema.parse(raw);
  if (action.owner.profileId !== profileId) throw Error('PERMISSION_DENIED');
  if (action.action === 'conversation.save' && action.conversationId !== action.state.id)
    throw Error('VALIDATION');
  const scope = ownerKey(action.owner);
  if (action.action === 'conversation.list') return listSummaries(db, scope);
  if (action.action === 'conversation.create' || action.action === 'conversation.ensure') {
    return db.transaction(() => {
      if (action.action === 'conversation.ensure') {
        const latest = db
          .prepare(
            "SELECT conversation_id,owner_key,revision,state_json FROM erya_conversations WHERE owner_key=? ORDER BY COALESCE(json_extract(summary_json,'$.pinned'),0) DESC, json_extract(summary_json,'$.updatedAt') DESC,rowid DESC LIMIT 1",
          )
          .get(scope) as
          | { conversation_id: string; owner_key: string; revision: number; state_json: string }
          | undefined;
        if (latest) return readRecord(latest);
      }
      const existing = db
        .prepare(
          'SELECT conversation_id,owner_key,revision,state_json FROM erya_conversations WHERE conversation_id=?',
        )
        .get(action.conversationId) as
        | { conversation_id: string; owner_key: string; revision: number; state_json: string }
        | undefined;
      if (existing) {
        if (existing.owner_key !== scope) throw Error('PERMISSION_DENIED');
        return readRecord(existing);
      }
      const count = db
        .prepare('SELECT COUNT(*) AS count FROM erya_conversations WHERE owner_key=?')
        .get(scope) as { count: number };
      if (count.count >= 100) throw Error('BUDGET_EXCEEDED');
      const now = Date.now();
      const record = conversationRecordSchema.parse({
        id: action.conversationId,
        revision: 1,
        state: {
          id: action.conversationId,
          title: '新会话',
          createdAt: now,
          updatedAt: now,
          messages: [],
        },
      });
      db.prepare(
        'INSERT INTO erya_conversations (conversation_id,owner_key,revision,summary_json,state_json) VALUES (?,?,?,?,?)',
      ).run(
        record.id,
        scope,
        record.revision,
        JSON.stringify(summarizeConversation(record)),
        JSON.stringify(record.state),
      );
      return record;
    })();
  }
  if (action.action === 'conversation.delete') {
    return db.transaction(() => {
      const existing = db
        .prepare('SELECT owner_key FROM erya_conversations WHERE conversation_id=?')
        .get(action.conversationId) as { owner_key: string } | undefined;
      if (!existing) throw Error('NOT_FOUND');
      if (existing.owner_key !== scope) throw Error('PERMISSION_DENIED');
      db.prepare('DELETE FROM erya_conversations WHERE conversation_id=?').run(
        action.conversationId,
      );
      return listSummaries(db, scope);
    })();
  }
  if (action.action === 'conversation.pin') {
    return db.transaction(() => {
      const row = db
        .prepare('SELECT owner_key,summary_json FROM erya_conversations WHERE conversation_id=?')
        .get(action.conversationId) as { owner_key: string; summary_json: string } | undefined;
      if (!row) throw Error('NOT_FOUND');
      if (row.owner_key !== scope) throw Error('PERMISSION_DENIED');
      const summary = eryaConversationSummarySchema.parse(JSON.parse(row.summary_json));
      db.prepare('UPDATE erya_conversations SET summary_json=? WHERE conversation_id=?').run(
        JSON.stringify({ ...summary, pinned: action.pinned }),
        action.conversationId,
      );
      return listSummaries(db, scope);
    })();
  }
  return db.transaction(() => {
    const row = db
      .prepare(
        'SELECT conversation_id,owner_key,revision,summary_json,state_json FROM erya_conversations WHERE conversation_id=?',
      )
      .get(action.conversationId) as
      | {
          conversation_id: string;
          owner_key: string;
          revision: number;
          summary_json: string;
          state_json: string;
        }
      | undefined;
    if (!row) return null;
    if (row.owner_key !== scope) throw Error('PERMISSION_DENIED');
    const prior = readRecord(row);
    const priorPinned = (JSON.parse(row.summary_json) as { pinned?: unknown }).pinned === true;
    if (action.action === 'conversation.load') {
      if (!action.recover) return prior;
      const messages = prior.state.messages.map((message) =>
        message.state === 'running' || message.state === 'awaiting_approval'
          ? {
              ...message,
              state: 'failed' as const,
              error: '上次会话未完成，请重新发送。',
            }
          : message,
      );
      if (messages.every((message, index) => message === prior.state.messages[index])) return prior;
      const recovered = conversationRecordSchema.parse({
        id: prior.id,
        revision: prior.revision + 1,
        state: { ...prior.state, updatedAt: Date.now(), messages },
      });
      db.prepare(
        'UPDATE erya_conversations SET revision=?,summary_json=?,state_json=? WHERE conversation_id=?',
      ).run(
        recovered.revision,
        JSON.stringify(summarizeConversation(recovered, priorPinned)),
        JSON.stringify(recovered.state),
        recovered.id,
      );
      return recovered;
    }
    if ((row.revision ?? 0) !== action.expectedRevision) throw Error('REVISION_CONFLICT');
    if (Buffer.byteLength(JSON.stringify(action.state)) > 2 * 1024 * 1024)
      throw Error('BUDGET_EXCEEDED');
    const record = conversationRecordSchema.parse({
      id: prior.id,
      revision: prior.revision + 1,
      state: action.state,
    });
    db.prepare(
      'UPDATE erya_conversations SET revision=?,summary_json=?,state_json=? WHERE conversation_id=?',
    ).run(
      record.revision,
      JSON.stringify(summarizeConversation(record, priorPinned)),
      JSON.stringify(record.state),
      record.id,
    );
    return record;
  })();
}
