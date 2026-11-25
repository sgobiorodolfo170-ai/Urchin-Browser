// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotebookDomain, notebookRevision } from '../../src/main/settings/notebook-domain';
import { SujiPersistence } from '../../src/main/settings/suji-persistence';
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notebook-layout-domain-'));
  roots.push(root);
  const disk = new SujiPersistence({ get: () => null, set: () => undefined }, root);
  const base = {
    notebookId: 'nb',
    text: 'keep text',
    x: 10,
    y: 20,
    width: 240,
    height: 180,
    color: 'amber',
    fontSize: 18,
    createdAt: 1,
    updatedAt: 1,
    extension: { keep: true },
  };
  const initial = {
    notebooks: [
      { id: 'nb', name: 'work', createdAt: 1 },
      { id: 'other', name: 'other', createdAt: 1 },
    ],
    notes: [{ id: 'note', notebookId: 'nb', title: 'keep', content: 'untouched Markdown' }],
    tasks: [],
    stickies: [
      { ...base, id: 'a' },
      { ...base, id: 'b', text: 'second text' },
      { ...base, id: 'outside' },
      { ...base, id: 'foreign', notebookId: 'other' },
      { ...base, id: 'media', imagePath: 'C:\\private\\secret.png' },
    ],
    images: [{ filePath: 'C:\\private\\secret.mp4' }],
    viewports: { nb: { panX: 12, panY: 13, zoom: 0.5 } },
  };
  disk.set('settings:notebook.state', initial);
  let writes = 0;
  const store = {
    get: () => disk.get('settings:notebook.state'),
    set: (_key: string, value: unknown) => {
      writes++;
      disk.set('settings:notebook.state', value);
    },
  };
  const domain = new NotebookDomain(store),
    api = domain.collaboration;
  const current = () => store.get() as typeof initial;
  const snapshot = () => notebookRevision(store.get());
  const command = () => ({
    action: 'sticky.layout',
    operationId: randomUUID(),
    notebookId: 'nb',
    expectedSnapshotRevision: snapshot(),
    items: api
      .listStickies(() => true)
      .filter((item) => item.id === 'a' || item.id === 'b')
      .map((item, index) => ({
        resourceId: item.id,
        expectedResourceRevision: item.revision,
        x: 400 + index * 300,
        y: 80,
      })),
  });
  return {
    root,
    disk,
    store,
    domain,
    api,
    current,
    snapshot,
    initial,
    command,
    writes: () => writes,
  };
}
describe('atomic canvas layout domain using real Suji files', () => {
  it('previews without effects and publishes all positions and one receipt in a single store write', () => {
    const f = fixture(),
      command = f.command();
    expect(f.api.preview(command, () => true)).toMatchObject({
      before: [
        { x: 10, y: 20 },
        { x: 10, y: 20 },
      ],
      after: [
        { x: 400, y: 80 },
        { x: 700, y: 80 },
      ],
    });
    expect(f.writes()).toBe(0);
    const receipt = f.api.execute(command, () => true);
    expect(f.writes()).toBe(1);
    expect(receipt).toMatchObject({
      action: 'sticky.layout',
      resourceId: 'nb',
      items: [{ resourceId: 'a' }, { resourceId: 'b' }],
    });
    const state = f.current();
    expect(state.stickies.slice(0, 2).map(({ x, y }) => ({ x, y }))).toEqual([
      { x: 400, y: 80 },
      { x: 700, y: 80 },
    ]);
    state.stickies.slice(0, 2).forEach((item, index) => {
      const { updatedAt, ...actual } = item,
        { updatedAt: oldTime, ...before } = f.initial.stickies[index]!;
      expect(actual).toEqual({
        ...before,
        x: command.items[index]!.x,
        y: 80,
      });
      expect(updatedAt).toBeGreaterThan(oldTime);
    });
    expect(state.stickies.slice(2)).toEqual(f.initial.stickies.slice(2));
    expect(state.images).toEqual(f.initial.images);
    expect(state.viewports).toEqual(f.initial.viewports);
    expect(state.notes).toEqual(f.initial.notes);
    const reopened = new NotebookDomain(f.store).collaboration;
    expect(reopened.lookup(command.operationId, 'nb', () => true, command)).toEqual(receipt);
    expect(reopened.verify(command.operationId, 'nb', command, () => true)).toEqual({
      receipt,
      verified: true,
    });
    expect(reopened.execute(command, () => true)).toEqual(receipt);
    expect(f.writes()).toBe(1);
    expect(() =>
      reopened.execute({ ...command, items: [...command.items].reverse() }, () => true),
    ).toThrow('IDEMPOTENCY_CONFLICT');
  });
  it.each([
    'stale-second',
    'foreign-second',
    'media-second',
    'duplicate',
    'bounds',
    'snapshot',
    'revoke',
    'reentrant',
  ] as const)('leaves every selected object and original index intact on %s', (mode) => {
    const f = fixture(),
      command = f.command(),
      before = readFileSync(join(f.disk.root, 'state.json'), 'utf8');
    if (mode === 'stale-second') command.items[1]!.expectedResourceRevision = 'b'.repeat(64);
    if (mode === 'foreign-second' || mode === 'media-second')
      command.items[1]!.resourceId = mode === 'foreign-second' ? 'foreign' : 'media';
    if (mode === 'duplicate') command.items[1]!.resourceId = 'a';
    if (mode === 'bounds') command.items[1]!.x = Infinity;
    if (mode === 'snapshot') command.expectedSnapshotRevision = 'b'.repeat(64);
    let checks = 0;
    expect(() =>
      f.api.execute(command, () => {
        if (++checks === 2 && mode === 'reentrant')
          f.domain.saveUi({ ...f.current(), marker: 'concurrent UI' }, f.snapshot());
        return mode !== 'revoke' || checks === 1;
      }),
    ).toThrow();
    expect(f.current().stickies).toEqual(f.initial.stickies);
    expect(f.api.lookup(command.operationId, 'nb', () => true)).toBeNull();
    if (mode !== 'reentrant') {
      expect(f.writes()).toBe(0);
      expect(readFileSync(join(f.disk.root, 'state.json'), 'utf8')).toBe(before);
    }
  });
  it('retains all old positions on pre-publish failure and resolves a committed acknowledgement loss without replay', () => {
    const f = fixture(),
      command = f.command();
    const failed = new NotebookDomain({
      get: f.store.get,
      set: () => {
        throw Error('BEFORE_PUBLISH');
      },
    }).collaboration;
    expect(() => failed.execute(command, () => true)).toThrow('BEFORE_PUBLISH');
    expect(f.current().stickies).toEqual(f.initial.stickies);
    const interrupted = new NotebookDomain({
      get: f.store.get,
      set: (key, value) => {
        f.store.set(key, value);
        throw Error('ACK_LOST');
      },
    }).collaboration;
    expect(() => interrupted.execute(command, () => true)).toThrow('ACK_LOST');
    expect(f.api.verify(command.operationId, 'nb', command, () => true).verified).toBe(true);
    const latest = f.current();
    f.domain.saveUi(
      {
        ...latest,
        stickies: latest.stickies.map((item) =>
          item.id === 'b' ? { ...item, text: 'later user edit' } : item,
        ),
      },
      f.snapshot(),
    );
    const before = f.snapshot(),
      writes = f.writes();
    expect(f.api.verify(command.operationId, 'nb', command, () => true).verified).toBe(false);
    expect(f.api.execute(command, () => true).items).toHaveLength(2);
    expect(f.writes()).toBe(writes);
    expect(f.snapshot()).toBe(before);
    expect(f.current().stickies[1]!.text).toBe('later user edit');
  });
  it('gives an approved same-position batch new versions and preserves protected batch receipts through UI saves', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    const f = fixture(),
      command = f.command();
    command.items.forEach((item) => {
      item.x = 10;
      item.y = 20;
    });
    const receipt = f.api.execute(command, () => true);
    expect(receipt.items!.map((item) => item.resourceRevision)).not.toEqual(
      command.items.map((item) => item.expectedResourceRevision),
    );
    f.domain.saveUi({ ...f.current(), _eryaCollaboration: { forged: true } }, f.snapshot());
    expect(f.api.verify(command.operationId, 'nb', command, () => true).verified).toBe(true);
    expect(f.current().stickies[0]!.updatedAt).toBe(2);
    expect(f.current().stickies[1]!.updatedAt).toBe(2);
  });
});
