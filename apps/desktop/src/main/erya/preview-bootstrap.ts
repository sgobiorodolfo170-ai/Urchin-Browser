import type { EryaDialogueRequest, EryaDialogueInput } from '../../shared/erya-dialogue';
import {
  projectCovers,
  samePolicyRef,
  samePolicyResource,
  webDebugRef,
} from '../../shared/erya-policy';
import { assertEryaOutboundSafe } from './outbound-safety';
import { getEryaCapabilities } from '../../shared/erya-tool-registry';
/** 本地收藏预览。普通启动只登记固定入口；数据库/worker/角色窗口均按用户动作惰性创建。 */
import {
  BrowserWindow,
  app,
  ipcMain,
  nativeTheme,
  type Event as ElectronEvent,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
} from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AppContext } from '../bootstrap/app-context';
import {
  getFocusedPane,
  getLayoutState,
  WINDOW_FRAME_WIDTH,
  WINDOW_TITLEBAR_HEIGHT,
} from '../tabs/view-integration';

/** 网页经典滚动条宽度（Windows；与收藏夹面板避让同值） */
const ERYA_BUBBLE_SCROLLBAR_WIDTH = 17;
import {
  eryaPreviewRequestSchema,
  eryaPreviewResultSchema,
  type EryaPreviewData,
  type EryaPreviewRequest,
} from '../../shared/erya-preview-contract';
import { EryaJournalClient } from './journal-client';
import { EryaDurableSession } from './durable-session';
import { EryaPageDomain } from './page-domain';
import { WebAutomationService } from './web-automation';
import {
  createWebCdpAdapter,
  createWebDebuggerHub,
  createWebDialogAdapter,
  createWebDownloadAdapter,
  createWebUploadAdapter,
} from './web-native-adapters';
import { SqliteBookmarkPersistence } from '../bookmarks/sqlite-persistence';
import { createEryaBookmarkDomain } from './bookmark-domain';
import { createEryaNoteDomain } from './note-domain';
import { NotebookDomain } from '../settings/notebook-domain';
import { FileMailSendGuard } from '../mail/send-guard';
import { MailCollaboration, mailHash } from '../mail/collaboration';
import { createEryaMailDomain } from './mail-domain';
import { createEryaCalendarDomain } from './calendar-domain';
import { createEryaNotebookDomain } from './notebook-domain';
import { createEryaTaskDomain } from './task-domain';
import { createEryaCanvasDomain } from './canvas-domain';
import { readCanvasSelection } from './canvas-selection';
import {
  isEryaWriteTool,
  mailDraftInputSchema,
  stickyGeometrySchema,
  selectedStickyListContextSchema,
  type WebApprovalSummary,
  type WebHandoffReason,
} from '../../shared/erya-contract';
import { EryaPreviewWindows } from './preview-windows';
import type { EryaPrincipal, WebWriteProposal } from './runtime';
import { EryaModelSettingsStore } from './model-settings';
import { EryaNetworkModel } from './network-model';
import { EryaChatSession, type EryaChatOptions } from './chat-session';
import { ERYA_ASK_SELECTION_MAX_LENGTH, ERYA_CHAT_LOCALE_FALLBACK } from '../../shared/erya-chat';
import { EryaPolicy, policyHash } from './policy';
import { policyCatalog } from './policy-catalog';
import { reviewEryaRisk } from './risk-reviewer';
import { chatToolArgs, eryaChatTools } from './chat-tools';
import { searchEryaWeb } from './web-search';
import type { EryaResourceRef } from '../../shared/erya-contract';
import { EryaOutboundGate } from './outbound-gate';
import { EryaWorkflowStore } from './workflow-store';
import { EryaMemoryStore } from './memory-store';
import { FileEryaMemoryLedger } from './memory-ledger';
import type { z } from 'zod';
import type { memorySelectionSchema } from '../../shared/erya-memory';
import { SecretStoreImpl } from '../storage/secret-store';
import { ElectronSafeStorage } from '../storage/electron-safe-storage';
import { createLogger } from '@urchin/logger';
const log = createLogger('erya-preview');
/** 二丫预览安装句柄：退出清理 + 右键「问二丫」入口（主进程内部调用）。 */
export interface EryaPreviewHandle {
  /** 退出清理：注销 IPC、中止任务与对话、销毁窗口。 */
  dispose: () => Promise<void>;
  /**
   * 把网页选中文字发给二丫问答（回复显示在二丫回复气泡）。
   * 失败时错误码已同步到该窗口的二丫输入区提示。
   */
  ask: (windowId: number, selection: string) => Promise<z.infer<typeof eryaPreviewResultSchema>>;
}
const webApprovalActionOf = (toolId: WebWriteProposal['toolId']): WebApprovalSummary['action'] =>
  toolId === 'web.click'
    ? 'click'
    : toolId === 'web.fill'
      ? 'fill'
      : toolId === 'web.select'
        ? 'select'
        : toolId === 'web.handleDialog'
          ? 'handle-dialog'
          : toolId === 'web.upload'
            ? 'upload'
            : toolId === 'web.expectDownload'
              ? 'expect-download'
              : toolId === 'web.cdp'
                ? 'cdp'
                : 'submit';
const webApprovalTitleOf = (action: WebApprovalSummary['action']) =>
  ({
    click: '确认点击网页元素',
    fill: '确认填写网页字段',
    select: '确认选择网页选项',
    'handle-dialog': '确认处理网页弹窗',
    upload: '确认选择并附加文件',
    'expect-download': '确认触发网页下载',
    submit: '确认提交网页表单',
    cdp: '确认执行通用 CDP 命令',
  })[action];
interface Group {
  policy: EryaPolicy;
  autoTasks: Set<string>;
  planningPolicyRevision?: string;
  inputSubmitting?: boolean;
  inputRequest?: EryaDialogueRequest & { taskKey: string; modelRevision?: string };
  readResource?: (
    ref: EryaResourceRef,
    signal: AbortSignal,
    live: () => boolean,
    range?: { startAt: string; endAt: string },
  ) => Promise<string>;

