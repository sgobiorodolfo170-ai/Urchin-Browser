/**
 * 标签内存回收单元测试（2026-12-04 用户指令；ADR-029）。
 *
 * 覆盖：
 * 1. releaseTab：结束渲染进程但**不**置 frozen（无冷冻标识）、不进快照，
 *    再次 setActive（点击标签）自动 reload 恢复；
 * 2. 释放跳过规则：活动 / 固定 / 冷冻 / 内部页 / 正在播放音频 / genoffice；
 * 3. freezeAllTabs：批量冷冻跳过活动、固定、内部页；
 * 4. releaseIdleTabs：按 lastActiveAt 判定闲置阈值；
 * 5. closeAllTabs：固定标签保留、其余关闭、窗口清空时兜底新建主页标签；
 * 6. 释放态下的 render-process-gone 不标记 crashed。
 *
 * 用 mock BrowserViewFactory 避免依赖真实 Electron。
 */
import { describe, it, expect, vi } from 'vitest';
import { TabManager } from '../../src/main/tabs/tab-manager';
import type { BrowserViewFactory, WebContentsLike } from '../../src/main/tabs/types';

interface MockContents extends WebContentsLike {
  _emitEvent: (event: string, ...args: unknown[]) => void;
  _setAudible: (value: boolean) => void;
  _setUrl: (value: string) => void;
  _reload: ReturnType<typeof vi.fn>;
  _crash: ReturnType<typeof vi.fn>;
}

function createMockContents(): MockContents {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const reload = vi.fn();
  const crash = vi.fn();
  let audible = false;
  // 已加载页面：getURL 非空时恢复走 reload（正常路径）；新用例可改成 '' 模拟从未导航。
  let url = 'https://loaded.example/';
  return {
    loadURL: vi.fn(() => Promise.resolve()),
    reload,
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    canGoBack: () => false,
    canGoForward: () => false,
    destroy: vi.fn(),
    forcefullyCrashRenderer: crash,
    isCurrentlyAudible: () => audible,
    on: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    once: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    executeJavaScript: vi.fn().mockResolvedValue(null),
    getURL: () => url,
    _emitEvent: (event: string, ...args: unknown[]) => {
      (listeners.get(event) ?? []).forEach((fn) => fn(...args));
    },
    _setAudible: (value: boolean) => {
      audible = value;
    },
    _setUrl: (value: string) => {
      url = value;
    },
    _reload: reload,
    _crash: crash,
  };
}

function createManager() {
  const contents: MockContents[] = [];
  const factory: BrowserViewFactory = () => {
    const webContents = createMockContents();
    contents.push(webContents);
    return { webContents, setBounds: vi.fn() };
  };
  return { manager: new TabManager(factory), contents };
}

