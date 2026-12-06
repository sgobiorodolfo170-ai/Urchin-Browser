// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eryaNativeDatabase } from '../helpers/erya-native';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
import type { IDatabase } from '../../src/main/storage/types';
import {
  WEB_RECEIPT_MAX_ROWS,
  WEB_RECEIPT_TTL_MS,
  webJournalIntentSchema,
  webJournalRecordSchema,
  type WebJournalIntent,
  type WebJournalRecord,
} from '../../src/main/erya/web-journal-contract';

/** F005 D2：web 写回执 journal 的持久化、隔离、幂等与容量边界。 */

const owner = {
  profileId: 'profile',
  workspaceId: 'workspace',
  actorId: 'actor',
  windowId: 'window',
};
const documentBefore = {
  tabId: 'tab-1',
  origin: 'https://example.invalid',
  frameRef: 'main' as const,
  documentRevision: 'rev-1',
};
const targetDigest = 'a'.repeat(64);

function open(db: IDatabase = eryaNativeDatabase(':memory:')) {
  return { db, store: new EryaJournalStore(db, owner.profileId) };
}

function intent(overrides: Partial<WebJournalIntent> = {}) {
  return webJournalIntentSchema.parse({
    operationId: randomUUID(),
    owner,
    taskId: 'task-1',
    workspaceId: owner.workspaceId,
    toolId: 'web.click',
    documentBefore,
    targetDigest,
    createdAt: 1000,
    expiresAt: 1000 + WEB_RECEIPT_TTL_MS,
    ...overrides,
  });
}

function record(value: WebJournalRecord | { deleted: number } | null): WebJournalRecord {
  if (!value || !('operationId' in value)) throw Error('unexpected journal result');
  return value;
}

function committed(prior: WebJournalRecord, result: unknown = { status: 'applied' }) {
  return webJournalRecordSchema.parse({
    ...prior,
    phase: 'committed',
    effectStarted: true,
    receipt: {
      operationId: prior.operationId,
      resourceId: 'tab-1',
      beforeRevision: prior.documentBefore.documentRevision,
      afterRevision: 'w1-abcd',
    },
    status: 'applied',
    result,
    updatedAt: prior.updatedAt + 1,
  });
}

function insertRows(db: IDatabase, count: number, phase: string, expiresAt: number) {
  db.transaction(() => {
    const insert = db.prepare('INSERT INTO erya_web_receipts VALUES (?,?,?,?,?,?,?,?)');
    for (let index = 0; index < count; index += 1)
      insert.run(
        randomUUID(),
        JSON.stringify(owner),
        'task-1',
        phase,
        '{}',
        1, // created_at
        index + 1, // updated_at，按插入顺序递增
        expiresAt,
      );
  })();
}

describe('erya web 回执迁移', () => {
  it('从版本 4 升级到 5 并建立 erya_web_receipts', () => {
    const db = eryaNativeDatabase(':memory:');
    try {
      db.exec(
        "CREATE TABLE erya_meta (singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL,profile_id TEXT NOT NULL);INSERT INTO erya_meta VALUES(1,4,'profile');CREATE TABLE erya_operation_intents(operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,record_json TEXT NOT NULL);",
      );
      const store = new EryaJournalStore(db, owner.profileId);
      expect(db.prepare('SELECT version FROM erya_meta').get()).toEqual({ version: 5 });
      expect(
        (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='erya_web_receipts'",
            )
            .all() as { name: string }[]
        ).map((table) => table.name),
      ).toEqual(['erya_web_receipts']);
      expect(store.web({ action: 'web.sweep', now: 1000 })).toEqual({ deleted: 0 });
    } finally {
      db.close();
    }
  });

  it('未知版本或跨 profile 拒绝打开', () => {
    const newer = eryaNativeDatabase(':memory:');
    try {
      newer.exec(
        "CREATE TABLE erya_meta (singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL,profile_id TEXT NOT NULL);INSERT INTO erya_meta VALUES(1,6,'profile');CREATE TABLE erya_operation_intents(operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,record_json TEXT NOT NULL);",
      );
      expect(() => new EryaJournalStore(newer, owner.profileId)).toThrow('PERMISSION_DENIED');
    } finally {
      newer.close();
    }
    const foreign = eryaNativeDatabase(':memory:');
    try {
      foreign.exec(
        "CREATE TABLE erya_meta (singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL,profile_id TEXT NOT NULL);INSERT INTO erya_meta VALUES(1,4,'other');CREATE TABLE erya_operation_intents(operation_id TEXT PRIMARY KEY,owner_key TEXT NOT NULL,record_json TEXT NOT NULL);",
      );
      expect(() => new EryaJournalStore(foreign, owner.profileId)).toThrow('PERMISSION_DENIED');
    } finally {
      foreign.close();
    }
  });

  it('拒绝白名单之外的表', () => {
    const db = eryaNativeDatabase(':memory:');
    try {
      db.exec('CREATE TABLE invalid_data (id TEXT PRIMARY KEY)');
      expect(() => new EryaJournalStore(db, owner.profileId)).toThrow('PERMISSION_DENIED');
    } finally {
      db.close();
    }
  });
});