  latestInteraction?: 'chat' | 'task';
  chat?: EryaChatSession;
  chatSending?: boolean;
  chatSessionMutating?: boolean;
  sourceView?: EryaPreviewData['sourceView'];
  memoryEpoch?: number;
  memorySelection?: z.infer<typeof memorySelectionSchema>;
  gate: EryaOutboundGate;
  planningLive?: () => boolean;
  opening?: Promise<EryaDurableSession>;
  actorId: string;
  session?: EryaDurableSession;
  workspaceId: string;
}
export function installEryaPreview(
  ctx: AppContext,
  options: { rendererDir: string; preload: string; worker: string; devUrl?: string },
): EryaPreviewHandle {
  const groups = new Map<string, Group>();
  /** 一次性 handoff 恢复票据：仅宿主内存，绑定 task/handoffRef，60s 过期。 */
  const handoffTickets = new Map<
    string,
    { ticketId: string; handoffRef: string; expiresAt: number }
  >();
  const activeWorkspaces = new Map<number, string>();
  const internalEvents = new WeakMap<object, string>();
  const workflowKeys = new Map<string, string>();
  const supportedGoal = (goal: string) =>
    ['收藏当前页', '收藏当前页。', '收藏当前页！', '收藏当前页!'].includes(goal.trim());
  const closeOwner = (id: number) => {
    activeWorkspaces.delete(id);
    for (const [key, g] of groups)
      if (key.startsWith(String(id) + ':')) {
        g.session?.runtime.abortAll();
        g.chat?.abort();
        g.gate.invalidate();
        groups.delete(key);
      }
  };
  ctx.windowManager.on('window-closed', closeOwner);
  const rootDirectory = ctx.currentDataDir,
    storage = ctx.storageLayer;
  const models = new EryaModelSettingsStore(
    storage!.mainStore,
    new SecretStoreImpl(rootDirectory, new ElectronSafeStorage()),
  );
  const epochs = new WeakMap<WebContents, { id: string }>();
  const memories = new EryaMemoryStore(
    storage!.mainStore,
    () => Date.now(),
    new FileEryaMemoryLedger(join(rootDirectory, 'erya', 'memory-deletions'), () => profile()),
  );
  let closed = false;
  let journal: Promise<EryaJournalClient> | undefined;
  const base = () =>
    new URL(options.devUrl ?? pathToFileURL(join(options.rendererDir, 'index.html')).href);
  const surfaceUrl = (id: number, view: string) => {
    const u = base();
    u.searchParams.set('view', view);
    u.searchParams.set('windowId', String(id));
    return u.href;
  };
  const windows = new EryaPreviewWindows({
    parent: (id) => {
      const wc = ctx.windowManager.getWindow(id)?.browserWindow.webContents;
      return wc ? (BrowserWindow.fromWebContents(wc as WebContents) ?? undefined) : undefined;
    },
    preload: options.preload,
    url: (id, role) => surfaceUrl(id, 'erya-' + role),
    // 气泡可用区域（2026-11-29 用户指令第三次明确，以截图红框为准）：
    // - 左界 = 会话弹窗（= 地址栏卡片）右缘 + 8px。卡片宽度/居中由主进程
    //   computeStatusBarBounds 动态决定（3/5 中区宽、随球让位左移），静态推导
    //   不可靠，直接读悬浮层窗口真实 bounds：卡片右缘 = overlay 右缘 - 248
    //   （host 收缩）- 8（p-2 内边距）。
    // - 右界 = 页面滚动条左缘 = 内容右缘 - 外框 8 - 右栏宽 - 滚动条 17。
    // - 顶界 = 书签栏之下 + 8px（不遮标签栏/书签栏）。
    // - 下方不做约束：高度只兜底到窗口内容区底缘。
    pageArea: (id) => {
      const parent = ctx.windowManager.getWindow(id)?.browserWindow;
      if (!parent || parent.isDestroyed()) return undefined;
      const b = parent.getContentBounds();
      const ls = getLayoutState('left', id);
      const bookmarksBar = ls.bookmarksBarHeight ?? 0;
      const overlay = ctx.statusBars?.getOverlayBounds(id) ?? null;
      const top = b.y + WINDOW_FRAME_WIDTH + WINDOW_TITLEBAR_HEIGHT + bookmarksBar + 8;
      return {
        left:
          overlay === null
            ? b.x + b.width - WINDOW_FRAME_WIDTH - ls.rightWidth - ERYA_BUBBLE_SCROLLBAR_WIDTH - 223
            : overlay.x + overlay.width - 248,
        right: b.x + b.width - WINDOW_FRAME_WIDTH - ls.rightWidth - ERYA_BUBBLE_SCROLLBAR_WIDTH,
        top,
        height: b.y + b.height - WINDOW_FRAME_WIDTH - top,
      };
    },
  });
  const profile = () => {
    const store = ctx.storageLayer!.mainStore;
    const prior = store.get<unknown>('erya.profileId');
    if (prior !== null) {
      if (
        typeof prior !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(prior)
      )
        throw Error('PERMISSION_DENIED');
      return prior;
    }
    const id = randomUUID();
    store.set('erya.profileId', id);
    return id;
  };
  const active = (id: number) => ctx.tabManager.getActiveTabInPane(id, getFocusedPane(id));
  const ownerFor = (sender: WebContents) => {
    const bubble = windows.owner(sender);
    const parentId = bubble?.parentId ?? ctx.statusBars?.resolveWindowId(sender);
    if (parentId === undefined) return null;
    const parent = ctx.windowManager.getWindow(parentId);
    if (!parent || parent.isIncognito || sender.isDestroyed()) return null;
    const isMain = sender === parent.browserWindow.webContents;
    const expected = isMain
      ? base().href
      : surfaceUrl(parentId, bubble ? 'erya-' + bubble.role : 'statusbar');
    const actual = new URL(sender.getURL());
    actual.hash = '';
    if (actual.href !== expected) return null;
    const workspaceId = active(parentId)?.workspaceId ?? 'default',
      key = parentId + ':' + workspaceId;
    const priorWorkspace = activeWorkspaces.get(parentId);
    if (priorWorkspace && priorWorkspace !== workspaceId) {
      for (const [existingKey, existing] of groups)
        if (existingKey.startsWith(parentId + ':')) {
          const current = existing.policy.snapshot();
          existing.policy.update(
            {
              ...current.config,
              mode: 'chat',
              resources: [],
              projects: [],
              preauthorizeBatch: false,
            },
            current.revision,
            [],
            models.read()?.settings.endpoint ?? null,
          );
          existing.gate.invalidate();
          existing.chat?.abort();
          existing.session?.runtime.abortAll();
          existing.autoTasks.clear();
          existing.inputRequest = undefined;
        }
    }
    activeWorkspaces.set(parentId, workspaceId);
    let group = groups.get(key);
    if (!group) {
      group = {
        actorId: randomUUID(),
        workspaceId,
        gate: new EryaOutboundGate(),
        policy: new EryaPolicy(models.read()?.settings.endpoint ?? null),
        autoTasks: new Set(),
      };
      groups.set(key, group);
    }
    return {
      parentId,
      group,
      owner: {
        kind: 'erya-ui' as const,
        profileId: profile(),
        workspaceId,
        windowId: String(parentId),
        actorId: group.actorId,
      },
    };
  };
  const bind = (event: IpcMainInvokeEvent) => {
    if (ctx.currentDataDir !== rootDirectory || ctx.storageLayer !== storage)
      throw Error('PERMISSION_DENIED');
    if (closed || !event.senderFrame || event.senderFrame !== event.sender.mainFrame)
      throw Error('PERMISSION_DENIED');
    const found = ownerFor(event.sender);
    if (!found) throw Error('PERMISSION_DENIED');
    let epoch = epochs.get(event.sender);
    if (!epoch) {
      epoch = { id: randomUUID() };
      epochs.set(event.sender, epoch);
      const rotate = () => {
        epoch!.id = randomUUID();
      };
      event.sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame) rotate();
      });
      event.sender.on('render-process-gone', rotate);
      event.sender.once('destroyed', rotate);
    }
    return { sender: event.sender, frame: event.senderFrame, epoch: epoch.id, ...found };
  };
  const resolve = (raw: unknown): EryaPrincipal | null => {
    const b = raw as ReturnType<typeof bind>;
    if (
      !b?.sender ||
      b.sender.isDestroyed() ||
      b.frame !== b.sender.mainFrame ||
      epochs.get(b.sender)?.id !== b.epoch ||
      ctx.currentDataDir !== rootDirectory ||
      ctx.storageLayer !== storage
    )
      return null;
    const current = ownerFor(b.sender);
    if (!current) return null;
    return JSON.stringify(current.owner) === JSON.stringify(b.owner) ? current.owner : null;
  };
  const pages = new EryaPageDomain({
    profileId: profile,
    tabFor: (id) => {
      const tab = ctx.tabManager.getTab(Number(id));
      return tab?.viewKind === 'browser'
        ? {
            webContents: tab.webContents as WebContents,
            workspaceId: tab.workspaceId,
            windowId: String(tab.windowId),
            kind: 'web',
          }
        : undefined;
    },
  });
  const webDebugger = createWebDebuggerHub();
  const webContentsFor = (tabId: string): WebContents | null => {
    const tab = ctx.tabManager.getTab(Number(tabId));
    return tab?.viewKind === 'browser' ? (tab.webContents as WebContents) : null;
  };
  /** 系统权限请求只记录、不自动授予；仅对被二丫观察过的 tab 生效，其他 tab 保持原行为。 */
  const permissionHandoffs = new Map<string, WebHandoffReason>();
  const tabIdByContents = new Map<number, string>();
  const watchedSessions = new Set<Session>();
  const permissionHandler = (
    contents: WebContents,
    _permission: string,
    callback: (granted: boolean) => void,
  ) => {
    const tabId = tabIdByContents.get(contents.id);
    if (!tabId) {
      callback(true);
      return;
    }
    permissionHandoffs.set(tabId, 'system-permission');
    callback(false);
  };
  const watchPermissions = (tabId: string, contents: WebContents) => {
    tabIdByContents.set(contents.id, tabId);
    const session = contents.session;
    if (watchedSessions.has(session)) return;
    watchedSessions.add(session);
    session.setPermissionRequestHandler(permissionHandler);
  };
  const onLogin = (event: ElectronEvent, contents: WebContents) => {
    const tabId = contents ? tabIdByContents.get(contents.id) : undefined;
    if (!tabId) return;
    event.preventDefault();
    permissionHandoffs.set(tabId, 'system-permission');
  };
  app.on('login', onLogin);
  const webAutomation = new WebAutomationService(
    {
      profileId: profile,
      targetFor: (tabId) => {
        const contents = webContentsFor(tabId);
        if (contents) watchPermissions(tabId, contents);
        return pages.document(tabId);
      },
      tabsInWindow: (windowId) =>
        ctx.tabManager
          .query({ windowId: Number(windowId) })
          .filter((tab) => tab.viewKind === 'browser' && tab.url)
          .flatMap((tab) => {
            try {
              const url = new URL(tab.url);
              return ['http:', 'https:'].includes(url.protocol)
                ? [{ tabId: String(tab.id), origin: url.origin }]
                : [];
            } catch {
              return [];
            }
          }),
      dialog: createWebDialogAdapter(webDebugger, webContentsFor),
      upload: createWebUploadAdapter(webDebugger, webContentsFor),
      downloads: createWebDownloadAdapter(() => ctx.downloadManager?.list() ?? []),
      cdp: createWebCdpAdapter(webDebugger, webContentsFor),
      permissionHandoff: (tabId) => permissionHandoffs.get(tabId) ?? null,
      clearPermissionHandoff: (tabId) => {
        permissionHandoffs.delete(tabId);
      },
    },
    Date.now,
    () => worker(),
  );
  const persistence = new SqliteBookmarkPersistence(ctx.storageLayer!.mainStore);
  const notebookService = ctx.settingsManager ? new NotebookDomain(ctx.settingsManager) : null;
  const availableNotebooks = () => {
    try {
      return (
        notebookService
          ?.listNotebooks(() => true)
          .filter((item) => /^[a-zA-Z0-9_-]{1,80}$/.test(item.id))
          .slice(0, 100) ?? []
      );
    } catch {
      return [];
    }
  };
  const availableNotes = () => {
    try {
      return (
        notebookService
          ?.listNotes(() => true)
          .filter(
            (item) =>
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.id) &&
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.notebookId),
          )
          .slice(0, 100) ?? []
      );
    } catch {
      return [];
    }
  };
  const availableTaskItems = () => {
    try {
      return (
        notebookService?.collaboration
          .listTaskItems(() => true)
          .filter(
            (item) =>
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.id) &&
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.notebookId),
          )
          .slice(0, 100) ?? []
      );
    } catch {
      return [];
    }
  };
  const worker = () => {
    journal ??= Promise.resolve(
      EryaJournalClient.open(options.worker, ctx.currentDataDir, profile()),
    );
    return journal;
  };
  const availableStickies = () => {
    try {
      return (
        notebookService?.collaboration
          .listStickies(() => true)
          .filter(
            (item) =>
              !item.media &&
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.id) &&
              /^[a-zA-Z0-9_-]{1,80}$/.test(item.notebookId),
          )
          .slice(0, 100) ?? []
      );
    } catch {
      return [];
    }
  };
  const geometryOf = ({ x, y, width, height, color }: z.infer<typeof stickyGeometrySchema>) => ({
    x,
    y,
    width,
    height,
    color,
  });
  const workflowStore = new EryaWorkflowStore(storage!.mainStore);
  const mailCatalog = ctx.mailManager
    ? new MailCollaboration(
        storage!.mainStore,
        ctx.mailManager,
        new FileMailSendGuard(
          ctx.currentDataDir,
          () =>
            storage!.mainStore.query('SELECT id FROM mail_local_drafts LIMIT 1').length === 0 &&
            storage!.mainStore.query('SELECT operation_id FROM mail_send_attempts LIMIT 1')
              .length === 0,
        ),
      )
    : undefined;
  const calendarCatalog = createEryaCalendarDomain(
    storage!.mainStore,
    { request: async (req) => (await worker()).request(req) },
    { profileId: profile(), workspaceId: 'default', actorId: 'catalog', windowId: 'catalog' },
  );
  const openSession = async (b: ReturnType<typeof bind>, sessionId?: string) => {
    const log = await worker(),
      owner = b.owner,
      domain = createEryaBookmarkDomain(ctx.bookmarkManager, persistence, log, {
        profileId: owner.profileId,
        workspaceId: owner.workspaceId,
        actorId: owner.actorId,
        windowId: owner.windowId,
      });
    const noteDomain = notebookService
      ? createEryaNoteDomain(notebookService, log, {
          profileId: owner.profileId,
          workspaceId: owner.workspaceId,
          actorId: owner.actorId,
          windowId: owner.windowId,
        })
      : undefined;
    const taskDomain = notebookService
      ? createEryaTaskDomain(notebookService, log, {
          profileId: owner.profileId,
          workspaceId: owner.workspaceId,
          actorId: owner.actorId,
          windowId: owner.windowId,
        })
      : undefined;
    const mailDomain = mailCatalog
      ? createEryaMailDomain(mailCatalog, log, {
          profileId: owner.profileId,
          workspaceId: owner.workspaceId,
          actorId: owner.actorId,
          windowId: owner.windowId,
        })
      : undefined;
    const calendarDomain = createEryaCalendarDomain(storage!.mainStore, log, {
      profileId: owner.profileId,
      workspaceId: owner.workspaceId,
      actorId: owner.actorId,
      windowId: owner.windowId,
    });
    const notebookDomain = notebookService
      ? createEryaNotebookDomain(notebookService, log, {
          profileId: owner.profileId,
          workspaceId: owner.workspaceId,
          actorId: owner.actorId,
          windowId: owner.windowId,
        })
      : undefined;
    const target = (ref: import('../../shared/erya-contract').EryaResourceRef) =>
      ref.resourceType.startsWith('mail-')
        ? (mailDomain?.resolveMail(ref) ?? null)
        : ref.resourceType === 'calendar'
          ? calendarDomain.resolveCalendar(ref)
          : ref.resourceType === 'notebook-collection' || ref.resourceType === 'notebook-name'
            ? (notebookDomain?.resolveNotebookTarget(ref) ?? null)
            : ref.resourceType === 'sticky'
              ? (canvasDomain?.resolveSticky(ref.resourceId) ?? null)
              : ref.resourceType === 'canvas'
                ? (canvasDomain?.resolveCanvas(ref.resourceId) ?? null)
                : ref.resourceType === 'task-item'
                  ? (taskDomain?.resolveTaskItem(ref.resourceId) ?? null)
                  : ref.resourceType === 'task-list'
                    ? (taskDomain?.resolveTaskList(ref.resourceId) ?? null)
                    : ref.resourceType === 'note'
                      ? (noteDomain?.resolveNote(ref.resourceId) ?? null)
                      : ref.resourceType === 'notebook'
                        ? (noteDomain?.resolveNotebook(ref.resourceId) ?? null)
                        : domain.resolveFolder(ref.resourceId);
    const canvasDomain = notebookService
      ? createEryaCanvasDomain(notebookService, log, {
          profileId: owner.profileId,
          workspaceId: owner.workspaceId,
          actorId: owner.actorId,
          windowId: owner.windowId,
        })
      : undefined;
    b.group.readResource = async (ref, signal, live, range) => {
      const check = () => {
        if (!live() || signal.aborted) throw Error('PERMISSION_DENIED');
        b.group.policy.check([ref]);
        const current = ref.resourceType === 'tab' ? pages.resource(ref.resourceId) : target(ref);
        if (!current || !samePolicyRef(current.ref, ref)) throw Error('REVISION_CONFLICT');
        return true;
      };
      check();
      let result: unknown;
      if (ref.resourceType === 'tab') result = await pages.readPage(ref, signal);
      else if (ref.resourceType === 'note') {
        const note = availableNotes().find((n) => n.id === ref.resourceId);
        if (!note || !noteDomain) throw Error('NO_FOLDER');
        result = await noteDomain.readNote({ resource: ref, notebookId: note.notebookId }, signal);
      } else if (ref.resourceType === 'task-item') {
        const item = availableTaskItems().find((n) => n.id === ref.resourceId);
        if (!item || !taskDomain) throw Error('NO_FOLDER');
        result = await taskDomain.readTaskItem(
          { resource: ref, notebookId: item.notebookId },
          signal,
        );
      } else if (ref.resourceType === 'sticky') {
        const item = availableStickies().find((n) => n.id === ref.resourceId);
        if (!item || !canvasDomain) throw Error('NO_FOLDER');
        result = await canvasDomain.readSticky(
          { resource: ref, notebookId: item.notebookId },
          signal,
        );
      } else if (ref.resourceType === 'mail-message')
        result = await mailCatalog!.readSource(ref, signal);
      else if (ref.resourceType === 'mail-draft') result = mailCatalog!.draftContext(ref);
      else if (ref.resourceType === 'mail-account')
        result = { email: mailCatalog!.account(ref.resourceId).email };
      else if (ref.resourceType === 'calendar') {
        if (!range) throw Error('VALIDATION');
        result = calendarDomain.calendarContext(ref, range.startAt, range.endAt);
      } else if (ref.resourceType === 'bookmark-folder')
        result = ctx.bookmarkManager
          .list()
          .filter((n) => n.parentId === ref.resourceId)
          .map((n) => ({ id: n.id, title: n.title, url: n.url }));
      else if (ref.resourceType === 'notebook')
        result = {
          notebook: availableNotebooks().find((n) => n.id === ref.resourceId),
          notice: '正文需逐项授权笔记；容器授权不包含未选对象。',
        };
      else if (ref.resourceType === 'notebook-name')
        result = availableNotebooks().find((n) => n.id === ref.resourceId);
      else if (ref.resourceType === 'notebook-collection') result = availableNotebooks();
      else if (ref.resourceType === 'task-list')
        result = availableTaskItems().filter((n) => n.notebookId === ref.resourceId);
      else if (ref.resourceType === 'canvas')
        result = availableStickies()
          .filter((n) => n.notebookId === ref.resourceId)
          .map((n) => ({ id: n.id, label: n.label, media: n.media }));
      else throw Error('PERMISSION_DENIED');
      check();
      return JSON.stringify(result).slice(0, 12000);
    };
    return EryaDurableSession.open(
      log,
      owner,
      {
        resolveUi: resolve,
        now: () => Date.now(),
        domains: {
          ...domain,
          ...noteDomain,
          ...taskDomain,
          ...canvasDomain,
          ...notebookDomain,
          ...calendarDomain,
          ...mailDomain,
          resolve: (ref) =>
            ref.resourceType === 'tab' ? pages.resource(ref.resourceId) : target(ref),
          readPage: (ref, signal) => pages.readPage(ref, signal),
          observeWeb: (args, context) => webAutomation.observe(args, context),
          locateWeb: (args, context) => webAutomation.locate(args, context),
          waitWeb: (args, context) => webAutomation.waitFor(args, context),
          scrollWeb: (args, context) => webAutomation.scroll(args, context),
          verifyWebPage: (args, context) => webAutomation.verifyPage(args, context),
          approvalContext: (proposal, context) => webAutomation.approvalContext(proposal, context),
          writeWeb: (proposal, operationId, signal, authorize, context) => {
            const writeContext = {
              taskId: context.taskId,
              workspaceId: context.workspaceId,
              signal,
              deadline: context.deadline,
              operationId,
              authorize,
              owner: {
                profileId: owner.profileId,
                workspaceId: owner.workspaceId,
                actorId: owner.actorId,
                windowId: owner.windowId,
              },
              ...(context.expectedContextDigest
                ? { expectedContextDigest: context.expectedContextDigest }
                : {}),
            };
            if (proposal.toolId === 'web.click')
              return webAutomation.click(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.fill')
              return webAutomation.fill(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.select')
              return webAutomation.select(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.handleDialog')
              return webAutomation.handleDialog(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.upload')
              return webAutomation.upload(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.expectDownload')
              return webAutomation.expectDownload(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.submitApproved')
              return webAutomation.submit(proposal.arguments, writeContext);
            if (proposal.toolId === 'web.cdp')
              return webAutomation.cdp(proposal.arguments, writeContext);
            return Promise.reject(Error('PERMISSION_DENIED'));
          },
          findWebReceipt: (operationId) => Promise.resolve(webAutomation.findReceipt(operationId)),
          findWebOutcome: (operationId, owner) => webAutomation.findOutcome(operationId, owner),
          verifyWeb: (receipt, proposal) => {
            if (proposal.toolId === 'web.click')
              return webAutomation.verifyClick(receipt, proposal.arguments);
            if (proposal.toolId === 'web.fill')
              return webAutomation.verifyFill(receipt, proposal.arguments);
            if (proposal.toolId === 'web.select')
              return webAutomation.verifySelect(receipt, proposal.arguments);
            if (proposal.toolId === 'web.handleDialog')
              return webAutomation.verifyHandleDialog(receipt, proposal.arguments);
            if (proposal.toolId === 'web.upload')
              return webAutomation.verifyUpload(receipt, proposal.arguments);
            if (proposal.toolId === 'web.expectDownload')
              return webAutomation.verifyDownload(receipt, proposal.arguments);
            if (proposal.toolId === 'web.submitApproved')
              return webAutomation.verifySubmit(receipt, proposal.arguments);
            if (proposal.toolId === 'web.cdp')
              return webAutomation.verifyCdp(receipt, proposal.arguments);
            return Promise.resolve(false);
          },
        },
        policy: {
          revision: () => b.group.policy.revision(),
          check: (refs, proposal) => {
            if (proposal) b.group.policy.tool(proposal, refs);
            else b.group.policy.check(refs);
          },
          consume: () => b.group.policy.consumeTool(),
          automatic: async (proposal, taskId) => {
            if (!b.group.autoTasks.has(taskId)) return false;
            return b.group.policy.automatic(proposal, async (p, hash) => {
              const revision = b.group.policy.revision(),
                config = models.read();
              if (!config) throw Error('MODEL_NOT_CONFIGURED');
              const facts: Record<string, unknown> = { objectCount: 1 };
              let recipientCount = 0;
              if (p.toolId === 'mail.send') {
                const saved = mailCatalog!.draftContext(p.arguments.resource);
                recipientCount =
                  saved.draft.to.length + saved.draft.cc.length + saved.draft.bcc.length;
                facts.sender = saved.sender;
                facts.draft = {
                  to: saved.draft.to,
                  cc: saved.draft.cc,
                  bcc: saved.draft.bcc,
                  subject: saved.draft.subject,
                  text: saved.draft.text,
                };
                facts.recipientCount = recipientCount;
                facts.externalEffect = '发送已保存草稿；不可撤回，服务器接受不代表送达';
              } else if (p.toolId === 'sticky.layout') {
                facts.objectCount = p.arguments.items.length;
                facts.before = readCanvasSelection(
                  notebookService!,
                  p.arguments.resource,
                  p.arguments.items.map((item) => item.resource),
                  () => !!resolve(b) && b.group.policy.live(revision),
                ).map((item) => ({ resource: item.resource, geometry: item.geometry }));
                facts.effect = '仅改变所选文字便签的位置，保留文本、大小和颜色';
              } else if (
                p.toolId === 'calendar_create_event' ||
                p.toolId === 'calendar_update_event' ||
                p.toolId === 'calendar_delete_event'
              ) {
                const input = b.group.session!.read(
                  (r) => r.exportState().tasks.find((t) => t.id === taskId)!.input,
                );
                const preview = calendarDomain.previewCalendar(p, input.calendarRange);
                facts.before = preview.before;
                facts.after = preview.after;
                facts.recovery =
                  p.toolId === 'calendar_delete_event'
                    ? '软删除，可在原生日历恢复'
                    : '本地日历修改，不发送邀请';
              }
              b.group.policy.outbound(config.settings.endpoint, revision);
              const result = await reviewEryaRisk(
                models,
                p,
                hash,
                () => !!b.group.planningLive?.() && b.group.policy.live(revision),
                facts,
              );
              return recipientCount > 10 && result.decision === 'approve'
                ? {
                    decision: 'ask',
                    reason: '超过10名收件人，超出本轮自动外部影响限额，请核对后确认。',
                  }
                : result;
            });
          },
        },
        model: {
          mode: 'network-json',
          plan: async (input, signal, authorize) => {
            if (input.modelRevision) {
              const selection = b.group.memorySelection;
              const memoryEpoch = b.group.memoryEpoch;
              b.group.memorySelection = undefined;
              const selected = selection ? memories.select(b.owner.workspaceId, selection) : [];
              const live = () => {
                try {
                  b.group.policy.check(input.contextRefs);
                  authorize?.();
                  return (
                    !signal.aborted &&
                    !!b.group.planningLive?.() &&
                    models.read()?.revision === input.modelRevision &&
                    b.group.memoryEpoch === memoryEpoch &&
                    (!selection ||
                      memories.select(b.owner.workspaceId, selection).length === selected.length) &&
                    input.contextRefs.every((ref) => {
                      const actual =
                        ref.resourceType === 'tab' ? pages.resource(ref.resourceId) : target(ref);
                      return actual?.ref.resourceRevision === ref.resourceRevision;
                    })
                  );
                } catch {
                  return false;
                }
              };
              if (!live()) throw Error('REVISION_CONFLICT');
              const mailRef = input.contextRefs.find((ref) => ref.resourceType.startsWith('mail-'));
              const mailContext = mailRef
                ? mailRef.resourceType === 'mail-message'
                  ? await mailCatalog!.readSource(mailRef, signal)
                  : mailRef.resourceType === 'mail-draft'
                    ? mailCatalog!.draftContext(mailRef)
                    : { resource: mailRef, sender: mailCatalog!.account(mailRef.resourceId).email }
                : undefined;
              if (!live()) throw Error('REVISION_CONFLICT');
              const mailBodyHash = mailContext
                ? mailHash({ ...mailContext, verifiedAt: undefined })
                : undefined;
              const abort = new AbortController();
              const stop = () => abort.abort();
              signal.addEventListener('abort', stop, { once: true });
              if (signal.aborted) stop();
              const timer = setInterval(() => {
                if (!live()) stop();
              }, 200);
              try {
                return await new EryaNetworkModel({
                  settings: models,
                  ...(mailContext ? { mailContext: () => mailContext } : {}),
                  ...(input.calendarRange
                    ? {
                        calendarContext: () => {
                          const ref = input.contextRefs.find(
                            (ref) => ref.resourceType === 'calendar',
                          );
                          if (!ref || !live()) throw Error('PERMISSION_DENIED');
                          return calendarDomain.calendarContext(
                            ref,
                            input.calendarRange!.startAt,
                            input.calendarRange!.endAt,
                          );
                        },
                      }
                    : {}),
                  ...(input.contextRefs.filter((ref) => ref.resourceType === 'sticky').length > 1
                    ? {
                        stickySelectionContext: () => {
                          const parent = input.contextRefs.find(
                            (ref) => ref.resourceType === 'canvas',
                          );
                          if (!parent || !notebookService || !live())
                            throw Error('REVISION_CONFLICT');
                          return readCanvasSelection(
                            notebookService,
                            parent,
                            input.contextRefs.filter((ref) => ref.resourceType === 'sticky'),
                            live,
                          );
                        },
                      }
                    : input.contextRefs.some((ref) => ref.resourceType === 'sticky')
                      ? {
                          stickyContext: () => {
                            const resource = input.contextRefs.find(
                                (ref) => ref.resourceType === 'sticky',
                              )!,
                              parent = input.contextRefs.find(
                                (ref) => ref.resourceType === 'canvas',
                              );
                            if (!parent || !notebookService || !live())
                              throw Error('REVISION_CONFLICT');
                            const selected = notebookService.collaboration.readSelection(
                                parent.resourceId,
                                [],
                                [resource.resourceId],
                                live,
                              ),
                              item = selected.stickies[0]!;
                            if (
                              item.media ||
                              selected.snapshotRevision !== parent.resourceRevision ||
                              item.revision !== resource.resourceRevision
                            )
                              throw Error('REVISION_CONFLICT');
                            return {
                              resource,
                              notebookId: parent.resourceId,
                              snapshotRevision: selected.snapshotRevision,
                              text: item.text,
                              geometry: geometryOf(item),
                            };
                          },
                        }
                      : {}),
                  ...(input.contextRefs.some((ref) => ref.resourceType === 'task-item')
                    ? {
                        taskContext: () => {
                          const resource = input.contextRefs.find(
                              (ref) => ref.resourceType === 'task-item',
                            )!,
                            parent = input.contextRefs.find(
                              (ref) => ref.resourceType === 'task-list',
                            );
                          if (!parent || !notebookService || !live())
                            throw Error('REVISION_CONFLICT');
                          const selected = notebookService.collaboration.readSelection(
                              parent.resourceId,
                              [resource.resourceId],
                              [],
                              live,
                            ),
                            item = selected.tasks[0]!;
                          if (
                            selected.snapshotRevision !== parent.resourceRevision ||
                            item.revision !== resource.resourceRevision
                          )
                            throw Error('REVISION_CONFLICT');
                          return {
                            resource,
                            notebookId: parent.resourceId,
                            snapshotRevision: selected.snapshotRevision,
                            text: item.text,
                            done: item.done,
                          };
                        },
                      }
                    : {}),
                  ...(input.contextRefs.some((ref) => ref.resourceType === 'note')
                    ? {
                        noteContext: () => {
                          const ref = input.contextRefs.find((ref) => ref.resourceType === 'note')!;
                          const parent = input.contextRefs.find(
                            (ref) => ref.resourceType === 'notebook',
                          );
                          if (!parent || !notebookService || !live())
                            throw Error('REVISION_CONFLICT');
                          const actual = notebookService.readNote(
                            parent.resourceId,
                            ref.resourceId,
                            live,
                          );
                          if (
                            actual.revision !== ref.resourceRevision ||
                            actual.note.content.length > 16000
                          )
                            throw Error('REVISION_CONFLICT');
                          return {
                            resource: ref,
                            notebookId: parent.resourceId,
                            title: actual.note.title,
                            content: actual.note.content,
                            snapshotRevision: parent.resourceRevision,
                          };
                        },
                      }
                    : {}),
                  ...(selected.length
                    ? {
                        memoryContext: () => {
                          if (!live()) throw Error('REVISION_CONFLICT');
                          return selected;
                        },
                      }
                    : {}),
                  pageContext: () => {
                    const ref = input.contextRefs.find((r) => r.resourceType === 'tab');
                    const wc = ref
                      ? (ctx.tabManager.getTab(Number(ref.resourceId))?.webContents as
                          WebContents | undefined)
                      : undefined;
                    if (!ref) return undefined;
                    if (!wc || !live()) throw Error('REVISION_CONFLICT');
                    return {
                      title: (wc.getTitle() || wc.getURL()).slice(0, 512),
                      url: wc.getURL(),
                    };
                  },
                  confirm: async (request, s) => {
                    let approved: (() => boolean) | null;
                    if (b.group.planningPolicyRevision) {
                      b.group.policy.outbound(
                        models.read()!.settings.endpoint,
                        b.group.planningPolicyRevision,
                      );
                      approved = () =>
                        live() && b.group.policy.live(b.group.planningPolicyRevision!);
                    } else {
                      approved = await b.group.gate.confirm(request, s, live);
                      if (approved) {
                        const policyRevision = b.group.policy.revision();
                        b.group.policy.outbound(models.read()!.settings.endpoint, policyRevision);
                        const consent = approved;
                        approved = () => consent() && b.group.policy.live(policyRevision);
                      }
                    }
                    if (approved && mailRef?.resourceType === 'mail-message') {
                      const checked = await mailCatalog!.readSource(mailRef, s);
                      if (
                        mailHash({ ...checked, verifiedAt: undefined }) !== mailBodyHash ||
                        !approved()
                      )
                        throw Error('REVISION_CONFLICT');
                    }
                    return approved;
                  },
                  recordUsage: (usage) => {
                    const prior = storage!.mainStore.get<unknown>('erya.reportedModelTokens');
                    if (
                      prior !== null &&
                      (typeof prior !== 'number' || !Number.isSafeInteger(prior) || prior < 0)
                    )
                      throw Error('STATE');
                    const total = (typeof prior === 'number' ? prior : 0) + usage.totalTokens;
                    if (!Number.isSafeInteger(total)) throw Error('BUDGET_EXCEEDED');
                    storage!.mainStore.set('erya.reportedModelTokens', total);
                  },
                }).plan(
                  {
                    goal: input.goal,
                    ...(input.workflowArtifacts
                      ? { workflowArtifacts: input.workflowArtifacts }
                      : {}),
                    contextRefs: input.contextRefs,
                    ...(input.calendarRange ? { calendarRange: input.calendarRange } : {}),
                    ...(input.canvasMode ? { canvasMode: input.canvasMode } : {}),
                  },
                  abort.signal,
                );
              } finally {
                clearInterval(timer);
                signal.removeEventListener('abort', stop);
                b.group.gate.invalidate();
              }
            }
            const pageRef = input.contextRefs.find((r) => r.resourceType === 'tab'),
              folderRef = input.contextRefs.find((r) => r.resourceType === 'bookmark-folder');
            const page = pageRef ? pages.resource(pageRef.resourceId) : null,
              tab = pageRef ? ctx.tabManager.getTab(Number(pageRef.resourceId)) : undefined;
            if (
              !pageRef ||
              !folderRef ||
              page?.ref.resourceRevision !== pageRef.resourceRevision ||
              !tab
            )
              throw Error('REVISION_CONFLICT');
            const wc = tab.webContents as WebContents;
            return Promise.resolve({
              schemaVersion: 1,
              steps: [
                { toolId: 'page.read', toolVersion: 1, arguments: { resource: pageRef } },
                {
                  toolId: 'bookmark.create',
                  toolVersion: 1,
                  arguments: {
                    resource: folderRef,
                    title: (wc.getTitle() || wc.getURL()).slice(0, 512),
                    url: wc.getURL(),
                  },
                },
              ],
            });
          },
        },
      },
      sessionId,
    );
  };
  const syncWorkflows = (b: ReturnType<typeof bind>) => {
    const session = b.group.session;
    if (!session) return;
    const tasks = session.read((r) => r.exportState().tasks);
    for (const record of workflowStore.list(b.owner)) {
      if (record.status !== 'active' || record.sessionId !== session.sessionId) continue;
      const stage = record.stages[record.index];
      if (stage?.status !== 'active') continue;
      const task = tasks.find(
        (t) => t.input.idempotencyKey === stage.key && t.input.workflowId === record.id,
      );
      if (!task) continue;
      const expected =
        stage.kind === 'note'
          ? 'note.create'
          : stage.kind === 'task'
            ? 'task.create'
            : 'calendar_create_event';
      const result = task.steps.find(
        (s) => s.state === 'succeeded' && s.proposal.toolId === expected,
      )?.receipt;
      const status: import('../../shared/erya-workflow').EryaWorkflow['stages'][number]['status'] =
        task.state === 'completed'
          ? result
            ? 'verified'
            : 'failed'
          : task.state === 'failed'
            ? 'failed'
            : task.state === 'cancelled'
              ? 'cancelled'
              : 'active';
      if (stage.taskId === task.id && stage.status === status) continue;
      const stages = record.stages.map((item, index) =>
        index === record.index
          ? {
              ...item,
              status,
              taskId: task.id,
              ...(result ? { artifactId: result.resourceId } : {}),
            }
          : item,
      );
      workflowStore.save(b.owner, record, {
        ...record,
        ...(record.index === 2 && status === 'verified'
          ? { status: 'completed' as const, index: 3 }
          : {}),
        stages,
        notice:
          status === 'verified'
            ? `${stage.kind === 'note' ? '笔记' : stage.kind === 'task' ? '任务' : '日程'}已提交并核验；已成产物不会在继续时重建。`
            : status === 'failed'
              ? '本步未完成；检查任务后可明确重新规划本步。'
              : status === 'cancelled'
                ? '本步已取消；既成产物保留。'
                : '本步处理中；外发和写入仍需独立确认。',
      });
    }
  };
  const isComposer = (b: ReturnType<typeof bind>) =>
    !windows.owner(b.sender) &&
    b.sender !== ctx.windowManager.getWindow(b.parentId)?.browserWindow.webContents &&
    ctx.statusBars?.resolveWindowId(b.sender) === b.parentId;
  const chatBusy = (b: ReturnType<typeof bind>, ignoreCurrentSessionMutation = false) => {
    for (const group of groups.values()) {
      if (group.workspaceId !== b.owner.workspaceId) continue;
      if (
        group.chat?.busy ||
        group.chatSending ||
        group.gate.pending ||
        group.inputSubmitting ||
        (group.chatSessionMutating && !(ignoreCurrentSessionMutation && group === b.group))
      )
        return true;
      const tasks = group.session?.read((runtime) => runtime.exportState().tasks) ?? [];
      if (tasks.some((task) => ['planning', 'running', 'verifying'].includes(task.state)))
        return true;
    }
    return false;
  };
  const ensureChat = async (b: ReturnType<typeof bind>) => {
    if (!b.group.chat) {
      const log = () => worker();
      const conversationOwner = {
        profileId: b.owner.profileId,
        workspaceId: b.owner.workspaceId,
        actorId: b.owner.actorId,
        windowId: b.owner.windowId,
      };
      b.group.chat = new EryaChatSession(
        models,
        b.group.gate,
        (tokens) => {
          const prior = storage!.mainStore.get<number>('erya.reportedModelTokens') ?? 0;
          storage!.mainStore.set(
            'erya.reportedModelTokens',
            Math.min(
              Number.MAX_SAFE_INTEGER,
              (Number.isSafeInteger(prior) && prior >= 0 ? prior : 0) + tokens,
            ),
          );
        },
        () => b.group.policy.outbound(models.read()!.settings.endpoint, b.group.policy.revision()),
        {
          list: async () =>
            (await log()).conversations({ action: 'conversation.list', owner: conversationOwner }),
          ensure: async (id) =>
            (await (
              await log()
            ).conversation({
              action: 'conversation.ensure',
              owner: conversationOwner,
              conversationId: id,
            }))!,
          create: async (id) =>
            (await (
              await log()
            ).conversation({
              action: 'conversation.create',
              owner: conversationOwner,
              conversationId: id,
            }))!,
          load: async (id, recover) =>
            (await log()).conversation({
              action: 'conversation.load',
              owner: conversationOwner,
              conversationId: id,
              recover: recover === true && !chatBusy(b, true),
            }),
          save: async (id, expectedRevision, state) =>
            (await (
              await log()
            ).conversation({
              action: 'conversation.save',
              owner: conversationOwner,
              conversationId: id,
              expectedRevision,
              state,
            }))!,
          remove: async (id) => {
            await (
              await log()
            ).conversation({
              action: 'conversation.delete',
              owner: conversationOwner,
              conversationId: id,
            });
          },
          setPinned: async (id, pinned) => {
            await (
              await log()
            ).conversation({
              action: 'conversation.pin',
              owner: conversationOwner,
              conversationId: id,
              pinned,
            });
          },
        },
        // 界面语言（设置 → 通用 → 界面语言）决定普通对话系统提示词的语言版本。
        () => {
          const locale = ctx.settingsManager?.get('language');
          return typeof locale === 'string' ? locale : ERYA_CHAT_LOCALE_FALLBACK;
        },
      );
    }
    await b.group.chat.ready();
    return b.group.chat;
  };
  const canManageSettings = (b: ReturnType<typeof bind>) =>
    windows.owner(b.sender)?.role === 'assistant' ||
    ctx.windowManager.getWindow(b.parentId)?.browserWindow.webContents === b.sender;
  const data = async (b: ReturnType<typeof bind>): Promise<EryaPreviewData> => {
    syncWorkflows(b);
    let memory: EryaPreviewData['memory'],
      memoryGuardBlocked = false;
    if (canManageSettings(b)) {
      try {
        memory = memories.read(b.owner.workspaceId);
      } catch {
        memoryGuardBlocked = true;
      }
    }
    const tab = active(b.parentId),
      page = tab ? pages.resource(String(tab.id)) : null;
    const recoverable =
      journal || existsSync(join(ctx.currentDataDir, 'erya', 'erya.db'))
        ? (await (await worker()).recovery({ action: 'recovery.list', owner: b.owner })).candidates
        : [];
    if (!resolve(b)) throw Error('PERMISSION_DENIED');
    const chat = await ensureChat(b),
      chatSessions = await chat.listSummaries();
    const state = b.group.session?.read((r) => r.exportState());
    const notebooks = availableNotebooks();
    const notes = availableNotes();
    const taskItems = availableTaskItems();
    const result: EryaPreviewData = {
      workspaceId: b.owner.workspaceId,
      workflows: workflowStore.list(b.owner),
      sourceView:
        windows.owner(b.sender)?.role === 'assistant' || isComposer(b)
          ? b.group.sourceView
          : undefined,
      mode: 'local-bookmark-preview',
      reportedTokens: storage!.mainStore.get<number>('erya.reportedModelTokens') ?? 0,
      model: models.read(),
      chats: chat.messages,
      chatSessions,
      activeChatSessionId: chat.activeSessionId,
      bubbleSizeLimit: windows.limits(b.sender),
      capabilities: getEryaCapabilities().map((capability) => ({
        ...capability,
        actionIds: [...capability.actionIds],
        supportedPlatforms: [...capability.supportedPlatforms],
      })),
      chatBusy: chatBusy(b),
      latestInteraction: b.group.latestInteraction,
      providers:
        ctx.windowManager.getWindow(b.parentId)?.browserWindow.webContents === b.sender ||
        isComposer(b)
          ? models.catalog()
          : undefined,
      memory,
      memoryGuardBlocked,
      memorySelection: canManageSettings(b) ? b.group.memorySelection : undefined,
      outbound:
        windows.owner(b.sender)?.role === 'assistant' || isComposer(b)
          ? b.group.gate.pending
          : null,
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      page:
        page && tab
          ? {
              title: ((tab.webContents as WebContents).getTitle() || tab.url).slice(0, 512),
              url: tab.url.slice(0, 4096),
              revision: page.ref.resourceRevision,
            }
          : null,
      folders: ctx.bookmarkManager
        .list()
        .filter((e) => e.type === 'folder')
        .slice(0, 100)
        .map((e) => ({
          id: e.id,
          title: e.title.slice(0, 512),
          revision: persistence.folderRevision(e.id)!,
        })),
      notebooks,
      mailTargets: mailCatalog?.targets(),
      calendars: calendarCatalog.listCalendarTargets(),
      notebookCollectionRevision: notebookService?.snapshotRevision(),
      notes,
      taskItems,
      stickies: availableStickies(),
      tasks: await Promise.all(
        (state?.tasks ?? []).map(async (t) => {
          let readResult: EryaPreviewData['tasks'][number]['readResult'];
          const read = t.steps.find(
            (s) =>
              s.state === 'succeeded' &&
              s.proposal.toolId.startsWith('calendar_') &&
              !isEryaWriteTool(s.proposal.toolId),
          );
          if (read && (windows.owner(b.sender)?.role === 'assistant' || isComposer(b))) {
            try {
              const grant = t.input.grantIds
                .map((id) => state?.grants.find((g) => g.id === id))
                .find(
                  (g) =>
                    g &&
                    !g.revoked &&
                    (g.expiresAt === null || g.expiresAt > Date.now()) &&
                    g.tools.includes(read.proposal.toolId) &&
                    g.resources.some(
                      (ref) =>
                        JSON.stringify(ref) === JSON.stringify(read.proposal.arguments.resource),
                    ),
                );
              if (!grant || !t.input.calendarRange) throw Error('PERMISSION_DENIED');
              const result = await calendarCatalog.readCalendar(
                read.proposal as import('./runtime').CalendarProposal,
                new AbortController().signal,
                t.input.calendarRange,
              );
              readResult = { valid: true, content: result.text };
            } catch {
              readResult = { valid: false };
            }
          }
          const step =
            !t.cancelled && t.state === 'awaiting_approval'
              ? t.steps.find(
                  (s) => s.approval && !s.approval.consumed && s.approval.decision === 'pending',
                )
              : undefined;
          const note = t.steps.find(
            (s) =>
              ['note.create', 'note.update'].includes(s.proposal.toolId) &&
              s.state === 'succeeded' &&
              s.receipt,
          );
          const taskItem = t.steps.find(
            (s) => s.proposal.toolId === 'task.create' && s.state === 'succeeded' && s.receipt,
          );
          const taskItemResult =
            taskItem?.proposal.toolId === 'task.create' && taskItem.receipt
              ? {
                  taskId: taskItem.receipt.resourceId,
                  text: taskItem.proposal.arguments.text,
                  notebook:
                    notebooks.find(
                      (item) => item.id === taskItem.proposal.arguments.resource.resourceId,
                    )?.title ?? '笔记本已变化',
                }
              : undefined;
          const noteResult =
            note &&
            (note.proposal.toolId === 'note.create' || note.proposal.toolId === 'note.update') &&
            note.receipt
              ? {
                  noteId: note.receipt.resourceId,
                  title: note.proposal.arguments.title,
                  notebook:
                    notebooks.find(
                      (item) =>
                        item.id ===
                        (note.proposal.toolId === 'note.update'
                          ? note.proposal.arguments.notebookId
                          : note.proposal.arguments.resource.resourceId),
                    )?.title ?? '笔记本已变化',
                }
              : undefined;
          return {
            id: t.id,
            goal: t.input.goal,
            state: t.state,
            revision: t.revision,
            unknown: t.steps.some((s) => s.state === 'outcome_unknown'),
            ...(t.reasonCode ? { reasonCode: t.reasonCode } : {}),
            ...(t.handoff ? { handoff: t.handoff } : {}),
            ...(() => {
              const ticket = handoffTickets.get(t.id);
              return ticket &&
                ticket.handoffRef === t.handoff?.handoffRef &&
                ticket.expiresAt > Date.now()
                ? {
                    handoffResumeTicket: { ticketId: ticket.ticketId, expiresAt: ticket.expiresAt },
                  }
                : {};
            })(),
            bookmarkCreated: t.steps.some(
              (s) => s.proposal.toolId === 'bookmark.create' && s.state === 'succeeded',
            ),
            noteCreated: t.steps.some(
              (s) => s.proposal.toolId === 'note.create' && s.state === 'succeeded',
            ),
            noteUpdated: t.steps.some(
              (s) => s.proposal.toolId === 'note.update' && s.state === 'succeeded',
            ),
            ...(() => {
              const step = t.steps.find(
                (s) =>
                  s.state === 'succeeded' &&
                  s.receipt &&
                  (s.proposal.toolId.startsWith('calendar_') ||
                    s.proposal.toolId.startsWith('notebook.') ||
                    s.proposal.toolId.startsWith('mail.')),
              );
              return step?.receipt
                ? {
                    collaborationResult: {
                      type:
                        step.proposal.toolId === 'mail.send'
                          ? ('mail-send' as const)
                          : step.proposal.toolId.startsWith('mail.')
                            ? ('mail-draft' as const)
                            : step.proposal.toolId.startsWith('calendar_')
                              ? ('calendar' as const)
                              : ('notebook' as const),
                      resourceId: step.receipt.resourceId,
                      status:
                        step.proposal.toolId === 'mail.send'
                          ? ('smtp-accepted' as const)
                          : ('verified' as const),
                    },
                  }
                : {};
            })(),
            ...(readResult ? { readResult } : {}),
            ...(t.input.mailSource ? { mailSourceId: t.input.mailSource.resourceId } : {}),
            ...(noteResult ? { noteResult } : {}),
            ...(taskItemResult ? { taskItemResult } : {}),
            ...(() => {
              const layout = t.steps.find(
                (s) => s.proposal.toolId === 'sticky.layout' && s.state === 'succeeded',
              );
              return layout?.proposal.toolId === 'sticky.layout'
                ? {
                    layoutResult: {
                      stickyIds: layout.proposal.arguments.items.map(
                        (item) => item.resource.resourceId,
                      ),
                    },
                  }
                : {};
            })(),
            ...(() => {
              const step = t.steps.find(
                (s) =>
                  ['sticky.create', 'sticky.update', 'sticky.move'].includes(s.proposal.toolId) &&
                  s.state === 'succeeded' &&
                  s.receipt,
              );
              return step &&
                (step.proposal.toolId === 'sticky.create' ||
                  step.proposal.toolId === 'sticky.update' ||
                  step.proposal.toolId === 'sticky.move') &&
                step.receipt
                ? {
                    stickyResult: {
                      stickyId: step.receipt.resourceId,
                      action: step.proposal.toolId,
                    },
                  }
                : {};
            })(),
            ...(() => {
              const step = t.steps.find(
                (s) =>
                  (s.proposal.toolId === 'task.update' || s.proposal.toolId === 'task.complete') &&
                  s.state === 'succeeded' &&
                  s.receipt,
              );
              return step &&
                (step.proposal.toolId === 'task.update' ||
                  step.proposal.toolId === 'task.complete') &&
                step.receipt
                ? {
                    taskItemChanged: {
                      taskId: step.receipt.resourceId,
                      action: step.proposal.toolId,
                      ...('done' in step.proposal.arguments
                        ? { done: step.proposal.arguments.done }
                        : {}),
                    },
                  }
                : {};
            })(),
            approval:
              step?.proposal.toolId === 'mail.draft.create' ||
              step?.proposal.toolId === 'mail.draft.update' ||
              step?.proposal.toolId === 'mail.send'
                ? (() => {
                    if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                      return null;
                    const p = step.proposal;
                    let valid = false,
                      content = '';
                    let mailDetails: NonNullable<
                      EryaPreviewData['tasks'][number]['approval']
                    >['mailDetails'];
                    try {
                      const grant = state?.grants.find((g) => g.id === step.approval!.grantId);
                      if (
                        !grant ||
                        grant.revoked ||
                        (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                        grant.revision !== step.approval!.grantRevision ||
                        !grant.tools.includes(p.toolId) ||
                        !grant.resources.some(
                          (ref) => JSON.stringify(ref) === JSON.stringify(p.arguments.resource),
                        ) ||
                        !mailCatalog
                      )
                        throw Error('PERMISSION_DENIED');
                      mailCatalog.check(p.arguments.resource);
                      if (
                        (p.toolId === 'mail.send' || p.toolId === 'mail.draft.update') &&
                        (mailCatalog.draftContext(p.arguments.resource).attempts.length ||
                          mailCatalog.draftContext(p.arguments.resource).externalSendBlocked)
                      )
                        throw Error('STATE');
                      const preview =
                        p.toolId === 'mail.send'
                          ? {
                              ...mailCatalog.draftContext(p.arguments.resource),
                              notice:
                                '仅提交完整快照；服务器接受不等于送达，未知或部分接受不重发。',
                            }
                          : {
                              before:
                                p.toolId === 'mail.draft.update'
                                  ? mailCatalog.draft(p.arguments.resource.resourceId)
                                  : null,
                              after: p.arguments.draft,
                              sender:
                                p.arguments.resource.resourceType === 'mail-account'
                                  ? mailCatalog.account(p.arguments.resource.resourceId).email
                                  : p.arguments.resource.resourceType === 'mail-message'
                                    ? mailCatalog.account(
                                        mailCatalog.source(p.arguments.resource.resourceId)
                                          .accountId,
                                      ).email
                                    : mailCatalog.senderFor(
                                        mailCatalog.draft(p.arguments.resource.resourceId),
                                      ),
                            };
                      const after =
                        p.toolId === 'mail.send'
                          ? mailCatalog.draft(p.arguments.resource.resourceId)
                          : p.arguments.draft;
                      mailDetails = {
                        sender: preview.sender,
                        after: mailDraftInputSchema.strip().parse(after),
                        before:
                          p.toolId === 'mail.draft.update'
                            ? mailDraftInputSchema
                                .strip()
                                .parse(mailCatalog.draft(p.arguments.resource.resourceId))
                            : null,
                        sourceId:
                          p.toolId === 'mail.send' || p.toolId === 'mail.draft.update'
                            ? mailCatalog.draft(p.arguments.resource.resourceId).sourceId
                            : p.arguments.resource.resourceType === 'mail-message'
                              ? p.arguments.resource.resourceId
                              : null,
                      };
                      content = JSON.stringify(preview, null, 2);
                      valid = true;
                    } catch {
                      /* 失效时不返回待审批的原始内容。 */
                    }
                    return {
                      id: step.approval!.id,
                      revision: step.approval!.revision,
                      kind:
                        p.toolId === 'mail.send' ? ('mail-send' as const) : ('mail-draft' as const),
                      title: p.toolId === 'mail.send' ? '发送已保存草稿' : '保存本地邮件草稿',
                      content,
                      ...(valid && mailDetails ? { mailDetails } : {}),
                      folder: '邮箱',
                      url: '',
                      valid,
                    };
                  })()
                : step?.proposal.toolId.startsWith('calendar_') &&
                    'request' in step.proposal.arguments &&
                    ('event' in step.proposal.arguments.request ||
                      step.proposal.toolId === 'calendar_delete_event')
                  ? (() => {
                      if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                        return null;
                      const p = step.proposal as import('./runtime').CalendarWrite;
                      let valid = false,
                        content = '',
                        beforeContent = '';
                      let calendarDetails: NonNullable<
                        EryaPreviewData['tasks'][number]['approval']
                      >['calendarDetails'];
                      try {
                        const grant = state?.grants.find((g) => g.id === step.approval!.grantId);
                        if (
                          !grant ||
                          grant.revoked ||
                          (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                          grant.revision !== step.approval!.grantRevision ||
                          !grant.tools.includes(p.toolId) ||
                          !grant.resources.some(
                            (ref) => JSON.stringify(ref) === JSON.stringify(p.arguments.resource),
                          )
                        )
                          throw Error('PERMISSION_DENIED');
                        const preview = calendarCatalog.previewCalendar(p, t.input.calendarRange);
                        content = JSON.stringify(
                          { request: preview.after, conflicts: preview.conflicts },
                          null,
                          2,
                        );
                        beforeContent = JSON.stringify(preview.before, null, 2);
                        calendarDetails = {
                          before: preview.before,
                          ...('event' in preview.after ? { event: preview.after.event } : {}),
                          ...('scope' in preview.after ? { scope: preview.after.scope } : {}),
                          conflicts: preview.conflicts?.events ?? [],
                        };
                        valid = true;
                      } catch {
                        /* 失效时不返回待审批的原始内容。 */
                      }
                      return {
                        id: step.approval!.id,
                        revision: step.approval!.revision,
                        kind: 'calendar' as const,
                        title:
                          p.toolId === 'calendar_create_event'
                            ? '创建日程'
                            : p.toolId === 'calendar_update_event'
                              ? '修改日程'
                              : '软删除日程',
                        content,
                        beforeContent,
                        ...(valid && calendarDetails ? { calendarDetails } : {}),
                        folder:
                          calendarCatalog
                            .listCalendarTargets()
                            .find((c) => c.id === p.arguments.resource.resourceId)?.title ??
                          '日历已变化',
                        url: '',
                        valid,
                      };
                    })()
                  : step?.proposal.toolId === 'notebook.create' ||
                      step?.proposal.toolId === 'notebook.rename'
                    ? (() => {
                        if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                          return null;
                        const proposal = step.proposal,
                          args = proposal.arguments;
                        const before = notebooks.find((n) => n.id === args.resource.resourceId);
                        const grant = state?.grants.find((g) => g.id === step.approval!.grantId);
                        const valid =
                          !!grant &&
                          !grant.revoked &&
                          (grant.expiresAt === null || grant.expiresAt > Date.now()) &&
                          grant.revision === step.approval!.grantRevision &&
                          grant.tools.includes(proposal.toolId) &&
                          grant.resources.some(
                            (ref) => JSON.stringify(ref) === JSON.stringify(args.resource),
                          ) &&
                          notebookService?.snapshotRevision() === args.resource.resourceRevision &&
                          (proposal.toolId === 'notebook.create' || !!before);
                        return {
                          id: step.approval!.id,
                          revision: step.approval!.revision,
                          kind:
                            proposal.toolId === 'notebook.create'
                              ? ('notebook-create' as const)
                              : ('notebook-rename' as const),
                          title: args.name,
                          content: args.name,
                          beforeTitle: valid ? before?.title : undefined,
                          folder:
                            proposal.toolId === 'notebook.create'
                              ? '新笔记本'
                              : valid
                                ? before!.title
                                : '笔记本已变化',
                          url: '',
                          valid,
                        };
                      })()
                    : step?.proposal.toolId === 'sticky.layout'
                      ? (() => {
                          if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                            return null;
                          const args = step.proposal.arguments,
                            refs = t.input.contextRefs.filter(
                              (ref) => ref.resourceType === 'sticky',
                            );
                          let sources: z.infer<typeof selectedStickyListContextSchema> | undefined,
                            valid = false;
                          try {
                            const grant = state?.grants.find(
                              (g) => g.id === step.approval!.grantId,
                            );
                            const permitted = () => {
                              if (
                                !resolve(b) ||
                                t.input.canvasMode !== 'layout' ||
                                !grant ||
                                grant.revoked ||
                                (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                                grant.revision !== step.approval!.grantRevision ||
                                !grant.tools.includes('sticky.read') ||
                                !grant.tools.includes('sticky.layout') ||
                                !grant.resources.some(
                                  (ref) => JSON.stringify(ref) === JSON.stringify(args.resource),
                                ) ||
                                !refs.every((source) =>
                                  grant.resources.some(
                                    (ref) => JSON.stringify(ref) === JSON.stringify(source),
                                  ),
                                ) ||
                                JSON.stringify(args.items.map((item) => item.resource)) !==
                                  JSON.stringify(refs)
                              )
                                throw Error('PERMISSION_DENIED');
                              return true;
                            };
                            sources = readCanvasSelection(
                              notebookService!,
                              args.resource,
                              refs,
                              permitted,
                            );
                            valid = true;
                          } catch {
                            sources = undefined;
                          }
                          return {
                            id: step.approval!.id,
                            revision: step.approval!.revision,
                            kind: 'canvas-layout' as const,
                            title: '批量移动所选文字便签（正文与尺寸不变）',
                            folder:
                              notebooks.find((item) => item.id === args.resource.resourceId)
                                ?.title ?? '笔记本已变化',
                            url: '',
                            content: '',
                            placements: args.items,
                            valid,
                            ...(sources ? { sources } : {}),
                          };
                        })()
                      : step?.proposal.toolId === 'sticky.create' ||
                          step?.proposal.toolId === 'sticky.update' ||
                          step?.proposal.toolId === 'sticky.move'
                        ? (() => {
                            if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                              return null;
                            const proposal = step.proposal,
                              args = proposal.arguments;
                            const parentId =
                              'notebookId' in args ? args.notebookId : args.resource.resourceId;
                            const sourceRefs = t.input.contextRefs.filter(
                              (ref) => ref.resourceType === 'sticky',
                            );
                            const summary =
                              proposal.toolId === 'sticky.create' && sourceRefs.length > 1;
                            let sources:
                              z.infer<typeof selectedStickyListContextSchema> | undefined;
                            let text = '',
                              valid = false,
                              beforeGeometry: z.infer<typeof stickyGeometrySchema> = {
                                x: 0,
                                y: 0,
                                width: 120,
                                height: 80,
                                color: 'amber',
                              };
                            try {
                              const grant = state?.grants.find(
                                (g) => g.id === step.approval!.grantId,
                              );
                              const permitted = () => {
                                if (
                                  !resolve(b) ||
                                  !grant ||
                                  grant.revoked ||
                                  (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                                  grant.revision !== step.approval!.grantRevision ||
                                  !grant.tools.includes(proposal.toolId) ||
                                  !grant.resources.some(
                                    (ref) =>
                                      ref.resourceType === args.resource.resourceType &&
                                      ref.resourceId === args.resource.resourceId &&
                                      ref.resourceRevision === args.resource.resourceRevision,
                                  )
                                )
                                  throw Error('PERMISSION_DENIED');
                                if (
                                  'notebookId' in args &&
                                  (!grant.tools.includes('sticky.read') ||
                                    !grant.resources.some(
                                      (ref) =>
                                        ref.resourceType === 'canvas' &&
                                        ref.resourceId === parentId &&
                                        ref.resourceRevision === args.expectedSnapshotRevision,
                                    ))
                                )
                                  throw Error('PERMISSION_DENIED');
                                if (
                                  summary &&
                                  (!grant.tools.includes('sticky.read') ||
                                    !sourceRefs.every((source) =>
                                      grant.resources.some(
                                        (ref) =>
                                          ref.resourceType === source.resourceType &&
                                          ref.resourceId === source.resourceId &&
                                          ref.scope === source.scope &&
                                          ref.resourceRevision === source.resourceRevision,
                                      ),
                                    ))
                                )
                                  throw Error('PERMISSION_DENIED');
                                return true;
                              };
                              if (proposal.toolId === 'sticky.create') {
                                permitted();
                                valid = notebooks.some(
                                  (item) =>
                                    item.id === parentId &&
                                    item.revision === args.resource.resourceRevision,
                                );
                                if (valid && summary)
                                  sources = readCanvasSelection(
                                    notebookService!,
                                    args.resource,
                                    sourceRefs,
                                    permitted,
                                  );
                              } else if ('notebookId' in args) {
                                const selected = notebookService!.collaboration.readSelection(
                                    parentId,
                                    [],
                                    [args.resource.resourceId],
                                    permitted,
                                  ),
                                  item = selected.stickies[0]!;
                                valid =
                                  !item.media &&
                                  selected.snapshotRevision === args.expectedSnapshotRevision &&
                                  item.revision === args.resource.resourceRevision;
                                if (valid) {
                                  text = item.text;
                                  beforeGeometry = geometryOf(item);
                                }
                              }
                            } catch {
                              /* 失效时不返回旧文本或坐标。 */
                              valid = false;
                              sources = undefined;
                            }
                            const afterGeometry =
                              proposal.toolId === 'sticky.create'
                                ? geometryOf(proposal.arguments)
                                : proposal.toolId === 'sticky.move'
                                  ? {
                                      ...beforeGeometry,
                                      x: proposal.arguments.x,
                                      y: proposal.arguments.y,
                                    }
                                  : beforeGeometry;
                            return {
                              id: step.approval!.id,
                              revision: step.approval!.revision,
                              kind:
                                proposal.toolId === 'sticky.create'
                                  ? summary
                                    ? ('sticky-summary' as const)
                                    : ('sticky-create' as const)
                                  : proposal.toolId === 'sticky.move'
                                    ? ('sticky-move' as const)
                                    : ('sticky-update' as const),
                              title:
                                proposal.toolId === 'sticky.create'
                                  ? summary
                                    ? '新建总结便签（保留全部来源）'
                                    : '新增文字便签'
                                  : proposal.toolId === 'sticky.move'
                                    ? '移动文字便签'
                                    : '修改文字便签',
                              content: 'text' in args ? args.text : text,
                              beforeContent: text,
                              beforeGeometry,
                              afterGeometry,
                              valid,
                              ...(summary && valid && sources ? { sources } : {}),
                              folder:
                                notebooks.find((item) => item.id === parentId)?.title ??
                                '笔记本已变化',
                              url: '',
                            };
                          })()
                        : step?.proposal.toolId === 'task.update' ||
                            step?.proposal.toolId === 'task.complete'
                          ? (() => {
                              if (windows.owner(b.sender)?.role !== 'assistant' && !isComposer(b))
                                return null;
                              const proposal = step.proposal,
                                args = proposal.arguments;
                              let text = '',
                                done = false,
                                valid = false;
                              try {
                                const grant = state?.grants.find(
                                  (g) => g.id === step.approval!.grantId,
                                );
                                const permitted = () => {
                                  if (
                                    !resolve(b) ||
                                    !grant ||
                                    grant.revoked ||
                                    (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                                    grant.revision !== step.approval!.grantRevision ||
                                    !grant.tools.includes('task.read') ||
                                    !grant.tools.includes(proposal.toolId) ||
                                    !grant.resources.some(
                                      (ref) =>
                                        ref.resourceType === 'task-item' &&
                                        ref.resourceId === args.resource.resourceId &&
                                        ref.resourceRevision === args.resource.resourceRevision,
                                    ) ||
                                    !grant.resources.some(
                                      (ref) =>
                                        ref.resourceType === 'task-list' &&
                                        ref.resourceId === args.notebookId &&
                                        ref.resourceRevision === args.expectedSnapshotRevision,
                                    )
                                  )
                                    throw Error('PERMISSION_DENIED');
                                  return true;
                                };
                                const selected = notebookService!.collaboration.readSelection(
                                    args.notebookId,
                                    [args.resource.resourceId],
                                    [],
                                    permitted,
                                  ),
                                  item = selected.tasks[0]!;
                                valid =
                                  selected.snapshotRevision === args.expectedSnapshotRevision &&
                                  item.revision === args.resource.resourceRevision;
                                if (valid) {
                                  text = item.text;
                                  done = item.done;
                                }
                              } catch {
                                /* 失效时不返回原文。 */
                              }
                              return {
                                id: step.approval!.id,
                                revision: step.approval!.revision,
                                kind:
                                  proposal.toolId === 'task.update'
                                    ? ('task-update' as const)
                                    : ('task-complete' as const),
                                title:
                                  proposal.toolId === 'task.update'
                                    ? '修改任务文本'
                                    : '切换任务完成状态',
                                content: 'text' in args ? args.text : text,
                                beforeTitle: '原任务',
                                beforeContent: text,
                                beforeDone: done,
                                afterDone: 'done' in args ? args.done : done,
                                valid,
                                folder:
                                  notebooks.find((item) => item.id === args.notebookId)?.title ??
                                  '笔记本已变化',
                                url: '',
                              };
                            })()
                          : step?.proposal.toolId === 'task.create'
                            ? {
                                id: step.approval!.id,
                                revision: step.approval!.revision,
                                kind: 'task' as const,
                                title: '新增任务（未完成）',
                                content: step.proposal.arguments.text,
                                url: '',
                                folder:
                                  notebooks.find(
                                    (item) =>
                                      item.id === step.proposal.arguments.resource.resourceId,
                                  )?.title ?? '笔记本已变化',
                                valid: notebooks.some(
                                  (item) =>
                                    item.id === step.proposal.arguments.resource.resourceId &&
                                    item.revision ===
                                      step.proposal.arguments.resource.resourceRevision,
                                ),
                              }
                            : step?.proposal.toolId === 'note.update'
                              ? (() => {
                                  const proposal = step.proposal;
                                  if (
                                    windows.owner(b.sender)?.role !== 'assistant' &&
                                    !isComposer(b)
                                  )
                                    return null;
                                  let beforeTitle = '',
                                    beforeContent = '',
                                    valid = false;
                                  try {
                                    const grant = state?.grants.find(
                                      (grant) => grant.id === step.approval!.grantId,
                                    );
                                    if (
                                      !grant ||
                                      grant.revoked ||
                                      (grant.expiresAt !== null && grant.expiresAt <= Date.now()) ||
                                      grant.revision !== step.approval!.grantRevision ||
                                      !grant.tools.includes('note.read') ||
                                      !grant.resources.some(
                                        (ref) =>
                                          ref.resourceType === 'note' &&
                                          ref.resourceId ===
                                            proposal.arguments.resource.resourceId &&
                                          ref.resourceRevision ===
                                            proposal.arguments.resource.resourceRevision,
                                      )
                                    )
                                      throw Error('PERMISSION_DENIED');
                                    if (
                                      !notes.some(
                                        (item) =>
                                          item.id === proposal.arguments.resource.resourceId &&
                                          item.revision ===
                                            proposal.arguments.resource.resourceRevision &&
                                          item.snapshotRevision ===
                                            proposal.arguments.expectedSnapshotRevision,
                                      )
                                    )
                                      throw Error('REVISION_CONFLICT');
                                    const before = notebookService!.readNote(
                                      proposal.arguments.notebookId,
                                      proposal.arguments.resource.resourceId,
                                      () => !!resolve(b),
                                    );
                                    valid =
                                      before.revision ===
                                        proposal.arguments.resource.resourceRevision &&
                                      notes.find(
                                        (item) =>
                                          item.id === proposal.arguments.resource.resourceId,
                                      )?.snapshotRevision ===
                                        proposal.arguments.expectedSnapshotRevision &&
                                      before.note.content.length <= 16000;
                                    if (valid) {
                                      beforeTitle = before.note.title;
                                      beforeContent = before.note.content;
                                    }
                                  } catch {
                                    /* 原版本不可用时只允许拒绝或停止。 */
                                  }
                                  return {
                                    id: step.approval!.id,
                                    revision: step.approval!.revision,
                                    kind: 'note-update' as const,
                                    title: proposal.arguments.title,
                                    content: proposal.arguments.content,
                                    url: '',
                                    folder:
                                      notebooks.find(
                                        (item) => item.id === proposal.arguments.notebookId,
                                      )?.title ?? '笔记本已变化',
                                    beforeTitle,
                                    beforeContent,
                                    valid,
                                  };
                                })()
                              : step?.proposal.toolId === 'note.create'
                                ? {
                                    id: step.approval!.id,
                                    revision: step.approval!.revision,
                                    kind: 'note' as const,
                                    valid: notebooks.some(
                                      (n) =>
                                        n.id === step.proposal.arguments.resource.resourceId &&
                                        n.revision ===
                                          step.proposal.arguments.resource.resourceRevision,
                                    ),
                                    title: step.proposal.arguments.title,
                                    content: step.proposal.arguments.content,
                                    url: '',
                                    folder:
                                      notebooks.find(
                                        (item) =>
                                          item.id === step.proposal.arguments.resource.resourceId,
                                      )?.title ?? '笔记本已变化',
                                  }
                                : step?.proposal.toolId === 'bookmark.create'
                                  ? {
                                      id: step.approval!.id,
                                      revision: step.approval!.revision,
                                      title: step.proposal.arguments.title,
                                      url: step.proposal.arguments.url,
                                      folder:
                                        ctx.bookmarkManager
                                          .list()
                                          .find(
                                            (f) =>
                                              f.id === step.proposal.arguments.resource.resourceId,
                                          )
                                          ?.title.slice(0, 512) ?? '文件夹已变化',
                                    }
                                  : step?.proposal.toolId.startsWith('web.') && step.approval
                                    ? (() => {
                                        if (
                                          windows.owner(b.sender)?.role !== 'assistant' &&
                                          !isComposer(b)
                                        )
                                          return null;
                                        const p = step.proposal as WebWriteProposal;
                                        const approval = step.approval;
                                        const live = pages.document(
                                          p.arguments.resource.resourceId,
                                        );
                                        const webDetails: WebApprovalSummary =
                                          approval.webContext ?? {
                                            version: 1,
                                            toolId: p.toolId,
                                            action: webApprovalActionOf(p.toolId),
                                            risk: {
                                              level:
                                                p.toolId === 'web.upload' ||
                                                p.toolId === 'web.submitApproved' ||
                                                p.toolId === 'web.cdp'
                                                  ? 'H'
                                                  : 'W',
                                              reasons: ['unknown-effect'],
                                            },
                                            tabId: p.arguments.resource.resourceId,
                                            origin: live?.origin ?? 'https://invalid.invalid',
                                            documentRevision:
                                              live?.documentRevision ?? `missing-${step.id}`,
                                            pageTitle: '页面上下文不可用',
                                          };
                                        const grant = state?.grants.find(
                                          (g) => g.id === approval.grantId,
                                        );
                                        const valid =
                                          !!grant &&
                                          !grant.revoked &&
                                          (grant.expiresAt === null ||
                                            grant.expiresAt > Date.now()) &&
                                          grant.revision === approval.grantRevision &&
                                          grant.tools.includes(p.toolId) &&
                                          grant.resources.some(
                                            (ref) =>
                                              JSON.stringify(ref) ===
                                              JSON.stringify(p.arguments.resource),
                                          ) &&
                                          !!approval.contextDigest &&
                                          !!approval.webContext &&
                                          !!live &&
                                          live.origin === webDetails.origin &&
                                          live.documentRevision === webDetails.documentRevision;
                                        return {
                                          id: approval.id,
                                          revision: approval.revision,
                                          kind: 'web' as const,
                                          title: webApprovalTitleOf(webDetails.action),
                                          content: '',
                                          folder: '网页',
                                          url: webDetails.origin,
                                          valid,
                                          webDetails,
                                          ...(approval.contextDigest
                                            ? {
                                                contextDigestShort: approval.contextDigest.slice(
                                                  0,
                                                  8,
                                                ),
                                              }
                                            : {}),
                                        };
                                      })()
                                    : null,
          };
        }),
      ),
      recoverable,
    };
    if (!resolve(b)) throw Error('PERMISSION_DENIED');
    if (b.group.inputRequest && isComposer(b)) {
      const request = b.group.inputRequest;
      result.inputRequest = {
        id: request.id,
        kind: request.kind,
        goal: request.goal,
        policyRevision: request.policyRevision,
        ...(request.targetId ? { targetId: request.targetId } : {}),
      };
    }
    result.policy = b.group.policy.snapshot();
    result.policyCatalog = policyCatalog(result, tab ? String(tab.id) : undefined);
    return result;
  };
  const createInput = (
    b: ReturnType<typeof bind>,
    kind: EryaDialogueRequest['kind'],
    goal: string,
    taskKey: string,
    targetId?: string,
  ) => {
    if (kind !== 'bookmark') throw Error('VALIDATION');
    const policy = b.group.policy.snapshot();
    if (policy.config.mode === 'chat' || policy.config.mode === 'read')
      throw Error('PERMISSION_DENIED');
    b.group.inputRequest = {
      id: randomUUID(),
      kind,
      goal,
      taskKey,
      policyRevision: policy.revision,
      modelRevision: models.read()?.revision,
      ...(targetId ? { targetId } : {}),
    };
    return {
      status: 'needs_input',
      requestId: b.group.inputRequest.id,
      message: '已在对话中展示选择卡，等待用户选择，不要声称操作已完成。',
    };
  };
  const launchWebCdpTask = async (
    b: ReturnType<typeof bind>,
    taskKey: string,
    ref: EryaResourceRef,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal: AbortSignal,
  ) => {
    if (ref.resourceType !== 'tab') throw Error('VALIDATION');
    const revision = b.group.policy.revision();
    b.group.policy.check([ref], true);
    b.group.policy.check([webDebugRef(ref)], true);
    if (!b.group.policy.live(revision) || !resolve(b)) throw Error('REVISION_CONFLICT');
    b.group.session ??= await (b.group.opening ??= openSession(b));
    const s = b.group.session;
    const ui = s.runtime.bindUi(b);
    const envelope = (payload: unknown) => ({
      schemaVersion: 1 as const,
      requestId: randomUUID(),
      workspaceId: b.owner.workspaceId,
      payload,
    });
    const key = taskKey || randomUUID();
    const task = await s.command(async (r) => {
      if (signal.aborted) throw Error('CANCELLED');
      const grant = r.createGrant(
        ui,
        envelope({
          level: 'L2',
          tools: ['web.cdp'],
          resources: [ref],
          maxToolCalls: 1,
          expiresAt: Date.now() + 600000,
          idempotencyKey: key + '-grant',
        }),
      );
      let created = r.createTask(
        ui,
        envelope({
          goal: `执行通用 CDP 命令 ${method}`,
          contextRefs: [ref],
          grantIds: [grant.grantId],
          budget: { maxToolCalls: 1, maxModelCalls: 1 },
          idempotencyKey: key,
          presetPlan: [
            {
              toolId: 'web.cdp',
              toolVersion: 1,
              arguments: { resource: ref, method, params, timeoutMs },
            },
          ],
        }),
      );
      b.group.autoTasks.add(created.id);
      b.group.policy.bindTask(created.id);
      created = await r.plan(ui, created.id, created.revision);
      if (created.state === 'running') created = await r.runNext(ui, created.id, created.revision);
      return created;
    });
    await windows.show(b.parentId);
    return task;
  };

  const dispatchProject = async (
    b: ReturnType<typeof bind>,
    event: IpcMainInvokeEvent,
    taskKey: string,
    goal: string,
    ref: EryaResourceRef,
    input: EryaDialogueInput = {},
    modelRevision?: string,
    canvasMode?: 'layout' | 'summary',
    parentKey = taskKey,
  ) => {
    const revision = b.group.policy.revision();
    b.group.policy.check([ref], true);
    const snapshot = await data(b),
      type = ref.resourceType;
    if (!b.group.policy.live(revision) || !resolve(b)) throw Error('REVISION_CONFLICT');
    const targetKinds = {
      'mail-account': 'mail-account',
      'mail-message': 'mail-message',
      'mail-draft': 'mail-draft',
      calendar: 'calendar',
      'notebook-collection': 'notebook-create',
      'notebook-name': 'notebook-rename',
      notebook: 'notebook',
      note: 'note',
      'task-list': 'tasks',
      'task-item': 'task-item',
      canvas: 'canvas',
      sticky: 'sticky',
    } as const;
    if (type === 'tab') {
      const cdp = input.cdp;
      if (!cdp) throw Error('VALIDATION');
      await launchWebCdpTask(
        b,
        taskKey,
        ref,
        cdp.method,
        cdp.params ?? {},
        cdp.timeoutMs ?? 5000,
        new AbortController().signal,
      );
      return eryaPreviewResultSchema.parse({ ok: true, data: await data(b) });
    }
    const targetKind =
      type === 'canvas' && canvasMode
        ? canvasMode === 'layout'
          ? ('canvas-layout' as const)
          : ('canvas-summary' as const)
        : type in targetKinds
          ? targetKinds[type as keyof typeof targetKinds]
          : undefined;
    const child =
      type === 'note'
        ? snapshot.notes?.find((n) => n.id === ref.resourceId)
        : type === 'task-item'
          ? snapshot.taskItems?.find((n) => n.id === ref.resourceId)
          : type === 'sticky'
            ? snapshot.stickies?.find((n) => n.id === ref.resourceId)
            : undefined;
    const stickySelection = canvasMode
      ? input.sourceIds?.map((id) => {
          const item = snapshot.stickies?.find(
            (n) => n.id === id && n.notebookId === ref.resourceId && !n.media,
          );
          if (!item) throw Error('PERMISSION_DENIED');
          const resource: EryaResourceRef = {
            resourceType: 'sticky',
            resourceId: id,
            resourceRevision: item.revision,
            scope: 'profile',
          };
          b.group.policy.check([resource], true);
          return resource;
        })
      : undefined;
    if (
      canvasMode &&
      (!stickySelection || stickySelection.length < 2 || stickySelection.length > 4)
    )
      throw Error('VALIDATION');
    if (type === 'calendar' && !input.calendarRange) throw Error('VALIDATION');
    const owned = { sender: event.sender, senderFrame: event.senderFrame } as IpcMainInvokeEvent;
    internalEvents.set(owned, parentKey);
    return handle(owned, {
      action: 'send',
      policyRevision: b.group.policy.revision(),
      workspaceId: b.owner.workspaceId,
      goal,
      folderId: ref.resourceId,
      folderRevision: ref.resourceRevision,
      pageRevision: snapshot.page?.revision ?? 'none',
      modelRevision,
      idempotencyKey: taskKey,
      consent: true,
      ...(targetKind ? { targetKind } : {}),
      ...(child
        ? { notebookId: child.notebookId, noteSnapshotRevision: child.snapshotRevision }
        : {}),
      ...(type === 'note' ? { noteConsent: true } : {}),
      ...(type === 'task-item' ? { taskConsent: true } : {}),
      ...(type === 'sticky' || canvasMode ? { stickyConsent: true } : {}),
      ...(stickySelection ? { stickySelection } : {}),
      ...(type.startsWith('mail-') ? { mailConsent: true } : {}),
      ...(type === 'calendar' ? { calendarConsent: true, calendarRange: input.calendarRange } : {}),
    });
  };
  const buildChatOptions = async (
    b: ReturnType<typeof bind>,
    event: IpcMainInvokeEvent,
    req: Extract<EryaPreviewRequest, { action: 'chat.send' }>,
  ): Promise<EryaChatOptions> => {
    const policy = b.group.policy,
      revision = req.policyRevision!,
      mode = policy.snapshot().config.mode;
    const taskKey = internalEvents.get(event) ?? req.idempotencyKey;
    const live = () => !!resolve(b) && policy.live(revision);
    const index = async () => {
      const snapshot = await data(b);
      if (!live()) throw Error('PERMISSION_DENIED');
      const selected = policy.snapshot().config.resources;
      const projects = policy.snapshot().config.projects;
      return (snapshot.policyCatalog ?? []).filter(
        (c) =>
          selected.some((r) => samePolicyResource(r, c.resource)) ||
          projectCovers(projects, c.resource),
      );
    };
    const catalog = mode === 'chat' ? [] : await index();
    const memo = new Map<string, string>();
    return {
      historyKey: revision + ':' + req.modelRevision,
      context: JSON.stringify(catalog.slice(0, 30)),
      tools: eryaChatTools(mode, true),
      beforeModel: () => {
        if (!live()) throw Error('PERMISSION_DENIED');
        policy.outbound(models.read()!.settings.endpoint, revision);
      },
      execute: async (name, raw, signal): Promise<string> => {
        if (!live() || signal.aborted) throw Error('PERMISSION_DENIED');
        if (name === 'search_web') {
          if (!policy.snapshot().config.allowOutbound) throw Error('OUTBOUND_DENIED');
          const args = chatToolArgs.search_web.parse(raw);
          assertEryaOutboundSafe(args.query);
          policy.consumeTool();
          const results = await searchEryaWeb(args.query, signal);
          if (!live()) throw Error('PERMISSION_DENIED');
          return JSON.stringify({ query: args.query, results });
        }
        if (mode === 'chat') throw Error('PERMISSION_DENIED');
        if (name === 'web_cdp') {
          if (!['autonomous', 'full'].includes(mode)) throw Error('PERMISSION_DENIED');
          const args = chatToolArgs.web_cdp.parse(raw);
          const entries = await index();
          const entry = entries.find(
            (c) => c.resource.resourceType === 'tab' && c.resource.resourceId === args.resourceId,
          );
          if (!entry) throw Error('PERMISSION_DENIED');
          policy.check([entry.resource], true);
          policy.consumeTool();
          const task = await launchWebCdpTask(
            b,
            taskKey,
            entry.resource,
            args.method,
            args.params ?? {},
            args.timeoutMs ?? 5000,
            signal,
          );
          return JSON.stringify({
            status: 'awaiting_approval',
            taskId: task.id,
            approvalId: task.steps[0]?.approval?.id,
            message: '已生成高风险 CDP 审批卡，等待用户逐次确认；未确认前不执行。',
          });
        }
        if (name === 'request_project_input') {
          const args = chatToolArgs.request_project_input.parse(raw);
          policy.consumeTool();
          if (args.kind !== 'bookmark')
            return JSON.stringify({
              status: 'needs_clarification',
              message:
                '该项目已经授权。直接调用领域工具，信息不明确时用文字追问，不要请求再次授权。',
            });
          return JSON.stringify(createInput(b, args.kind, args.goal, taskKey, args.targetId));
        }
        if (name === 'mail_workflow') {
          if (!['autonomous', 'full'].includes(mode)) throw Error('PERMISSION_DENIED');
          const args = chatToolArgs.mail_workflow.parse(raw),
            entries = await index();
          const pick = (type: string, id?: string) => {
            const items = entries.filter(
              (c) => c.resource.resourceType === type && (!id || c.resource.resourceId === id),
            );
            return items.length === 1 ? items[0]!.resource : undefined;
          };
          const source = pick('mail-message', args.sourceId),
            notebook = pick('notebook', args.notebookId),
            calendar = pick('calendar', args.calendarId);
          if (!source || !notebook || !calendar)
            return JSON.stringify({
              status: 'needs_clarification',
              message: '项目已授权，请用文字明确邮件来源、目标笔记本和日历；无需重复授权。',
            });
          const tasks = pick('task-list', notebook.resourceId);
          if (!tasks) throw Error('PERMISSION_DENIED');
          policy.check([source, notebook, tasks, calendar], true);
          const key = policyHash({ workflow: args });
          if (memo.has(key)) return memo.get(key)!;
          const snapshot = await data(b),
            owned = { sender: event.sender, senderFrame: event.senderFrame } as IpcMainInvokeEvent;
          internalEvents.set(owned, taskKey);
          const priorFlows = new Set(snapshot.workflows?.map((f) => f.id)),
            priorTasks = new Set(snapshot.tasks.map((t) => t.id));
          let result = await handle(owned, {
            action: 'workflow.start',
            workspaceId: b.owner.workspaceId,
            policyRevision: revision,
            consent: true,
            input: {
              idempotencyKey: randomUUID(),
              source,
              notebookId: notebook.resourceId,
              calendarId: calendar.resourceId,
              calendarRange: args.calendarRange ?? {
                startAt: new Date().toISOString(),
                endAt: new Date(Date.now() + 30 * 86400000).toISOString(),
              },
              goal: args.goal,
              modelRevision: req.modelRevision!,
              pageRevision: snapshot.page?.revision ?? 'none',
            },
          });
          const flowId = result.ok
            ? result.data.workflows?.find((f) => !priorFlows.has(f.id))?.id
            : undefined;
          for (let i = 0; i < 2 && result.ok; i++) {
            const flow = result.data.workflows?.find(
              (f) => f.id === flowId && f.status === 'active',
            );
            if (!flow || flow.stages[flow.index]?.status !== 'verified') break;
            result = await handle(owned, {
              action: 'workflow.next',
              workspaceId: b.owner.workspaceId,
              policyRevision: revision,
              workflowId: flow.id,
              expectedRevision: flow.revision,
            });
          }
          const output = JSON.stringify(
            result.ok
              ? {
                  workflows: result.data.workflows?.filter((f) => f.id === flowId),
                  tasks: result.data.tasks.filter((t) => !priorTasks.has(t.id)),
                }
              : { error: result.code },
          );
          memo.set(key, output);
          return output;
        }
        if (name === 'list_projects') {
          const args = chatToolArgs.list_projects.parse(raw);
          policy.consumeTool();
          return JSON.stringify((await index()).slice(args.offset, args.offset + 30));
        }
        if (name !== 'read_project' && name !== 'operate_project') throw Error('PERMISSION_DENIED');
        const args =
          name === 'read_project'
            ? chatToolArgs.read_project.parse(raw)
            : chatToolArgs.operate_project.parse(raw);
        const entry = (await index()).find(
          (c) =>
            c.resource.resourceType === args.resourceType &&
            c.resource.resourceId === args.resourceId,
        );
        if (!entry) throw Error('PERMISSION_DENIED');
        policy.check([entry.resource], name === 'operate_project');
        b.group.session ??= await (b.group.opening ??= openSession(b));
        if (name === 'read_project') {
          const range = args.calendarRange ?? {
            startAt: new Date().toISOString(),
            endAt: new Date(Date.now() + 30 * 86400000).toISOString(),
          };
          policy.consumeTool();
          const result = await b.group.readResource!(entry.resource, signal, live, range);
          if (!live()) throw Error('PERMISSION_DENIED');
          return result;
        }
        const op = chatToolArgs.operate_project.parse(raw);
        if (entry.resource.resourceType === 'calendar' && !op.calendarRange)
          return JSON.stringify({
            status: 'needs_clarification',
            message:
              '项目已授权，请根据用户需求提供日程日期参数；日期不明确时用文字询问具体日期，无需额外授权。',
          });
        const canvasMode = op.canvasMode;
        const snapshot = await data(b);
        const sourceIds =
          op.sourceIds ??
          (canvasMode
            ? (await index())
                .filter(
                  (c) =>
                    c.resource.resourceType === 'sticky' &&
                    snapshot.stickies?.some(
                      (item) =>
                        item.id === c.resource.resourceId &&
                        item.notebookId === op.resourceId &&
                        !item.media,
                    ),
                )
                .map((c) => c.resource.resourceId)
            : undefined);
        if (canvasMode && entry.resource.resourceType !== 'canvas') throw Error('VALIDATION');
        if (canvasMode && (!sourceIds || sourceIds.length < 2 || sourceIds.length > 4))
          return JSON.stringify({
            status: 'needs_clarification',
            message: '项目已经授权；请用文字明确本次处理哪2–4张便签，不能超出单批影响限额。',
          });
        const key = policyHash(op);
        if (memo.has(key)) return memo.get(key)!;
        const before = new Set((await data(b)).tasks.map((t) => t.id));
        const result = await dispatchProject(
          b,
          event,
          randomUUID(),
          op.goal,
          entry.resource,
          { calendarRange: op.calendarRange, sourceIds, ...(op.cdp ? { cdp: op.cdp } : {}) },
          req.modelRevision,
          canvasMode,
          taskKey,
        );
        const output = JSON.stringify(
          result.ok
            ? {
                tasks: result.data.tasks.filter((t) => !before.has(t.id)),
                review: result.data.policy?.review,
              }
            : { error: result.code },
        );
        memo.set(key, output);
        return output;
      },
    };
  };
  const handle = async (
    event: IpcMainInvokeEvent,
    raw: unknown,
  ): Promise<z.infer<typeof eryaPreviewResultSchema>> => {
    try {
      if (Buffer.byteLength(JSON.stringify(raw)) > 30 * 1024 * 1024) throw Error('VALIDATION');
      const checkedRequest = eryaPreviewRequestSchema.safeParse(raw);
      if (!checkedRequest.success) throw Error('VALIDATION');
      const req = checkedRequest.data,
        b = bind(event);
      if (
        req.action !== 'chat.send' &&
        req.action !== 'memory.restore' &&
        req.action !== 'providers.save' &&
        req.action !== 'policy.set' &&
        Buffer.byteLength(JSON.stringify(raw)) > 65536
      )
        throw Error('VALIDATION');
      if ('workspaceId' in req && req.workspaceId !== b.owner.workspaceId)
        throw Error('PERMISSION_DENIED');
      if (
        req.action === 'memory.export' ||
        req.action === 'memory.restore' ||
        req.action === 'memory.startFresh'
      ) {
        if (!canManageSettings(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        if (req.action === 'memory.export')
          return eryaPreviewResultSchema.parse({
            ok: true,
            data: {
              ...(await data(b)),
              memoryBackup: memories.backup(b.owner.workspaceId, profile()),
            },
          });
        if (req.action === 'memory.restore')
          memories.restore(b.owner.workspaceId, req.expectedRevision, req.backup, profile());
        else memories.startFresh(b.owner.workspaceId);
        for (const g of groups.values())
          if (g.workspaceId === b.owner.workspaceId) {
            g.memorySelection = undefined;
            g.memoryEpoch = (g.memoryEpoch ?? 0) + 1;
            g.gate.invalidate();
          }
      }
      if (req.action === 'memory.select') {
        if (!canManageSettings(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        memories.select(b.owner.workspaceId, req.selection);
        b.group.gate.invalidate();
        b.group.memorySelection = req.selection.ids.length ? req.selection : undefined;
        b.group.memoryEpoch = (b.group.memoryEpoch ?? 0) + 1;
      }
      if (
        req.action === 'memory.save' ||
        req.action === 'memory.delete' ||
        req.action === 'memory.correct'
      ) {
        if (!canManageSettings(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        memories.change(
          b.owner.workspaceId,
          req.expectedRevision,
          req.action === 'memory.delete'
            ? { id: req.memoryId }
            : {
                content: req.content,
                expiresAt: req.expiresAt,
                ...(req.action === 'memory.correct' ? { id: req.memoryId } : {}),
              },
        );
        for (const g of groups.values())
          if (g.workspaceId === b.owner.workspaceId) {
            g.memorySelection = undefined;
            g.memoryEpoch = (g.memoryEpoch ?? 0) + 1;
            g.gate.invalidate();
          }
      }
      if (req.action === 'policy.set') {
        if (windows.owner(b.sender)) throw Error('PERMISSION_DENIED');
        const snapshot = await data(b);
        b.group.policy.update(
          req.config,
          req.expectedRevision,
          snapshot.policyCatalog ?? [],
          models.read()?.settings.endpoint ?? null,
        );
        b.group.gate.invalidate();
        b.group.chat?.abort();
        b.group.session?.runtime.abortAll();
        b.group.autoTasks.clear();
        b.group.inputRequest = undefined;
      }
      if (req.action === 'dialogue.prepare') {
        if (!isComposer(b)) throw Error('PERMISSION_DENIED');
        if (b.group.chat?.busy || b.group.inputSubmitting) throw Error('STATE');
        if (req.kind !== 'bookmark') throw Error('VALIDATION');
        if (req.localOnly && (req.kind !== 'bookmark' || !supportedGoal(req.goal)))
          throw Error('UNSUPPORTED_GOAL');
        const mode = b.group.policy.snapshot().config.mode;
        if (mode === 'chat' || mode === 'read') throw Error('PERMISSION_DENIED');
        const key = b.group.inputRequest?.taskKey ?? randomUUID();
        b.group.policy.begin(key);
        createInput(b, req.kind, req.goal, key);
        if (req.localOnly) b.group.inputRequest!.modelRevision = undefined;
      }
      if (req.action === 'dialogue.cancel') {
        if (b.group.inputSubmitting) throw Error('STATE');
        if (!isComposer(b) || b.group.inputRequest?.id !== req.requestId)
          throw Error('PERMISSION_DENIED');
        b.group.inputRequest = undefined;
        b.group.chat?.abort();
      }
      if (req.action === 'dialogue.submit') {
        if (!isComposer(b) || b.group.chat?.busy || b.group.inputSubmitting) throw Error('STATE');
        const pending = b.group.inputRequest;
        if (pending?.id !== req.requestId || pending.policyRevision !== b.group.policy.revision())
          throw Error('REVISION_CONFLICT');
        if (pending.modelRevision && pending.modelRevision !== models.read()?.revision)
          throw Error('REVISION_CONFLICT');
        b.group.inputSubmitting = true;
        try {
          b.group.policy.begin(pending.taskKey);
          const snapshot = await data(b),
            selected = b.group.policy.snapshot().config.resources;
          if (
            !b.group.policy.live(pending.policyRevision) ||
            b.group.inputRequest?.id !== pending.id
          )
            throw Error('REVISION_CONFLICT');
          if (pending.kind !== 'bookmark') throw Error('VALIDATION');
          const entry = snapshot.policyCatalog?.find(
            (c) =>
              c.resource.resourceType === 'bookmark-folder' &&
              c.resource.resourceId === req.input.targetId &&
              (selected.some((r) => samePolicyResource(r, c.resource)) ||
                projectCovers(b.group.policy.snapshot().config.projects, c.resource)),
          );
          if (!entry || (pending.targetId && pending.targetId !== entry.resource.resourceId))
            throw Error('PERMISSION_DENIED');
          const result = await dispatchProject(
            b,
            event,
            pending.id,
            pending.goal,
            entry.resource,
            {},
            pending.modelRevision,
            undefined,
            pending.taskKey,
          );
          if (result.ok) {
            b.group.inputRequest = undefined;
            return { ok: true, data: await data(b) };
          }
          return result;
        } finally {
          b.group.inputSubmitting = false;
        }
      }
      if (req.action === 'chat.session.create' || req.action === 'chat.session.select') {
        if (!isComposer(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        if (chatBusy(b)) throw Error('STATE');
        b.group.chatSessionMutating = true;
        try {
          const chat = await ensureChat(b);
          if (req.action === 'chat.session.create') await chat.createSession();
          else await chat.selectSession(req.chatSessionId);
          return { ok: true, data: await data(b) };
        } finally {
          b.group.chatSessionMutating = false;
        }
      }
      if (req.action === 'chat.session.delete' || req.action === 'chat.session.pin') {
        if (!isComposer(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        if (chatBusy(b) || b.group.chat?.busy || b.group.gate.pending) throw Error('STATE');
        b.group.chatSessionMutating = true;
        try {
          const chat = await ensureChat(b);
          if (req.action === 'chat.session.delete') await chat.deleteSession(req.chatSessionId);
          else await chat.pinSession(req.chatSessionId, req.pinned);
          return { ok: true, data: await data(b) };
        } finally {
          b.group.chatSessionMutating = false;
        }
      }
      if (req.action === 'chat.message.delete') {
        if (!isComposer(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        if (chatBusy(b) || b.group.chat?.busy || b.group.gate.pending) throw Error('STATE');
        b.group.chatSessionMutating = true;
        try {
          const chat = await ensureChat(b);
          if (req.chatSessionId && req.chatSessionId !== chat.activeSessionId)
            await chat.selectSession(req.chatSessionId);
          await chat.deleteMessage(req.messageId, req.chatSessionId);
          return { ok: true, data: await data(b) };
        } finally {
          b.group.chatSessionMutating = false;
        }
      }
      if (req.action === 'chat.send') {
        if (b.group.inputSubmitting && !internalEvents.has(event)) throw Error('STATE');
        if (windows.owner(b.sender)) throw Error('PERMISSION_DENIED');
        if (!internalEvents.has(event) && chatBusy(b)) throw Error('STATE');
        if (b.group.chat?.busy || b.group.gate.pending) throw Error('STATE');
        const continuationKey =
          b.group.inputRequest?.taskKey ?? internalEvents.get(event) ?? req.idempotencyKey;
        if ((req.localOnly || !models.read()) && req.attachments?.length)
          throw Error('MODEL_NOT_CONFIGURED');
        if (req.localOnly || !models.read()) {
          if (!req.policyRevision || req.policyRevision !== b.group.policy.revision())
            throw Error('REVISION_CONFLICT');
          if (!supportedGoal(req.prompt))
            throw Error(
              req.localOnly && models.read() ? 'UNSUPPORTED_GOAL' : 'MODEL_NOT_CONFIGURED',
            );
          b.group.policy.begin(continuationKey);
          const snapshot = await data(b),
            selected = b.group.policy.snapshot().config.resources,
            projects = b.group.policy.snapshot().config.projects;
          const folders = snapshot.policyCatalog!.filter(
            (c) =>
              c.resource.resourceType === 'bookmark-folder' &&
              (selected.some((r) => samePolicyResource(r, c.resource)) ||
                projectCovers(projects, c.resource)),
          );
          if (
            !folders.length ||
            !snapshot.policyCatalog!.some(
              (c) =>
                c.resource.resourceType === 'tab' &&
                (selected.some((r) => samePolicyResource(r, c.resource)) ||
                  projectCovers(projects, c.resource)),
            )
          )
            throw Error('PERMISSION_DENIED');
          b.group.policy.check(
            folders.map((c) => c.resource),
            true,
          );
          if (folders.length > 1) {
            createInput(b, 'bookmark', req.prompt, continuationKey);
            b.group.inputRequest!.modelRevision = undefined;
            return { ok: true, data: await data(b) };
          }
          const result = await dispatchProject(
            b,
            event,
            req.idempotencyKey,
            req.prompt,
            folders[0]!.resource,
            {},
            undefined,
            undefined,
            continuationKey,
          );
          return result;
        }
        if (models.read()?.revision !== req.modelRevision) throw Error('REVISION_CONFLICT');
        b.group.inputRequest = undefined;
        if (internalEvents.get(event) !== continuationKey)
          internalEvents.set(event, continuationKey);
        b.group.chatSending = true;
        try {
          const chat = await ensureChat(b);
          if (req.chatSessionId && req.chatSessionId !== chat.activeSessionId)
            await chat.selectSession(req.chatSessionId);
          await windows.show(b.parentId);
          if (chat.busy || b.group.gate.pending) throw Error('STATE');
          if (models.read()?.revision !== req.modelRevision) throw Error('REVISION_CONFLICT');
          if (req.policyRevision && req.policyRevision !== b.group.policy.revision())
            throw Error('REVISION_CONFLICT');
          b.group.policy.begin(continuationKey);
          b.group.policy.outbound(
            models.read()!.settings.endpoint,
            req.policyRevision ?? b.group.policy.revision(),
            false,
          );
          const options = req.policyRevision ? await buildChatOptions(b, event, req) : undefined;
          await chat.start(
            req.prompt,
            req.idempotencyKey,
            () => !!resolve(b) && (!req.policyRevision || b.group.policy.live(req.policyRevision)),
            options,
            req.attachments,
          );
          b.group.latestInteraction = 'chat';
        } finally {
          b.group.chatSending = false;
        }
      }
      if (req.action === 'chat.ask') {
        // 右键「问二丫」：仅主进程内部入口可发起（以地址栏悬浮层为发送方）；
        // 渲染层直接调用、回复气泡来源或非输入区来源一律拒绝。
        if (!internalEvents.has(event) || windows.owner(b.sender) || !isComposer(b))
          throw Error('PERMISSION_DENIED');
        if (chatBusy(b) || b.group.chat?.busy || b.group.gate.pending) throw Error('STATE');
        const config = models.read();
        if (!config) throw Error('MODEL_NOT_CONFIGURED');
        b.group.inputRequest = undefined;
        b.group.chatSending = true;
        try {
          const chat = await ensureChat(b);
          await windows.show(b.parentId);
          if (chat.busy || b.group.gate.pending) throw Error('STATE');
          if (models.read()?.revision !== config.revision) throw Error('REVISION_CONFLICT');
          b.group.policy.begin(req.idempotencyKey);
          b.group.policy.outbound(config.settings.endpoint, b.group.policy.revision(), false);
          // 问答形态：问答专用系统提示词、无工具、独立问答轨道；仍经逐次外发确认门。
          await chat.start(
            req.prompt,
            req.idempotencyKey,
            () => !!resolve(b),
            undefined,
            [],
            'ask',
          );
          b.group.latestInteraction = 'chat';
        } finally {
          b.group.chatSending = false;
        }
      }
      if (req.action === 'bubble.resize') {
        if (!windows.owner(b.sender) || !resolve(b)) throw Error('PERMISSION_DENIED');
        windows.resize(b.sender, req.width, req.height);
      }
      if (req.action === 'model.select') {
        if (!isComposer(b) || !resolve(b)) throw Error('PERMISSION_DENIED');
        if (b.group.chat?.busy || b.group.gate.pending) throw Error('STATE');
        const catalog = models.catalog();
        if (catalog.revision !== req.expectedRevision) throw Error('REVISION_CONFLICT');
        const provider = catalog.config.providers.find((p) => p.id === req.providerId);
        const key =
          provider?.keys.find((k) => k.id === catalog.config.selection?.keyId && k.hasCredential) ??
          provider?.keys.find((k) => k.hasCredential);
        if (
          !provider ||
          !key ||
          !provider.models.some((m) => m.id === req.modelId && m.model.trim())
        )
          throw Error('MODEL_NOT_CONFIGURED');
        for (const g of groups.values()) g.gate.invalidate();
        await models.saveCatalog(
          {
            ...catalog.config,
            selection: { providerId: provider.id, modelId: req.modelId, keyId: key.id },
          },
          [],
          req.expectedRevision,
          () => !!resolve(b),
        );
      }
      if (req.action === 'providers.save') {
        if (
          ctx.windowManager.getWindow(b.parentId)?.browserWindow.webContents !== b.sender ||
          !resolve(b)
        )
          throw Error('PERMISSION_DENIED');
        for (const g of groups.values()) g.gate.invalidate();
        const saved = await models.saveCatalog(
          req.config,
          req.credentials,
          req.expectedRevision,
          () => !!resolve(b),
        );
        const snapshot = await data(b);
        if (snapshot.providers?.revision !== saved.revision) throw Error('REVISION_CONFLICT');
        return eryaPreviewResultSchema.parse({ ok: true, data: snapshot });
      }
      if (req.action === 'model.save' || req.action === 'outbound.decide') {
        if (
          (req.action === 'model.save' && !canManageSettings(b)) ||
          (req.action === 'outbound.decide' &&
            windows.owner(b.sender)?.role !== 'assistant' &&
            !isComposer(b))
        )
          throw Error('PERMISSION_DENIED');
        if (req.action === 'outbound.decide')
          b.group.gate.decide(req.ticketId, req.payloadHash, req.approve);
        else {
          for (const g of groups.values()) g.gate.invalidate();
          await models.save(req.settings, req.credential, req.expectedRevision, () => !!resolve(b));
          if (!resolve(b)) throw Error('PERMISSION_DENIED');
        }
      }
      if (req.action === 'hide') windows.hide(b.parentId);
      if (req.action === 'show') await windows.show(b.parentId);
      if (req.action === 'claim') {
        if (
          b.group.session?.read((r) =>
            r
              .exportState()
              .tasks.some((t) => !['completed', 'cancelled', 'failed'].includes(t.state)),
          )
        )
          throw Error('STATE');
        const result = await (
          await worker()
        ).recovery({
          action: 'recovery.claim',
          owner: b.owner,
          sessionId: req.sessionId,
          expectedRevision: req.expectedRevision,
        });
        if (!result.claimed) throw Error('OUTCOME_UNKNOWN');
        b.group.session = await openSession(b, result.claimed.sessionId);
        await windows.show(b.parentId);
      }
      if (req.action === 'mail.refreshSources') {
        const candidate = (await data(b)).policyCatalog?.find(
          (c) =>
            c.resource.resourceType === 'mail-account' && c.resource.resourceId === req.accountId,
        );
        if (!candidate) throw Error('PERMISSION_DENIED');
        b.group.policy.check([candidate.resource]);
        if (!canManageSettings(b) || !ctx.mailManager || !mailCatalog)
          throw Error('PERMISSION_DENIED');
        mailCatalog.account(req.accountId);
        await ctx.mailManager.refreshCollaborationReferences(req.accountId, req.folder);
        if (!resolve(b)) throw Error('PERMISSION_DENIED');
      }
      if (req.action === 'source.close') b.group.sourceView = undefined;
      if (req.action === 'source.open') {
        if (!mailCatalog) throw Error('PERMISSION_DENIED');
        b.group.sourceView = undefined;
        try {
          const ref = {
            resourceType: 'mail-message' as const,
            scope: 'profile' as const,
            resourceId: req.sourceId,
            resourceRevision: mailCatalog.revision('mail-message', req.sourceId),
          };
          b.group.policy.check([ref]);
          const source = await mailCatalog.readSource(ref, new AbortController().signal);
          if (!resolve(b)) throw Error('PERMISSION_DENIED');
          b.group.sourceView = {
            sourceId: req.sourceId,
            valid: true,
            subject: source.subject,
            from: source.from,
            text: source.text,
            verifiedAt: source.verifiedAt,
          };
        } catch {
          b.group.sourceView = { sourceId: req.sourceId, valid: false };
        }
        await windows.show(b.parentId);
      }
      if (
        req.action === 'workflow.start' ||
        req.action === 'workflow.next' ||
        req.action === 'workflow.retry' ||
        req.action === 'workflow.cancel'
      ) {
        if (!mailCatalog) throw Error('PERMISSION_DENIED');
        syncWorkflows(b);
        if (req.action === 'workflow.start') {
          b.group.policy.check([req.input.source]);
          mailCatalog.check(req.input.source);
          if (
            models.read()?.revision !== req.input.modelRevision ||
            !availableNotebooks().some((n) => n.id === req.input.notebookId) ||
            !calendarCatalog.listCalendarTargets().some((c) => c.id === req.input.calendarId)
          )
            throw Error('REVISION_CONFLICT');
          const tab = active(b.parentId);
          const revision = tab ? pages.resource(String(tab.id))?.ref.resourceRevision : undefined;
          if ((revision ?? 'none') !== req.input.pageRevision || (!revision && !req.policyRevision))
            throw Error('REVISION_CONFLICT');
        }
        let record =
          req.action === 'workflow.start'
            ? workflowStore.create(b.owner, req.input)
            : workflowStore.get(b.owner, req.workflowId);
        if (req.action !== 'workflow.start' && record.revision !== req.expectedRevision)
          throw Error('REVISION_CONFLICT');
        if (req.action === 'workflow.cancel') {
          const stage = record.stages[record.index],
            session = b.group.session;
          const task = session?.read((r) =>
            r
              .exportState()
              .tasks.find(
                (t) => t.input.workflowId === record.id && t.input.idempotencyKey === stage?.key,
              ),
          );
          if (task && !['completed', 'cancelled', 'failed'].includes(task.state))
            await session!.control((r) => r.cancel(r.bindUi(b), task.id, task.revision));
          workflowStore.save(b.owner, record, {
            ...record,
            status: 'cancelled',
            notice: '已停止后续步骤；已创建产物保留，未撤销任何已完成动作。',
          });
        } else {
          if (record.status !== 'active') return { ok: true, data: await data(b) };
          mailCatalog.check(record.input.source);
          if (models.read()?.revision !== record.input.modelRevision)
            throw Error('REVISION_CONFLICT');
          if (
            !availableNotebooks().some((n) => n.id === record.input.notebookId) ||
            !calendarCatalog.listCalendarTargets().some((c) => c.id === record.input.calendarId)
          )
            throw Error('PERMISSION_DENIED');
          b.group.session ??= await (b.group.opening ??= openSession(b));
          const session = b.group.session;
          if (record.sessionId && record.sessionId !== session.sessionId) throw Error('STATE');
          if (!record.sessionId)
            record = workflowStore.save(b.owner, record, {
              ...record,
              sessionId: session.sessionId,
            });
          let stage = record.stages[record.index];
          if (stage?.status === 'verified') {
            const index = record.index + 1;
            record = workflowStore.save(b.owner, record, {
              ...record,
              index,
              status: index === 3 ? 'completed' : 'active',
              notice:
                index === 3
                  ? '笔记、任务与日程均已核验；没有隐式双向同步。'
                  : '已保留先前产物，准备下一项独立审批。',
            });
            stage = record.stages[record.index];
          }
          if (stage) {
            if (req.action === 'workflow.retry') {
              if (!['failed', 'cancelled'].includes(stage.status)) throw Error('STATE');
              const prior = session.read((r) =>
                r.exportState().tasks.find((t) => t.input.idempotencyKey === stage!.key),
              );
              if (
                prior?.steps.some(
                  (s) =>
                    s.state === 'outcome_unknown' ||
                    s.state === 'running' ||
                    s.state === 'verifying' ||
                    s.receipt,
                )
              )
                throw Error('OUTCOME_UNKNOWN');
              record = workflowStore.save(b.owner, record, {
                ...record,
                stages: record.stages.map((s, i) =>
                  i === record.index ? { kind: s.kind, key: randomUUID(), status: 'pending' } : s,
                ),
              });
              stage = record.stages[record.index]!;
            }
            if (['failed', 'cancelled'].includes(stage.status)) throw Error('STATE');
            if (stage.status === 'active') {
              const existing = session.read((r) =>
                r
                  .exportState()
                  .tasks.find(
                    (t) =>
                      t.input.idempotencyKey === stage!.key && t.input.workflowId === record.id,
                  ),
              );
              if (existing) return { ok: true, data: await data(b) };
              if (stage.taskId) throw Error('OUTCOME_UNKNOWN');
            }
            const notebook = availableNotebooks().find((n) => n.id === record.input.notebookId)!,
              calendar = calendarCatalog
                .listCalendarTargets()
                .find((c) => c.id === record.input.calendarId)!;
            const target = stage.kind === 'calendar' ? calendar : notebook;
            if (stage.status !== 'active')
              record = workflowStore.save(b.owner, record, {
                ...record,
                stages: record.stages.map((s, i) =>
                  i === record.index ? { ...s, status: 'active' } : s,
                ),
              });
            if (req.policyRevision) {
              if (req.policyRevision !== b.group.policy.revision())
                throw Error('REVISION_CONFLICT');
              const flowKey = workflowKeys.get(record.id) ?? internalEvents.get(event) ?? record.id;
              workflowKeys.set(record.id, flowKey);
              b.group.policy.begin(flowKey);
            }
            const workflowEvent = {
              sender: event.sender,
              senderFrame: event.senderFrame,
            } as IpcMainInvokeEvent;
            internalEvents.set(workflowEvent, workflowKeys.get(record.id) ?? record.id);
            return handle(workflowEvent, {
              action: 'send',
              policyRevision: req.policyRevision,
              workspaceId: b.owner.workspaceId,
              targetKind:
                stage.kind === 'note' ? 'notebook' : stage.kind === 'task' ? 'tasks' : 'calendar',
              folderId: target.id,
              folderRevision: target.revision,
              goal: record.input.goal,
              pageRevision: record.input.pageRevision,
              idempotencyKey: stage.key,
              consent: true,
              mailConsent: true,
              mailSource: record.input.source,
              workflowId: record.id,
              modelRevision: record.input.modelRevision,
              ...(stage.kind === 'calendar'
                ? { calendarConsent: true, calendarRange: record.input.calendarRange }
                : {}),
            });
          }
        }
      }
      if (req.action === 'send') {
        b.group.latestInteraction = 'task';
        if (b.group.chat?.busy && !internalEvents.has(event)) throw Error('STATE');
        if (req.policyRevision) {
          if (req.policyRevision !== b.group.policy.revision()) throw Error('REVISION_CONFLICT');
          b.group.policy.begin(internalEvents.get(event) ?? req.idempotencyKey);
        }
        if (
          (req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout') &&
          (!req.stickyConsent || !req.stickySelection)
        )
          throw Error('PERMISSION_DENIED');
        if (
          req.targetKind !== 'canvas-summary' &&
          req.targetKind !== 'canvas-layout' &&
          req.stickySelection
        )
          throw Error('VALIDATION');
        if (
          req.targetKind === 'sticky' &&
          (!req.stickyConsent || !req.notebookId || !req.noteSnapshotRevision)
        )
          throw Error('PERMISSION_DENIED');
        if (
          req.mailSource &&
          (!req.mailConsent ||
            !mailCatalog ||
            !['notebook', 'tasks', 'calendar'].includes(req.targetKind ?? ''))
        )
          throw Error('PERMISSION_DENIED');
        if (req.workflowId) {
          const record = workflowStore.get(b.owner, req.workflowId),
            stage = record.stages[record.index];
          if (
            record.status !== 'active' ||
            stage?.key !== req.idempotencyKey ||
            JSON.stringify(record.input.source) !== JSON.stringify(req.mailSource) ||
            req.folderId !==
              (stage.kind === 'calendar' ? record.input.calendarId : record.input.notebookId) ||
            req.targetKind !==
              (stage.kind === 'note' ? 'notebook' : stage.kind === 'task' ? 'tasks' : 'calendar')
          )
            throw Error('PERMISSION_DENIED');
        }
        if (req.targetKind?.startsWith('mail-') && (!req.mailConsent || !mailCatalog))
          throw Error('PERMISSION_DENIED');
        if (req.targetKind === 'calendar' && (!req.calendarConsent || !req.calendarRange))
          throw Error('PERMISSION_DENIED');
        if (req.targetKind && !req.modelRevision) throw Error('UNSUPPORTED_GOAL');
        if (
          req.targetKind === 'note' &&
          (!req.noteConsent || !req.notebookId || !req.noteSnapshotRevision)
        )
          throw Error('PERMISSION_DENIED');
        if (
          req.targetKind === 'task-item' &&
          (!req.taskConsent || !req.notebookId || !req.noteSnapshotRevision)
        )
          throw Error('PERMISSION_DENIED');
        const targetType =
          req.targetKind === 'mail-account' ||
          req.targetKind === 'mail-message' ||
          req.targetKind === 'mail-draft'
            ? req.targetKind
            : req.targetKind === 'calendar'
              ? 'calendar'
              : req.targetKind === 'notebook-create'
                ? 'notebook-collection'
                : req.targetKind === 'notebook-rename'
                  ? 'notebook-name'
                  : req.targetKind === 'sticky'
                    ? 'sticky'
                    : req.targetKind === 'canvas' ||
                        req.targetKind === 'canvas-summary' ||
                        req.targetKind === 'canvas-layout'
                      ? 'canvas'
                      : req.targetKind === 'task-item'
                        ? 'task-item'
                        : req.targetKind === 'tasks'
                          ? 'task-list'
                          : req.targetKind === 'note'
                            ? 'note'
                            : req.targetKind === 'notebook'
                              ? 'notebook'
                              : 'bookmark-folder';
        if (!req.modelRevision && !supportedGoal(req.goal)) throw Error('UNSUPPORTED_GOAL');
        if (req.modelRevision && models.read()?.revision !== req.modelRevision)
          throw Error('REVISION_CONFLICT');
        b.group.session ??= await (b.group.opening ??= openSession(b));
        const s = b.group.session,
          ui = s.runtime.bindUi(b);
        await s.command(async (r) => {
          b.group.planningLive = () => !!resolve(b);
          b.group.planningPolicyRevision = req.policyRevision;
          const existing = r
            .exportState()
            .tasks.find((t) => t.input.idempotencyKey === req.idempotencyKey);
          if (existing) {
            const priorMode =
              existing.input.canvasMode ??
              (existing.input.contextRefs.filter((ref) => ref.resourceType === 'sticky').length > 1
                ? 'summary'
                : undefined);
            if (
              (req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout') &&
              priorMode !== (req.targetKind === 'canvas-layout' ? 'layout' : 'summary')
            )
              throw Error('IDEMPOTENCY_CONFLICT');
            const priorSources = existing.input.contextRefs.filter(
              (ref) => ref.resourceType === 'sticky',
            );
            if (
              req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout'
                ? JSON.stringify(priorSources) !== JSON.stringify(req.stickySelection)
                : req.targetKind === 'canvas' && priorSources.length > 0
            )
              throw Error('IDEMPOTENCY_CONFLICT');
            if (
              JSON.stringify(existing.input.mailSource) !== JSON.stringify(req.mailSource) ||
              existing.input.workflowId !== req.workflowId ||
              JSON.stringify(existing.input.calendarRange) !== JSON.stringify(req.calendarRange) ||
              existing.input.goal !== req.goal ||
              existing.input.modelRevision !== req.modelRevision ||
              !existing.input.contextRefs.some(
                (ref) => ref.resourceType === 'tab' && ref.resourceRevision === req.pageRevision,
              ) ||
              !existing.input.contextRefs.some(
                (ref) =>
                  ref.resourceType === targetType && ref.resourceRevision === req.folderRevision,
              ) ||
              !existing.input.contextRefs.some(
                (ref) => ref.resourceType === targetType && ref.resourceId === req.folderId,
              )
            )
              throw Error('IDEMPOTENCY_CONFLICT');
            if (
              (req.targetKind === 'note' ||
                req.targetKind === 'task-item' ||
                req.targetKind === 'sticky') &&
              !existing.input.contextRefs.some(
                (ref) =>
                  ref.resourceType ===
                    (req.targetKind === 'sticky'
                      ? 'canvas'
                      : req.targetKind === 'task-item'
                        ? 'task-list'
                        : 'notebook') &&
                  ref.resourceId === req.notebookId &&
                  ref.resourceRevision === req.noteSnapshotRevision,
              )
            )
              throw Error('IDEMPOTENCY_CONFLICT');
            return;
          }
          const tab = active(b.parentId),
            page = tab ? pages.resource(String(tab.id)) : null,
            revision = req.targetKind?.startsWith('mail-')
              ? mailCatalog?.revision(targetType, req.folderId)
              : req.targetKind === 'calendar'
                ? calendarCatalog.listCalendarTargets().find((c) => c.id === req.folderId)?.revision
                : req.targetKind === 'notebook-create'
                  ? req.folderId === 'notebooks'
                    ? notebookService?.snapshotRevision()
                    : undefined
                  : req.targetKind === 'notebook-rename'
                    ? availableNotebooks().find((n) => n.id === req.folderId)?.revision
                    : req.targetKind === 'sticky'
                      ? availableStickies().find(
                          (item) =>
                            item.id === req.folderId &&
                            item.notebookId === req.notebookId &&
                            item.snapshotRevision === req.noteSnapshotRevision,
                        )?.revision
                      : req.targetKind === 'task-item'
                        ? availableTaskItems().find(
                            (item) =>
                              item.id === req.folderId &&
                              item.notebookId === req.notebookId &&
                              item.snapshotRevision === req.noteSnapshotRevision,
                          )?.revision
                        : req.targetKind === 'note'
                          ? availableNotes().find(
                              (item) =>
                                item.id === req.folderId &&
                                item.notebookId === req.notebookId &&
                                item.snapshotRevision === req.noteSnapshotRevision,
                            )?.revision
                          : req.targetKind === 'notebook' ||
                              req.targetKind === 'tasks' ||
                              req.targetKind === 'canvas' ||
                              req.targetKind === 'canvas-summary' ||
                              req.targetKind === 'canvas-layout'
                            ? availableNotebooks().find((item) => item.id === req.folderId)
                                ?.revision
                            : persistence.folderRevision(req.folderId);
          if (!page && !req.policyRevision) throw Error('NO_PAGE');
          if (!revision) throw Error('NO_FOLDER');
          if (req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout') {
            b.group.policy.check([
              {
                resourceType: 'canvas',
                scope: 'profile',
                resourceId: req.folderId,
                resourceRevision: req.folderRevision,
              },
              ...req.stickySelection!,
            ]);
            readCanvasSelection(
              notebookService!,
              {
                resourceType: 'canvas',
                scope: 'profile',
                resourceId: req.folderId,
                resourceRevision: req.folderRevision,
              },
              req.stickySelection!,
              () => !!resolve(b),
            );
          }
          if (
            (page?.ref.resourceRevision ?? 'none') !== req.pageRevision ||
            revision !== req.folderRevision
          )
            throw Error('REVISION_CONFLICT');
          const folder = {
            resourceType: targetType,
            scope: 'profile' as const,
            resourceId: req.folderId,
            resourceRevision: revision,
          };
          const resources =
            req.targetKind === 'note' ||
            req.targetKind === 'task-item' ||
            req.targetKind === 'sticky'
              ? [
                  ...(page &&
                  (!req.policyRevision ||
                    b.group.policy
                      .snapshot()
                      .config.resources.some((r) => samePolicyRef(r, page.ref)) ||
                    projectCovers(b.group.policy.snapshot().config.projects, page.ref))
                    ? [page.ref]
                    : []),
                  folder,
                  {
                    resourceType:
                      req.targetKind === 'sticky'
                        ? ('canvas' as const)
                        : req.targetKind === 'task-item'
                          ? ('task-list' as const)
                          : ('notebook' as const),
                    scope: 'profile' as const,
                    resourceId: req.notebookId!,
                    resourceRevision: req.noteSnapshotRevision!,
                  },
                ]
              : [
                  ...(page &&
                  (!req.policyRevision ||
                    b.group.policy
                      .snapshot()
                      .config.resources.some((r) => samePolicyRef(r, page.ref)) ||
                    projectCovers(b.group.policy.snapshot().config.projects, page.ref))
                    ? [page.ref]
                    : []),
                  folder,
                  ...(req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout'
                    ? req.stickySelection!
                    : []),
                ];
          if (req.mailSource) {
            mailCatalog!.check(req.mailSource);
            resources.push(req.mailSource);
          }
          const envelope = (payload: unknown) => ({
            schemaVersion: 1,
            requestId: randomUUID(),
            workspaceId: b.owner.workspaceId,
            payload,
          });
          const g = r.createGrant(
            ui,
            envelope({
              level: 'L2',
              tools:
                req.targetKind === 'mail-account'
                  ? ['page.read', 'mail.draft.create']
                  : req.targetKind === 'mail-message'
                    ? ['page.read', 'mail.read', 'mail.draft.create']
                    : req.targetKind === 'mail-draft'
                      ? ['page.read', 'mail.draft.get', 'mail.draft.update', 'mail.send']
                      : req.targetKind === 'calendar'
                        ? [
                            'page.read',
                            'calendar_list_calendars',
                            'calendar_list_events',
                            'calendar_get_event',
                            'calendar_create_event',
                            'calendar_update_event',
                            'calendar_delete_event',
                            'calendar_check_conflicts',
                            'calendar_find_free_slots',
                          ]
                        : req.targetKind === 'notebook-create'
                          ? ['page.read', 'notebook.create']
                          : req.targetKind === 'notebook-rename'
                            ? ['page.read', 'notebook.rename']
                            : req.targetKind === 'canvas-summary' ||
                                req.targetKind === 'canvas-layout'
                              ? [
                                  'page.read',
                                  'sticky.read',
                                  req.targetKind === 'canvas-layout'
                                    ? 'sticky.layout'
                                    : 'sticky.create',
                                ]
                              : req.targetKind === 'sticky'
                                ? ['page.read', 'sticky.read', 'sticky.update', 'sticky.move']
                                : req.targetKind === 'canvas'
                                  ? ['page.read', 'sticky.create']
                                  : req.targetKind === 'task-item'
                                    ? ['page.read', 'task.read', 'task.update', 'task.complete']
                                    : req.targetKind === 'note'
                                      ? ['page.read', 'note.read', 'note.update']
                                      : [
                                          'page.read',
                                          req.targetKind === 'tasks'
                                            ? 'task.create'
                                            : req.targetKind === 'notebook'
                                              ? 'note.create'
                                              : 'bookmark.create',
                                        ],
              resources,
              maxToolCalls:
                req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout' ? 6 : 4,
              expiresAt: null,
              idempotencyKey: req.idempotencyKey + '-grant',
            }),
          );
          const sourceGrant = req.mailSource
            ? r.createGrant(
                ui,
                envelope({
                  level: 'L1',
                  tools: ['mail.read'],
                  resources: [req.mailSource],
                  maxToolCalls: 2,
                  expiresAt: null,
                  idempotencyKey: req.idempotencyKey + '-source-grant',
                }),
              )
            : undefined;
          let task = r.createTask(
            ui,
            envelope({
              goal: req.goal,
              ...(req.workflowId && req.targetKind === 'calendar'
                ? {
                    workflowArtifacts: (() => {
                      const record = workflowStore.get(b.owner, req.workflowId);
                      const noteId = record.stages[0]?.artifactId,
                        taskId = record.stages[1]?.artifactId;
                      if (
                        !noteId ||
                        !taskId ||
                        !availableNotes().some(
                          (n) => n.id === noteId && n.notebookId === record.input.notebookId,
                        ) ||
                        !availableTaskItems().some(
                          (t) => t.id === taskId && t.notebookId === record.input.notebookId,
                        )
                      )
                        throw Error('REVISION_CONFLICT');
                      return { noteId, taskId };
                    })(),
                  }
                : {}),
              ...(req.mailSource ? { mailSource: req.mailSource } : {}),
              ...(req.workflowId ? { workflowId: req.workflowId } : {}),
              ...(req.calendarRange ? { calendarRange: req.calendarRange } : {}),
              ...(req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout'
                ? { canvasMode: req.targetKind === 'canvas-layout' ? 'layout' : 'summary' }
                : {}),
              ...(req.modelRevision ? { modelRevision: req.modelRevision } : {}),
              contextRefs: resources,
              grantIds: [g.grantId, ...(sourceGrant ? [sourceGrant.grantId] : [])],
              budget: {
                maxToolCalls:
                  req.targetKind === 'canvas-summary' || req.targetKind === 'canvas-layout' ? 6 : 4,
                maxModelCalls: 2,
              },
              idempotencyKey: req.idempotencyKey,
            }),
          );
          if (req.policyRevision) {
            b.group.autoTasks.add(task.id);
            b.group.policy.bindTask(task.id);
          }
          await windows.show(b.parentId);
          task = await r.plan(ui, task.id, task.revision);
          while (task.state === 'running') task = await r.runNext(ui, task.id, task.revision);
        });
        await windows.show(b.parentId);
      }
      if (
        [
          'approve',
          'reject',
          'cancel',
          'reconcile',
          'resume',
          'handoff.recheck',
          'handoff.resume',
        ].includes(req.action) &&
        'taskId' in req
      ) {
        const s = b.group.session;
        if (!s) throw Error('STATE');
        const ui = s.runtime.bindUi(b);
        if (req.action === 'cancel')
          await s.control((r) => r.cancel(ui, req.taskId, req.expectedRevision));
        else
          await s.command(async (r) => {
            if (req.action === 'reconcile') {
              await r.reconcile(ui, req.taskId, req.expectedRevision);
              return;
            }
            if (req.action === 'handoff.recheck') {
              const task = r.exportState().tasks.find((t) => t.id === req.taskId);
              if (task?.reasonCode !== 'handoff_required' || !task.handoff) throw Error('STATE');
              if (task.revision !== req.expectedRevision) throw Error('REVISION_CONFLICT');
              if (task.handoff.handoffRef !== req.handoffRef) throw Error('PERMISSION_DENIED');
              const recheck = await webAutomation.recheckHandoff(task.handoff, {
                taskId: task.id,
                workspaceId: b.owner.workspaceId,
                signal: new AbortController().signal,
                deadline: Date.now() + 3000,
              });
              if (recheck.status === 'blocked') {
                r.refreshHandoff(ui, task.id, req.expectedRevision, recheck.signal);
                return;
              }
              if (recheck.status === 'unavailable') return;
              handoffTickets.set(task.id, {
                ticketId: randomUUID(),
                handoffRef: task.handoff.handoffRef,
                expiresAt: Date.now() + 60000,
              });
              return;
            }
            if (req.action === 'approve' || req.action === 'reject') {
              const current = r.snapshot(ui, req.taskId);
              if (current.revision !== req.expectedRevision) throw Error('REVISION_CONFLICT');
              if (
                !current.steps.some(
                  (step) =>
                    step.approval?.id === req.approvalId &&
                    step.approval.revision === req.approvalRevision,
                )
              )
                throw Error('PERMISSION_DENIED');
              const task = r.decide(ui, {
                schemaVersion: 1,
                requestId: randomUUID(),
                workspaceId: b.owner.workspaceId,
                payload: {
                  approvalId: req.approvalId,
                  expectedRevision: req.approvalRevision,
                  decision: req.action === 'approve' ? 'approve' : 'reject',
                  idempotencyKey: req.idempotencyKey,
                },
              });
              if (req.action === 'approve') await r.runNext(ui, task.id, task.revision);
              return;
            }
            const resumeTask = async (task: ReturnType<typeof r.exportState>['tasks'][number]) => {
              const policyRevision = 'policyRevision' in req ? req.policyRevision : undefined;
              if (!task.input.modelRevision && !supportedGoal(task.input.goal))
                throw Error('UNSUPPORTED_GOAL');
              if (policyRevision) {
                if (policyRevision !== b.group.policy.revision()) throw Error('REVISION_CONFLICT');
                b.group.policy.begin(task.id);
                b.group.autoTasks.add(task.id);
              }
              b.group.planningPolicyRevision = policyRevision;
              b.group.planningLive = () => !!resolve(b);
              const g = r.createGrant(ui, {
                schemaVersion: 1,
                requestId: randomUUID(),
                workspaceId: b.owner.workspaceId,
                payload: {
                  level: 'L2',
                  tools: task.input.contextRefs.some((ref) => ref.resourceType === 'mail-account')
                    ? ['page.read', 'mail.draft.create']
                    : !task.input.mailSource &&
                        task.input.contextRefs.some((ref) => ref.resourceType === 'mail-message')
                      ? ['page.read', 'mail.read', 'mail.draft.create']
                      : task.input.contextRefs.some((ref) => ref.resourceType === 'mail-draft')
                        ? ['page.read', 'mail.draft.get', 'mail.draft.update', 'mail.send']
                        : task.input.contextRefs.some((ref) => ref.resourceType === 'calendar')
                          ? [
                              'page.read',
                              'calendar_list_calendars',
                              'calendar_list_events',
                              'calendar_get_event',
                              'calendar_create_event',
                              'calendar_update_event',
                              'calendar_delete_event',
                              'calendar_check_conflicts',
                              'calendar_find_free_slots',
                            ]
                          : task.input.contextRefs.some(
                                (ref) => ref.resourceType === 'notebook-collection',
                              )
                            ? ['page.read', 'notebook.create']
                            : task.input.contextRefs.some(
                                  (ref) => ref.resourceType === 'notebook-name',
                                )
                              ? ['page.read', 'notebook.rename']
                              : task.input.contextRefs.filter(
                                    (ref) => ref.resourceType === 'sticky',
                                  ).length > 1
                                ? [
                                    'page.read',
                                    'sticky.read',
                                    task.input.canvasMode === 'layout'
                                      ? 'sticky.layout'
                                      : 'sticky.create',
                                  ]
                                : task.input.contextRefs.some(
                                      (ref) => ref.resourceType === 'sticky',
                                    )
                                  ? ['page.read', 'sticky.read', 'sticky.update', 'sticky.move']
                                  : task.input.contextRefs.some(
                                        (ref) => ref.resourceType === 'canvas',
                                      )
                                    ? ['page.read', 'sticky.create']
                                    : task.input.contextRefs.some(
                                          (ref) => ref.resourceType === 'task-item',
                                        )
                                      ? ['page.read', 'task.read', 'task.update', 'task.complete']
                                      : task.input.contextRefs.some(
                                            (ref) => ref.resourceType === 'note',
                                          )
                                        ? ['page.read', 'note.read', 'note.update']
                                        : [
                                            'page.read',
                                            task.input.contextRefs.some(
                                              (ref) => ref.resourceType === 'task-list',
                                            )
                                              ? 'task.create'
                                              : task.input.contextRefs.some(
                                                    (ref) => ref.resourceType === 'notebook',
                                                  )
                                                ? 'note.create'
                                                : 'bookmark.create',
                                          ],
                  resources: task.input.contextRefs,
                  maxToolCalls: task.input.budget.maxToolCalls,
                  expiresAt: null,
                  idempotencyKey: randomUUID(),
                },
              });
              const sourceGrant = task.input.mailSource
                ? r.createGrant(ui, {
                    schemaVersion: 1,
                    requestId: randomUUID(),
                    workspaceId: b.owner.workspaceId,
                    payload: {
                      level: 'L1',
                      tools: ['mail.read'],
                      resources: [task.input.mailSource],
                      maxToolCalls: 2,
                      expiresAt: null,
                      idempotencyKey: randomUUID(),
                    },
                  })
                : undefined;
              let next = r.resume(ui, task.id, task.revision, [
                g.grantId,
                ...(sourceGrant ? [sourceGrant.grantId] : []),
              ]);
              if (next.state === 'draft') next = await r.plan(ui, next.id, next.revision);
              while (next.state === 'running') next = await r.runNext(ui, next.id, next.revision);
            };
            if (req.action === 'resume') {
              const task = r.exportState().tasks.find((t) => t.id === req.taskId);
              if (!task) throw Error('PERMISSION_DENIED');
              if (task.revision !== req.expectedRevision) throw Error('REVISION_CONFLICT');
              await resumeTask(task);
              return;
            }
            if (req.action === 'handoff.resume') {
              const task = r.exportState().tasks.find((t) => t.id === req.taskId);
              if (task?.reasonCode !== 'handoff_required' || !task.handoff) throw Error('STATE');
              if (task.revision !== req.expectedRevision) throw Error('REVISION_CONFLICT');
              if (task.handoff.handoffRef !== req.handoffRef) throw Error('PERMISSION_DENIED');
              const ticket = handoffTickets.get(task.id);
              handoffTickets.delete(task.id);
              if (
                !ticket?.ticketId ||
                ticket.ticketId !== req.ticketId ||
                ticket.handoffRef !== req.handoffRef ||
                ticket.expiresAt <= Date.now()
              )
                throw Error('REVISION_CONFLICT');
              r.releaseHandoff(ui, task.id, req.expectedRevision, req.handoffRef);
              const released = r.exportState().tasks.find((t) => t.id === req.taskId);
              if (!released) throw Error('STATE');
              await resumeTask(released);
              return;
            }
          });
      }
      if (!resolve(b)) throw Error('PERMISSION_DENIED');
      return eryaPreviewResultSchema.parse({ ok: true, data: await data(b) });
    } catch (error) {
      const parsed = eryaPreviewResultSchema.safeParse({
        ok: false,
        code: error instanceof Error ? error.message : '',
      });
      return parsed.success ? parsed.data : { ok: false, code: 'TOOL_FAILED' };
    }
  };
  ipcMain.handle('erya.preview', handle);
  /**
   * 右键「问二丫」入口（2026-12-09）：主进程内部调用，不经渲染层 IPC。
   * 以该窗口地址栏悬浮层为发送方（与用户在输入区发送同一信任来源），先打开二丫模式——
   * 逐次外发确认卡只在该输入区展示；回复显示在二丫回复气泡。失败时把错误码带给输入区提示。
   */
  const ask = async (
    windowId: number,
    selection: string,
  ): Promise<z.infer<typeof eryaPreviewResultSchema>> => {
    const prompt = selection.trim().slice(0, ERYA_ASK_SELECTION_MAX_LENGTH);
    if (!prompt) return { ok: false, code: 'VALIDATION' };
    ctx.statusBars?.openEryaComposer(windowId);
    const sender = ctx.statusBars?.overlayWebContents(windowId);
    if (!sender || sender.isDestroyed()) {
      log.warn('ask: status bar overlay unavailable', { windowId });
      return { ok: false, code: 'PERMISSION_DENIED' };
    }
    const owned = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent;
    const idempotencyKey = randomUUID();
    internalEvents.set(owned, idempotencyKey);
    const result = await handle(owned, {
      action: 'chat.ask',
      workspaceId: active(windowId)?.workspaceId ?? 'default',
      prompt,
      idempotencyKey,
    });
    if (!result.ok) {
      log.warn('ask rejected', { windowId, code: result.code });
      ctx.statusBars?.openEryaComposer(windowId, result.code);
    }
    return result;
  };
  return {
    dispose: async () => {
      closed = true;
      app.off('login', onLogin);
      for (const session of watchedSessions) session.setPermissionRequestHandler(null);
      ctx.windowManager.off('window-closed', closeOwner);
      ipcMain.removeHandler('erya.preview');
      for (const g of groups.values()) {
        g.session?.runtime.abortAll();
        g.chat?.abort();
        g.gate.invalidate();
      }
      windows.dispose();
      webDebugger.dispose();
      if (journal) await (await journal).close();
    },
    ask,
  };
}
