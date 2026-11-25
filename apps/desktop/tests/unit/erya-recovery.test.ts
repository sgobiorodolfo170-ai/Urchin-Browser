// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEryaPrototype } from '../helpers/erya-prototype';
import { eryaNativeDatabase } from '../helpers/erya-native';
import { EryaJournalStore } from '../../src/main/erya/journal-store';
async function fixture() {
  const s = createEryaPrototype();
  await s.awaiting();
  const root = mkdtempSync(join(tmpdir(), 'erya-claim-')),
    path = join(root, 'erya.db'),
    sessionId = randomUUID();
  let store = new EryaJournalStore(eryaNativeDatabase(path), s.actor.profileId, {
    isProcessAlive: () => false,
  });
  store.session({
    action: 'session.save',
    owner: s.actor,
    sessionId,
    expectedRevision: 0,
    state: s.runtime.exportState(),
  });
  const next = { ...s.actor, actorId: 'new-actor', windowId: 'new-window' };
  return {
    s,
    sessionId,
    next,
    get store() {
      return store;
    },
    restart: (alive = false) => {
      store.close();
      store = new EryaJournalStore(eryaNativeDatabase(path), s.actor.profileId, {
        isProcessAlive: () => alive,
      });
    },
    cleanup: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
describe('Erya explicit retired-session claims', () => {
  it('never offers or claims a session opened in the current worker run', async () => {
    const f = await fixture();
    try {
      expect(f.store.recovery({ action: 'recovery.list', owner: f.next }).candidates).toEqual([]);
      expect(() =>
        f.store.recovery({
          action: 'recovery.claim',
          owner: f.next,
          sessionId: f.sessionId,
          expectedRevision: 1,
        }),
      ).toThrow('PERMISSION_DENIED');
    } finally {
      f.cleanup();
    }
  });
  it('blocks a previous worker session whose source process is still alive', async () => {
    const f = await fixture();
    try {
      f.restart(true);
      expect(f.store.recovery({ action: 'recovery.list', owner: f.next }).candidates).toEqual([]);
      expect(() =>
        f.store.recovery({
          action: 'recovery.claim',
          owner: f.next,
          sessionId: f.sessionId,
          expectedRevision: 1,
        }),
      ).toThrow('PERMISSION_DENIED');
    } finally {
      f.cleanup();
    }
  });
  it('lists only metadata, rebinds an explicitly selected retired session and revokes authority', async () => {
    const f = await fixture();
    try {
      f.restart();
      expect(f.store.recovery({ action: 'recovery.list', owner: f.next }).candidates).toEqual([
        { sessionId: f.sessionId, revision: 1, pendingCount: 1 },
      ]);
      const result = f.store.recovery({
        action: 'recovery.claim',
        owner: f.next,
        sessionId: f.sessionId,
        expectedRevision: 1,
      }).claimed!;
      expect(result.revision).toBe(2);
      expect(result.state.tasks[0]!.owner).toEqual(f.next);
      expect(result.state.tasks[0]!.state).toBe('paused');
      expect(result.state.grants.every((g) => g.revoked)).toBe(true);
      expect(result.state.tasks[0]!.steps[1]!.approval!.consumed).toBe(true);
      expect(() =>
        f.store.session({ action: 'session.load', owner: f.s.actor, sessionId: f.sessionId }),
      ).toThrow('PERMISSION_DENIED');
      expect(f.store.recovery({ action: 'recovery.list', owner: f.next }).candidates).toEqual([]);
      expect(() =>
        f.store.recovery({
          action: 'recovery.claim',
          owner: f.next,
          sessionId: f.sessionId,
          expectedRevision: 2,
        }),
      ).toThrow('PERMISSION_DENIED');
    } finally {
      f.cleanup();
    }
  });
  it.each(['profileId', 'workspaceId'] as const)(
    'refuses foreign %s claims and preserves the original document',
    async (field) => {
      const f = await fixture();
      try {
        f.restart();
        const foreign = { ...f.next, [field]: 'foreign' };
        if (field === 'profileId')
          expect(() => f.store.recovery({ action: 'recovery.list', owner: foreign })).toThrow(
            'PERMISSION_DENIED',
          );
        else
          expect(f.store.recovery({ action: 'recovery.list', owner: foreign }).candidates).toEqual(
            [],
          );
        expect(() =>
          f.store.recovery({
            action: 'recovery.claim',
            owner: foreign,
            sessionId: f.sessionId,
            expectedRevision: 1,
          }),
        ).toThrow('PERMISSION_DENIED');
        expect(
          f.store.session({ action: 'session.load', owner: f.s.actor, sessionId: f.sessionId })!
            .revision,
        ).toBe(1);
      } finally {
        f.cleanup();
      }
    },
  );
  it('rejects stale claim revisions without consuming eligibility', async () => {
    const f = await fixture();
    try {
      f.restart();
      expect(() =>
        f.store.recovery({
          action: 'recovery.claim',
          owner: f.next,
          sessionId: f.sessionId,
          expectedRevision: 2,
        }),
      ).toThrow('REVISION_CONFLICT');
      expect(f.store.recovery({ action: 'recovery.list', owner: f.next }).candidates).toHaveLength(
        1,
      );
    } finally {
      f.cleanup();
    }
  });
  it('moves operation-intent ownership atomically with an unknown write snapshot', async () => {
    const f = await fixture();
    try {
      const doc = f.store.session({
          action: 'session.load',
          owner: f.s.actor,
          sessionId: f.sessionId,
        })!,
        task = doc.state.tasks[0]!,
        step = task.steps[1]!,
        operationId = randomUUID();
      step.state = 'running';
      step.operationId = operationId;
      step.approval!.consumed = true;
      task.busy = true;
      task.state = 'running';
      f.store.session({
        action: 'session.save',
        owner: f.s.actor,
        sessionId: f.sessionId,
        expectedRevision: 1,
        state: doc.state,
      });
      const old = {
        profileId: f.s.actor.profileId,
        workspaceId: f.s.actor.workspaceId,
        actorId: f.s.actor.actorId,
        windowId: f.s.actor.windowId,
      };
      f.store.handle({
        action: 'prepare',
        intent: {
          operationId,
          owner: old,
          requestHash: 'a'.repeat(64),
          resource: step.proposal.arguments.resource,
        },
      });
      f.restart();
      const result = f.store.recovery({
        action: 'recovery.claim',
        owner: f.next,
        sessionId: f.sessionId,
        expectedRevision: 2,
      }).claimed!;
      expect(result.state.tasks[0]!.steps[1]!.state).toBe('outcome_unknown');
      expect(
        f.store.handle({
          action: 'get',
          owner: {
            profileId: f.next.profileId,
            workspaceId: f.next.workspaceId,
            actorId: f.next.actorId,
            windowId: f.next.windowId,
          },
          operationId,
        }),
      ).toHaveLength(1);
      expect(() => f.store.handle({ action: 'get', owner: old, operationId })).toThrow(
        'PERMISSION_DENIED',
      );
    } finally {
      f.cleanup();
    }
  });
});
