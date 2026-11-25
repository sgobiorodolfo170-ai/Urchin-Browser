import { describe, expect, it } from 'vitest';
import {
  taskItemCreateArgsSchema,
  taskItemReadArgsSchema,
  taskItemUpdateArgsSchema,
  taskItemCompleteArgsSchema,
} from '../../src/shared/erya-contract';
import { parseEryaModelPlan } from '../../src/main/erya/registry';
describe('Erya task create strict contract', () => {
  it('keeps read, text update and completion separate with exact object and snapshot revisions', () => {
    const args = {
      resource: {
        resourceType: 'task-item',
        resourceId: 'item',
        scope: 'profile',
        resourceRevision: 'a'.repeat(64),
      },
      notebookId: 'nb',
    };
    const write = { ...args, expectedSnapshotRevision: 'b'.repeat(64) };
    expect(taskItemReadArgsSchema.parse(args)).toEqual(args);
    expect(taskItemUpdateArgsSchema.parse({ ...write, text: 'changed' }).text).toBe('changed');
    expect(taskItemCompleteArgsSchema.parse({ ...write, done: true }).done).toBe(true);
    expect(() =>
      taskItemUpdateArgsSchema.parse({ ...write, text: 'changed', done: true }),
    ).toThrow();
    expect(() =>
      taskItemCompleteArgsSchema.parse({ ...write, done: true, text: 'changed' }),
    ).toThrow();
    expect(() =>
      taskItemReadArgsSchema.parse({
        ...args,
        resource: { ...args.resource, resourceType: 'task-list' },
      }),
    ).toThrow();
    const update = {
      toolId: 'task.update',
      toolVersion: 1,
      arguments: { ...write, text: 'changed' },
    };
    const complete = {
      toolId: 'task.complete',
      toolVersion: 1,
      arguments: { ...write, done: true },
    };
    expect(() => parseEryaModelPlan({ schemaVersion: 1, steps: [update, complete] })).toThrow();
  });
  const resource = {
    resourceType: 'task-list',
    resourceId: 'nb',
    scope: 'profile',
    resourceRevision: 'a'.repeat(64),
  };
  const step = { toolId: 'task.create', toolVersion: 1, arguments: { resource, text: 'one task' } };
  it('requires an exact profile task-list and does not accept invented task fields', () => {
    expect(taskItemCreateArgsSchema.parse(step.arguments)).toEqual(step.arguments);
    for (const patch of [
      { done: true },
      { dueDate: 'tomorrow' },
      { priority: 1 },
      { text: '' },
      { text: 'x'.repeat(16001) },
      { resource: { ...resource, resourceType: 'notebook' } },
      { resource: { ...resource, scope: 'workspace' } },
    ])
      expect(() => taskItemCreateArgsSchema.parse({ ...step.arguments, ...patch })).toThrow();
  });
  it('allows only one final notebook-family write, with no implicit multi-object execution', () => {
    const page = {
      toolId: 'page.read',
      toolVersion: 1,
      arguments: { resource: { ...resource, resourceType: 'tab', scope: 'workspace' } },
    };
    expect(parseEryaModelPlan({ schemaVersion: 1, steps: [page, step] })).toHaveLength(2);
    for (const steps of [
      [step, step],
      [step, page],
      [
        step,
        {
          toolId: 'note.create',
          toolVersion: 1,
          arguments: {
            resource: { ...resource, resourceType: 'notebook' },
            title: 'title',
            content: 'body',
          },
        },
      ],
    ])
      expect(() => parseEryaModelPlan({ schemaVersion: 1, steps })).toThrow();
  });
});
