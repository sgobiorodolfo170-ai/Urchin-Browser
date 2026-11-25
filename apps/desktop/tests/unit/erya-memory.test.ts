// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { EryaMemoryStore } from '../../src/main/erya/memory-store';
import { eryaPreviewRequestSchema } from '../../src/shared/erya-preview-contract';
function fixture() {
  const values = new Map<string, unknown>();
  const db = {
    get: <T>(key: string) => (structuredClone(values.get(key)) ?? null) as T | null,
    set: (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    },
  };
  return { store: new EryaMemoryStore(db), db, values };
}
describe('explicit local Erya memory', () => {
  it('corrects by replacement, invalidates old IDs and preserves no obsolete content', () => {
    const { store, db } = fixture();
    const first = store.change('a', 0, { content: 'obsolete' });
    const oldId = first.items[0]!.id;
    const next = store.change('a', 1, { id: oldId, content: 'corrected', expiresAt: null });
    expect(next.items).toHaveLength(1);
    expect(next.items[0]).toMatchObject({ content: 'corrected', supersedesId: oldId });
    expect(next.items[0]!.id).not.toBe(oldId);
    expect(JSON.stringify(new EryaMemoryStore(db).read('a'))).not.toContain('obsolete');
    expect(() => store.select('a', { revision: 2, ids: [oldId] })).toThrow('REVISION_CONFLICT');
    expect(() => store.change('a', 1, { id: oldId, content: 'late' })).toThrow('REVISION_CONFLICT');
  });
  it('rejects expiry on selection even when the snapshot version is unchanged, including after reopening', () => {
    const { db } = fixture();
    let now = 1000;
    const store = new EryaMemoryStore(db, () => now);
    expect(() => store.change('a', 0, { content: 'invalid', expiresAt: now })).toThrow('STATE');
    const first = store.change('a', 0, { content: 'temporary', expiresAt: 2000 });
    const selection = { revision: 1, ids: [first.items[0]!.id] };
    expect(store.select('a', selection)).toHaveLength(1);
    now = 2000;
    expect(store.read('a').items[0]!.expired).toBe(true);
    expect(() => store.select('a', selection)).toThrow('REVISION_CONFLICT');
    expect(() => new EryaMemoryStore(db, () => now).select('a', selection)).toThrow(
      'REVISION_CONFLICT',
    );
    const renewed = store.change('a', 1, {
      id: selection.ids[0]!,
      content: 'renewed',
      expiresAt: 3000,
    });
    expect(store.select('a', { revision: 2, ids: [renewed.items[0]!.id] })).toHaveLength(1);
  });
  it('selects exact ids at the current version and rejects unknown, repeated or stale selections', () => {
    const { store } = fixture();
    const s = store.change('a', 0, { content: 'selected' });
    const id = s.items[0]!.id;
    expect(store.select('a', { revision: 1, ids: [id] })).toEqual([{ id, content: 'selected' }]);
    expect(() => store.select('b', { revision: 1, ids: [id] })).toThrow('REVISION_CONFLICT');
    expect(() => store.select('a', { revision: 1, ids: [id, id] })).toThrow();
    expect(() =>
      store.select('a', { revision: 1, ids: ['00000000-0000-4000-8000-000000000009'] }),
    ).toThrow('REVISION_CONFLICT');
    store.change('a', 1, { id });
    expect(() => store.select('a', { revision: 1, ids: [id] })).toThrow('REVISION_CONFLICT');
  });
  it('persists only confirmed content within its workspace and survives store recreation', () => {
    const { store, db } = fixture();
    const saved = store.change('a', 0, { content: '  我的偏好  ' });
    expect(saved.items[0]!.content).toBe('我的偏好');
    expect(saved.items[0]!.source).toBe('user-confirmed');
    expect(new EryaMemoryStore(db).read('a')).toEqual(saved);
    expect(store.read('b').items).toEqual([]);
  });
  it('rejects stale save and delete, keeps revisions after emptying and rejects replay', () => {
    const { store } = fixture();
    const first = store.change('a', 0, { content: 'preference' });
    const id = first.items[0]!.id;
    expect(() => store.change('a', 0, { id })).toThrow('REVISION_CONFLICT');
    expect(store.change('a', 1, { id })).toEqual({ revision: 2, items: [] });
    expect(() => store.change('a', 1, { content: 'preference' })).toThrow('REVISION_CONFLICT');
    expect(() => store.change('a', 2, { id })).toThrow('STATE');
  });
  it('bounds contents, duplicate entries and total capacity without evicting existing items', () => {
    const { store } = fixture();
    expect(() => store.change('a', 0, { content: ' ' })).toThrow();
    expect(() => store.change('a', 0, { content: 'x'.repeat(2001) })).toThrow();
    store.change('a', 0, { content: '0' });
    expect(() => store.change('a', 1, { content: '0' })).toThrow('STATE');
    for (let i = 1; i < 50; i++) store.change('a', i, { content: String(i) });
    expect(() => store.change('a', 50, { content: 'overflow' })).toThrow('BUDGET_EXCEEDED');
    expect(store.read('a').items).toHaveLength(50);
    const old = store.read('a').items[0]!.id;
    const corrected = store.change('a', 50, { id: old, content: 'replacement', expiresAt: null });
    expect(corrected.items).toHaveLength(50);
    expect(corrected.items.some((item) => item.id === old)).toBe(false);
  });
  it('fails closed on damaged records and requires explicit confirmation in IPC', () => {
    const { store, values } = fixture();
    values.set('erya.memory.v1.a', { revision: 0, items: [{ content: 'bad' }] });
    expect(() => store.read('a')).toThrow();
    const request = {
      action: 'memory.save',
      workspaceId: 'a',
      expectedRevision: 0,
      content: 'hello',
    };
    expect(eryaPreviewRequestSchema.safeParse(request).success).toBe(false);
    expect(eryaPreviewRequestSchema.safeParse({ ...request, confirmed: true }).success).toBe(true);
    expect(
      eryaPreviewRequestSchema.safeParse({ ...request, confirmed: true, actorId: 'fake' }).success,
    ).toBe(false);
  });
});
