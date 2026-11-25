// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  unlinkSync,
  appendFileSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FileEryaMemoryLedger } from '../../src/main/erya/memory-ledger';
import { EryaMemoryStore } from '../../src/main/erya/memory-store';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'erya-ledger-')),
    values = new Map<string, unknown>(),
    profileId = randomUUID();
  let fail = false;
  const db = {
    get: <T>(key: string) => structuredClone(values.get(key) ?? null) as T | null,
    set: (key: string, value: unknown) => {
      if (fail) throw Error('WRITE_FAILED');
      values.set(key, structuredClone(value));
    },
  };
  const ledger = new FileEryaMemoryLedger(root, () => profileId);
  const store = new EryaMemoryStore(db, () => 1000, ledger);
  return {
    root,
    values,
    profileId,
    db,
    ledger,
    store,
    fail: () => {
      fail = true;
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
describe('independent memory deletion ledger and controlled restore', () => {
  it('filters deleted and corrected IDs on old snapshot restore across store recreation', () => {
    const f = fixture();
    try {
      const first = f.store.change('a', 0, { content: 'deleted' });
      f.store.change('a', 1, { content: 'obsolete' });
      const backup = f.store.backup('a', f.profileId);
      f.store.change('a', 2, { id: first.items[0]!.id });
      f.store.change('a', 3, { id: backup.snapshot.items[1]!.id, content: 'corrected' });
      const reopened = new EryaMemoryStore(
        f.db,
        () => 1000,
        new FileEryaMemoryLedger(f.root, () => f.profileId),
      );
      expect(reopened.restore('a', 4, backup, f.profileId)).toEqual({ revision: 5, items: [] });
      expect(f.ledger.read('a')!.retired.size).toBe(3);
      expect(readFileSync(join(f.root, readdirSync(f.root)[0]!), 'utf8')).not.toContain('obsolete');
    } finally {
      f.close();
    }
  });
  it('prevents revival after a main-store rollback and after failure between ledger and main-store writes', () => {
    const f = fixture();
    try {
      const first = f.store.change('a', 0, { content: 'do not revive' });
      const old = structuredClone(f.values.get('erya.memory.v1.a'));
      f.fail();
      expect(() => f.store.change('a', 1, { id: first.items[0]!.id })).toThrow('WRITE_FAILED');
      f.values.set('erya.memory.v1.a', old);
      expect(f.store.read('a')).toEqual({ revision: 2, items: [] });
      expect(() => f.store.select('a', { revision: 2, ids: [first.items[0]!.id] })).toThrow(
        'REVISION_CONFLICT',
      );
    } finally {
      f.close();
    }
  });
  it.each(['missing', 'partial', 'checksum'] as const)(
    'quarantines a %s ledger and requires a fresh generation before writing',
    (mode) => {
      const f = fixture();
      try {
        f.store.change('a', 0, { content: 'old' });
        const backup = f.store.backup('a', f.profileId),
          file = join(f.root, readdirSync(f.root)[0]!);
        if (mode === 'missing') unlinkSync(file);
        else if (mode === 'partial') appendFileSync(file, '{partial');
        else
          writeFileSync(
            file,
            readFileSync(file, 'utf8').replace(
              '"retired":[]',
              '"retired":["00000000-0000-4000-8000-000000000009"]',
            ),
          );
        expect(() => f.store.read('a')).toThrow();
        expect(() => f.store.restore('a', 1, backup, f.profileId)).toThrow();
        expect(f.store.startFresh('a')).toEqual({ revision: 2, items: [] });
        expect(() => f.store.restore('a', 2, backup, f.profileId)).toThrow('STATE');
        expect(() => f.store.startFresh('a')).toThrow('STATE');
      } finally {
        f.close();
      }
    },
  );
  it('rejects wrong profile/workspace, stale revisions, duplicate IDs and missing continuity', () => {
    const f = fixture();
    try {
      f.store.change('a', 0, { content: 'a' });
      const backup = f.store.backup('a', f.profileId);
      expect(() => f.store.restore('a', 0, backup, f.profileId)).toThrow('REVISION_CONFLICT');
      expect(() => f.store.restore('a', 1, backup, randomUUID())).toThrow('STATE');
      expect(() => f.store.restore('a', 1, { ...backup, workspaceId: 'b' }, f.profileId)).toThrow(
        'STATE',
      );
      expect(() =>
        f.store.restore(
          'a',
          1,
          {
            ...backup,
            snapshot: {
              ...backup.snapshot,
              items: [backup.snapshot.items[0], backup.snapshot.items[0]],
            },
          },
          f.profileId,
        ),
      ).toThrow('STATE');
      expect(() => f.store.restore('b', 0, backup, f.profileId)).toThrow('STATE');
      const other = new EryaMemoryStore(
        f.db,
        () => 1000,
        new FileEryaMemoryLedger(f.root, () => randomUUID()),
      );
      expect(() => other.read('a')).toThrow('STATE');
    } finally {
      f.close();
    }
  });
});
