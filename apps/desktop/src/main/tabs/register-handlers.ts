/**
 * M2 Tab Manager · Tab IPC Handler 注册
 *
 * 依据：契约 B §3.1 tab.* 通道 / 契约 D §2 / 04-模块全景 M2/M17
 * 职责：
 * 注册 tab.create / tab.close / tab.list / tab.setActive /
 *      tab.reload / tab.goBack / tab.goForward IPC handler。
 *
 * 设计理由（AGENTS.md §七.2）：
 * - IPC handler 只做协议适配，业务逻辑委托给 TabManager
 * - 入参出参由 registerHandler 自动 zod 校验，handler 只关心纯逻辑
 * - reload/goBack/goForward 直接调用 webContents，M3 Navigation Stack 将增加事件与状态同步
 */
import type { IpcMain } from 'electron';
import {
  registerHandler,
  IpcError,
  IpcErrorCode,
  INCOGNITO_WORKSPACE_ID,
} from '@urchin/ipc-contract';
import { createLogger } from '@urchin/logger';
import { fallbackGenOfficeUrl } from '../genoffice/url';
import { redactUrlToken } from '../../shared/redact-url';
import type { TabManager } from './tab-manager';
import type { BrowserViewLike, PaneId } from './types';

const log = createLogger('tab-ipc');

/** tab handler 可注入依赖（阶段 2 GenOffice 集成；缺省 = 浏览器原生行为）。 */
export interface TabHandlerDeps {
  readonly canMoveToPane?: (sender: unknown, windowId: number) => boolean;
  readonly getFocusedPane?: (windowId: number) => PaneId;
  readonly hasWorkspace?: (workspaceId: string) => boolean;
  /**
   * 解析 IPC 调用方所属窗口（2026-12-04 tab.maintenance）。
   * 批量关闭/冷冻/释放只作用于调用方窗口，避免一个窗口的入口误伤
   * 其它窗口的浏览现场；缺省（单测/旧路径）回退请求体里的 windowId。
   */
  readonly resolveWindowId?: (sender: unknown) => number | undefined;
  readonly genoffice?: {
    resolveTabCreate(url: string): {
      url: string;
      view?: unknown;
      viewKind: 'browser' | 'genoffice';
      genofficeKind?: string;
      /** 标签标题（文件名兜底；可选）。 */
      title?: string;
    };
    /** 关闭前守卫（GenOffice 原生保存/放弃/取消）；false = 取消关闭。 */
    guardTabClose(tabId: number): Promise<boolean>;
  };
}

/**
 * 注册 tab 域 IPC handler。
 *
 * @param ipcMain Electron ipcMain 实例
 * @param tabManager TabManager 实例
 * @param deps 可注入依赖（GenOffice 集成；单测可省略）
 */
