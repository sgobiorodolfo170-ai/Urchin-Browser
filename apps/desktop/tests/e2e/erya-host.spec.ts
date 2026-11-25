import { test, electron } from './helpers/electron-test';
import { expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
test('二丫真实frame与IPC：读页、审批、持久书签和跨窗口拒绝', async () => {
  const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'erya-host-')));
  mkdirSync(join(appPath, 'tmp'), { recursive: true });
  const generated = realpathSync(mkdtempSync(join(appPath, 'tmp', 'erya-host-')));
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const entry = join(generated, 'main.cjs'),
      preload = join(generated, 'preload.js'),
      html = join(root, 'ui.html');
    writeFileSync(html, '<!doctype html><title>Erya isolated host</title><body>Isolated UI</body>');
    for (const [source, outfile] of [
      ['host-app.ts', entry],
      ['host-preload.ts', preload],
    ])
      await build({
        entryPoints: [join(appPath, 'tests/fixtures/erya', source!)],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'es2022',
        packages: 'external',
        logLevel: 'silent',
      });
    application = await electron.launch({
      args: [entry, root, join(appPath, 'dist/main/erya-journal-worker.js'), html, preload],
      cwd: appPath,
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    await expect.poll(() => application!.windows().length).toBe(3);
    await expect
      .poll(() => application!.windows().filter((w) => w.url().startsWith('file:')).length)
      .toBe(2);
    const a = application.windows().find((w) => w.url().endsWith('#primary')),
      b = application.windows().find((w) => w.url().endsWith('#secondary'));
    await a!.waitForFunction(() => !!(window as unknown as { eryaTest?: unknown }).eryaTest);
    await b!.waitForFunction(() => !!(window as unknown as { eryaTest?: unknown }).eryaTest);
    const result = await a!.evaluate(async () => {
      const bridge = (
        window as unknown as {
          eryaTest: { invoke: (channel: string, payload: unknown) => Promise<unknown> };
        }
      ).eryaTest;
      interface TaskView {
        id: string;
        revision: number;
        state: string;
        steps: { approval?: { id: string; revision: number } }[];
      }
      const context = (await bridge.invoke('fixture.context', {})) as {
        workspaceId: string;
        resources: unknown[];
        count: number;
      };
      const invoke = async <T>(channel: string, payload: unknown): Promise<T> => {
        const result = (await bridge.invoke(channel, {
          schemaVersion: 1,
          requestId: crypto.randomUUID(),
          workspaceId: context.workspaceId,
          payload,
        })) as { ok: boolean; data: T; error?: { code: string } };
        if (!result.ok) throw Error(channel + ':' + (result.error?.code ?? 'host-failed'));
        return result.data;
      };
      const grant = await invoke<{ grantId: string }>('erya.grants.create', {
        level: 'L2',
        tools: ['page.read', 'bookmark.create'],
        resources: context.resources,
        maxToolCalls: 4,
        expiresAt: Date.now() + 60000,
        idempotencyKey: 'grant',
      });
      let t = await invoke<TaskView>('erya.tasks.create', {
        goal: 'Save synthetic page',
        contextRefs: context.resources,
        grantIds: [grant.grantId],
        budget: { maxToolCalls: 4, maxModelCalls: 2 },
        idempotencyKey: 'task',
      });
      for (const channel of ['erya.tasks.plan', 'erya.tasks.run', 'erya.tasks.run'])
        t = await invoke<TaskView>(channel, { taskId: t.id, expectedRevision: t.revision });
      const waiting = t.state,
        before = ((await bridge.invoke('fixture.context', {})) as { count: number }).count;
      const ticket = t.steps[1]!.approval!;
      t = await invoke<TaskView>('erya.approvals.decide', {
        approvalId: ticket.id,
        expectedRevision: ticket.revision,
        decision: 'approve',
        idempotencyKey: 'approve',
      });
      t = await invoke<TaskView>('erya.tasks.run', { taskId: t.id, expectedRevision: t.revision });
      return {
        waiting,
        before,
        after: ((await bridge.invoke('fixture.context', {})) as { count: number }).count,
        state: t.state,
        id: t.id,
      };
    });
    expect(result).toMatchObject({
      waiting: 'awaiting_approval',
      before: 0,
      after: 1,
      state: 'completed',
    });
    const denied = await b!.evaluate(async (id) => {
      const api = (
        window as unknown as {
          eryaTest: { invoke: (channel: string, payload: unknown) => Promise<unknown> };
        }
      ).eryaTest;
      return api.invoke('erya.tasks.get', {
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        workspaceId: 'workspace',
        payload: { taskId: id },
      });
    }, result.id);
    expect(denied).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  } finally {
    await application?.close();
    rmSync(generated, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
