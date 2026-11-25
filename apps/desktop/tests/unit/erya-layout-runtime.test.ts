// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EryaPrototypeRuntime } from '../../src/main/erya/runtime';
import { FakeEryaModel } from '../../src/main/erya/fake-model';
describe('layout grants bind all selected resources and intent', () => {
  it.each(['all', 'parent-only', 'missing-child', 'summary', 'reordered'] as const)(
    'enforces %s before any write approval',
    async (mode) => {
      const owner = {
        kind: 'erya-ui' as const,
        actorId: 'actor',
        profileId: 'profile',
        workspaceId: 'workspace',
        windowId: 'window',
      };
      const parent = {
        resourceType: 'canvas' as const,
        resourceId: 'nb',
        scope: 'profile' as const,
        resourceRevision: 'b'.repeat(64),
      };
      const refs = ['a', 'b'].map((id) => ({
        resourceType: 'sticky' as const,
        resourceId: id,
        scope: 'profile' as const,
        resourceRevision: 'a'.repeat(64),
      }));
      const resources = [parent, ...refs];
      const items = refs.map((resource, index) => ({ resource, x: 400 + index * 300, y: 80 }));
      if (mode === 'reordered') items.reverse();
      const runtime = new EryaPrototypeRuntime({
        resolveUi: () => owner,
        now: () => 1000,
        domains: {
          resolve: (ref) => {
            const actual = resources.find(
              (item) =>
                item.resourceType === ref.resourceType && item.resourceId === ref.resourceId,
            );
            return actual ? { ref: actual, profileId: owner.profileId, workspaceId: null } : null;
          },
          readPage: () => Promise.reject(Error('unexpected read')),
          createBookmark: () => Promise.reject(Error('unexpected write')),
          findBookmarkReceipt: () => Promise.resolve(null),
          verifyBookmark: () => Promise.resolve(false),
        },
        model: new FakeEryaModel({
          schemaVersion: 1,
          steps: [
            { toolId: 'sticky.layout', toolVersion: 1, arguments: { resource: parent, items } },
          ],
        }),
      });
      const ui = runtime.bindUi({});
      const envelope = (payload: unknown) => ({
        schemaVersion: 1,
        workspaceId: owner.workspaceId,
        requestId: 'request',
        payload,
      });
      const grant = runtime.createGrant(
        ui,
        envelope({
          level: 'L2',
          tools: ['sticky.read', 'sticky.layout'],
          resources:
            mode === 'parent-only'
              ? [parent]
              : mode === 'missing-child'
                ? [parent, refs[0]!]
                : resources,
          maxToolCalls: 2,
          expiresAt: 10000,
          idempotencyKey: 'grant',
        }),
      );
      let task = runtime.createTask(
        ui,
        envelope({
          canvasMode: mode === 'summary' ? 'summary' : 'layout',
          goal: 'layout selected',
          contextRefs: resources,
          grantIds: [grant.grantId],
          budget: { maxToolCalls: 2, maxModelCalls: 1 },
          idempotencyKey: 'task',
        }),
      );
      task = await runtime.plan(ui, task.id, task.revision);
      if (mode !== 'all') expect(task.state).toBe('failed');
      else {
        expect(task.state).toBe('running');
        task = await runtime.runNext(ui, task.id, task.revision);
        expect(task.state).toBe('awaiting_approval');
      }
    },
  );
});