export function registerTabHandlers(
  ipcMain: IpcMain,
  tabManager: TabManager,
  deps: TabHandlerDeps = {},
): void {
  // tab.create：创建新标签
  // 阶段 2：URL 命中 GenOffice 伪地址时改用预构建编辑器 WebContentsView；
  // 产物缺失/创建失败由集成层回落为 urchin://file-viewer（保底）。
  // 集成整体停用（URCHIN_DISABLE_GENOFFICE=1）时 deps.genoffice 缺省，
  // 此处把带路径的伪地址改写为内置查看器，保证降级模式下「打开文件」仍可用。
  registerHandler(ipcMain, 'tab.create', (req) => {
    if (req.workspaceId && deps.hasWorkspace?.(req.workspaceId) === false) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, 'Workspace not found', { channel: 'tab.create' });
    }
    // §7.3（2026-11-06）：渲染层会把 dsh/pi 认证 URL 原样传入 tab.create——
    // 入参日志必须打码 token（其它参数/路径保留供排障；业务流用 req.url 原值）
    const resolved = deps.genoffice?.resolveTabCreate(req.url) ?? {
      url: deps.genoffice ? req.url : fallbackGenOfficeUrl(req.url),
      viewKind: 'browser' as const,
    };

    // 仅 genoffice 标签携带 view/viewKind，保持普通网页 create 调用形状不变
    //（既有单测断言精确参数；也避免脏状态字段外溢）
    const tab = tabManager.create({
      windowId: req.windowId,
      url: resolved.url,
      active: req.active,
      index: req.index,
      workspaceId: req.workspaceId,
      paneId: req.paneId,
      ...(resolved.view
        ? { view: resolved.view as BrowserViewLike, viewKind: resolved.viewKind }
        : {}),
      ...(resolved.viewKind === 'genoffice' ? { genofficeKind: resolved.genofficeKind } : {}),
    });

    // GenOffice 编辑器页面 document.title 为空：用文件名兜底（伪地址不作标题）
    if (resolved.title) {
      tab.title = resolved.title;
    }

    const snapshot = tabManager.getSnapshot(tab.id);
    if (!snapshot) {
      throw new IpcError(IpcErrorCode.INTERNAL, `Failed to snapshot newly created tab ${tab.id}`, {
        channel: 'tab.create',
      });
    }
    log.info('tab.create', {
      windowId: req.windowId,
      url: snapshot.workspaceId === INCOGNITO_WORKSPACE_ID ? undefined : redactUrlToken(req.url),
    });

    return { tab: snapshot };
  });

  registerHandler(ipcMain, 'tab.reorder', (req) => {
    tabManager.reorder(req.tabId, req.targetTabId, req.position);
    return { ok: true as const };
  });

  // tab.close：关闭指定标签
  // 阶段 2：genoffice 标签先过编辑器自己的关闭守卫（原生三键对话框）；
  // 用户取消时 closed=false，标签保留（渲染层无需回滚——主进程未发事件）。
  // 2026-11-29：固定/冷冻标签不可关闭（用户指令），同 closed=false 语义
  // （渲染层已隐藏关闭入口，此处兜底双击/快捷键等旁路入口）。
  registerHandler(ipcMain, 'tab.close', async (req) => {
    log.info('tab.close', { tabId: req.tabId });

    const closing = tabManager.getTab(req.tabId);
    if (closing?.pinned || closing?.frozen) {
      return { ok: true as const, tabId: req.tabId, closed: false };
    }

    // 网页进程已销毁的标签（2026-12-01「标签关不掉」根因修复）：
    // 跳过编辑器守卫直达摘除。此时编辑器页面已不存在、无内容可保存，而守卫
    // 会对着已销毁的 webContents 调用 askForClose，异常会让整个关闭流程失败——
    // 恰好剥夺用户关掉这个空壳标签的唯一手段。TabManager.remove() 自身已能
    // 容错销毁态（只告警、照常清理并推送 removed），这里只负责绕开前置守卫。
    if (closing?.webContents.isDestroyed?.()) {
      log.warn('tab.close: webContents already destroyed, removing directly', {
        tabId: req.tabId,
        url: closing.url,
      });
      tabManager.remove(req.tabId);
      return { ok: true as const, tabId: req.tabId, closed: true };
    }

    const allowed = (await deps.genoffice?.guardTabClose(req.tabId)) ?? true;
    if (!allowed) {
      return { ok: true as const, tabId: req.tabId, closed: false };
    }

    tabManager.remove(req.tabId);

    return { ok: true as const, tabId: req.tabId, closed: true };
  });

  // tab.setPinned / tab.setFrozen：固定/冷冻标签（2026-11-29 用户指令）。
  // 互斥与状态推送由 TabManager 强制；标签不存在时静默成功
  // （与 setDirty 同策略：快照竞态下的迟到调用无副作用）。
  registerHandler(ipcMain, 'tab.setPinned', (req) => {
    log.info('tab.setPinned', { tabId: req.tabId, pinned: req.pinned });
    tabManager.setPinned(req.tabId, req.pinned);
    return { ok: true as const };
  });

  registerHandler(ipcMain, 'tab.setFrozen', async (req) => {
    log.info('tab.setFrozen', { tabId: req.tabId, frozen: req.frozen });
    const tab = tabManager.getTab(req.tabId);
    if (req.frozen && tab?.viewKind === 'genoffice') {
      const allowed = (await deps.genoffice?.guardTabClose(req.tabId)) ?? true;
      if (!allowed) return { ok: true as const };
    }
    // 冻结前抓静态快照（2026-12-05）：解冻加载期间渲染层用它占位。
    // 抓图失败静默降级，不影响冷冻本身。
    if (req.frozen) await tabManager.captureFrozenSnapshot(req.tabId);
    tabManager.setFrozen(req.tabId, req.frozen);
    return { ok: true as const };
  });

  // tab.maintenance：标签内存维护（2026-12-04 用户指令）。
  // 入口是工作区图标右键菜单（主进程原生菜单）与总览页工作区卡片；菜单走主进程内部调用，
  // 该通道供渲染层入口与 E2E 复测同一套逻辑。窗口级动作作用于「调用方窗口的全部
  // 工作区」，工作区级动作（freeze-workspace / unfreeze-workspace）由 workspaceId 限定。
  registerHandler(ipcMain, 'tab.maintenance', async (req, callCtx) => {
    const windowId = deps.resolveWindowId?.(callCtx.event.sender) ?? req.windowId;
    // workspaceId 的必填性由 tabMaintenanceReqSchema 的 refine 保证，
    // 这里 `?? ''` 只是类型收窄（不存在的工作区自然匹配 0 个标签）。
    const workspaceId = req.workspaceId ?? '';
    // 冻结前预抓快照（2026-12-05）：必须在结束渲染进程之前完成，
    // 否则 capturePage 对着已销毁的进程必然失败。
    if (req.action === 'freeze-all') await tabManager.captureSnapshotsForFreeze(windowId);
    if (req.action === 'freeze-workspace')
      await tabManager.captureSnapshotsForFreeze(windowId, workspaceId);
    let result;
    switch (req.action) {
      case 'close-all':
        result = tabManager.closeAllTabs(windowId);
        break;
      case 'freeze-all':
        result = tabManager.freezeAllTabs(windowId);
        break;
      case 'unfreeze-all':
        result = tabManager.unfreezeAllTabs(windowId);
        break;
      case 'freeze-workspace':
        result = tabManager.freezeWorkspaceTabs(windowId, workspaceId);
        break;
      case 'unfreeze-workspace':
        result = tabManager.unfreezeWorkspaceTabs(windowId, workspaceId);
        break;
      default:
        result = tabManager.releaseIdleTabs(windowId, 0);
    }
    log.info('tab.maintenance', {
      windowId,
      action: req.action,
      workspaceId: req.workspaceId,
      affected: result.affected,
      skipped: result.skipped,
    });
    return {
      ok: true as const,
      windowId,
      action: req.action,
      ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}),
      ...result,
    };
  });

  // tab.list：查询标签列表
  registerHandler(ipcMain, 'tab.list', (req) => {
    log.info('tab.list', { windowId: req.windowId });

    if (req.focused) {
      const id = req.windowId ?? 1;
      const tab = tabManager.getActiveTabInPane(id, deps.getFocusedPane?.(id) ?? 'left');
      const snapshot = tab && tabManager.getSnapshot(tab.id);
      return { tabs: snapshot ? [snapshot] : [] };
    }
    const tabs = tabManager.query({ windowId: req.windowId });

    return { tabs };
  });

  // tab.setActive：激活指定标签
  registerHandler(ipcMain, 'tab.moveToPane', (req, ctx) => {
    const tab = tabManager.getTab(req.tabId);
    const moved =
      !!tab &&
      !!deps.canMoveToPane?.(ctx.event.sender, tab.windowId) &&
      tabManager.moveTabToPane(req.tabId, req.paneId);
    return { moved };
  });

  // tab.moveToWorkspace：把现有标签移动到另一工作区（左侧栏功能页唯一性，
  // 2026-12-05 用户指令）。只改逻辑归属、不重建视图，页面运行状态保留；
  // 无痕 ↔ 非无痕的跨区移动由 TabManager 拒绝（moved=false）。
  registerHandler(ipcMain, 'tab.moveToWorkspace', (req) => {
    log.info('tab.moveToWorkspace', { tabId: req.tabId, workspaceId: req.workspaceId });
    if (deps.hasWorkspace?.(req.workspaceId) === false) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, 'Workspace not found', {
        channel: 'tab.moveToWorkspace',
      });
    }
    return { moved: tabManager.moveTabToWorkspace(req.tabId, req.workspaceId) };
  });

  registerHandler(ipcMain, 'tab.setActive', (req) => {
    log.info('tab.setActive', { tabId: req.tabId });

    if (req.paneId === undefined) tabManager.setActive(req.tabId);
    else tabManager.setActive(req.tabId, req.paneId);

    const snapshot = tabManager.getSnapshot(req.tabId);
    if (!snapshot) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `Tab not found after setActive: ${req.tabId}`, {
        channel: 'tab.setActive',
      });
    }

    return { tab: snapshot };
  });

  // tab.reload：重新加载标签
  registerHandler(ipcMain, 'tab.reload', (req) => {
    log.info('tab.reload', { tabId: req.tabId, ignoreCache: req.ignoreCache });

    const tab = tabManager.getTab(req.tabId);
    if (!tab) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `Tab not found: ${req.tabId}`, {
        channel: 'tab.reload',
      });
    }
    if (tab.frozen) return { ok: true as const, tabId: req.tabId };

    if (req.ignoreCache) {
      tab.webContents.reloadIgnoringCache();
    } else {
      tab.webContents.reload();
    }

    return { ok: true as const, tabId: req.tabId };
  });

  // tab.goBack：后退
  registerHandler(ipcMain, 'tab.goBack', (req) => {
    log.info('tab.goBack', { tabId: req.tabId });

    const tab = tabManager.getTab(req.tabId);
    if (!tab) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `Tab not found: ${req.tabId}`, {
        channel: 'tab.goBack',
      });
    }
    if (tab.frozen) return { ok: true as const, tabId: req.tabId };

    if (tab.canGoBack) {
      tab.webContents.goBack();
    }

    return { ok: true as const, tabId: req.tabId };
  });

  // tab.goForward：前进
  registerHandler(ipcMain, 'tab.goForward', (req) => {
    log.info('tab.goForward', { tabId: req.tabId });

    const tab = tabManager.getTab(req.tabId);
    if (!tab) {
      throw new IpcError(IpcErrorCode.NOT_FOUND, `Tab not found: ${req.tabId}`, {
        channel: 'tab.goForward',
      });
    }
    if (tab.frozen) return { ok: true as const, tabId: req.tabId };

    if (tab.canGoForward) {
      tab.webContents.goForward();
    }

    return { ok: true as const, tabId: req.tabId };
  });

  // tab.loadUrl：导航到指定 URL（M3 Navigation Stack）
  registerHandler(ipcMain, 'tab.loadUrl', (req) => {
    const tab = tabManager.getTab(req.tabId);
    log.info('tab.loadUrl', {
      tabId: req.tabId,
      url: tab?.workspaceId === INCOGNITO_WORKSPACE_ID ? undefined : req.url,
    });

    tabManager.loadUrl(req.tabId, req.url);

    return { ok: true as const, tabId: req.tabId, url: req.url };
  });

  // tab.stop：停止加载（M3 Navigation Stack）
  registerHandler(ipcMain, 'tab.stop', (req) => {
    log.info('tab.stop', { tabId: req.tabId });

    tabManager.stopLoading(req.tabId);

    return { ok: true as const, tabId: req.tabId };
  });

  // tab.captureThumbnail：抓取标签页网页快照（工作区总览页缩略图，浏览器视口比例）。
  // 返回 PNG data URL（限宽缩略，控制内存）；抓取失败/空白/无内容时返回 null，
  // 渲染层降级显示 favicon+标题。语义是 display-only hint，失败不影响标签功能。
  registerHandler(ipcMain, 'tab.captureThumbnail', async (req) => {
    log.info('tab.captureThumbnail', { tabId: req.tabId });

    const tab = tabManager.getTab(req.tabId);
    // 冷冻 / 已释放内存的标签渲染进程已结束，抓图必然失败；直接返回 null
    // 让总览页降级到 favicon + 标题，不产生 WARN 噪音。
    if (!tab || tab.frozen || tab.released) {
      return { tabId: req.tabId, dataUrl: null };
    }

    try {
      // P2-7：capturePage? 已入 WebContentsLike（可选成员），不再逃逸回 Electron 类型；
      // 真实 Electron webContents 恒有此方法，可选链只为类型层兼容测试 mock。
      const image = await tab.webContents.capturePage?.();
      if (!image || image.isEmpty()) {
        return { tabId: req.tabId, dataUrl: null };
      }
      // 缩略图限宽 480px，保持视口比例缩放，避免大 PNG 尺寸传输
      const W = 480;
      const size = image.getSize();
      const scale = size.width > W ? W / size.width : 1;
      const dataUrl = image
        .resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) })
        .toDataURL();
      return { tabId: req.tabId, dataUrl };
    } catch (err) {
      log.warn('captureThumbnail failed', { tabId: req.tabId, error: String(err) });
      return { tabId: req.tabId, dataUrl: null };
    }
  });

  log.info('tab ipc handlers registered');
}
