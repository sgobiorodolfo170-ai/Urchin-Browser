// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotebookDomain, notebookRevision } from '../../src/main/settings/notebook-domain';
import { normalizeNotebookState } from '../../src/renderer/notebook/normalize';
import { SujiPersistence } from '../../src/main/settings/suji-persistence';
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
const allowed = () => true;
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notebook-collaboration-'));
  roots.push(root);
  const disk = new SujiPersistence({ get: () => null, set: () => undefined }, root);
  const store = {
    get: (key: string) => disk.get(`settings:${key || 'notebook.state'}`),
    set: (_key: string, value: unknown) => disk.set('settings:notebook.state', value),
  };
  const state = {
    version: 1,
    notebooks: [
      { id: 'nb', name: 'work', createdAt: 1 },
      { id: 'other', name: 'other', createdAt: 1 },
    ],
    notes: [
      {
        id: 'note',
        notebookId: 'nb',
        title: 'keep',
        content: 'untouched',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    tasks: [
      { id: 'task', notebookId: 'nb', text: 'prepare', done: false, createdAt: 1 },
      { id: 'other-task', notebookId: 'other', text: 'PRIVATE', done: false, createdAt: 1 },
    ],
    stickies: [
      {
        id: 'sticky',
        notebookId: 'nb',
        text: 'selected',
        x: 10,
        y: 20,
        width: 240,
        height: 180,
        color: 'amber',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'media',
        notebookId: 'nb',
        text: 'hidden media caption',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        color: 'pink',
        imagePath: 'C:\\private\\secret.png',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'outside',
        notebookId: 'other',
        text: 'PRIVATE STICKY',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        color: 'sky',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    images: [{ id: 'image', filePath: 'C:\\private\\video.mp4' }],
    viewports: { nb: { panX: 12, panY: 13, zoom: 1 } },
  };
  store.set('', state);
  const domain = new NotebookDomain(store),
    api = domain.collaboration;
  const snapshot = () => notebookRevision(store.get(''));
  const command = (action: string, fields: Record<string, unknown> = {}) => ({
    action,
    operationId: randomUUID(),
    notebookId: 'nb',
    expectedSnapshotRevision: snapshot(),
    ...fields,
  });
  const selected = () => api.readSelection('nb', ['task'], ['sticky'], allowed);
  return { root, disk, store, state, domain, api, snapshot, command, selected };
}
describe('notebook/task/canvas trusted collaboration using real files', () => {
  it('keeps notebook rename revisions and email provenance after a normal UI load/save', () => {
    const f = fixture();
    const selected = f.selected();
    const command = f.command('notebook.rename', {
        resourceId: 'nb',
        expectedResourceRevision: selected.notebookRevision,
        name: 'work',
      }),
      receipt = f.api.execute(command, allowed);
    const task = f.command('task.create', {
        text: 'Sourced task',
        source: { type: 'email', id: 'a'.repeat(64) },
      }),
      taskReceipt = f.api.execute(task, allowed);
    const note = f.domain.execute(
      {
        action: 'note.create',
        operationId: randomUUID(),
        notebookId: 'nb',
        expectedSnapshotRevision: f.snapshot(),
        title: 'Sourced note',
        content: 'Facts',
        source: { type: 'email', id: 'a'.repeat(64) },
      },
      allowed,
    );
    const normalized = normalizeNotebookState(f.store.get(''));
    f.domain.saveUi(normalized, f.snapshot());
    expect(f.api.verify(receipt.operationId, 'nb', command, allowed).verified).toBe(true);
    expect(f.api.verify(taskReceipt.operationId, 'nb', task, allowed).verified).toBe(true);
    expect(f.domain.readNote('nb', note.noteId, allowed).note.source).toEqual({
      type: 'email',
      id: 'a'.repeat(64),
    });
  });

  it('reads only the exact selected objects and strips media paths and text', () => {
    const f = fixture(),
      result = f.api.readSelection('nb', ['task'], ['sticky', 'media'], allowed);
    expect(result.tasks.map((item) => item.id)).toEqual(['task']);
    expect(result.stickies[1]).toMatchObject({ media: true, text: '' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|secret.png|video.mp4|hidden media caption/);
    expect(() => f.api.readSelection('nb', ['other-task'], [], allowed)).toThrow(
      'NOTEBOOK_NOT_FOUND',
    );
    expect(() => f.api.readSelection('nb', [], ['outside'], allowed)).toThrow('NOTEBOOK_NOT_FOUND');
    expect(() => f.api.readSelection('nb', ['task', 'task'], [], allowed)).toThrow(
      'NOTEBOOK_SELECTION_INVALID',
    );
    expect(() => f.api.readSelection('missing', [], [], allowed)).toThrow('NOTEBOOK_NOT_FOUND');
    expect(() => f.api.readSelection('nb', [], [], () => false)).toThrow('PERMISSION_DENIED');
  });
  it('previews without writing, creates tasks once and persists original receipts across reopen', () => {
    const f = fixture(),
      command = f.command('task.create', { text: 'next action' }),
      before = f.snapshot();
    expect(f.api.preview(command, allowed)).toMatchObject({
      before: null,
      after: { text: 'next action', done: false },
    });
    expect(f.snapshot()).toBe(before);
    const receipt = f.api.execute(command, allowed);
    expect(new NotebookDomain(f.store).collaboration.execute(command, allowed)).toEqual(receipt);
    expect(f.api.lookup(command.operationId, 'nb', allowed, command)).toEqual(receipt);
    expect(f.api.verify(command.operationId, 'nb', command, allowed)).toEqual({
      receipt,
      verified: true,
    });
    expect(f.api.lookup(command.operationId, 'other', allowed, command)).toBeNull();
    expect(
      f.api.lookup(command.operationId, 'nb', allowed, { ...command, text: 'different' }),
    ).toBeNull();
    expect(() => f.api.execute({ ...command, text: 'different' }, allowed)).toThrow(
      'IDEMPOTENCY_CONFLICT',
    );
    const state = f.store.get('') as typeof f.state;
    expect(state.tasks).toHaveLength(3);
    expect(state.notes).toEqual(f.state.notes);
    expect(state.stickies).toEqual(f.state.stickies);
    expect(state.images).toEqual(f.state.images);
    expect(state.viewports).toEqual(f.state.viewports);
  });
  it('edits task text and completion separately without adding invented scheduling fields', () => {
    const f = fixture();
    let selected = f.selected();
    f.api.execute(
      f.command('task.update', {
        resourceId: 'task',
        expectedResourceRevision: selected.tasks[0]!.revision,
        text: 'revised',
      }),
      allowed,
    );
    selected = f.selected();
    expect(selected.tasks[0]).toMatchObject({ text: 'revised', done: false });
    const receipt = f.api.execute(
      f.command('task.complete', {
        resourceId: 'task',
        expectedResourceRevision: selected.tasks[0]!.revision,
        done: true,
      }),
      allowed,
    );
    expect(f.selected().tasks[0]).toMatchObject({
      text: 'revised',
      done: true,
      revision: receipt.resourceRevision,
    });
    expect(() =>
      f.api.execute(f.command('task.create', { text: 'bad', dueDate: 'tomorrow' }), allowed),
    ).toThrow();
  });
  it('updates only selected sticky text, moves separately and keeps outside objects intact', () => {
    const f = fixture(),
      original = f.selected().stickies[0]!;
    const update = f.command('sticky.update', {
      resourceId: 'sticky',
      expectedResourceRevision: original.revision,
      text: 'summary',
    });
    expect(f.api.preview(update, allowed)).toMatchObject({
      before: { text: 'selected', x: 10, y: 20 },
      after: { text: 'summary', x: 10, y: 20 },
    });
    f.api.execute(update, allowed);
    const edited = f.selected().stickies[0]!;
    expect(edited).toMatchObject({
      text: 'summary',
      x: 10,
      y: 20,
      width: 240,
      height: 180,
      color: 'amber',
    });
    f.api.execute(
      f.command('sticky.move', {
        resourceId: 'sticky',
        expectedResourceRevision: edited.revision,
        x: -50,
        y: 80,
      }),
      allowed,
    );
    expect(f.selected().stickies[0]).toMatchObject({
      text: 'summary',
      x: -50,
      y: 80,
      width: 240,
      height: 180,
      color: 'amber',
    });
    const state = f.store.get('') as typeof f.state;
    expect(state.stickies.slice(1)).toEqual(f.state.stickies.slice(1));
    expect(state.images).toEqual(f.state.images);
    expect(state.notes).toEqual(f.state.notes);
    const media = f.api.readSelection('nb', [], ['media'], allowed).stickies[0]!;
    expect(() =>
      f.api.execute(
        f.command('sticky.update', {
          resourceId: 'media',
          expectedResourceRevision: media.revision,
          text: 'bad',
        }),
        allowed,
      ),
    ).toThrow('NOTEBOOK_MEDIA_UNSUPPORTED');
  });
  it('creates a visible text sticky and rejects paths, nonfinite or oversized geometry', () => {
    const f = fixture(),
      command = f.command('sticky.create', {
        text: 'new',
        x: 40,
        y: 60,
        width: 240,
        height: 180,
        color: 'violet',
      });
    for (const extra of [{ x: Infinity }, { y: 1000001 }, { width: -1 }, { imagePath: 'C:\\x' }])
      expect(() => f.api.execute({ ...command, ...extra }, allowed)).toThrow();
    const receipt = f.api.execute(command, allowed);
    expect(f.api.readSelection('nb', [], [receipt.resourceId], allowed).stickies[0]).toMatchObject({
      text: 'new',
      x: 40,
      y: 60,
      media: false,
      revision: receipt.resourceRevision,
    });
    expect(f.api.verify(command.operationId, 'nb', command, allowed)).toEqual({
      receipt,
      verified: true,
    });
  });
  it('creates and renames a notebook without losing its Markdown or changing unrelated state', () => {
    const f = fixture(),
      selected = f.selected();
    const command = f.command('notebook.rename', {
      resourceId: 'nb',
      expectedResourceRevision: selected.notebookRevision,
      name: 'renamed',
    });
    const receipt = f.api.execute(command, allowed);
    expect(f.selected().notebook).toMatchObject({ id: 'nb', name: 'renamed' });
    expect(f.api.verify(command.operationId, 'nb', command, allowed)).toEqual({
      receipt,
      verified: true,
    });
    expect(f.selected().notebookRevision).toBe(receipt.resourceRevision);
    expect(f.domain.readNote('nb', 'note', allowed).note.content).toBe('untouched');
    const create = {
      action: 'notebook.create',
      operationId: randomUUID(),
      expectedSnapshotRevision: f.snapshot(),
      name: 'new book',
    };
    const created = f.api.execute(create, allowed);
    expect(f.api.verify(create.operationId, created.resourceId, create, allowed)).toEqual({
      receipt: created,
      verified: true,
    });
    expect(f.domain.listNotebooks(allowed)).toContainEqual({
      id: created.resourceId,
      title: 'new book',
      revision: f.snapshot(),
    });
    expect(f.api.execute(create, allowed)).toEqual(created);
    expect((f.store.get('') as typeof f.state).notebooks).toHaveLength(3);
    const index = JSON.parse(readFileSync(join(f.disk.root, 'state.json'), 'utf8')) as {
      notes: { file: string }[];
    };
    expect(readFileSync(join(f.disk.root, index.notes[0]!.file), 'utf8')).toBe('untouched');
  });
  it('rejects stale approvals after UI text or drag edits, including object and parent mismatch', () => {
    const f = fixture(),
      selected = f.selected();
    const command = f.command('sticky.update', {
      resourceId: 'sticky',
      expectedResourceRevision: selected.stickies[0]!.revision,
      text: 'AI',
    });
    f.domain.saveUi(
      {
        ...f.state,
        stickies: f.state.stickies.map((item) =>
          item.id === 'sticky' ? { ...item, x: 500 } : item,
        ),
      },
      f.snapshot(),
    );
    expect(() => f.api.execute(command, allowed)).toThrow('NOTEBOOK_REVISION_CONFLICT');
    expect(() =>
      f.api.execute({ ...command, expectedSnapshotRevision: f.snapshot() }, allowed),
    ).toThrow('NOTEBOOK_REVISION_CONFLICT');
    expect(() =>
      f.api.execute(
        f.command('task.update', {
          resourceId: 'other-task',
          expectedResourceRevision: selected.tasks[0]!.revision,
          text: 'bad',
        }),
        allowed,
      ),
    ).toThrow('NOTEBOOK_NOT_FOUND');
    expect(f.selected().stickies[0]).toMatchObject({ x: 500, text: 'selected' });
  });
  it('rechecks revocation and CAS immediately before publishing and during preview/selection', () => {
    const f = fixture(),
      command = f.command('task.create', { text: 'no write' });
    let checks = 0;
    expect(() => f.api.execute(command, () => ++checks === 1)).toThrow('PERMISSION_DENIED');
    checks = 0;
    expect(() => f.api.preview(command, () => ++checks === 1)).toThrow('PERMISSION_DENIED');
    checks = 0;
    expect(() => f.api.readSelection('nb', [], [], () => ++checks === 1)).toThrow(
      'PERMISSION_DENIED',
    );
    checks = 0;
    expect(() =>
      f.api.execute(command, () => {
        if (++checks === 2) f.domain.saveUi({ ...f.state, marker: 'concurrent UI' }, f.snapshot());
        return true;
      }),
    ).toThrow('NOTEBOOK_REVISION_CONFLICT');
    expect((f.store.get('') as typeof f.state).tasks).toHaveLength(2);
  });
  it('preserves protected receipts through UI saves and resolves lost acknowledgements without replay', () => {
    const f = fixture(),
      command = f.command('task.create', { text: 'once' });
    const broken = new NotebookDomain({
      get: f.store.get,
      set: (key, value) => {
        f.store.set(key, value);
        throw Error('ACK_LOST');
      },
    });
    expect(() => broken.collaboration.execute(command, allowed)).toThrow('ACK_LOST');
    const receipt = f.api.lookup(command.operationId, 'nb', allowed, command);
    expect(receipt).not.toBeNull();
    const current = f.store.get('') as Record<string, unknown>;
    f.domain.saveUi({ ...current, _eryaCollaboration: { forged: true } }, f.snapshot());
    expect(f.api.lookup(command.operationId, 'nb', allowed, command)).toEqual(receipt);
    expect(f.api.verify(command.operationId, 'nb', command, allowed).verified).toBe(true);
    expect((f.store.get('') as typeof f.state).tasks).toHaveLength(3);
    expect(() => f.domain.saveUi(f.state, notebookRevision(f.state))).toThrow(
      'NOTEBOOK_REVISION_CONFLICT',
    );
    const latest = f.store.get('') as typeof f.state;
    f.domain.saveUi(
      {
        ...latest,
        tasks: latest.tasks.map((item) =>
          item.id === receipt!.resourceId ? { ...item, text: 'later user edit' } : item,
        ),
      },
      f.snapshot(),
    );
    const after = f.snapshot();
    expect(f.api.verify(command.operationId, 'nb', command, allowed)).toEqual({
      receipt,
      verified: false,
    });
    expect(f.snapshot()).toBe(after);
    expect(
      (f.store.get('') as typeof f.state).tasks.find((item) => item.id === receipt!.resourceId)
        ?.text,
    ).toBe('later user edit');
  });
  it('keeps note and collaboration receipts together through UI replacement and subsequent note writes', () => {
    const f = fixture(),
      command = f.command('task.create', { text: 'task' });
    const receipt = f.api.execute(command, allowed);
    const noteCommand = {
      action: 'note.create',
      operationId: randomUUID(),
      notebookId: 'nb',
      expectedSnapshotRevision: f.snapshot(),
      title: 'new note',
      content: 'new body',
    };
    const noteReceipt = f.domain.execute(noteCommand, allowed);
    const state = f.store.get('') as Record<string, unknown>;
    const business = { ...state };
    delete business._eryaCollaboration;
    delete business._eryaNotebook;
    f.domain.saveUi(business, f.snapshot());
    expect(f.api.verify(command.operationId, 'nb', command, allowed)).toEqual({
      receipt,
      verified: true,
    });
    expect(f.domain.lookup(noteCommand.operationId, 'nb', allowed, noteCommand)).toEqual(
      noteReceipt,
    );
  });
  it('rejects corrupt receipts, duplicate IDs, orphans and bounded selection violations without effects', () => {
    const f = fixture();
    expect(f.api.lookup(randomUUID(), 'nb', allowed)).toBeNull();
    expect(
      f.api.verify(randomUUID(), 'nb', f.command('task.create', { text: 'none' }), allowed),
    ).toEqual({ receipt: null, verified: false });
    expect(() =>
      f.api.readSelection(
        'nb',
        Array.from({ length: 101 }, (_, index) => `task-${index}`),
        [],
        allowed,
      ),
    ).toThrow();
    for (const patch of [
      { tasks: [f.state.tasks[0], f.state.tasks[0]] },
      { tasks: [{ ...f.state.tasks[0], notebookId: 'absent' }] },
      { notebooks: [f.state.notebooks[0], f.state.notebooks[0]] },
    ]) {
      f.store.set('', { ...f.state, ...patch });
      const before = f.snapshot();
      expect(() => f.api.execute(f.command('task.create', { text: 'bad state' }), allowed)).toThrow(
        'NOTEBOOK_STATE_INVALID',
      );
      expect(f.snapshot()).toBe(before);
    }
    f.store.set('', { ...f.state, _eryaCollaboration: { broken: true } });
    expect(() =>
      f.api.execute(f.command('task.create', { text: 'bad metadata' }), allowed),
    ).toThrow();
    expect(() => f.domain.saveUi(f.state, f.snapshot())).toThrow();
  });
  it('does not truncate long unselected text or grant permissions through method calls', () => {
    const f = fixture(),
      long = 'x'.repeat(16001);
    f.store.set('', {
      ...f.state,
      tasks: f.state.tasks.map((item) =>
        item.id === 'other-task' ? { ...item, text: long } : item,
      ),
    });
    const command = f.command('task.create', { text: 'bounded' });
    f.api.execute(command, allowed);
    expect(f.selected().tasks[0]!.text).toBe('prepare');
    expect(() => f.api.readSelection('other', ['other-task'], [], allowed)).toThrow();
    expect(
      (f.store.get('') as typeof f.state).tasks.find((item) => item.id === 'other-task')!.text,
    ).toBe(long);
    expect(() => f.api.execute(command, () => false)).toThrow('PERMISSION_DENIED');
    expect(() => f.api.preview(command, () => false)).toThrow('PERMISSION_DENIED');
    expect(() => f.api.lookup(command.operationId, 'nb', () => false)).toThrow('PERMISSION_DENIED');
    expect(() => f.api.verify(command.operationId, 'nb', command, () => false)).toThrow(
      'PERMISSION_DENIED',
    );
  });
  it('refuses writes and previews when final checks observe a concurrent edit', () => {
    const f = fixture();
    for (const action of ['preview', 'selection'] as const) {
      let checks = 0;
      const command = f.command('task.create', { text: 'preview' });
      const authorize = () => {
        if (++checks === 2)
          f.domain.saveUi(
            { ...(f.store.get('') as Record<string, unknown>), marker: randomUUID() },
            f.snapshot(),
          );
        return true;
      };
      expect(() =>
        action === 'preview'
          ? f.api.preview(command, authorize)
          : f.api.readSelection('nb', [], [], authorize),
      ).toThrow('NOTEBOOK_REVISION_CONFLICT');
    }
    const command = f.command('task.create', { text: 'write' });
    f.api.execute(command, allowed);
    let checks = 0;
    expect(() => f.api.verify(command.operationId, 'nb', command, () => ++checks === 1)).toThrow(
      'PERMISSION_DENIED',
    );
    checks = 0;
    expect(() =>
      f.api.verify(command.operationId, 'nb', command, () => {
        if (++checks === 2)
          f.domain.saveUi(
            { ...(f.store.get('') as Record<string, unknown>), marker: randomUUID() },
            f.snapshot(),
          );
        return true;
      }),
    ).toThrow('NOTEBOOK_REVISION_CONFLICT');
  });
  it('enforces collection and receipt limits without discarding old receipts or business state', () => {
    const f = fixture();
    f.store.set('', {
      ...f.state,
      tasks: Array.from({ length: 10000 }, (_, index) => ({
        ...f.state.tasks[0],
        id: `t${index}`,
      })),
    });
    expect(() => f.api.execute(f.command('task.create', { text: 'over limit' }), allowed)).toThrow(
      'NOTEBOOK_LIMIT',
    );
    f.store.set('', f.state);
    const command = f.command('task.create', { text: 'seed receipt' }),
      receipt = f.api.execute(command, allowed);
    const state = f.store.get('') as Record<string, unknown>;
    const operations = Object.fromEntries(
      Array.from({ length: 1000 }, () => {
        const operationId = randomUUID();
        return [operationId, { hash: 'a'.repeat(64), receipt: { ...receipt, operationId } }];
      }),
    );
    f.store.set('', { ...state, _eryaCollaboration: { version: 1, operations } });
    const before = f.snapshot();
    expect(() =>
      f.api.execute(f.command('task.create', { text: 'over receipt limit' }), allowed),
    ).toThrow('NOTEBOOK_RECEIPT_LIMIT');
    expect(f.snapshot()).toBe(before);
  });
});
