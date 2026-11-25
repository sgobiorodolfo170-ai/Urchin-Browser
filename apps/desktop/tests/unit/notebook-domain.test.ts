// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SujiPersistence } from '../../src/main/settings/suji-persistence';
import { SettingsManager } from '../../src/main/settings/settings-manager';
import { NotebookDomain, notebookRevision } from '../../src/main/settings/notebook-domain';
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notebook-domain-'));
  roots.push(root);
  const disk = new SujiPersistence({ get: () => null, set: () => undefined }, root);
  const store = {
    get: (key: string) => disk.get('settings:' + key),
    set: (_key: string, value: unknown) => disk.set('settings:notebook.state', value),
  };
  disk.set('settings:notebook.state', {
    version: 1,
    notebooks: [
      { id: 'nb', name: 'work' },
      { id: 'other', name: 'other' },
    ],
    notes: [],
    tasks: [{ text: 'preserve task' }],
    stickies: [],
    images: [],
  });
  return { root, disk, store, domain: new NotebookDomain(store) };
}
const allowed = () => true;
function create(f: ReturnType<typeof fixture>) {
  return {
    action: 'note.create' as const,
    operationId: randomUUID(),
    notebookId: 'nb',
    expectedSnapshotRevision: notebookRevision(f.store.get('notebook.state')),
    title: 'created',
    content: 'body',
  };
}
describe('notebook trusted domain using real file persistence', () => {
  it('gives an explicitly approved identical-content update a new version even within the same clock tick', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const f = fixture(),
      first = f.domain.execute(create(f), allowed);
    const current = f.domain.readNote('nb', first.noteId, allowed);
    const result = f.domain.execute(
      {
        action: 'note.update',
        operationId: randomUUID(),
        notebookId: 'nb',
        noteId: first.noteId,
        expectedSnapshotRevision: notebookRevision(f.store.get('notebook.state')),
        expectedNoteRevision: current.revision,
        title: current.note.title,
        content: current.note.content,
      },
      allowed,
    );
    expect(result.noteRevision).not.toBe(first.noteRevision);
    expect(f.domain.readNote('nb', first.noteId, allowed).note.content).toBe(current.note.content);
  });
  it('refreshes external Markdown changes before CAS and keeps committed receipts when archiving is deferred', () => {
    const f = fixture(),
      command = create(f),
      receipt = f.domain.execute(command, allowed);
    const manager = new SettingsManager(f.disk),
      domain = new NotebookDomain(manager);
    const oldRevision = notebookRevision(manager.get('notebook.state'));
    const index = JSON.parse(readFileSync(join(f.disk.root, 'state.json'), 'utf8')) as {
      notes: { file: string }[];
    };
    writeFileSync(join(f.disk.root, index.notes[0]!.file), 'external change');
    expect(domain.readNote('nb', receipt.noteId, allowed).note.content).toBe('external change');
    expect(() => domain.saveUi(f.store.get('notebook.state'), oldRevision)).toThrow(
      'NOTEBOOK_REVISION_CONFLICT',
    );
    writeFileSync(join(f.disk.root, '.trash'), 'blocked archive');
    const update = {
      action: 'note.update',
      operationId: randomUUID(),
      notebookId: 'nb',
      noteId: receipt.noteId,
      expectedSnapshotRevision: notebookRevision(manager.get('notebook.state')),
      expectedNoteRevision: domain.readNote('nb', receipt.noteId, allowed).revision,
      title: 'updated',
      content: 'committed',
    };
    const result = domain.execute(update, allowed);
    expect(domain.lookup(update.operationId, 'nb', allowed)).toEqual(result);
    expect(domain.readNote('nb', receipt.noteId, allowed).note.content).toBe('committed');
  });
  it('rechecks the snapshot after final authorization before committing', () => {
    const f = fixture(),
      command = create(f);
    let checks = 0;
    expect(() =>
      f.domain.execute(command, () => {
        if (++checks === 2) {
          const current = f.store.get('notebook.state') as Record<string, unknown>;
          f.domain.saveUi({ ...current, marker: 'other UI write' }, notebookRevision(current));
        }
        return true;
      }),
    ).toThrow('NOTEBOOK_REVISION_CONFLICT');
    expect(f.domain.readNotebook('nb', allowed).notes).toHaveLength(0);
  });
  it('creates once, reopens receipts, preserves unrelated state and exposes exact readback', () => {
    const f = fixture(),
      command = create(f);
    const receipt = f.domain.execute(command, allowed);
    expect(new NotebookDomain(f.store).execute(command, allowed)).toEqual(receipt);
    expect(f.domain.lookup(command.operationId, 'nb', allowed)).toEqual(receipt);
    expect(f.domain.lookup(command.operationId, 'other', allowed)).toBeNull();
    expect(f.domain.readNote('nb', receipt.noteId, allowed)).toMatchObject({
      note: { content: 'body' },
      revision: receipt.noteRevision,
    });
    expect(f.domain.readNotebook('nb', allowed).notes).toHaveLength(1);
    expect(JSON.stringify(f.store.get('notebook.state'))).toContain('preserve task');
    expect(() => f.domain.execute({ ...command, content: 'changed' }, allowed)).toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
  });
  it('rejects stale UI and object updates and never lets UI remove or forge receipts', () => {
    const f = fixture(),
      old = f.store.get('notebook.state'),
      command = create(f),
      receipt = f.domain.execute(command, allowed);
    expect(() => f.domain.saveUi(old, notebookRevision(old))).toThrow('NOTEBOOK_REVISION_CONFLICT');
    const state = f.store.get('notebook.state') as Record<string, unknown>;
    f.domain.saveUi({ ...state, _eryaNotebook: { forged: true } }, notebookRevision(state));
    expect(f.domain.lookup(command.operationId, 'nb', allowed)).toEqual(receipt);
    const next = {
      action: 'note.update',
      operationId: randomUUID(),
      notebookId: 'nb',
      noteId: receipt.noteId,
      expectedSnapshotRevision: notebookRevision(f.store.get('notebook.state')),
      expectedNoteRevision: receipt.noteRevision,
      title: 'updated',
      content: 'updated body',
    };
    const updated = f.domain.execute(next, allowed);
    expect(updated.noteRevision).not.toBe(receipt.noteRevision);
    expect(() =>
      f.domain.execute(
        {
          ...next,
          operationId: randomUUID(),
          expectedSnapshotRevision: notebookRevision(f.store.get('notebook.state')),
        },
        allowed,
      ),
    ).toThrow('NOTEBOOK_REVISION_CONFLICT');
  });
  it('enforces caller checks and notebook membership before effects', () => {
    const f = fixture(),
      command = create(f);
    expect(() => f.domain.execute(command, () => false)).toThrow('PERMISSION_DENIED');
    let checks = 0;
    expect(() => f.domain.execute(command, () => ++checks === 1)).toThrow('PERMISSION_DENIED');
    expect(f.domain.readNotebook('nb', allowed).notes).toHaveLength(0);
    expect(() => f.domain.execute({ ...command, notebookId: 'missing' }, allowed)).toThrow(
      'NOTEBOOK_NOT_FOUND',
    );
    expect(() => f.domain.execute({ ...command, arbitraryScript: 'bad' }, allowed)).toThrow();
  });
  it('reconciles a committed write after the host loses the acknowledgement without creating a second note', () => {
    const f = fixture(),
      command = create(f);
    const broken = new NotebookDomain({
      get: f.store.get,
      set: (key, value) => {
        f.store.set(key, value);
        throw Error('HOST_INTERRUPTED');
      },
    });
    expect(() => broken.execute(command, allowed)).toThrow('HOST_INTERRUPTED');
    const reopened = new NotebookDomain(f.store);
    expect(reopened.lookup(command.operationId, 'nb', allowed)).not.toBeNull();
    expect(reopened.readNotebook('nb', allowed).notes).toHaveLength(1);
  });
  it('leaves the old body and index intact when staging a later note fails before index commit', () => {
    const f = fixture(),
      command = create(f),
      receipt = f.domain.execute(command, allowed);
    const path = join(f.disk.root, 'state.json'),
      before = readFileSync(path, 'utf8');
    const state = f.store.get('notebook.state') as { notes: { id: string; content: string }[] };
    expect(() =>
      f.store.set('notebook.state', {
        ...state,
        notes: [
          { ...state.notes[0], content: 'uncommitted' },
          { id: 'bad', notebookId: 'missing', title: 'bad', content: 'bad' },
        ],
      }),
    ).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(f.domain.readNote('nb', receipt.noteId, allowed).note.content).toBe('body');
  });
});
