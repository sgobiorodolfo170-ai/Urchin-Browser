/** 可选内部接入。只在可信bootstrap显式调用时注册；尚无产品preload/UI接线。 */
import type { IpcMain } from 'electron';
import { z } from 'zod';
import {
  eryaRequestSchema,
  eryaErrorCodeSchema,
  eryaEventSchema,
  taskStateSchema,
  webHandoffSchema,
} from '../../shared/erya-contract';
import { storedStepSchema, type EryaPrincipal } from './state-contract';
import { EryaFault } from './runtime';
import type { EryaDurableSession } from './durable-session';
import type { EryaElectronAuthority } from './electron-authority';
import { ERYA_PROTOTYPE_MANIFEST } from './registry';
const taskRef = z
  .object({ taskId: z.string().min(1).max(80), expectedRevision: z.number().int().positive() })
  .strict();
const snapshot = z
  .object({
    id: z.string(),
    state: taskStateSchema,
    revision: z.number().int().positive(),
    planRevision: z.number().int().nonnegative(),
    calls: z.number().int().nonnegative(),
    cancelRequested: z.boolean(),
    steps: z.array(storedStepSchema).max(8),
    latestSequence: z.number().int().nonnegative(),
    reasonCode: z.literal('handoff_required').optional(),
    handoff: webHandoffSchema.optional(),
  })
  .strict();
const resultSchema = z.union([
  snapshot,
  z.object({ grantId: z.string(), revision: z.number().int().positive() }).strict(),
  z
    .object({
      events: z.array(eryaEventSchema).max(50),
      nextSequence: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      mode: z.literal('internal-prototype'),
      tools: z
        .array(
          z
            .object({
              toolId: z.enum(['page.read', 'bookmark.create']),
              toolVersion: z.literal(1),
              access: z.enum(['read', 'write']),
              scope: z.enum(['workspace', 'profile']),
              status: z.literal('preview'),
            })
            .strict(),
        )
        .max(2),
    })
    .strict(),
]);
export const ERYA_HOST_CHANNELS = [
  'erya.capabilities.get',
  'erya.grants.create',
  'erya.grants.revoke',
  'erya.tasks.create',
  'erya.tasks.get',
  'erya.tasks.plan',
  'erya.tasks.run',
  'erya.tasks.cancel',
  'erya.tasks.resume',
  'erya.tasks.reconcile',
  'erya.tasks.events',
  'erya.approvals.decide',
] as const;
export function registerEryaHostHandlers(
  ipc: IpcMain,
  authority: EryaElectronAuthority,
  open: (owner: EryaPrincipal) => Promise<EryaDurableSession>,
) {
  const sessions = new Map<string, Promise<EryaDurableSession>>();
  let disposed = false;
  for (const channel of ERYA_HOST_CHANNELS)
    ipc.handle(channel, async (event, raw: unknown) => {
      let requestId = 'invalid-request';
      try {
        if (disposed) throw new EryaFault('PERMISSION_DENIED');
        if (Buffer.byteLength(JSON.stringify(raw)) > 65536) throw new EryaFault('VALIDATION');
        const req = eryaRequestSchema(z.unknown()).parse(raw);
        requestId = req.requestId;
        const binding = authority.capture(event),
          owner = authority.resolve(binding);
        if (owner?.workspaceId !== req.workspaceId) throw new EryaFault('PERMISSION_DENIED');
        if (channel === 'erya.capabilities.get') {
          z.object({}).strict().parse(req.payload);
          return {
            ok: true,
            requestId,
            data: resultSchema.parse({
              mode: 'internal-prototype',
              tools: ERYA_PROTOTYPE_MANIFEST,
            }),
          };
        }
        const key = JSON.stringify(owner);
        let pending = sessions.get(key);
        if (!pending) {
          if (sessions.size >= 32) throw new EryaFault('BUDGET_EXCEEDED');
          pending = open(owner);
          sessions.set(key, pending);
          void pending.catch(() => sessions.delete(key));
        }
        const session = await pending;
        // 打开worker期间也可能发生导航/档案切换，使用捕获的旧frame再次校验。
        if (disposed || JSON.stringify(authority.resolve(binding)) !== key)
          throw new EryaFault('PERMISSION_DENIED');
        const ui = session.runtime.bindUi(binding);
        let data: unknown;
        if (channel === 'erya.grants.create')
          data = await session.command((r) => r.createGrant(ui, req));
        else if (channel === 'erya.tasks.create')
          data = await session.command((r) => r.createTask(ui, req));
        else if (channel === 'erya.approvals.decide')
          data = await session.command((r) => r.decide(ui, req));
        else if (channel === 'erya.grants.revoke') {
          const p = z
            .object({
              grantId: z.string().min(1).max(80),
              expectedRevision: z.number().int().positive(),
            })
            .strict()
            .parse(req.payload);
          data = await session.control((r) => r.revoke(ui, p.grantId, p.expectedRevision));
        } else if (channel === 'erya.tasks.get') {
          const p = z
            .object({ taskId: z.string().min(1).max(80) })
            .strict()
            .parse(req.payload);
          data = session.read((r) => r.snapshot(ui, p.taskId));
        } else if (channel === 'erya.tasks.events') {
          const p = z
            .object({
              taskId: z.string().min(1).max(80),
              afterSequence: z.number().int().nonnegative(),
              limit: z.number().int().min(1).max(50),
            })
            .strict()
            .parse(req.payload);
          const events = session
            .read((r) => r.events(ui, p.taskId, p.afterSequence))
            .slice(0, p.limit);
          data = { events, nextSequence: events.at(-1)?.sequence ?? p.afterSequence };
        } else if (channel === 'erya.tasks.resume') {
          const p = taskRef
            .extend({ grantIds: z.array(z.string().min(1).max(80)).min(1).max(8) })
            .strict()
            .parse(req.payload);
          data = await session.command((r) =>
            r.resume(ui, p.taskId, p.expectedRevision, p.grantIds),
          );
        } else {
          const p = taskRef.parse(req.payload);
          if (channel === 'erya.tasks.plan')
            data = await session.command((r) => r.plan(ui, p.taskId, p.expectedRevision));
          if (channel === 'erya.tasks.run')
            data = await session.command((r) => r.runNext(ui, p.taskId, p.expectedRevision));
          if (channel === 'erya.tasks.cancel')
            data = await session.control((r) => r.cancel(ui, p.taskId, p.expectedRevision));
          if (channel === 'erya.tasks.reconcile')
            data = await session.command((r) => r.reconcile(ui, p.taskId, p.expectedRevision));
        }
        if (disposed || JSON.stringify(authority.resolve(binding)) !== key)
          throw new EryaFault('PERMISSION_DENIED');
        return { ok: true, requestId, data: resultSchema.parse(data) };
      } catch (error) {
        const parsed = eryaErrorCodeSchema.safeParse(error instanceof Error ? error.message : '');
        const code =
          error instanceof EryaFault
            ? error.code
            : parsed.success
              ? parsed.data
              : error instanceof z.ZodError
                ? 'VALIDATION'
                : 'TOOL_FAILED';
        return {
          ok: false,
          requestId,
          error: {
            code,
            retryable: false,
            // 身份可能在领域提交后改变；错误响应不承诺业务未执行。
            outcomeKnown: false,
          },
        };
      }
    });
  return () => {
    disposed = true;
    for (const session of sessions.values())
      void session
        .then((s) => s.runtime.abortAll())
        .catch(() => {
          /* 打开失败的会话没有在途执行。 */
        });
    for (const channel of ERYA_HOST_CHANNELS) ipc.removeHandler(channel);
    sessions.clear();
  };
}