describe('erya web 回执生命周期', () => {
  it('prepare → effectStarted → commit 后可读且重复提交幂等', () => {
    const { store } = open();
    const operation = intent();
    const prepared = record(store.web({ action: 'web.prepare', intent: operation }));
    expect(prepared).toMatchObject({ phase: 'prepared', effectStarted: false, receipt: null });
    expect(
      record(store.web({ action: 'web.get', owner, operationId: operation.operationId })),
    ).toEqual(prepared);
    expect(record(store.web({ action: 'web.prepare', intent: operation })).operationId).toBe(
      operation.operationId,
    );

    const started = record(
      store.web({
        action: 'web.effectStarted',
        owner,
        operationId: operation.operationId,
      }),
    );
    expect(started.effectStarted).toBe(true);
    const done = committed(started);
    expect(record(store.web({ action: 'web.commit', record: done })).phase).toBe('committed');
    expect(
      record(store.web({ action: 'web.get', owner, operationId: operation.operationId })).phase,
    ).toBe('committed');
    // 相同回执重放返回既有记录，不产生第二次写入。
    expect(record(store.web({ action: 'web.commit', record: done })).phase).toBe('committed');
    expect(() =>
      store.web({ action: 'web.commit', record: committed(started, { status: 'navigated' }) }),
    ).toThrow('IDEMPOTENCY_CONFLICT');
  });

  it('commit 前必须标记效果开始，回执版本必须匹配', () => {
    const { store } = open();
    const operation = intent();
    const prepared = record(store.web({ action: 'web.prepare', intent: operation }));
    expect(() =>
      store.web({
        action: 'web.commit',
        record: webJournalRecordSchema.parse({ ...committed(prepared), effectStarted: false }),
      }),
    ).toThrow('STATE');
    const started = record(
      store.web({ action: 'web.effectStarted', owner, operationId: operation.operationId }),
    );
    expect(() =>
      store.web({
        action: 'web.commit',
        record: webJournalRecordSchema.parse({
          ...committed(started),
          receipt: {
            operationId: operation.operationId,
            resourceId: 'tab-1',
            beforeRevision: 'rev-2',
            afterRevision: 'w1-abcd',
          },
        }),
      }),
    ).toThrow('VALIDATION');
  });

  it('abort 标记未执行，未知操作与跨 owner 一律拒绝', () => {
    const { store } = open();
    const operation = intent();
    record(store.web({ action: 'web.prepare', intent: operation }));
    const aborted = record(
      store.web({
        action: 'web.abort',
        owner,
        operationId: operation.operationId,
        reason: 'STATE',
      }),
    );
    expect(aborted).toMatchObject({
      phase: 'aborted',
      effectStarted: false,
      receipt: null,
      errorCode: 'STATE',
    });
    expect(store.web({ action: 'web.get', owner, operationId: randomUUID() })).toBeNull();
    expect(() =>
      store.web({
        action: 'web.get',
        owner: { ...owner, windowId: 'other' },
        operationId: operation.operationId,
      }),
    ).toThrow('PERMISSION_DENIED');
    expect(() =>
      store.web({
        action: 'web.effectStarted',
        owner: { ...owner, profileId: 'other' },
        operationId: operation.operationId,
      }),
    ).toThrow('PERMISSION_DENIED');
  });

  it('重复 prepare 使用不同目标视为幂等冲突', () => {
    const { store } = open();
    const operation = intent();
    record(store.web({ action: 'web.prepare', intent: operation }));
    expect(() =>
      store.web({
        action: 'web.prepare',
        intent: intent({
          operationId: operation.operationId,
          documentBefore: { ...documentBefore, documentRevision: 'rev-2' },
        }),
      }),
    ).toThrow('IDEMPOTENCY_CONFLICT');
  });
});

