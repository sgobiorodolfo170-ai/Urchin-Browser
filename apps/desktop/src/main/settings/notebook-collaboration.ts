import { createHash } from 'node:crypto';
import { z } from 'zod';

const id = z.string().min(1).max(128);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().max(16000);
const name = z.string().trim().min(1).max(512);
const coordinate = z.number().finite().min(-1000000).max(1000000);
const color = z.enum(['amber', 'pink', 'sky', 'emerald', 'violet']);
const common = { operationId: z.string().uuid(), expectedSnapshotRevision: revision };
const parent = { ...common, notebookId: id };
const existing = { ...parent, resourceId: id, expectedResourceRevision: revision };
/** 内部命令合同；单对象动作或有限坐标批次，不接受整树、媒体路径或虚构排期。 */
export const collaborationCommandSchema = z.discriminatedUnion('action', [
  z
    .object({
      ...parent,
      action: z.literal('sticky.layout'),
      items: z
        .array(
          z
            .object({
              resourceId: id,
              expectedResourceRevision: revision,
              x: coordinate,
              y: coordinate,
            })
            .strict(),
        )
        .min(2)
        .max(4)
        .refine((items) => new Set(items.map((item) => item.resourceId)).size === items.length),
    })
    .strict(),
  z.object({ ...common, action: z.literal('notebook.create'), name }).strict(),
  z.object({ ...existing, action: z.literal('notebook.rename'), name }).strict(),
  z
    .object({
      ...parent,
      action: z.literal('task.create'),
      text: text.trim().min(1),
      source: z
        .object({ type: z.literal('email'), id })
        .strict()
        .optional(),
    })
    .strict(),
  z.object({ ...existing, action: z.literal('task.update'), text: text.trim().min(1) }).strict(),
  z.object({ ...existing, action: z.literal('task.complete'), done: z.boolean() }).strict(),
  z
    .object({
      ...parent,
      action: z.literal('sticky.create'),
      text,
      x: coordinate,
      y: coordinate,
      width: z.number().finite().min(80).max(4000),
      height: z.number().finite().min(60).max(4000),
      color,
    })
    .strict(),
  z.object({ ...existing, action: z.literal('sticky.update'), text }).strict(),
  z
    .object({ ...existing, action: z.literal('sticky.move'), x: coordinate, y: coordinate })
    .strict(),
]);
type Command = z.infer<typeof collaborationCommandSchema>;
const notebook = z.object({ id, name: z.string().max(512), createdAt: z.number().finite() });
const task = z.object({
  id,
  notebookId: id,
  text: z.string().max(200000),
  done: z.boolean(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite().optional(),
});
const sticky = z.object({
  id,
  notebookId: id,
  text: z.string().max(200000),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  color,
  fontSize: z.number().finite().optional(),
  createdAt: z.number().finite(),
  updatedAt: z.number().finite(),
  imagePath: z.string().optional(),
});
const stateSchema = z
  .object({
    notebooks: z.array(notebook.passthrough()).max(10000),
    tasks: z.array(task.passthrough()).max(10000),
    stickies: z.array(sticky.passthrough()).max(10000),
  })
  .passthrough();
const receiptSchema = z
  .object({
    operationId: z.string().uuid(),
    action: z.enum([
      'notebook.create',
      'notebook.rename',
      'task.create',
      'task.update',
      'task.complete',
      'sticky.create',
      'sticky.update',
      'sticky.move',
      'sticky.layout',
    ]),
    notebookId: id,
    resourceId: id,
    resourceRevision: revision,
    items: z
      .array(z.object({ resourceId: id, resourceRevision: revision }).strict())
      .min(2)
      .max(4)
      .optional(),
  })
  .strict()
  .refine((receipt) =>
    receipt.action === 'sticky.layout'
      ? !!receipt.items &&
        receipt.resourceId === receipt.notebookId &&
        new Set(receipt.items.map((item) => item.resourceId)).size === receipt.items.length
      : receipt.items === undefined,
  );
const metadataSchema = z
  .object({
    version: z.literal(1),
    operations: z.record(z.object({ hash: revision, receipt: receiptSchema }).strict()),
  })
  .strict();
const metadataKey = '_eryaCollaboration';
const key = 'notebook.state';
const hash = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex');
interface Store {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}
type Resource = z.infer<typeof notebook> | z.infer<typeof task> | z.infer<typeof sticky>;

/** UI只能提交业务状态，回执由宿主保留；损坏元数据阻止覆盖。 */
export function preserveCollaborationMetadata(current: unknown, next: Record<string, unknown>) {
  delete next[metadataKey];
  if (current && typeof current === 'object' && metadataKey in current) {
    next[metadataKey] = metadataSchema.parse((current as Record<string, unknown>)[metadataKey]);
  }
}

/** 与笔记/UI共用同步CAS及Suji索引发布点；此层不授予产品或模型权限。 */
export class NotebookCollaboration {
  constructor(private readonly store: Store) {}
  private load() {
    const raw = this.store.get(key),
      state = stateSchema.parse(
        structuredClone(raw ?? { version: 1, notebooks: [], notes: [], tasks: [], stickies: [] }),
      );
    const parents = new Set(state.notebooks.map((item) => item.id));
    if (
      parents.size !== state.notebooks.length ||
      [state.tasks, state.stickies].some(
        (items) =>
          new Set(items.map((item) => item.id)).size !== items.length ||
          items.some((item) => !parents.has(item.notebookId)),
      )
    )
      throw Error('NOTEBOOK_STATE_INVALID');
    return { raw, state };
  }
  listTaskItems(authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const { raw, state } = this.load(),
      snapshotRevision = hash(raw);
    const names = new Map(state.notebooks.map((item) => [item.id, item.name]));
    return state.tasks.map((item) => ({
      id: item.id,
      notebookId: item.notebookId,
      notebookTitle: names.get(item.notebookId)!,
      label: item.text.slice(0, 120),
      done: item.done,
      revision: hash(item),
      snapshotRevision,
    }));
  }
  /** 精确选区读取：不返回其他对象、文件路径或媒体正文。 */
  readSelection(
    notebookId: string,
    taskIds: string[],
    stickyIds: string[],
    authorized: () => boolean,
  ) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    id.parse(notebookId);
    const ids = z.array(id).max(100);
    ids.parse(taskIds);
    ids.parse(stickyIds);
    if (new Set(taskIds).size !== taskIds.length || new Set(stickyIds).size !== stickyIds.length)
      throw Error('NOTEBOOK_SELECTION_INVALID');
    const { raw, state } = this.load();
    const parent = state.notebooks.find((item) => item.id === notebookId);
    if (!parent) throw Error('NOTEBOOK_NOT_FOUND');
    const select = <T extends { id: string; notebookId: string }>(
      items: T[],
      selected: string[],
    ) => {
      const byId = new Map(
        items.filter((item) => item.notebookId === notebookId).map((item) => [item.id, item]),
      );
      return selected.map((selectedId) => {
        const item = byId.get(selectedId);
        if (!item) throw Error('NOTEBOOK_NOT_FOUND');
        return item;
      });
    };
    const tasks = select(state.tasks, taskIds).map((item) => ({
      ...task.parse(item),
      text: text.parse(item.text),
      revision: hash(item),
    }));
    const stickies = select(state.stickies, stickyIds).map((item) => {
      const { imagePath, ...safe } = sticky.parse(item);
      return {
        ...safe,
        text: imagePath ? '' : text.parse(safe.text),
        media: !!imagePath,
        revision: hash(item),
      };
    });
    if (!authorized()) throw Error('PERMISSION_DENIED');
    if (hash(this.store.get(key)) !== hash(raw)) throw Error('NOTEBOOK_REVISION_CONFLICT');
    return {
      notebook: notebook.parse(parent),
      notebookRevision: hash(parent),
      snapshotRevision: hash(raw),
      tasks,
      stickies,
    };
  }
  listStickies(authorized: () => boolean) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const { raw, state } = this.load(),
      snapshotRevision = hash(raw);
    const names = new Map(state.notebooks.map((item) => [item.id, item.name]));
    return state.stickies.map((item) => ({
      id: item.id,
      notebookId: item.notebookId,
      notebookTitle: names.get(item.notebookId)!,
      label: item.imagePath ? '' : item.text.slice(0, 120),
      media: !!item.imagePath,
      revision: hash(item),
      snapshotRevision,
    }));
  }
  private prepare(command: Command, loaded = this.load()) {
    if (command.action === 'sticky.layout') return this.prepareLayout(command, loaded);
    const { raw, state } = loaded;
    if (hash(raw) !== command.expectedSnapshotRevision) throw Error('NOTEBOOK_REVISION_CONFLICT');
    const kind = command.action.split('.')[0] as 'notebook' | 'task' | 'sticky';
    const collection =
      kind === 'notebook' ? state.notebooks : kind === 'task' ? state.tasks : state.stickies;
    if (
      command.action !== 'notebook.create' &&
      !state.notebooks.some((item) => item.id === command.notebookId)
    )
      throw Error('NOTEBOOK_NOT_FOUND');
    const resourceId =
      'resourceId' in command ? command.resourceId : `${kind}-${command.operationId}`;
    const index = collection.findIndex((item) => item.id === resourceId);
    const previous = collection[index];
    if ('expectedResourceRevision' in command) {
      if (
        !previous ||
        (kind === 'notebook'
          ? previous.id !== command.notebookId
          : !('notebookId' in previous) || previous.notebookId !== command.notebookId)
      )
        throw Error('NOTEBOOK_NOT_FOUND');
      if (hash(previous) !== command.expectedResourceRevision)
        throw Error('NOTEBOOK_REVISION_CONFLICT');
      if (kind === 'sticky' && 'imagePath' in previous && previous.imagePath)
        throw Error('NOTEBOOK_MEDIA_UNSUPPORTED');
      if ('text' in previous) text.parse(previous.text);
    } else if (previous || collection.length >= 10000) throw Error('NOTEBOOK_LIMIT');
    const now = Date.now();
    let next: Resource;
    switch (command.action) {
      case 'notebook.create':
        next = { id: resourceId, name: command.name, createdAt: now };
        break;
      case 'notebook.rename':
        next = { ...previous!, name: command.name, updatedAt: this.nextTime(previous!) };
        break;
      case 'task.create':
        next = {
          id: resourceId,
          notebookId: command.notebookId,
          text: command.text,
          ...(command.source ? { source: command.source } : {}),
          done: false,
          createdAt: now,
        };
        break;
      case 'task.update':
        next = { ...previous!, text: command.text, updatedAt: this.nextTime(previous!) };
        break;
      case 'task.complete':
        next = { ...previous!, done: command.done, updatedAt: this.nextTime(previous!) };
        break;
      case 'sticky.create':
        next = {
          id: resourceId,
          notebookId: command.notebookId,
          text: command.text,
          x: command.x,
          y: command.y,
          width: command.width,
          height: command.height,
          color: command.color,
          fontSize: 14,
          createdAt: now,
          updatedAt: now,
        };
        break;
      case 'sticky.update':
      case 'sticky.move': {
        const old = previous as z.infer<typeof sticky>;
        if (!Number.isSafeInteger(old.updatedAt) || old.updatedAt >= Number.MAX_SAFE_INTEGER)
          throw Error('NOTEBOOK_STATE_INVALID');
        next = {
          ...old,
          ...(command.action === 'sticky.update'
            ? { text: command.text }
            : { x: command.x, y: command.y }),
          updatedAt: Math.max(now, old.updatedAt + 1),
        };
        break;
      }
    }
    // 保留未改字段和未知业务扩展；只在预览中投影固定字段。
    const schema = kind === 'notebook' ? notebook : kind === 'task' ? task : sticky;
    const normalized = schema.passthrough().parse(next);
    (collection as Resource[])[index < 0 ? collection.length : index] = normalized;
    return {
      state,
      before: previous ? schema.parse(previous) : null,
      after: schema.parse(next),
      receipt: receiptSchema.parse({
        operationId: command.operationId,
        action: command.action,
        notebookId: command.action === 'notebook.create' ? resourceId : command.notebookId,
        resourceId,
        resourceRevision: hash(normalized),
      }),
    };
  }
  private prepareLayout(
    command: Extract<Command, { action: 'sticky.layout' }>,
    { raw, state }: ReturnType<NotebookCollaboration['load']>,
  ) {
    if (hash(raw) !== command.expectedSnapshotRevision) throw Error('NOTEBOOK_REVISION_CONFLICT');
    if (!state.notebooks.some((item) => item.id === command.notebookId))
      throw Error('NOTEBOOK_NOT_FOUND');
    const byId = new Map(state.stickies.map((item, index) => [item.id, { item, index }]));
    const changes = command.items.map((target) => {
      const found = byId.get(target.resourceId);
      if (found?.item.notebookId !== command.notebookId) throw Error('NOTEBOOK_NOT_FOUND');
      if (found.item.imagePath) throw Error('NOTEBOOK_MEDIA_UNSUPPORTED');
      if (hash(found.item) !== target.expectedResourceRevision)
        throw Error('NOTEBOOK_REVISION_CONFLICT');
      text.parse(found.item.text);
      return {
        index: found.index,
        before: found.item,
        after: { ...found.item, x: target.x, y: target.y, updatedAt: this.nextTime(found.item) },
      };
    });
    // 所有对象验证完后仅改克隆；execute最终CAS后一次发布同一索引和批次回执。
    for (const change of changes) state.stickies[change.index] = change.after;
    const after = changes.map((change) => change.after);
    return {
      state,
      before: changes.map((change) => sticky.parse(change.before)),
      after: after.map((item) => sticky.parse(item)),
      receipt: receiptSchema.parse({
        operationId: command.operationId,
        action: command.action,
        notebookId: command.notebookId,
        resourceId: command.notebookId,
        resourceRevision: hash(after),
        items: after.map((item) => ({ resourceId: item.id, resourceRevision: hash(item) })),
      }),
    };
  }
  private nextTime(previous: Resource) {
    const time =
      'updatedAt' in previous && typeof previous.updatedAt === 'number' ? previous.updatedAt : 0;
    if (!Number.isSafeInteger(time) || time >= Number.MAX_SAFE_INTEGER)
      throw Error('NOTEBOOK_STATE_INVALID');
    return Math.max(Date.now(), time + 1);
  }
  preview(raw: unknown, authorized: () => boolean) {
    const command = collaborationCommandSchema.parse(raw);
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const { before, after, receipt } = this.prepare(command);
    if (!authorized()) throw Error('PERMISSION_DENIED');
    if (hash(this.store.get(key)) !== command.expectedSnapshotRevision)
      throw Error('NOTEBOOK_REVISION_CONFLICT');
    // 预览不是提交回执；创建时间及最终资源修订仅在提交后确定。
    return {
      before,
      after,
      resourceId: receipt.resourceId,
      notebookId: receipt.notebookId,
      requestHash: hash(command),
    };
  }
  lookup(
    operationId: string,
    notebookId: string,
    authorized: () => boolean,
    expectedRequest?: unknown,
  ) {
    if (!authorized()) throw Error('PERMISSION_DENIED');
    z.string().uuid().parse(operationId);
    id.parse(notebookId);
    const { state } = this.load();
    if (state[metadataKey] === undefined) return null;
    const record = metadataSchema.parse(state[metadataKey]).operations[operationId];
    if (
      expectedRequest !== undefined &&
      record?.hash !== hash(collaborationCommandSchema.parse(expectedRequest))
    )
      return null;
    return record?.receipt.notebookId === notebookId ? record.receipt : null;
  }
  execute(raw: unknown, authorized: () => boolean) {
    const command = collaborationCommandSchema.parse(raw);
    if (!authorized()) throw Error('PERMISSION_DENIED');
    const loaded = this.load(),
      initial = loaded.state;
    const metadata =
      initial[metadataKey] === undefined
        ? { version: 1 as const, operations: {} }
        : metadataSchema.parse(initial[metadataKey]);
    const operations: z.infer<typeof metadataSchema>['operations'] = metadata.operations;
    const cached = operations[command.operationId];
    if (cached) {
      if (cached.hash !== hash(command)) throw Error('IDEMPOTENCY_CONFLICT');
      return cached.receipt;
    }
    if (Object.keys(operations).length >= 1000) throw Error('NOTEBOOK_RECEIPT_LIMIT');
    const { state, receipt } = this.prepare(command, loaded);
    operations[command.operationId] = { hash: hash(command), receipt };
    state[metadataKey] = { version: 1, operations };
    if (!authorized()) throw Error('PERMISSION_DENIED');
    if (hash(this.store.get(key)) !== command.expectedSnapshotRevision)
      throw Error('NOTEBOOK_REVISION_CONFLICT');
    this.store.set(key, state);
    return receipt;
  }
  /** 未知结果只查原回执并核对当前对象，不执行命令、不覆盖后续用户编辑。 */
  verify(
    operationId: string,
    notebookId: string,
    expectedRequest: unknown,
    authorized: () => boolean,
  ) {
    const receipt = this.lookup(operationId, notebookId, authorized, expectedRequest);
    if (!receipt) return { receipt: null, verified: false };
    const { raw, state } = this.load();
    const kind = receipt.action.split('.')[0];
    if (receipt.action === 'sticky.layout') {
      const byId = new Map(state.stickies.map((item) => [item.id, item]));
      const items = receipt.items!.map((item) => byId.get(item.resourceId));
      if (!authorized()) throw Error('PERMISSION_DENIED');
      if (hash(this.store.get(key)) !== hash(raw)) throw Error('NOTEBOOK_REVISION_CONFLICT');
      return {
        receipt,
        verified:
          items.every(
            (item, index) =>
              !!item &&
              item.notebookId === notebookId &&
              hash(item) === receipt.items![index]!.resourceRevision,
          ) && hash(items) === receipt.resourceRevision,
      };
    }
    const collection =
      kind === 'notebook' ? state.notebooks : kind === 'task' ? state.tasks : state.stickies;
    const current = collection.find(
      (item) =>
        item.id === receipt.resourceId &&
        (kind === 'notebook'
          ? item.id === notebookId
          : 'notebookId' in item && item.notebookId === notebookId),
    );
    if (!authorized()) throw Error('PERMISSION_DENIED');
    if (hash(this.store.get(key)) !== hash(raw)) throw Error('NOTEBOOK_REVISION_CONFLICT');
    return { receipt, verified: !!current && hash(current) === receipt.resourceRevision };
  }
}