describe('TabManager 标签内存回收', () => {
  it('releases an idle tab without a frozen marker and reloads it on activation', () => {
    const { manager, contents } = createManager();
    const active = manager.create({ windowId: 1, url: 'https://a.example', active: true });
    const idle = manager.create({ windowId: 1, url: 'https://b.example', active: false });
    const idleContents = contents[1]!;

    expect(manager.releaseTab(idle.id)).toBe(true);
    expect(idle.released).toBe(true);
    // 与冷冻的语义差异：不加 frozen 标记、不进快照（渲染层不会显示雪花）
    expect(idle.frozen).toBe(false);
    expect(manager.getSnapshot(idle.id)).toMatchObject({ frozen: false, active: false });
    expect(idleContents._crash).toHaveBeenCalledTimes(1);

    // 点击标签（setActive）即自动重新加载，无需「解冻」
    manager.setActive(idle.id);
    expect(idle.released).toBe(false);
    expect(idle.active).toBe(true);
    expect(idleContents._reload).toHaveBeenCalledTimes(1);
    // 刚才的活动标签已被顶下去，现在可以释放；当前活动的不能释放
    expect(manager.releaseTab(active.id)).toBe(true);
    expect(manager.releaseTab(idle.id)).toBe(false);
  });

  it('loads the saved URL instead of reloading when the tab never navigated', () => {
    const { manager, contents } = createManager();
    const tab = manager.create({
      windowId: 1,
      url: 'https://never-loaded.example/',
      active: false,
    });
    const wc = contents[0]!;
    // 会话恢复的冷冻标签以 deferInitialLoad 创建：webContents 从未导航，
    // 没有可 reload 的历史。解冻 / 释放恢复必须显式 loadURL，否则永远空白。
    wc._setUrl('');
    manager.releaseTab(tab.id);

    manager.setActive(tab.id);

    expect(wc.loadURL).toHaveBeenCalledWith('https://never-loaded.example/');
    expect(wc._reload).not.toHaveBeenCalled();
  });

  it('skips active, pinned, frozen, internal and audible tabs', () => {
    const { manager, contents } = createManager();
    const active = manager.create({ windowId: 1, url: 'https://a.example', active: true });
    const pinned = manager.create({ windowId: 1, url: 'https://b.example', active: false });
    const frozen = manager.create({ windowId: 1, url: 'https://c.example', active: false });
    const internal = manager.create({ windowId: 1, url: 'urchin://newtab', active: false });
    const audible = manager.create({ windowId: 1, url: 'https://d.example', active: false });
    manager.setPinned(pinned.id, true);
    manager.setFrozen(frozen.id, true);
    contents[4]!._setAudible(true);

    expect(manager.releaseTab(active.id)).toBe(false);
    expect(manager.releaseTab(pinned.id)).toBe(false);
    expect(manager.releaseTab(frozen.id)).toBe(false);
    expect(manager.releaseTab(internal.id)).toBe(false);
    expect(manager.releaseTab(audible.id)).toBe(false);
  });

  it('freezes every freezable background tab across workspaces', () => {
    const { manager } = createManager();
    manager.create({ windowId: 1, url: 'https://a.example', active: true });
    const background = manager.create({ windowId: 1, url: 'https://b.example', active: false });
    const otherWorkspace = manager.create({
      windowId: 1,
      url: 'https://c.example',
      active: false,
      workspaceId: 'work-a',
    });
    const pinned = manager.create({ windowId: 1, url: 'https://d.example', active: false });
    manager.setPinned(pinned.id, true);
    manager.create({ windowId: 1, url: 'urchin://workspaces', active: false });

    const result = manager.freezeAllTabs(1);
    expect(result).toEqual({ affected: 2, skipped: 3 });
    expect(manager.getSnapshot(background.id)?.frozen).toBe(true);
    expect(manager.getSnapshot(otherWorkspace.id)?.frozen).toBe(true);
    expect(manager.getSnapshot(pinned.id)?.frozen).toBe(false);
  });

  it('unfreezes every frozen tab without stealing activation', () => {
    const { manager, contents } = createManager();
    const active = manager.create({ windowId: 2, url: 'https://a.example', active: true });
    const first = manager.create({ windowId: 2, url: 'https://b.example', active: false });
    manager.create({ windowId: 2, url: 'https://c.example', active: false });
    manager.freezeAllTabs(2);

    const result = manager.unfreezeAllTabs(2);
    expect(result).toEqual({ affected: 2, skipped: 1 });
    expect(manager.query({ windowId: 2 }).every((tab) => tab.frozen === false)).toBe(true);
    // 批量解冻不改变用户当前页面（逐个激活会导致标签连续抢占视图）
    expect(manager.getActiveTabInPane(2, 'left')?.id).toBe(active.id);
    expect(manager.getSnapshot(first.id)?.frozen).toBe(false);
    // 2026-12-05：不激活、不加载、无运行——点击标签才 reload
    expect(contents[1]!.reload).not.toHaveBeenCalled();
    expect(manager.getTab(first.id)?.released).toBe(true);
    manager.setActive(first.id);
    expect(contents[1]!.reload).toHaveBeenCalledTimes(1);
    expect(manager.getTab(first.id)?.released).toBe(false);
  });

  it('freezes and unfreezes a whole workspace including its active tab', () => {
    const { manager } = createManager();
    const activeInWs = manager.create({
      windowId: 9,
      url: 'https://a.example',
      active: true,
      workspaceId: 'ws-1',
    });
    const backgroundInWs = manager.create({
      windowId: 9,
      url: 'https://b.example',
      active: false,
      workspaceId: 'ws-1',
    });
    const otherWs = manager.create({
      windowId: 9,
      url: 'https://c.example',
      active: false,
      workspaceId: 'ws-2',
    });

    const frozen = manager.freezeWorkspaceTabs(9, 'ws-1');
    expect(frozen.affected).toBe(2);
    expect(manager.getSnapshot(activeInWs.id)?.frozen).toBe(true);
    expect(manager.getSnapshot(backgroundInWs.id)?.frozen).toBe(true);
    expect(manager.getSnapshot(otherWs.id)?.frozen).toBe(false);

    const thawed = manager.unfreezeWorkspaceTabs(9, 'ws-1');
    expect(thawed.affected).toBe(2);
    expect(manager.getSnapshot(activeInWs.id)?.frozen).toBe(false);
    expect(manager.getSnapshot(otherWs.id)?.frozen).toBe(false);
  });

  it('releases only tabs idle longer than the threshold', () => {
    const { manager } = createManager();
    const active = manager.create({ windowId: 1, url: 'https://a.example', active: true });
    const old = manager.create({ windowId: 1, url: 'https://b.example', active: false });
    const recent = manager.create({ windowId: 1, url: 'https://c.example', active: false });
    const tab = manager.getTab(old.id)!;
    tab.lastActiveAt = Date.now() - 10 * 60_000;

    const result = manager.releaseIdleTabs(1, 5 * 60_000);
    expect(result).toEqual({ affected: 1, skipped: 2 });
    expect(manager.getTab(old.id)!.released).toBe(true);
    expect(manager.getTab(recent.id)!.released).toBe(false);

    // 0 阈值 = 一键释放：剩余可释放的全部释放（已释放/活动标签跳过）
    const second = manager.releaseIdleTabs(1, 0);
    expect(second).toEqual({ affected: 1, skipped: 2 });
    expect(manager.getTab(recent.id)!.released).toBe(true);
    expect(manager.getTab(active.id)!.released).toBe(false);
  });

  it('closes every non-pinned tab and keeps a single active survivor', () => {
    const { manager } = createManager();
    const first = manager.create({ windowId: 1, url: 'https://a.example', active: true });
    manager.create({ windowId: 1, url: 'https://b.example', active: false });
    const pinned = manager.create({ windowId: 1, url: 'https://c.example', active: false });
    manager.setPinned(pinned.id, true);

    const result = manager.closeAllTabs(1);
    expect(result).toEqual({ affected: 2, skipped: 1 });
    expect(manager.getSnapshot(first.id)).toBeUndefined();
    // 固定标签保留并接管激活（不会留下空白窗口）
    expect(manager.getSnapshot(pinned.id)).toMatchObject({ active: true });
    expect(manager.query({ windowId: 1 })).toHaveLength(1);
  });

  it('keeps genoffice editor tabs instead of discarding unsaved work', () => {
    const { manager } = createManager();
    manager.create({ windowId: 3, url: 'https://a.example', active: true });
    const editor = manager.create({
      windowId: 3,
      url: 'urchin://genoffice/doc',
      active: false,
      view: { webContents: createMockContents(), setBounds: vi.fn() },
      viewKind: 'genoffice',
    });

    const result = manager.closeAllTabs(3);
    expect(result).toEqual({ affected: 1, skipped: 1 });
    // 编辑器标签保留（关闭单个编辑器标签要走原生保存守卫，批量路径不代劳）
    expect(manager.getSnapshot(editor.id)).toBeTruthy();
  });

  it('creates a home tab when every tab of the window is closed', () => {
    const { manager } = createManager();
    manager.create({ windowId: 2, url: 'https://a.example', active: true });

    const result = manager.closeAllTabs(2);
    expect(result).toEqual({ affected: 1, skipped: 0 });
    const remaining = manager.query({ windowId: 2 });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ url: 'urchin://newtab', active: true });
  });

  it('does not mark a released tab as crashed when its renderer exits', () => {
    const { manager, contents } = createManager();
    manager.create({ windowId: 1, url: 'https://a.example', active: true });
    const idle = manager.create({ windowId: 1, url: 'https://b.example', active: false });
    manager.releaseTab(idle.id);

    contents[1]!._emitEvent('render-process-gone', {}, { reason: 'crashed' });
    expect(manager.getSnapshot(idle.id)?.crashed).toBe(false);
  });
});
