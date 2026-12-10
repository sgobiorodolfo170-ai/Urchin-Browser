/**
 * F005 D3-L1：网页写操作真实 Electron 宿主夹具。
 *
 * - 只用于 Playwright e2e，不进入产品构建；
 * - 页面由本地 127.0.0.1 fixture 提供，主进程使用真实 WebAutomationService、
 *   真实 webContents.debugger 弹窗/上传通道、真实 will-download/DownloadManager；
 * - 模型是确定性脚本；observe/locate 由宿主在 plan 前签发 ref/capture，模拟模型上一轮
 *   只读观察，避免在 e2e 中伪造 DOM；
 * - 不接受任意脚本、CDP 方法或坐标；页面文字只作为测试页面内容。
 */
import { app, BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type {
  EryaResourceRef,
  EryaToolId,
  EryaWebLocateArgs,
} from '../../../src/shared/erya-contract';
import type {
  EryaReceipt,
  EryaResource,
  EryaPrototypeModel,
  WebWriteProposal,
} from '../../../src/main/erya/runtime';
import { EryaFault } from '../../../src/main/erya/runtime';
import { EryaDurableSession } from '../../../src/main/erya/durable-session';
import { EryaJournalClient } from '../../../src/main/erya/journal-client';
import { EryaPageDomain } from '../../../src/main/erya/page-domain';
import { WebAutomationService } from '../../../src/main/erya/web-automation';
import {
  createWebCdpAdapter,
  createWebDebuggerHub,
  createWebDialogAdapter,
  createWebDownloadAdapter,
  createWebUploadAdapter,
} from '../../../src/main/erya/web-native-adapters';
import { DownloadManager } from '../../../src/main/downloads/download-manager';
import { installWillDownloadForSession } from '../../../src/main/downloads/will-download';

const [rootArg, workerPath, uiPath, preloadPath, startUrl] = process.argv.slice(2);
if (!rootArg || !workerPath || !uiPath || !preloadPath || !startUrl)
  throw Error('web-fixture-arguments-required');
const root = realpathSync(rootArg);
if (!root.startsWith(realpathSync(tmpdir()) + sep)) throw Error('temporary-root-required');
mkdirSync(join(root, 'userData'), { recursive: true });
app.setPath('userData', join(root, 'userData'));

interface FixtureTab {
  readonly window: BrowserWindow;
  readonly workspaceId: string;
  readonly windowId: string;
}

type FixtureLocator = EryaWebLocateArgs['locator'];

interface FixtureObservation {
  readonly locator: FixtureLocator;
  readonly status: 'unique' | 'ambiguous' | 'not_found';
  readonly element?: { readonly ref: string; readonly role: string; readonly name: string };
  readonly captureId?: string;
}

const envelope = (payload: unknown) => ({
  schemaVersion: 1 as const,
  requestId: randomUUID(),
  workspaceId: 'workspace',
  payload,
});

type CommandHandler = (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>;
let commandHandler: CommandHandler | undefined;
const initialization = app
  .whenReady()
  .then(start)
  .catch((error) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeFileSync(join(root, 'web-host-error.txt'), message);
    throw error;
  });
ipcMain.handle('fixture.command', async (event, raw) => {
  try {
    await initialization;
    if (!commandHandler) throw new EryaFault('STATE');
    return await commandHandler(event, raw);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error instanceof EryaFault ? error.code : 'TOOL_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
});

async function start() {
  const uiUrl = pathToFileURL(resolve(uiPath!)).href;
  const ui = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: { sandbox: true, contextIsolation: true, preload: resolve(preloadPath!) },
  });
  await ui.loadURL(uiUrl);
  const page = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  await page.loadURL(startUrl!);
  // Chromium 会抑制后台/隐藏页面的 JS 弹窗；测试宿主让页面可见并获得焦点。
  page.show();
  page.focus();

  const profileId = 'web-e2e-profile';
  const tabs = new Map<string, FixtureTab>();
  const addTab = (id: string, window: BrowserWindow) =>
    tabs.set(id, { window, workspaceId: 'workspace', windowId: '1' });
  addTab('page', page);
  let tabSequence = 2;
  page.webContents.setWindowOpenHandler(({ url }) => {
    const id = `page${tabSequence++}`;
    const opened = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    addTab(id, opened);
    void opened.loadURL(url);
    return { action: 'deny' };
  });

  const contentsFor = (tabId: string): WebContents | null => {
    const tab = tabs.get(tabId);
    return tab && !tab.window.isDestroyed() ? tab.window.webContents : null;
  };
  const pageDomain = new EryaPageDomain({
    profileId: () => profileId,
    tabFor: (id) => {
      const tab = tabs.get(id);
      return tab && !tab.window.isDestroyed()
        ? {
            kind: 'web' as const,
            webContents: tab.window.webContents,
            workspaceId: tab.workspaceId,
            windowId: tab.windowId,
          }
        : undefined;
    },
  });

  const hub = createWebDebuggerHub();
  const dialog = createWebDialogAdapter(hub, contentsFor);
  const nativeUpload = createWebUploadAdapter(hub, contentsFor);
  const upload = {
    async pickFiles() {
      const file = process.env.URCHIN_TEST_UPLOAD_FILE;
      // 仅测试进程读取；产品代码不引用该变量。用户选择器边界之外仍是真实 CDP 设置。
      if (process.env.PLAYWRIGHT !== '1' || !file) return nativeUpload.pickFiles();
      return [{ name: basename(file), size: statSync(file).size, path: file }];
    },
    setFiles: nativeUpload.setFiles.bind(nativeUpload),
  };
  const downloads = new DownloadManager();
  installWillDownloadForSession(page.webContents.session, {
    getSetting: () => undefined,
    getDataDir: () => root,
    downloadManager: downloads,
  });
  const downloadAdapter = createWebDownloadAdapter(() => downloads.list());
  const journal = EryaJournalClient.open(workerPath!, root, profileId);
  const web = new WebAutomationService(
    {
      profileId: () => profileId,
      targetFor: (tabId) => pageDomain.document(tabId),
      tabsInWindow: (windowId) =>
        [...tabs.entries()].flatMap(([tabId, tab]) => {
          if (tab.windowId !== windowId || tab.window.isDestroyed()) return [];
          try {
            const url = new URL(tab.window.webContents.getURL());
            return ['http:', 'https:'].includes(url.protocol)
              ? [{ tabId, origin: url.origin }]
              : [];
          } catch {
            return [];
          }
        }),
      dialog,
      upload,
      downloads: downloadAdapter,
      cdp: createWebCdpAdapter(hub, contentsFor),
    },
    Date.now,
    () => Promise.resolve(journal),
  );

  const writeResults = new Map<string, unknown>();
  const readResults: Record<string, unknown> = {};
  const plans = new Map<string, unknown>();
  const goals = new Map<string, string>();
  const model: EryaPrototypeModel = {
    mode: 'synthetic-local',
    async plan(input) {
      const plan = plans.get(input.goal);
      if (!plan) throw new EryaFault('MODEL_CAPABILITY_UNSUPPORTED');
      return plan;
    },
  };
  const owner = {
    kind: 'erya-ui' as const,
    actorId: 'web-e2e-actor',
    profileId,
    workspaceId: 'workspace',
    windowId: '1',
  };
  const journalOwner = {
    actorId: owner.actorId,
    profileId: owner.profileId,
    workspaceId: owner.workspaceId,
    windowId: owner.windowId,
  };
  const dispatchWrite = (
    proposal: WebWriteProposal,
    operationId: string,
    signal: AbortSignal,
    authorize: () => void,
    context: {
      taskId: string;
      workspaceId: string;
      deadline: number | null;
      expectedContextDigest?: string;
      owner?: { profileId: string; workspaceId: string; actorId: string; windowId: string };
    },
  ) => {
    const writeContext = {
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      signal,
      deadline: context.deadline,
      operationId,
      authorize,
      ...(context.owner ? { owner: context.owner } : {}),
      ...(context.expectedContextDigest
        ? { expectedContextDigest: context.expectedContextDigest }
        : {}),
    };
    if (proposal.toolId === 'web.click') return web.click(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.fill') return web.fill(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.select') return web.select(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.handleDialog')
      return web.handleDialog(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.upload') return web.upload(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.expectDownload')
      return web.expectDownload(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.submitApproved')
      return web.submit(proposal.arguments, writeContext);
    if (proposal.toolId === 'web.cdp') return web.cdp(proposal.arguments, writeContext);
    return Promise.reject(new EryaFault('PERMISSION_DENIED'));
  };
  const verifyWeb = (receipt: EryaReceipt, proposal: WebWriteProposal) => {
    if (proposal.toolId === 'web.click') return web.verifyClick(receipt, proposal.arguments);
    if (proposal.toolId === 'web.fill') return web.verifyFill(receipt, proposal.arguments);
    if (proposal.toolId === 'web.select') return web.verifySelect(receipt, proposal.arguments);
    if (proposal.toolId === 'web.handleDialog')
      return web.verifyHandleDialog(receipt, proposal.arguments);
    if (proposal.toolId === 'web.upload') return web.verifyUpload(receipt, proposal.arguments);
    if (proposal.toolId === 'web.expectDownload')
      return web.verifyDownload(receipt, proposal.arguments);
    if (proposal.toolId === 'web.submitApproved')
      return web.verifySubmit(receipt, proposal.arguments);
    if (proposal.toolId === 'web.cdp') return web.verifyCdp(receipt, proposal.arguments);
    return Promise.resolve(false);
  };
  const session = await EryaDurableSession.open(
    journal,
    owner,
    {
      resolveUi: (sender) => (sender === ui.webContents ? owner : null),
      now: () => Date.now(),
      domains: {
        resolve: (ref) =>
          ref.resourceType === 'tab'
            ? (pageDomain.resource(ref.resourceId) as EryaResource | null)
            : null,
        readPage: (ref, signal) => pageDomain.readPage(ref, signal),
        createBookmark: async () => {
          throw new EryaFault('PERMISSION_DENIED');
        },
        findBookmarkReceipt: async () => null,
        verifyBookmark: async () => false,
        observeWeb: async (args, context) => {
          const result = await web.observe(args, context);
          readResults['web.observe'] = result;
          return result;
        },
        locateWeb: async (args, context) => {
          const result = await web.locate(args, context);
          readResults['web.locate'] = result;
          return result;
        },
        waitWeb: async (args, context) => {
          const result = await web.waitFor(args, context);
          readResults['web.waitFor'] = result;
          return result;
        },
        scrollWeb: async (args, context) => {
          const result = await web.scroll(args, context);
          readResults['web.scroll'] = result;
          return result;
        },
        verifyWebPage: async (args, context) => {
          const result = await web.verifyPage(args, context);
          readResults['web.verify'] = result;
          return result;
        },
        approvalContext: (proposal, context) => web.approvalContext(proposal, context),
        writeWeb: async (proposal, operationId, signal, authorize, context) => {
          const result = await dispatchWrite(proposal, operationId, signal, authorize, context);
          writeResults.set(operationId, result);
          return result;
        },
        findWebReceipt: async (operationId) => web.findReceipt(operationId),
        findWebOutcome: (operationId, owner) => web.findOutcome(operationId, owner),
        verifyWeb: async (receipt, proposal) => verifyWeb(receipt, proposal),
      },
      model,
    },
    randomUUID(),
  );
  const uiHandle = session.runtime.bindUi(ui.webContents);

  const command = async (raw: unknown): Promise<unknown> => {
    const request = raw as { action?: unknown } & Record<string, unknown>;
    const action = request.action;
    if (action === 'pages') {
      return {
        tabs: [...tabs.entries()].flatMap(([tabId, tab]) => {
          if (tab.window.isDestroyed()) return [];
          const resource = pageDomain.resource(tabId);
          return resource
            ? [
                {
                  tabId,
                  url: tab.window.webContents.getURL(),
                  ref: resource.ref,
                },
              ]
            : [];
        }),
      };
    }
    if (action === 'goto') {
      const tabId = typeof request.tabId === 'string' ? request.tabId : 'page';
      const tab = tabs.get(tabId);
      if (!tab || typeof request.path !== 'string') throw new EryaFault('VALIDATION');
      await tab.window.loadURL(new URL(request.path, startUrl!).href);
      const resource = pageDomain.resource(tabId);
      if (!resource) throw new EryaFault('STATE');
      return { tabId, ref: resource.ref, url: tab.window.webContents.getURL() };
    }
    if (action === 'task.create') {
      const goal = typeof request.goal === 'string' ? request.goal : '';
      const tools = Array.isArray(request.tools) ? (request.tools as EryaToolId[]) : [];
      const tabId = typeof request.tabId === 'string' ? request.tabId : 'page';
      const current = pageDomain.resource(tabId);
      const ref = (request.tabRef as EryaResourceRef | undefined) ?? current?.ref ?? null;
      if (!goal || !tools.length || !ref) throw new EryaFault('VALIDATION');
      const maxToolCalls = typeof request.maxToolCalls === 'number' ? request.maxToolCalls : 8;
      const grant = await session.command((runtime) =>
        runtime.createGrant(
          uiHandle,
          envelope({
            level: 'L2' as const,
            tools,
            resources: [ref],
            maxToolCalls,
            expiresAt: Date.now() + 600000,
            idempotencyKey: `grant-${randomUUID()}`,
          }),
        ),
      );
      const task = await session.command((runtime) =>
        runtime.createTask(
          uiHandle,
          envelope({
            goal,
            contextRefs: [ref],
            grantIds: [grant.grantId],
            budget: { maxToolCalls, maxModelCalls: 1 },
            idempotencyKey: `task-${randomUUID()}`,
          }),
        ),
      );
      goals.set(task.id, goal);
      const observations: FixtureObservation[] = [];
      let captureId: string | undefined;
      const locators = Array.isArray(request.locators)
        ? (request.locators as FixtureLocator[])
        : [];
      for (const locator of locators) {
        const result = await web.locate(
          {
            resource: ref,
            ...(captureId ? { captureId } : {}),
            locator,
          },
          {
            taskId: task.id,
            workspaceId: 'workspace',
            signal: new AbortController().signal,
            deadline: Date.now() + 5000,
          },
        );
        captureId = result.document.captureId;
        observations.push({
          locator,
          status: result.status,
          ...(result.element
            ? {
                element: {
                  ref: result.element.ref,
                  role: result.element.role,
                  name: result.element.name,
                },
              }
            : {}),
          captureId,
        });
      }
      return {
        task,
        grantId: grant.grantId,
        grantRevision: grant.revision,
        tabRef: ref,
        captureId,
        observations,
      };
    }
    if (action === 'task.plan') {
      const taskId = typeof request.taskId === 'string' ? request.taskId : '';
      const expectedRevision =
        typeof request.expectedRevision === 'number' ? request.expectedRevision : 0;
      const goal = goals.get(taskId);
      if (!taskId || !goal || !request.plan) throw new EryaFault('VALIDATION');
      plans.set(goal, request.plan);
      return session.command((runtime) => runtime.plan(uiHandle, taskId, expectedRevision));
    }
    if (action === 'task.run') {
      const taskId = typeof request.taskId === 'string' ? request.taskId : '';
      const expectedRevision =
        typeof request.expectedRevision === 'number' ? request.expectedRevision : 0;
      return session.command((runtime) => runtime.runNext(uiHandle, taskId, expectedRevision));
    }
    if (action === 'task.get') {
      const taskId = typeof request.taskId === 'string' ? request.taskId : '';
      return session.read((runtime) => runtime.snapshot(uiHandle, taskId));
    }
    if (action === 'task.decide') {
      return session.command((runtime) =>
        runtime.decide(
          uiHandle,
          envelope({
            approvalId: request.approvalId,
            expectedRevision: request.expectedRevision,
            decision: request.decision,
            idempotencyKey: `approve-${randomUUID()}`,
          }),
        ),
      );
    }
    if (action === 'task.cancel') {
      return session.control((runtime) =>
        runtime.cancel(uiHandle, String(request.taskId), Number(request.expectedRevision)),
      );
    }
    if (action === 'task.revoke') {
      return session.control((runtime) =>
        runtime.revoke(uiHandle, String(request.grantId), Number(request.expectedRevision)),
      );
    }
    if (action === 'task.resume') {
      return session.command((runtime) =>
        runtime.resume(
          uiHandle,
          String(request.taskId),
          Number(request.expectedRevision),
          request.grantIds as string[],
        ),
      );
    }
    if (action === 'task.reconcile') {
      return session.command((runtime) =>
        runtime.reconcile(uiHandle, String(request.taskId), Number(request.expectedRevision)),
      );
    }
    if (action === 'web.outcome') {
      const operationId = typeof request.operationId === 'string' ? request.operationId : '';
      if (!operationId) throw new EryaFault('VALIDATION');
      return web.findOutcome(operationId, journalOwner);
    }
    if (action === 'web.verifyReceipt') {
      const receipt = request.receipt as Parameters<typeof verifyWeb>[0];
      const proposal = request.proposal as Parameters<typeof verifyWeb>[1];
      if (!receipt || !proposal) throw new EryaFault('VALIDATION');
      return verifyWeb(receipt, proposal);
    }
    if (action === 'results')
      return { reads: readResults, writes: Object.fromEntries(writeResults) };
    if (action === 'dialog.pending') return dialog.pending(String(request.tabId ?? 'page'));
    if (action === 'dialog.handle')
      return dialog.handle(
        String(request.tabId ?? 'page'),
        String(request.dialogRef),
        request.decision === 'accept' ? 'accept' : 'dismiss',
      );
    if (action === 'downloads')
      return downloads.list().map((item) => ({
        id: item.id,
        filename: item.filename,
        state: item.state,
        receivedBytes: item.receivedBytes,
        totalBytes: item.totalBytes,
      }));
    throw new EryaFault('VALIDATION');
  };

  commandHandler = async (event, raw) => {
    try {
      if (
        event.sender !== ui.webContents ||
        !event.senderFrame ||
        event.senderFrame !== ui.webContents.mainFrame
      )
        throw new EryaFault('PERMISSION_DENIED');
      return { ok: true, data: await command(raw) };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: error instanceof EryaFault ? error.code : 'TOOL_FAILED',
          message: error instanceof Error ? (error.stack ?? error.message) : String(error),
        },
      };
    }
  };

  app.on('before-quit', () => {
    hub.dispose();
    downloads.shutdown();
    void journal.close().catch(() => undefined);
  });
  app.on('window-all-closed', () => app.quit());
}
