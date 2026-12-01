import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/main/bootstrap/app-context';
import { restoreWindowSession, saveWindowSession } from '../../src/main/lifecycle/window-session';

const sidebar = { expanded: true, width: 180 };
const defaultPane = { workspaceId: 'default', sidebar };
const saved = (url: string, paneId: 'left' | 'right' = 'left') => ({
  url,
  paneId,
  workspaceId: 'default',
  active: true,
  title: '',
});

function context(record: unknown, legacy: unknown[] = [], restoreDefault = true) {
  // 自增 id：固定/冷冻恢复用例需区分多个已建标签
  let nextId = 1;
  const create = vi.fn(() => ({ id: nextId++ }));
  const set = vi.fn();
  const setPinned = vi.fn();
  const setFrozen = vi.fn();
  const setActive = vi.fn();
  const pending = new Map();
  const ctx = {
    settingsManager: {
      get: (key: string) =>
        ({
          'session.window': record,
          'session.lastTabs': legacy,
          'startup.restoreTabs': restoreDefault,
        })[key],
      set,
    },
    workspaceRegistry: { has: (id: string) => id === 'default' || id === 'incognito' },
    tabManager: {
      create,
      query: vi.fn(() => []),
      setActive,
      remove: vi.fn(),
      setPinned,
      setFrozen,
      // 存活判定（2026-12-01 僵尸记录过滤）：缺省全部存活，保持既有用例语义
      isTabAlive: vi.fn(() => true),
    },
    pendingWorkspaceTabs: pending,
  } as unknown as AppContext;
  return { ctx, create, set, pending, setPinned, setFrozen, setActive };
}