describe('erya web 回执容量与保留期', () => {
  it('按 expires_at 清理过期回执', () => {
    const { db, store } = open();
    insertRows(db, 3, 'committed', 1500);
    insertRows(db, 2, 'prepared', 2500);
    expect(store.web({ action: 'web.sweep', now: 2000 })).toEqual({ deleted: 3 });
    expect(
      (db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as { count: number })
        .count,
    ).toBe(2);
  });

  it('超出上限时修剪最旧的已结束回执，未结束回执保留', () => {
    const { db, store } = open();
    insertRows(db, WEB_RECEIPT_MAX_ROWS - 1, 'committed', 1e15);
    insertRows(db, 1, 'prepared', 1e15);
    insertRows(db, 2, 'committed', 1e15);
    expect(store.web({ action: 'web.sweep', now: 2000 })).toEqual({ deleted: 2 });
    expect(() =>
      store.web({
        action: 'web.prepare',
        intent: intent({
          createdAt: 2000,
          expiresAt: 2000 + WEB_RECEIPT_TTL_MS,
        }),
      }),
    ).toThrow('BUDGET_EXCEEDED');
    expect(
      (db.prepare('SELECT COUNT(*) AS count FROM erya_web_receipts').get() as { count: number })
        .count,
    ).toBe(WEB_RECEIPT_MAX_ROWS);
  });
});

describe('erya web 回执敏感数据边界', () => {
  it('schema 拒绝填入明文、文件路径与未声明字段', () => {
    const { store } = open();
    const operation = intent({ toolId: 'web.fill' });
    const prepared = record(store.web({ action: 'web.prepare', intent: operation }));
    const base = committed(prepared);
    expect(
      webJournalRecordSchema.safeParse({
        ...base,
        fill: { expectedHash: 'b'.repeat(64), expectedLength: 3, text: 'secret' },
      }).success,
    ).toBe(false);
    expect(
      webJournalRecordSchema.safeParse({
        ...base,
        upload: { files: [{ name: 'a.txt', size: 3, path: 'C:\\secret\\a.txt' }] },
      }).success,
    ).toBe(false);
    expect(webJournalRecordSchema.safeParse({ ...base, text: 'secret' }).success).toBe(false);
    expect(
      webJournalIntentSchema.safeParse({
        ...operation,
        fill: { expectedHash: 'b'.repeat(64), expectedLength: 3, text: 'secret' },
      }).success,
    ).toBe(false);
  });

  it('持久化记录只保留摘要与文件名，不含填入原文', () => {
    const { db, store } = open();
    const operation = intent({
      toolId: 'web.fill',
      fill: { expectedHash: 'b'.repeat(64), expectedLength: 11 },
    });
    const prepared = record(store.web({ action: 'web.prepare', intent: operation }));
    record(
      store.web({
        action: 'web.effectStarted',
        owner,
        operationId: operation.operationId,
      }),
    );
    record(
      store.web({
        action: 'web.commit',
        record: committed(prepared, {
          resource: { resourceType: 'tab', resourceId: 'tab-1', scope: 'workspace' },
          document: documentBefore,
          status: 'filled',
          valueLength: 11,
          matched: true,
          receipt: committed(prepared).receipt,
          observedAt: 1000,
        }),
      }),
    );
    const row = db
      .prepare('SELECT record_json FROM erya_web_receipts WHERE operation_id=?')
      .get(operation.operationId) as { record_json: string };
    expect(row.record_json).not.toContain('a@b.invalid');
    expect(row.record_json).not.toContain('"text"');
    expect(row.record_json).toContain('"expectedHash"');
  });
});
