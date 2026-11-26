import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NotebookCollaboration, preserveCollaborationMetadata } from './notebook-collaboration';
const id = z.string().min(1).max(128);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const noteSchema = z
  .object({ id, notebookId: id, title: z.string().max(512), content: z.string().max(200000) })
  .passthrough();
const stateSchema = z
  .object({
    notebooks: z.array(z.object({ id }).passthrough()).max(10000),
    notes: z.array(noteSchema).max(10000),
  })
  .passthrough();
const receiptSchema = z
  .object({ operationId: z.string().uuid(), notebookId: id, noteId: id, noteRevision: revision })
  .strict();
const metadataSchema = z
  .object({
    version: z.literal(1),
    operations: z.record(z.object({ hash: revision, receipt: receiptSchema }).strict()),
  })
  .strict();
const common = {
  operationId: z.string().uuid(),
  notebookId: id,
  expectedSnapshotRevision: revision,
  title: z.string().trim().min(1).max(512),
  content: z.string().max(200000),
  source: z
    .object({ type: z.literal('email'), id })
    .strict()
    .optional(),
};
export const notebookCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...common, action: z.literal('note.create') }).strict(),
  z
    .object({
      ...common,
      action: z.literal('note.update'),
      noteId: id,
      expectedNoteRevision: revision,
    })
    .strict(),
]);
export const notebookRevision = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');
interface NotebookStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}
const key = 'notebook.state';
/** UI与领域命令共用同步提交边界；权限由可信宿主回调提供，命令不接受身份或SQL。 */
export class NotebookDomain {
  readonly collaboration: NotebookCollaboration;
  constructor(private readonly store: NotebookStore) {
    this.collaboration = new NotebookCollaboration(store);
  }
  snapshotRevision() {
    return notebookRevision(this.store.get(key));
  }
  private state(raw: unknown = this.store.get(key)) {
    const state = stateSchema.parse(
      structuredClone(raw ?? { version: 1, notebooks: [], notes: [], tasks: [], stickies: [] }),
    );
    const notebooks = new Set(state.notebooks.map((item) => item.id)),
      notes = new Set(state.notes.map((item) => item.id));
    if (
      notebooks.size !== state.notebooks.length ||
      notes.size !== state.notes.length ||
      state.notes.some((note) => !notebooks.has(note.notebookId))
    )
      throw Error('NOTEBOOK_STATE_INVALID');
    return state;
  }
  saveUi(value: unknown, expectedRevision: string | undefined) {
    const current = this.store.get(key);
    if (expectedRevision !== notebookRevision(current)) throw Error('NOTEBOOK_REVISION_CONFLICT');
    const next = this.state(value);
    preserveCollaborationMetadata(current, next);
    // UI整树不拥有领域回执，不接受覆盖、删除或伪造这部分元数据。
    delete next._eryaNotebook;
    const metadata =
      current && typeof current === 'object'
        ? (current as Record<string, unknown>)._eryaNotebook
        : undefined;
    if (metadata !== undefined) next._eryaNotebook = metadataSchema.parse(metadata);
    this.store.set(key, next);
    return notebookRevision(this.store.get(key));
  }
  readNote(notebookId: string, noteId: string, authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const note = this.state().notes.find(
      (item) => item.id === noteId && item.notebookId === notebookId,
    );
    if (!note) throw Error('NOTEBOOK_NOT_FOUND');
    return { note, revision: notebookRevision(note) };
  }
  readNotebook(notebookId: string, authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const raw = this.store.get(key),
      state = this.state(raw);
    const notebook = state.notebooks.find((item) => item.id === notebookId);
    if (!notebook) throw Error('NOTEBOOK_NOT_FOUND');
    return {
      notebook,
      revision: notebookRevision(raw),
      notes: state.notes
        .filter((note) => note.notebookId === notebookId)
        .map((note) => ({ id: note.id, title: note.title, revision: notebookRevision(note) })),
    };
  }
  listNotebooks(authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const raw = this.store.get(key);
    if (raw == null) return [];
    const state = this.state(raw),
      revision = notebookRevision(raw);
    return state.notebooks.map((notebook) => ({
      id: notebook.id,
      title: typeof notebook.name === 'string' ? notebook.name.slice(0, 512) : notebook.id,
      revision,
    }));
  }
  listNotes(authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const raw = this.store.get(key);
    if (raw == null) return [];
    const state = this.state(raw),
      snapshotRevision = notebookRevision(raw);
    const names = new Map(
      state.notebooks.map((notebook) => [
        notebook.id,
        typeof notebook.name === 'string' ? notebook.name.slice(0, 512) : notebook.id,
      ]),
    );
    return state.notes.map((note) => ({
      id: note.id,
      notebookId: note.notebookId,
      notebookTitle: names.get(note.notebookId) ?? note.notebookId,
      title: note.title.slice(0, 512),
      revision: notebookRevision(note),
      snapshotRevision,
    }));
  }
  lookup(
    operationId: string,
    notebookId: string,
    authorized: () => boolean,
    expectedRequest?: unknown,
  ) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const state = this.state();
    if (state._eryaNotebook === undefined) return null;
    const record = metadataSchema.parse(state._eryaNotebook).operations[
      z.string().uuid().parse(operationId)
    ];
    if (
      expectedRequest !== undefined &&
      record?.hash !== notebookRevision(notebookCommandSchema.parse(expectedRequest))
    )
      return null;
    return record?.receipt.notebookId === notebookId ? record.receipt : null;
  }
  execute(raw: unknown, authorized: () => boolean) {
    const command = notebookCommandSchema.parse(raw);
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const rawState = this.store.get(key),
      state = this.state(rawState),
      hash = notebookRevision(command);
    const metadata =
      state._eryaNotebook === undefined
        ? { version: 1 as const, operations: {} }
        : metadataSchema.parse(state._eryaNotebook);
    const operations: z.infer<typeof metadataSchema>['operations'] = metadata.operations;
    const cached = operations[command.operationId];
    if (cached) {
      if (cached.hash !== hash) throw Error('IDEMPOTENCY_CONFLICT');
      return cached.receipt;
    }
    if (command.expectedSnapshotRevision !== notebookRevision(rawState))
      throw Error('NOTEBOOK_REVISION_CONFLICT');
    if (!state.notebooks.some((item) => item.id === command.notebookId))
      throw Error('NOTEBOOK_NOT_FOUND');
    if (Object.keys(operations).length >= 1000) throw Error('NOTEBOOK_RECEIPT_LIMIT');
    let note: z.infer<typeof noteSchema>;
    if (command.action === 'note.create') {
      if (state.notes.length >= 10000) throw Error('NOTEBOOK_LIMIT');
      note = {
        id: randomUUID(),
        notebookId: command.notebookId,
        title: command.title,
        content: command.content,
        ...(command.source ? { source: command.source } : {}),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      state.notes.push(note);
    } else {
      const index = state.notes.findIndex(
        (item) => item.id === command.noteId && item.notebookId === command.notebookId,
      );
      const previous = state.notes[index];
      if (!previous) throw Error('NOTEBOOK_NOT_FOUND');
      if (notebookRevision(previous) !== command.expectedNoteRevision)
        throw Error('NOTEBOOK_REVISION_CONFLICT');
      const previousTime =
        typeof previous.updatedAt === 'number' &&
        Number.isSafeInteger(previous.updatedAt) &&
        previous.updatedAt < Number.MAX_SAFE_INTEGER
          ? previous.updatedAt
          : 0;
      note = {
        ...previous,
        title: command.title,
        content: command.content,
        updatedAt: Math.max(Date.now(), previousTime + 1),
      };
      state.notes[index] = note;
    }
    const receipt = receiptSchema.parse({
      operationId: command.operationId,
      notebookId: command.notebookId,
      noteId: note.id,
      noteRevision: notebookRevision(note),
    });
    operations[command.operationId] = { hash, receipt };
    state._eryaNotebook = { version: 1, operations };
    if (!authorized()) throw Error('PERMISSION_DENIED');
    if (notebookRevision(this.store.get(key)) !== command.expectedSnapshotRevision)
      throw Error('NOTEBOOK_REVISION_CONFLICT');
    this.store.set(key, state);
    return receipt;
  }
}