describe('window session recovery', () => {
  it('restores a legacy session without changing the legacy setting', () => {
    const { ctx, create, set } = context(null, [saved('https://legacy.example/')]);
    restoreWindowSession(ctx, 701);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://legacy.example/' }),
    );
    saveWindowSession(ctx);
    expect(set).toHaveBeenCalledWith('session.window', {
      version: 1,
      layout: null,
      tabs: [],
    });
  });

  it('retains the non-focused selection when both panes share one workspace', () => {
    const layout = {
      enabled: true,
      ratio: 0.6,
      focusedPane: 'right',
      left: defaultPane,
      right: defaultPane,
    };
    const left = saved('https://left.example/', 'left');
    const right = saved('https://right.example/', 'right');
    const { ctx, create, set, pending } = context({ version: 1, tabs: [left, right], layout });
    restoreWindowSession(ctx, 702);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: right.url, paneId: 'right' }),
    );
    expect(pending.get('default')).toEqual([expect.objectContaining({ url: left.url })]);
    saveWindowSession(ctx);
    expect(set).toHaveBeenCalledWith('session.window', { version: 1, layout, tabs: [left] });
  });

  it('recovers readable tabs from an invalid layout and retains the original record', () => {
    const record = {
      version: 1,
      layout: { enabled: true },
      tabs: [saved('https://recover.example/')],
    };
    const { ctx, create, set } = context(record);
    restoreWindowSession(ctx, 703);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://recover.example/',
        paneId: 'left',
      }),
    );
    expect(ctx.sessionLayout).toBeUndefined();
    saveWindowSession(ctx);
    expect(set).toHaveBeenNthCalledWith(1, 'session.windowRecovery', record);
  });

  it('keeps pending tabs and the original record when the session write fails', () => {
    const record = { version: 1, layout: { enabled: true }, tabs: [] };
    const { ctx, set } = context(record);
    const tab = saved('https://deferred.example/', 'right');
    ctx.pendingWorkspaceTabs.set('default', [tab]);
    ctx.sessionRecoveryBackup = record;
    set.mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });

    expect(() => saveWindowSession(ctx)).toThrow('storage unavailable');
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith('session.windowRecovery', record);
    expect(ctx.pendingWorkspaceTabs.get('default')).toEqual([tab]);
  });

  it('respects the default-workspace restore setting and ignores a deleted workspace', () => {
    const layout = {
      enabled: true,
      ratio: 0.5,
      focusedPane: 'right',
      left: defaultPane,
      right: { ...defaultPane, workspaceId: 'removed' },
    };
    const { ctx, create, pending } = context(
      {
        version: 1,
        tabs: [saved('https://default.example/')],
        layout,
      },
      [],
      false,
    );
    restoreWindowSession(ctx, 704);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'urchin://newtab',
        workspaceId: 'default',
        paneId: 'right',
      }),
    );
    expect(pending.size).toBe(0);
  });

  it('never restores incognito tabs and falls back from an incognito layout', () => {
    const layout = {
      enabled: true,
      ratio: 0.5,
      focusedPane: 'left',
      left: { workspaceId: 'incognito', sidebar },
      right: defaultPane,
    };
    const record = {
      version: 1,
      layout,
      tabs: [
        { ...saved('https://private.example/'), workspaceId: 'incognito' },
        saved('https://normal.example/'),
      ],
    };
    const { ctx, create, pending } = context(record);
    restoreWindowSession(ctx, 706);

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://normal.example/', workspaceId: 'default' }),
    );
    expect(pending.has('incognito')).toBe(false);
    expect(ctx.sessionLayout?.left.workspaceId).toBe('default');
  });

  it('omits incognito tabs and pending data when saving the window session', () => {
    const { ctx, set } = context(null);
    const normal = {
      id: 1,
      windowId: 1,
      url: 'https://normal.example/',
      title: '',
      active: true,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: false,
      indexInWindow: 1,
      workspaceId: 'default',
      paneId: 'left',
      viewKind: 'browser',
      dirty: false,
      pinned: false,
      frozen: false,
    };
    const privateTab = {
      ...normal,
      id: 2,
      url: 'https://private.example/',
      workspaceId: 'incognito',
    };
    ctx.tabManager.query = vi.fn(() => [normal, privateTab] as never);
    ctx.pendingWorkspaceTabs.set('incognito', [
      { url: 'https://pending-private.example/', title: '', active: false },
    ]);
    ctx.sessionLayout = {
      enabled: true,
      ratio: 0.5,
      focusedPane: 'left',
      left: { workspaceId: 'incognito', sidebar },
      right: defaultPane,
    };

    saveWindowSession(ctx);
    const record = (set.mock.calls as unknown as [string, unknown][]).find(
      ([key]) => key === 'session.window',
    )?.[1] as { tabs: Record<string, unknown>[]; layout: { left: { workspaceId: string } } };
    expect(record.tabs).toHaveLength(1);
    expect(record.tabs[0]?.url).toBe('https://normal.example/');
    expect(record.layout.left.workspaceId).toBe('default');
  });

  it('strips incognito tabs from recovery backups', () => {
    const record = {
      version: 1,
      layout: { enabled: true },
      tabs: [
        saved('https://normal.example/'),
        { ...saved('https://private.example/'), workspaceId: 'incognito' },
      ],
    };
    const { ctx, set } = context(record);
    restoreWindowSession(ctx, 707);
    saveWindowSession(ctx);

    const backup = (set.mock.calls as unknown as [string, unknown][]).find(
      ([key]) => key === 'session.windowRecovery',
    )?.[1] as { tabs: Record<string, unknown>[] };
    expect(backup.tabs).toHaveLength(1);
    expect(backup.tabs[0]?.url).toBe('https://normal.example/');
  });

  // ── 固定/冷冻持久化（2026-11-29 用户指令：重启不清零）──

  it('skips saved-active frozen tabs when choosing the restored active tab', () => {
    const record = {
      version: 1,
      layout: null,
      tabs: [
        {
          url: 'https://pinned.example/',
          title: 'p',
          active: false,
          workspaceId: 'default',
          pinned: true,
        },
        {
          url: 'https://frozen.example/',
          title: 'f',
          active: true,
          workspaceId: 'default',
          frozen: true,
        },
      ],
    };
    const { ctx, create, setActive, setPinned, setFrozen } = context(record);
    restoreWindowSession(ctx, 705);

    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ url: 'https://frozen.example/', deferInitialLoad: true }),
    );
    expect(setActive).toHaveBeenCalledWith(1);
    expect(setPinned).toHaveBeenCalledWith(1, true);
    expect(setFrozen).toHaveBeenCalledWith(2, true);
    expect(setActive.mock.invocationCallOrder[0]).toBeLessThan(
      setFrozen.mock.invocationCallOrder[0]!,
    );
  });

  it('restores an all-frozen workspace without a fallback newtab and clears pending', () => {
    // 全部标签为冷冻态：restoreSavedTabs 返回 null（无活动页），但标签已全部
    // 创建——不得再新建 newtab 兜底，且 pending 条目必须清空，否则退出保存
    // 时 pending 残留与 live 标签合并，下一轮启动同批标签重复恢复、逐次翻倍。
    const record = {
      version: 1,
      layout: null,
      tabs: [
        {
          url: 'https://frozen-a.example/',
          title: 'a',
          active: false,
          workspaceId: 'default',
          frozen: true,
        },
        {
          url: 'https://frozen-b.example/',
          title: 'b',
          active: false,
          workspaceId: 'default',
          frozen: true,
        },
      ],
    };
    const { ctx, create, pending, setActive, setFrozen } = context(record);
    const createMock = create as unknown as {
      mockImplementation: (
        impl: (input: { url: string; workspaceId?: string; active?: boolean }) => { id: number },
      ) => void;
      mock: { calls: { url: string }[] };
    };
    const frozenMock = setFrozen as unknown as {
      mockImplementation: (impl: (id: number, frozen: boolean) => void) => void;
    };

    // 共享 mock 的 query 恒返回 []（无标签登记集合）；本用例需验证
    // saveWindowSession 读回刚恢复的标签，故为 create/setFrozen/query 补登记。
    const store = new Map<
      number,
      {
        id: number;
        url: string;
        title: string;
        workspaceId: string;
        active: boolean;
        frozen: boolean;
      }
    >();
    createMock.mockImplementation((input) => {
      const id = store.size + 1;
      store.set(id, {
        id,
        url: input.url,
        title: '',
        workspaceId: input.workspaceId ?? 'default',
        active: input.active ?? false,
        frozen: false,
      });
      return { id };
    });
    frozenMock.mockImplementation((id, frozen) => {
      const tab = store.get(id);
      if (tab) tab.frozen = frozen;
    });
    (ctx.tabManager as unknown as { query: () => unknown[] }).query = () =>
      Array.from(store.values());

    restoreWindowSession(ctx, 706);

    // 只创建两条冷冻标签，不追加 urchin://newtab 兜底页
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ deferInitialLoad: true, active: false }),
    );
    const createdUrls = createMock.mock.calls.map((call) => call.url);
    expect(createdUrls).not.toContain('urchin://newtab');
    expect(setActive).not.toHaveBeenCalled();
    // pending 已消费，退出保存时不会重复写入同批条目
    expect(pending.size).toBe(0);

    saveWindowSession(ctx);
    const set = ctx.settingsManager.set as unknown as { mock: { calls: unknown[][] } };
    const write = set.mock.calls.find((call) => call[0] === 'session.window');
    expect(write).toBeDefined();
    const savedTabs = (write![1] as { tabs: { url: string; frozen?: boolean }[] }).tabs;
    expect(savedTabs).toHaveLength(2);
    expect(savedTabs.every((tab) => tab.url.startsWith('https://frozen'))).toBe(true);
    expect(savedTabs.every((tab) => tab.frozen === true)).toBe(true);
  });

  it('persists pinned/frozen flags and omits them for regular tabs', () => {
    const { ctx, set } = context(null);
    const snapshot = (over: {
      id: number;
      url: string;
      active: boolean;
      pinned?: boolean;
      frozen?: boolean;
    }) =>
      ({
        id: over.id,
        windowId: 1,
        url: over.url,
        title: '',
        favicon: undefined,
        active: over.active,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        crashed: false,
        indexInWindow: over.id,
        workspaceId: 'default',
        paneId: 'left',
        viewKind: 'browser',
        dirty: false,
        pinned: over.pinned ?? false,
        frozen: over.frozen ?? false,
      }) as never;
    ctx.tabManager.query = vi.fn(
      () =>
        [
          snapshot({ id: 1, url: 'https://pinned.example/', active: true, pinned: true }),
          snapshot({ id: 2, url: 'https://frozen.example/', active: false, frozen: true }),
          snapshot({ id: 3, url: 'https://plain.example/', active: false }),
        ] as never,
    );

    saveWindowSession(ctx);
    const record = (set.mock.calls as unknown as [string, unknown][]).find(
      ([key]) => key === 'session.window',
    )?.[1] as {
      tabs: Record<string, unknown>[];
    };
    expect(record.tabs).toEqual([
      {
        workspaceId: 'default',
        url: 'https://pinned.example/',
        title: '',
        active: true,
        paneId: 'left',
        pinned: true,
      },
      {
        workspaceId: 'default',
        url: 'https://frozen.example/',
        title: '',
        active: false,
        paneId: 'left',
        frozen: true,
      },
      // 普通标签不写 pinned/frozen 键（保持旧记录形状）
      {
        workspaceId: 'default',
        url: 'https://plain.example/',
        title: '',
        active: false,
        paneId: 'left',
      },
    ]);
  });

  // 僵尸记录过滤（2026-12-01「标签关不掉」修复）：webContents 已销毁的标签
  // 不再写进会话，否则下次启动会把它原样恢复，把「关不掉的标签」永久固化。
  it('omits tabs whose webContents is already destroyed', () => {
    const { ctx, set } = context(null);
    const snapshot = (id: number, url: string, active: boolean) =>
      ({
        id,
        windowId: 1,
        url,
        title: '',
        favicon: undefined,
        active,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        crashed: false,
        indexInWindow: id,
        workspaceId: 'default',
        paneId: 'left',
        viewKind: 'browser',
        dirty: false,
        pinned: false,
        frozen: false,
      }) as never;
    ctx.tabManager.query = vi.fn(
      () =>
        [
          snapshot(1, 'https://alive.example/', true),
          snapshot(2, 'https://zombie.example/', false),
        ] as never,
    );
    // 仅 id=1 存活；id=2 是已销毁的僵尸记录
    (ctx.tabManager as unknown as { isTabAlive: (id: number) => boolean }).isTabAlive = (id) =>
      id === 1;

    saveWindowSession(ctx);
    const record = (set.mock.calls as unknown as [string, unknown][]).find(
      ([key]) => key === 'session.window',
    )?.[1] as { tabs: { url: string }[] };
    expect(record.tabs).toHaveLength(1);
    expect(record.tabs[0]?.url).toBe('https://alive.example/');
  });
});
