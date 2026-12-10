// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { eryaNativeDatabase } from '../helpers/erya-native';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
import type { JournalOwner } from '../../src/main/erya/owner-contract';

const owner: JournalOwner = {
  profileId: 'profile',
  workspaceId: 'workspace',
  actorId: 'actor',
  windowId: 'window',
};
const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'erya-conversation-'));
  roots.push(root);
  const store = new EryaJournalStore(eryaNativeDatabase(join(root, 'erya.db')), owner.profileId);
  return { store, close: () => store.close() };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Erya conversation persistence', () => {
  it('creates, lists, saves and reloads workspace-scoped conversations with CAS revisions', () => {
    const f = fixture();
    try {
      const id = randomUUID();
      const created = f.store.conversation({
        action: 'conversation.create',
        owner,
        conversationId: id,
      });
      expect(created).toMatchObject({ id, revision: 1, state: { title: '新会话', messages: [] } });
      const state = {
        id,
        title: '第一个问题',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [
          {
            id: randomUUID(),
            prompt: '你好',
            state: 'completed' as const,
            response: '你好，二丫。',
            historyKey: 'legacy',
            clientMessageId: randomUUID(),
            requestHash: 'a'.repeat(64),
          },
        ],
      };
      const saved = f.store.conversation({
        action: 'conversation.save',
        owner,
        conversationId: id,
        expectedRevision: 1,
        state,
      });
      expect(saved).toMatchObject({ id, revision: 2, state: { title: '第一个问题' } });
      expect(f.store.conversation({ action: 'conversation.list', owner })).toEqual([
        expect.objectContaining({ id, title: '第一个问题', messageCount: 1, revision: 2 }),
      ]);
      expect(
        f.store.conversation({ action: 'conversation.load', owner, conversationId: id }),
      ).toEqual(saved);
      expect(() =>
        f.store.conversation({
          action: 'conversation.save',
          owner,
          conversationId: id,
          expectedRevision: 1,
          state,
        }),
      ).toThrow('REVISION_CONFLICT');
      expect(() =>
        f.store.conversation({
          action: 'conversation.load',
          owner: { ...owner, workspaceId: 'other' },
          conversationId: id,
        }),
      ).toThrow('PERMISSION_DENIED');
    } finally {
      f.close();
    }
  });

  it('ensures one initial conversation and recovers interrupted messages only on explicit recovery', () => {
    const f = fixture();
    try {
      const id = randomUUID();
      const ensured = f.store.conversation({
        action: 'conversation.ensure',
        owner,
        conversationId: id,
      });
      expect(ensured).toMatchObject({ id, revision: 1 });
      expect(
        f.store.conversation({
          action: 'conversation.ensure',
          owner,
          conversationId: randomUUID(),
        }),
      ).toEqual(ensured);
      const state = {
        id,
        title: '未完成的问题',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [
          {
            id: randomUUID(),
            prompt: '继续',
            state: 'running' as const,
            historyKey: 'legacy',
            clientMessageId: randomUUID(),
            requestHash: 'b'.repeat(64),
          },
        ],
      };
      f.store.conversation({
        action: 'conversation.save',
        owner,
        conversationId: id,
        expectedRevision: 1,
        state,
      });
      expect(
        f.store.conversation({ action: 'conversation.load', owner, conversationId: id }),
      ).toMatchObject({ revision: 2, state: { messages: [{ state: 'running' }] } });
      expect(
        f.store.conversation({
          action: 'conversation.load',
          owner,
          conversationId: id,
          recover: true,
        }),
      ).toMatchObject({
        revision: 3,
        state: { messages: [{ state: 'failed', error: '上次会话未完成，请重新发送。' }] },
      });
    } finally {
      f.close();
    }
  });

  it('pins and deletes conversations without touching other workspace sessions', () => {
    const f = fixture();
    try {
      const first = randomUUID(),
        second = randomUUID();
      f.store.conversation({ action: 'conversation.create', owner, conversationId: first });
      f.store.conversation({ action: 'conversation.create', owner, conversationId: second });
      f.store.conversation({
        action: 'conversation.pin',
        owner,
        conversationId: first,
        pinned: true,
      });
      expect(f.store.conversation({ action: 'conversation.list', owner })).toEqual([
        expect.objectContaining({ id: first, pinned: true }),
        expect.objectContaining({ id: second }),
      ]);
      f.store.conversation({ action: 'conversation.delete', owner, conversationId: first });
      expect(f.store.conversation({ action: 'conversation.list', owner })).toEqual([
        expect.objectContaining({ id: second }),
      ]);
      expect(() =>
        f.store.conversation({
          action: 'conversation.pin',
          owner,
          conversationId: first,
          pinned: false,
        }),
      ).toThrow('NOT_FOUND');
    } finally {
      f.close();
    }
  });

  it('rejects mismatched conversation IDs and invalid persisted summaries', () => {
    const f = fixture();
    try {
      const id = randomUUID();
      f.store.conversation({ action: 'conversation.create', owner, conversationId: id });
      expect(() =>
        f.store.conversation({
          action: 'conversation.save',
          owner,
          conversationId: id,
          expectedRevision: 1,
          state: {
            id: randomUUID(),
            title: '错误会话',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            messages: [],
          },
        }),
      ).toThrow('VALIDATION');
      expect(
        f.store.conversation({ action: 'conversation.load', owner, conversationId: randomUUID() }),
      ).toBeNull();
    } finally {
      f.close();
    }
  });
});
