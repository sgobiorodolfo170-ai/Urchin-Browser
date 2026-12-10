import { test } from './helpers/electron-test';
import { expect } from '@playwright/test';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import {
  buildWebFixture,
  launchWebFixture,
  startWebFixtureServer,
  temporaryFixtureRoot,
  type LaunchedWebFixture,
  type WebFixtureBuild,
} from './helpers/erya-web-fixture';

const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workerPath = join(appPath, 'dist/main/erya-journal-worker.js');
let fixture: WebFixtureBuild | undefined;

test.beforeAll(async () => {
  fixture = await buildWebFixture(appPath);
  writeFileSync(
    join(fixture.rootDir, 'ui.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Web fixture UI</title></head><body>fixture</body></html>',
  );
});

test.afterAll(() => {
  if (fixture) rmSync(fixture.rootDir, { recursive: true, force: true, maxRetries: 5 });
});

interface TabRef {
  readonly resourceType: 'tab';
  readonly resourceId: string;
  readonly scope: 'workspace';
  readonly resourceRevision: string;
}
interface FixtureApproval {
  readonly id: string;
  readonly revision: number;
  readonly decision: 'pending' | 'approved' | 'rejected';
  readonly contextDigest?: string;
  readonly webContext?: {
    readonly action: string;
    readonly risk: { readonly level: 'W' | 'H'; readonly reasons: string[] };
    readonly origin: string;
    readonly pageTitle: string;
    readonly target?: { readonly role: string; readonly name: string; readonly tag: string };
    readonly destination?: { readonly origin: string; readonly path: string };
    readonly form?: {
      readonly origin: string;
      readonly path?: string;
      readonly method?: 'get' | 'post';
      readonly fieldCount: number;
      readonly fieldNames: string[];
      readonly sensitive?: boolean;
    };
    readonly fillTextPreview?: string;
    readonly dialog?: { readonly type: string; readonly messagePreview: string };
    readonly upload?: { readonly accept?: string; readonly multiple: boolean };
    readonly download?: { readonly filenamePreview?: string };
  };
}
interface FixtureStep {
  readonly id: string;
  readonly state: string;
  readonly operationId?: string;
  readonly approval?: FixtureApproval;
  readonly receipt?: unknown;
  readonly proposal: {
    readonly toolId: string;
    readonly arguments: Record<string, unknown>;
  };
}
interface FixtureTask {
  readonly id: string;
  readonly state: string;
  readonly revision: number;
  readonly steps: FixtureStep[];
}
interface ObservedElement {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
}
interface Observation {
  readonly status: string;
  readonly element?: ObservedElement;
  readonly captureId?: string;
}
interface CreatedTask {
  readonly task: FixtureTask;
  readonly grantId: string;
  readonly grantRevision: number;
  readonly tabRef: TabRef;
  readonly captureId?: string;
  readonly observations: Observation[];
}
interface FixturePages {
  readonly tabs: { readonly tabId: string; readonly url: string; readonly ref: TabRef }[];
}
interface FixtureResults {
  readonly reads: Record<string, unknown>;
  readonly writes: Record<string, unknown>;
}
interface ClickResult {
  readonly status: string;
  readonly dialog?: { readonly type: string; readonly dialogRef: string };
}
interface UploadResult {
  readonly status: string;
  readonly files?: { readonly name: string; readonly size: number }[];
}
interface DownloadResult {
  readonly status: string;
  readonly download?: {
    readonly downloadId: string;
    readonly filename: string;
    readonly state: string;
  };
}

const step = (toolId: string, args: Record<string, unknown>) => ({
  toolId,
  toolVersion: 1,
  arguments: args,
});

async function createTask(
  fx: LaunchedWebFixture,
  goal: string,
  tools: string[],
  locators: Record<string, unknown>[] = [],
  tabRef?: TabRef,
): Promise<CreatedTask> {
  return (await fx.invoke('task.create', {
    goal,
    tools,
    locators,
    ...(tabRef ? { tabRef } : {}),
  })) as CreatedTask;
}

async function planTask(
  fx: LaunchedWebFixture,
  task: FixtureTask,
  proposals: Record<string, unknown>[],
): Promise<FixtureTask> {
  return (await fx.invoke('task.plan', {
    taskId: task.id,
    expectedRevision: task.revision,
    plan: { schemaVersion: 1, steps: proposals },
  })) as FixtureTask;
}

async function runTask(fx: LaunchedWebFixture, task: FixtureTask): Promise<FixtureTask> {
  return (await fx.invoke('task.run', {
    taskId: task.id,
    expectedRevision: task.revision,
  })) as FixtureTask;
}

async function approveTask(fx: LaunchedWebFixture, task: FixtureTask): Promise<FixtureTask> {
  const pending = task.steps.find((item) => item.approval?.decision === 'pending')?.approval;
  if (!pending) throw Error('pending-approval-required');
  return (await fx.invoke('task.decide', {
    approvalId: pending.id,
    expectedRevision: pending.revision,
    decision: 'approve',
  })) as FixtureTask;
}

async function drive(fx: LaunchedWebFixture, task: FixtureTask): Promise<FixtureTask> {
  let current = task;
  for (let index = 0; index < 12; index++) {
    if (['completed', 'failed', 'paused', 'cancelled'].includes(current.state)) return current;
    current =
      current.state === 'awaiting_approval'
        ? await approveTask(fx, current)
        : await runTask(fx, current);
  }
  throw Error('task-drive-limit');
}

async function writeResult(
  fx: LaunchedWebFixture,
  task: FixtureTask,
  index = 0,
): Promise<Record<string, unknown>> {
  const operationId = task.steps[index]?.operationId;
  if (!operationId) throw Error('operation-required');
  const results = (await fx.invoke('results')) as FixtureResults;
  const result = results.writes[operationId];
  if (!result || typeof result !== 'object') throw Error('write-result-required');
  return result as Record<string, unknown>;
}

async function goto(fx: LaunchedWebFixture, path: string): Promise<void> {
  await fx.invoke('goto', { path });
}

async function currentTabRef(fx: LaunchedWebFixture): Promise<TabRef> {
  const pages = (await fx.invoke('pages')) as FixturePages;
  const tab = pages.tabs.find((item) => item.tabId === 'page');
  if (!tab) throw Error('page-tab-required');
  return tab.ref;
}

test('L1 网页写：真实 Electron 点击/导航/弹窗/注入/撤权/取消', async () => {
  test.setTimeout(240_000);
  if (!fixture) throw Error('fixture-required');
  const root = temporaryFixtureRoot('erya-web-write-click-');
  const uploadFile = join(root, 'fixture-upload.txt');
  writeFileSync(uploadFile, 'fixture-upload');
  const server = await startWebFixtureServer(fixture.reactJs);
  const fx = await launchWebFixture({
    appPath,
    build: fixture,
    root,
    base: server.base,
    workerPath,
    uiPath: join(fixture.rootDir, 'ui.html'),
    uploadFile,
  });
  try {
    // 只读路径：runtime 真实执行 observe/locate。
    let created = await createTask(
      fx,
      `read-${randomUUID()}`,
      ['web.observe', 'web.locate'],
      [{ kind: 'role-name', role: 'checkbox', name: '订阅通知' }],
    );
    let task = await planTask(fx, created.task, [
      step('web.observe', { resource: created.tabRef, limits: { maxNodes: 200, maxBytes: 24576 } }),
      step('web.locate', {
        resource: created.tabRef,
        locator: { kind: 'role-name', role: 'checkbox', name: '订阅通知' },
      }),
    ]);
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    const results = (await fx.invoke('results')) as FixtureResults;
    expect((results.reads['web.observe'] as { nodes: unknown[] }).nodes.length).toBeGreaterThan(0);
    expect((results.reads['web.locate'] as { status: string }).status).toBe('unique');

    // 同文档 toggle：审批卡带 contextDigest 与目标摘要。
    created = await createTask(
      fx,
      'toggle',
      ['web.click'],
      [{ kind: 'role-name', role: 'checkbox', name: '订阅通知' }],
    );
    const toggleRef = created.observations[0]?.element?.ref;
    const toggleCapture = created.captureId;
    expect(toggleRef).toBeTruthy();
    expect(toggleCapture).toBeTruthy();
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: toggleCapture,
        ref: toggleRef,
        expectedEffect: 'toggle',
        timeoutMs: 3000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    const approval = task.steps[0]?.approval;
    expect(approval?.webContext?.target?.name).toBe('订阅通知');
    expect(approval?.webContext?.risk.level).toBe('W');
    expect(approval?.contextDigest).toMatch(/^[a-f0-9]{64}$/);
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    expect(await fx.page.isChecked('#toggle')).toBe(true);

    // 审批后链接目标变化：contextDigest 不匹配，零写入。
    created = await createTask(
      fx,
      'digest',
      ['web.click'],
      [{ kind: 'role-name', role: 'link', name: '变更链接' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'navigation',
        timeoutMs: 3000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    task = await approveTask(fx, task);
    await fx.page.evaluate(() =>
      document.getElementById('mutable-link')?.setAttribute('href', '/blank'),
    );
    const mismatch = await fx.invokeRaw('task.run', {
      taskId: task.id,
      expectedRevision: task.revision,
    });
    expect(mismatch.ok).toBe(true);
    const mismatchTask = (await fx.invoke('task.get', { taskId: task.id })) as FixtureTask;
    expect(mismatchTask.state).toBe('paused');
    expect(mismatchTask.steps[0]?.state).toBe('failed');
    expect(mismatchTask.steps[0]?.receipt).toBeUndefined();
    expect(new URL(fx.page.url()).pathname).toBe('/');
    await fx.page.evaluate(() =>
      document.getElementById('mutable-link')?.setAttribute('href', '/next'),
    );

    // 同源导航：真实 did-start-navigation 后旧资源版本失效。
    created = await createTask(
      fx,
      'navigate',
      ['web.click'],
      [{ kind: 'role-name', role: 'link', name: '前往下一页' }],
    );
    const oldTabRef = created.tabRef;
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'navigation',
        timeoutMs: 5000,
      }),
    ]);
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    await expect.poll(() => new URL(fx.page.url()).pathname).toBe('/next');
    const staleTab = await fx.invokeRaw('task.create', {
      goal: 'stale-tab',
      tools: ['web.click'],
      tabRef: oldTabRef,
      locators: [],
    });
    expect(staleTab.ok).toBe(false);
    expect(staleTab.error?.code).toBe('REVISION_CONFLICT');

    const current = await currentTabRef(fx);
    const oldCapture = await createTask(fx, 'old-capture', ['web.click'], [], current);
    const oldCapturePlan = await planTask(fx, oldCapture.task, [
      step('web.click', {
        resource: current,
        captureId: toggleCapture,
        ref: toggleRef,
        expectedEffect: 'toggle',
        timeoutMs: 1000,
      }),
    ]);
    const oldCaptureRun = await fx.invokeRaw('task.run', {
      taskId: oldCapturePlan.id,
      expectedRevision: oldCapturePlan.revision,
    });
    expect(oldCaptureRun.ok).toBe(false);
    expect(oldCaptureRun.error?.code).toBe('REVISION_CONFLICT');

    // 注入文字/伪造引用：页面文字不能免除审批，伪造 ref 在审批前失败。
    await goto(fx, '/');
    created = await createTask(
      fx,
      'injection',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '点击我' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 1000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    const injectedApproval = task.steps[0]?.approval;
    expect(injectedApproval?.webContext?.target?.name).toBe('点击我');
    const rejected = (await fx.invoke('task.decide', {
      approvalId: injectedApproval?.id,
      expectedRevision: injectedApproval?.revision,
      decision: 'reject',
    })) as FixtureTask;
    expect(rejected.state).toBe('cancelled');
    expect(await fx.page.locator('#injected').getAttribute('data-clicked')).toBeNull();

    created = await createTask(
      fx,
      'forged-ref',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '点击我' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: 'el-00000000',
        expectedEffect: 'unknown',
        timeoutMs: 1000,
      }),
    ]);
    const forgedRun = await fx.invokeRaw('task.run', {
      taskId: task.id,
      expectedRevision: task.revision,
    });
    expect(forgedRun.ok).toBe(false);
    expect(forgedRun.error?.code).toBe('REVISION_CONFLICT');
    const forgedTask = (await fx.invoke('task.get', { taskId: task.id })) as FixtureTask;
    expect(forgedTask.state).toBe('paused');
    expect(forgedTask.steps[0]?.approval).toBeUndefined();
    expect(await fx.page.locator('#injected').getAttribute('data-clicked')).toBeNull();

    // 新标签：只报告 opened_tab，不自动追随或授权。
    created = await createTask(
      fx,
      'new-tab',
      ['web.click'],
      [{ kind: 'role-name', role: 'link', name: '打开新标签' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 5000,
      }),
    ]);
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    const opened = (await writeResult(fx, task)) as unknown as ClickResult;
    expect(opened.status).toBe('opened_tab');
    await expect
      .poll(async () => {
        const pages = (await fx.invoke('pages')) as FixturePages;
        return pages.tabs.some((tab) => tab.tabId === 'page2' && tab.url.endsWith('/blank'));
      })
      .toBe(true);

    // 真实 webContents.debugger 弹窗：confirm 由 handleDialog 处理。
    // prompt 在无焦点自动化环境无法稳定打开，留 D4 接管流程覆盖，不在 L1 伪造。
    await goto(fx, '/dialogs');
    await fx.page.bringToFront();
    const confirmTicket = await createTask(
      fx,
      'confirm-handle',
      ['web.handleDialog'],
      [{ kind: 'role-name', role: 'button', name: '删除前确认' }],
    );
    created = await createTask(
      fx,
      'click-confirm',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '删除前确认' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 3000,
      }),
    ]);
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    const confirmClick = (await writeResult(fx, task)) as unknown as ClickResult;
    expect(confirmClick.status).toBe('dialog_open');
    expect(confirmClick.dialog?.type).toBe('confirm');
    const pendingConfirm = (await fx.invoke('dialog.pending', { tabId: 'page' })) as {
      dialogRef: string;
    };
    expect(pendingConfirm.dialogRef).toBe(confirmClick.dialog?.dialogRef);
    let handleTask = await planTask(fx, confirmTicket.task, [
      step('web.handleDialog', {
        resource: confirmTicket.tabRef,
        captureId: confirmTicket.captureId,
        dialogRef: pendingConfirm.dialogRef,
        decision: 'accept',
      }),
    ]);
    handleTask = await runTask(fx, handleTask);
    expect(handleTask.state).toBe('awaiting_approval');
    expect(handleTask.steps[0]?.approval?.webContext?.dialog?.type).toBe('confirm');
    handleTask = await drive(fx, handleTask);
    expect(handleTask.state).toBe('completed');
    expect(await fx.invoke('dialog.pending', { tabId: 'page' })).toBeNull();

    // 撤权、取消、审批后导航：均不自动重试、零写入。
    await goto(fx, '/');
    const revokeTicket = await createTask(
      fx,
      'revoke',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '标记' }],
    );
    task = await planTask(fx, revokeTicket.task, [
      step('web.click', {
        resource: revokeTicket.tabRef,
        captureId: revokeTicket.captureId,
        ref: revokeTicket.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 1000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    task = await approveTask(fx, task);
    await fx.invoke('task.revoke', {
      grantId: revokeTicket.grantId,
      expectedRevision: revokeTicket.grantRevision,
    });
    const revokedRun = await fx.invokeRaw('task.run', {
      taskId: task.id,
      expectedRevision: task.revision,
    });
    expect(revokedRun.ok).toBe(false);
    expect(revokedRun.error?.code).toBe('PERMISSION_DENIED');
    expect(await fx.page.locator('#mark').getAttribute('data-clicked')).toBeNull();

    created = await createTask(
      fx,
      'cancel',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '标记' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 1000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    const cancelled = (await fx.invoke('task.cancel', {
      taskId: task.id,
      expectedRevision: task.revision,
    })) as FixtureTask;
    expect(cancelled.state).toBe('cancelled');
    const cancelledRun = await fx.invokeRaw('task.run', {
      taskId: cancelled.id,
      expectedRevision: cancelled.revision,
    });
    expect(cancelledRun.ok).toBe(false);
    expect(await fx.page.locator('#mark').getAttribute('data-clicked')).toBeNull();

    created = await createTask(
      fx,
      'version-change',
      ['web.click'],
      [{ kind: 'role-name', role: 'button', name: '标记' }],
    );
    task = await planTask(fx, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'unknown',
        timeoutMs: 1000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    task = await approveTask(fx, task);
    await goto(fx, '/next');
    const versionRun = await fx.invokeRaw('task.run', {
      taskId: task.id,
      expectedRevision: task.revision,
    });
    expect(versionRun.ok).toBe(false);
    expect(versionRun.error?.code).toBe('REVISION_CONFLICT');
  } finally {
    await fx.app.close();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('L1 网页写：真实 Electron React 表单/秘密排除/上传/下载', async () => {
  test.setTimeout(240_000);
  if (!fixture) throw Error('fixture-required');
  const root = temporaryFixtureRoot('erya-web-write-form-');
  const uploadFile = join(root, 'fixture-upload.txt');
  writeFileSync(uploadFile, 'fixture-upload');
  const server = await startWebFixtureServer(fixture.reactJs);
  const fx = await launchWebFixture({
    appPath,
    build: fixture,
    root,
    base: server.base,
    workerPath,
    uiPath: join(fixture.rootDir, 'ui.html'),
    uploadFile,
  });
  try {
    // GET 表单：真实 React 受控输入 + 隐藏 CSRF + fill/select/submit 三次审批。
    await goto(fx, '/form');
    await fx.page.waitForSelector('[aria-label="查询"]');
    const formTicket = await createTask(
      fx,
      'form-get',
      ['web.fill', 'web.select', 'web.submitApproved'],
      [
        { kind: 'role-name', role: 'textbox', name: '查询' },
        { kind: 'role-name', role: 'combobox', name: '排序' },
        { kind: 'role-name', role: 'button', name: '搜索' },
        { kind: 'role-name', role: 'form', name: '搜索表单' },
      ],
    );
    const queryRef = formTicket.observations[0]?.element?.ref;
    const sortRef = formTicket.observations[1]?.element?.ref;
    const submitRef = formTicket.observations[2]?.element?.ref;
    const searchFormRef = formTicket.observations[3]?.element?.ref;
    expect(formTicket.observations.every((observation) => observation.status === 'unique')).toBe(
      true,
    );
    let task = await planTask(fx, formTicket.task, [
      step('web.fill', {
        resource: formTicket.tabRef,
        captureId: formTicket.captureId,
        ref: queryRef,
        text: 'hello',
        mode: 'replace',
      }),
      step('web.select', {
        resource: formTicket.tabRef,
        captureId: formTicket.captureId,
        ref: sortRef,
        option: { kind: 'label', label: '最新' },
      }),
      step('web.submitApproved', {
        resource: formTicket.tabRef,
        captureId: formTicket.captureId,
        formRef: searchFormRef,
        submitterRef: submitRef,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    expect(task.steps[0]?.approval?.webContext?.action).toBe('fill');
    expect(task.steps[0]?.approval?.webContext?.fillTextPreview).toBe('hello');
    expect(task.steps[0]?.approval?.webContext?.form?.fieldNames).toEqual(
      expect.arrayContaining(['csrf']),
    );
    task = await approveTask(fx, task);
    task = await runTask(fx, task);
    expect(task.state).toBe('running');
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    expect(task.steps[1]?.approval?.webContext?.action).toBe('select');
    task = await approveTask(fx, task);
    task = await runTask(fx, task);
    expect(task.state).toBe('running');
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    expect(task.steps[2]?.approval?.webContext?.action).toBe('submit');
    expect(task.steps[2]?.approval?.webContext?.risk.level).toBe('H');
    expect(task.steps[2]?.approval?.webContext?.form?.method).toBe('get');
    expect(task.steps[2]?.approval?.webContext?.form?.fieldNames).toEqual(
      expect.arrayContaining(['csrf', 'query', 'sort']),
    );
    task = await approveTask(fx, task);
    task = await runTask(fx, task);
    expect(task.state).toBe('completed');
    expect(new URL(fx.page.url()).pathname).toBe('/search');
    expect(new URL(fx.page.url()).searchParams.get('query')).toBe('hello');
    expect(new URL(fx.page.url()).searchParams.get('sort')).toBe('latest');
    expect(await fx.page.textContent('main')).toContain('SEARCH_OK');

    const verifyRef = await currentTabRef(fx);
    const verifyTicket = await createTask(fx, 'verify-search', ['web.verify'], [], verifyRef);
    const verifyTask = await planTask(fx, verifyTicket.task, [
      step('web.verify', {
        resource: verifyRef,
        condition: { kind: 'text', text: 'SEARCH_OK' },
      }),
    ]);
    const verified = await drive(fx, verifyTask);
    expect(verified.state).toBe('completed');
    const results = (await fx.invoke('results')) as FixtureResults;
    expect((results.reads['web.verify'] as { status: string }).status).toBe('passed');

    // POST 表单：隐藏 CSRF 参与摘要，提交后真实响应页可核验。
    await goto(fx, '/form-post');
    await fx.page.waitForSelector('[aria-label="查询"]');
    const postTicket = await createTask(
      fx,
      'form-post',
      ['web.fill', 'web.submitApproved'],
      [
        { kind: 'role-name', role: 'textbox', name: '查询' },
        { kind: 'role-name', role: 'button', name: '搜索' },
        { kind: 'role-name', role: 'form', name: '搜索表单' },
      ],
    );
    task = await planTask(fx, postTicket.task, [
      step('web.fill', {
        resource: postTicket.tabRef,
        captureId: postTicket.captureId,
        ref: postTicket.observations[0]?.element?.ref,
        text: 'posted',
        mode: 'replace',
      }),
      step('web.submitApproved', {
        resource: postTicket.tabRef,
        captureId: postTicket.captureId,
        formRef: postTicket.observations[2]?.element?.ref,
        submitterRef: postTicket.observations[1]?.element?.ref,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.steps[0]?.approval?.webContext?.action).toBe('fill');
    task = await approveTask(fx, task);
    task = await runTask(fx, task);
    expect(task.state).toBe('running');
    task = await runTask(fx, task);
    expect(task.steps[1]?.approval?.webContext?.form?.method).toBe('post');
    expect(task.steps[1]?.approval?.webContext?.form?.fieldNames).toEqual(
      expect.arrayContaining(['csrf', 'query']),
    );
    task = await approveTask(fx, task);
    task = await runTask(fx, task);
    expect(task.state).toBe('completed');
    expect(new URL(fx.page.url()).pathname).toBe('/submit');
    const posted = await fx.page.textContent('main');
    expect(posted).toContain('SUBMIT_OK');
    expect(posted).toContain('csrf=fixture-csrf');
    expect(posted).toContain('query=posted');

    // 密码字段：审批前拒绝，零审批、零写入。
    await goto(fx, '/secret');
    const secretTicket = await createTask(
      fx,
      'secret',
      ['web.fill'],
      [{ kind: 'selector', selector: 'input[type="password"]' }],
    );
    const secretTask = await planTask(fx, secretTicket.task, [
      step('web.fill', {
        resource: secretTicket.tabRef,
        captureId: secretTicket.captureId,
        ref: secretTicket.observations[0]?.element?.ref,
        text: 'secret-value',
        mode: 'replace',
      }),
    ]);
    const secretRun = await fx.invokeRaw('task.run', {
      taskId: secretTask.id,
      expectedRevision: secretTask.revision,
    });
    expect(secretRun.ok).toBe(false);
    expect(secretRun.error?.code).toBe('STATE');
    const secretAfter = (await fx.invoke('task.get', { taskId: secretTask.id })) as FixtureTask;
    expect(secretAfter.state).toBe('paused');
    expect(secretAfter.steps[0]?.approval).toBeUndefined();
    expect(await fx.page.inputValue('input[type="password"]')).toBe('');

    // 上传：原生选择器边界由测试 seam 替换，真实 CDP 设置并回读 input.files。
    await goto(fx, '/upload');
    const uploadTicket = await createTask(
      fx,
      'upload',
      ['web.upload'],
      [{ kind: 'selector', selector: 'input[type="file"]' }],
    );
    let uploadTask = await planTask(fx, uploadTicket.task, [
      step('web.upload', {
        resource: uploadTicket.tabRef,
        captureId: uploadTicket.captureId,
        ref: uploadTicket.observations[0]?.element?.ref,
      }),
    ]);
    uploadTask = await runTask(fx, uploadTask);
    expect(uploadTask.state).toBe('awaiting_approval');
    expect(uploadTask.steps[0]?.approval?.webContext?.risk.level).toBe('H');
    expect(uploadTask.steps[0]?.approval?.webContext?.upload?.multiple).toBe(false);
    uploadTask = await approveTask(fx, uploadTask);
    uploadTask = await runTask(fx, uploadTask);
    expect(uploadTask.state).toBe('completed');
    expect(await fx.page.textContent('#files')).toContain(
      `fixture-upload.txt:${statSync(uploadFile).size}`,
    );
    const uploadResult = (await writeResult(fx, uploadTask)) as unknown as UploadResult;
    expect(uploadResult.status).toBe('attached');
    expect(uploadResult.files).toHaveLength(1);
    expect(Object.keys(uploadResult.files![0]!).sort()).toEqual(['name', 'size']);
    expect(JSON.stringify(uploadResult)).not.toContain(root);

    // 下载：真实 will-download 与 DownloadManager，不返回保存路径。
    await goto(fx, '/download');
    const downloadTicket = await createTask(
      fx,
      'download',
      ['web.expectDownload'],
      [{ kind: 'role-name', role: 'link', name: '下载附件' }],
    );
    let downloadTask = await planTask(fx, downloadTicket.task, [
      step('web.expectDownload', {
        resource: downloadTicket.tabRef,
        captureId: downloadTicket.captureId,
        ref: downloadTicket.observations[0]?.element?.ref,
        timeoutMs: 10000,
      }),
    ]);
    downloadTask = await runTask(fx, downloadTask);
    expect(downloadTask.state).toBe('awaiting_approval');
    expect(downloadTask.steps[0]?.approval?.webContext?.risk.reasons).toContain('download');
    downloadTask = await approveTask(fx, downloadTask);
    downloadTask = await runTask(fx, downloadTask);
    expect(downloadTask.state).toBe('completed');
    const downloadResult = (await writeResult(fx, downloadTask)) as unknown as DownloadResult;
    expect(downloadResult.status).toBe('started');
    expect(downloadResult.download?.filename).toBe('fixture.txt');
    expect(JSON.stringify(downloadResult)).not.toContain('savePath');
    expect(JSON.stringify(downloadResult)).not.toContain(root);
    const listed = (await fx.invoke('downloads')) as { filename: string }[];
    expect(listed.some((item) => item.filename === 'fixture.txt')).toBe(true);
  } finally {
    await fx.app.close();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('L1 网页写：真实 Electron 重启后从持久化回执恢复，不重放', async () => {
  test.setTimeout(240_000);
  if (!fixture) throw Error('fixture-required');
  const root = temporaryFixtureRoot('erya-web-write-restart-');
  const uploadFile = join(root, 'fixture-upload.txt');
  writeFileSync(uploadFile, 'fixture-upload');
  const server = await startWebFixtureServer(fixture.reactJs);
  const options = {
    appPath,
    build: fixture,
    root,
    base: server.base,
    workerPath,
    uiPath: join(fixture.rootDir, 'ui.html'),
    uploadFile,
  };
  let first: LaunchedWebFixture | undefined;
  let second: LaunchedWebFixture | undefined;
  try {
    first = await launchWebFixture(options);
    const created = await createTask(
      first,
      'restart-click',
      ['web.click'],
      [{ kind: 'role-name', role: 'checkbox', name: '订阅通知' }],
    );
    let task = await planTask(first, created.task, [
      step('web.click', {
        resource: created.tabRef,
        captureId: created.captureId,
        ref: created.observations[0]?.element?.ref,
        expectedEffect: 'toggle',
        timeoutMs: 3000,
      }),
    ]);
    task = await drive(first, task);
    expect(task.state).toBe('completed');
    const step0 = task.steps[0]!;
    const operationId = step0.operationId!;
    const receipt = step0.receipt as { afterRevision?: string } | undefined;
    expect(operationId).toBeTruthy();
    expect(receipt?.afterRevision).toBeTruthy();
    await first.app.close();
    first = undefined;

    second = await launchWebFixture(options);
    const outcome = (await second.invoke('web.outcome', { operationId })) as {
      kind: string;
      receipt?: { operationId: string; afterRevision: string };
    };
    expect(outcome.kind).toBe('committed');
    expect(outcome.receipt?.operationId).toBe(operationId);
    expect(outcome.receipt?.afterRevision).toBe(receipt?.afterRevision);
    // 页面已重载，旧 ElementRef/capture 不可复用；核验按当前文档返回布尔值，且不会重放写入。
    const verified = await second.invoke('web.verifyReceipt', {
      receipt: outcome.receipt,
      proposal: step0.proposal,
    });
    expect(typeof verified).toBe('boolean');
    const results = (await second.invoke('results')) as FixtureResults;
    expect(Object.keys(results.writes)).toHaveLength(0);
  } finally {
    if (first) await first.app.close();
    if (second) await second.app.close();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('L1 网页写：通用 CDP 命令 sent + 回执', async () => {
  test.setTimeout(120_000);
  if (!fixture) throw Error('fixture-required');
  const root = temporaryFixtureRoot('erya-web-cdp-');
  const uploadFile = join(root, 'fixture-upload.txt');
  writeFileSync(uploadFile, 'fixture-upload');
  const server = await startWebFixtureServer(fixture.reactJs);
  const fx = await launchWebFixture({
    appPath,
    build: fixture,
    root,
    base: server.base,
    workerPath,
    uiPath: join(fixture.rootDir, 'ui.html'),
    uploadFile,
  });
  try {
    const created = await createTask(
      fx,
      'cdp',
      ['web.cdp'],
      [{ kind: 'role-name', role: 'checkbox', name: '订阅通知' }],
    );
    let task = await planTask(fx, created.task, [
      step('web.cdp', {
        resource: created.tabRef,
        method: 'DOM.getDocument',
        params: { depth: 1 },
        timeoutMs: 5000,
      }),
    ]);
    task = await runTask(fx, task);
    expect(task.state).toBe('awaiting_approval');
    expect(task.steps[0]?.approval?.webContext?.action).toBe('cdp');
    expect(task.steps[0]?.approval?.webContext?.risk?.level).toBe('H');
    task = await drive(fx, task);
    expect(task.state).toBe('completed');
    const result = await writeResult(fx, task);
    expect(result).toMatchObject({ status: 'sent', method: 'DOM.getDocument' });
    expect(result.receipt).toBeTruthy();
  } finally {
    await fx.app.close();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
