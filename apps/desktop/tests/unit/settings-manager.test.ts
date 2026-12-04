/**
 * SettingsManager 单元测试。
 *
 * 验证：
 * 1. get：返回默认值 / 不存在的键返回 undefined
 * 2. set：存储新值 / 覆盖已有值 / 触发 'changed' 事件
 * 3. getAll：返回全部条目
 * 4. has：存在返回 true / 不存在返回 false
 * 5. delete：移除条目并触发事件（值为 undefined）
 * 6. 默认设置预填充（searchEngine / language 等）
 * 7. events：on/off 监听器注册与移除
 */
import { describe, it, expect, vi } from 'vitest';
import { SettingsManager } from '../../src/main/settings';

describe('SettingsManager', () => {
  // ===== 默认设置预填充 =====

  it('default settings: searchEngine is "baidu"', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('searchEngine')).toBe('baidu');
  });

  it('default settings: downloadsPath is empty string', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('downloadsPath')).toBe('');
  });

  it('default settings: blockTrackers and doNotTrack are true', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('blockTrackers')).toBe(true);
    expect(mgr.get('doNotTrack')).toBe(true);
  });

  // ===== get 测试 =====

  it('get: returns default value for existing key', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('language')).toBe('zh-CN');
  });

  it('get: returns undefined for non-existent key', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('nonExistentKey')).toBeUndefined();
  });

  // ===== set 测试 =====

  it('set: stores value', () => {
    const mgr = new SettingsManager();

    mgr.set('customKey', 'customValue');

    expect(mgr.get('customKey')).toBe('customValue');
  });

  it('set: overwrites existing value', () => {
    const mgr = new SettingsManager();

    mgr.set('language', 'en-US');

    expect(mgr.get('language')).toBe('en-US');
  });

  it('set: emits changed event with key and value', () => {
    const mgr = new SettingsManager();
    const listener = vi.fn();
    mgr.on('changed', listener);

    mgr.set('language', 'en-US');

    expect(listener).toHaveBeenCalledWith('language', 'en-US');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  // ===== getAll 测试 =====

  it('getAll: returns all entries including defaults', () => {
    const mgr = new SettingsManager();

    mgr.set('customKey', 'customValue');

    const entries = mgr.getAll();

    // 默认项（language/searchEngine/downloadsPath/data.directory/blockTrackers/doNotTrack/blockAds/links.openInNewTab/
    //   pi.model/pi.apiKey/pi.providerId/pi.baseUrl/
    //   debug.sidebarHoverDelay/ui.rightSidebarAutoExpand/ui.rightSidebarWidth/ui.leftSidebarWidth 侧栏宽度/
    //   ui.statusBall.sensitivityVertical/ui.statusBall.sensitivityHorizontal 悬浮球灵敏度/
    //   theme 悬浮球主题/home.frequentSites/home.frequentSiteOrder/home.recentSiteOrder/
    //   window.bounds 窗口几何记忆，主进程内部状态/
    //   translate.targetLang/translate.engine/translate.autoTranslate 网页翻译 dev.79/
    //   ui.workspaceSwitcherMode 折叠态工作区切换模式 TP7/
    //   startup.restoreTabs 标签恢复开关 TP4/session.lastTabs 标签快照 TP4/
    //   session.window/session.windowRecovery 主窗口双栏会话与恢复备份/
    //   workspaces.registry 工作区注册表 TP7/
    //   clipper.* 剪藏默认格式/清洗/选中优先/懒加载/尾部信息栏剪除/模板/保存路径 8 项/
    //   notebook.state 笔记与便利贴整体状态 M27/
    //   mail.state 邮箱页三区栏宽 2026-11-10/
    //   transit.items 中转区项目索引/
    //   ui.minimizeToTray 关闭窗口驻留托盘默认关闭 2026-11-10/
    //   tabs.autoReleaseMinutes 标签内存自动回收阈值 2026-12-04） + 自定义 1 项
    expect(entries).toHaveLength(49);
    expect(mgr.get('home.frequentSiteOrder')).toEqual([]);
    expect(mgr.get('home.recentSiteOrder')).toEqual([]);

    const keys = entries.map((e) => e.key);
    expect(keys).toContain('language');
    expect(keys).toContain('searchEngine');
    expect(keys).toContain('downloadsPath');
    expect(keys).toContain('data.directory');
    expect(keys).toContain('blockTrackers');
    expect(keys).toContain('doNotTrack');
    expect(keys).toContain('blockAds');
    expect(keys).toContain('links.openInNewTab');
    expect(keys).toContain('pi.model');
    expect(keys).toContain('pi.apiKey');
    expect(keys).toContain('pi.providerId');
    expect(keys).toContain('pi.baseUrl');
    expect(keys).toContain('window.bounds');
    expect(keys).toContain('translate.targetLang');
    expect(keys).toContain('translate.engine');
    expect(keys).toContain('translate.autoTranslate');
    expect(keys).toContain('clipper.defaultFormat');
    expect(keys).toContain('clipper.cleanSnapshot');
    expect(keys).toContain('clipper.selectionPriority');
    expect(keys).toContain('clipper.trimBoilerplate');
    expect(keys).toContain('clipper.properties');
    expect(keys).toContain('clipper.content');
    expect(keys).toContain('notebook.state');
    expect(keys).toContain('mail.state');
    expect(keys).toContain('ui.minimizeToTray');
    expect(keys).toContain('customKey');
  });

  it('ui defaults: 左侧悬停展开默认关闭、折叠态工作区切换默认点击卡片', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('ui.leftSidebarAutoExpand')).toBe(false);
    expect(mgr.get('ui.rightSidebarAutoExpand')).toBe(false);
    expect(mgr.get('ui.minimizeToTray')).toBe(false);
    expect(mgr.get('ui.workspaceSwitcherMode')).toBe('cards');
  });

  it('window.bounds: defaults to null and round-trips through persistence (窗口状态记忆)', () => {
    const saved = { get: vi.fn().mockReturnValue(null), set: vi.fn() };
    const mgr = new SettingsManager(saved);

    // 默认 null = 尚无记录
    expect(mgr.get('window.bounds')).toBeNull();

    mgr.set('window.bounds', { x: 10, y: 20, width: 1024, height: 768, isMaximized: false });
    expect(saved.set).toHaveBeenCalledWith('settings:window.bounds', {
      x: 10,
      y: 20,
      width: 1024,
      height: 768,
      isMaximized: false,
    });

    // 重启场景：持久化已有记录 → 构造时覆盖默认 null
    const restarted = new SettingsManager({
      get: vi.fn().mockReturnValue({ x: 10, y: 20, width: 1024, height: 768, isMaximized: true }),
      set: vi.fn(),
    });
    expect(restarted.get('window.bounds')).toEqual({
      x: 10,
      y: 20,
      width: 1024,
      height: 768,
      isMaximized: true,
    });
  });

  // 回归（2026-11-09）：下列键曾漏登记 DEFAULT_SETTINGS。SettingsManager 构造时
  // 只加载 DEFAULT_SETTINGS 中列出的键，漏登记的键「set 能落盘、重启读不回」——
  // 表现为工作区/已打开标签丢失，以及右侧栏宽度、悬浮球灵敏度每次重启被重置。
  it('session/workspace/UI keys: are registered with safe defaults', () => {
    const mgr = new SettingsManager();

    expect(mgr.get('session.lastTabs')).toEqual([]);
    expect(mgr.get('workspaces.registry')).toBeNull();
    expect(mgr.get('ui.rightSidebarWidth')).toBe(120);
    expect(mgr.get('ui.leftSidebarWidth')).toBe(120);
    expect(mgr.get('debug.sidebarHoverDelay')).toBe(60);
    expect(mgr.get('ui.statusBall.sensitivityVertical')).toBe(1);
    expect(mgr.get('ui.statusBall.sensitivityHorizontal')).toBe(1);
    expect(mgr.get('theme')).toBe('light');
  });

  it('session/workspace/UI keys: survive restart through persistence', () => {
    const store = new Map<string, unknown>();
    const persistence = {
      get: <T>(key: string): T | null => (store.has(key) ? (store.get(key) as T) : null),
      set: <T>(key: string, value: T): void => {
        store.set(key, value);
      },
    };
    const lastTabs = [
      { url: 'https://example.com/', title: 'Example', workspaceId: 'default', active: true },
    ];
    const registry = {
      version: 1,
      workspaces: [
        { id: 'default', name: '默认工作区', color: 'amber', isDefault: true, createdAt: 0 },
        { id: 'ws-1', name: '工作', color: 'violet', isDefault: false, createdAt: 1 },
      ],
    };

    const first = new SettingsManager(persistence);
    first.set('session.lastTabs', lastTabs);
    first.set('workspaces.registry', registry);
    first.set('ui.rightSidebarWidth', 240);
    first.set('ui.statusBall.sensitivityVertical', 5);
    first.set('ui.statusBall.sensitivityHorizontal', 2.5);

    // 重启场景：同一持久化存储新建实例，构造时必须读回已保存值
    const restarted = new SettingsManager(persistence);
    expect(restarted.get('session.lastTabs')).toEqual(lastTabs);
    expect(restarted.get('workspaces.registry')).toEqual(registry);
    expect(restarted.get('ui.rightSidebarWidth')).toBe(240);
    expect(restarted.get('ui.statusBall.sensitivityVertical')).toBe(5);
    expect(restarted.get('ui.statusBall.sensitivityHorizontal')).toBe(2.5);
  });

  it('getAll: entries contain key and value fields', () => {
    const mgr = new SettingsManager();

    const entries = mgr.getAll();
    const langEntry = entries.find((e) => e.key === 'language');

    expect(langEntry).toBeDefined();
    expect(langEntry?.value).toBe('zh-CN');
  });

  // ===== has 测试 =====

  it('has: returns true for existing key', () => {
    const mgr = new SettingsManager();

    expect(mgr.has('language')).toBe(true);
  });

  it('has: returns false for non-existent key', () => {
    const mgr = new SettingsManager();

    expect(mgr.has('nonExistentKey')).toBe(false);
  });

  // ===== delete 测试 =====

  it('delete: removes key', () => {
    const mgr = new SettingsManager();

    expect(mgr.has('language')).toBe(true);

    const deleted = mgr.delete('language');

    expect(deleted).toBe(true);
    expect(mgr.has('language')).toBe(false);
    expect(mgr.get('language')).toBeUndefined();
  });

  it('delete: returns false for non-existent key', () => {
    const mgr = new SettingsManager();

    const deleted = mgr.delete('nonExistentKey');

    expect(deleted).toBe(false);
  });

  it('delete: emits changed event with undefined value', () => {
    const mgr = new SettingsManager();
    const listener = vi.fn();
    mgr.on('changed', listener);

    mgr.delete('language');

    expect(listener).toHaveBeenCalledWith('language', undefined);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('delete: does not emit event for non-existent key', () => {
    const mgr = new SettingsManager();
    const listener = vi.fn();
    mgr.on('changed', listener);

    mgr.delete('nonExistentKey');

    expect(listener).not.toHaveBeenCalled();
  });

  // ===== events 测试 =====

  it('events: on/off listener registration', () => {
    const mgr = new SettingsManager();
    const listener = vi.fn();

    mgr.on('changed', listener);

    mgr.set('theme', 'dark');
    expect(listener).toHaveBeenCalledTimes(1);

    mgr.off('changed', listener);

    mgr.set('theme', 'light');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('events: multiple listeners are all invoked', () => {
    const mgr = new SettingsManager();
    const listener1 = vi.fn();
    const listener2 = vi.fn();

    mgr.on('changed', listener1);
    mgr.on('changed', listener2);

    mgr.set('theme', 'dark');

    expect(listener1).toHaveBeenCalledWith('theme', 'dark');
    expect(listener2).toHaveBeenCalledWith('theme', 'dark');
  });

  it('events: set on new key also emits changed', () => {
    const mgr = new SettingsManager();
    const listener = vi.fn();
    mgr.on('changed', listener);

    mgr.set('newKey', { nested: 'object' });

    expect(listener).toHaveBeenCalledWith('newKey', { nested: 'object' });
  });

  // ===== persistence 测试 =====

  it('set: persists via persistence when provided', () => {
    const persistSet = vi.fn();
    const mgr = new SettingsManager({ get: vi.fn().mockReturnValue(null), set: persistSet });

    mgr.set('theme', 'dark');

    expect(persistSet).toHaveBeenCalledWith('settings:theme', 'dark');
  });

  it('set: swallows persistence error gracefully', () => {
    const persistSet = vi.fn().mockImplementation(() => {
      throw new Error('disk full');
    });
    const mgr = new SettingsManager({ get: vi.fn().mockReturnValue(null), set: persistSet });

    expect(() => mgr.set('theme', 'dark')).not.toThrow();
    expect(mgr.get('theme')).toBe('dark');
  });

  it('delete: persists deletion when persistence has delete method', () => {
    const persistDelete = vi.fn();
    const mgr = new SettingsManager({
      get: vi.fn().mockReturnValue(null),
      set: vi.fn(),
      delete: persistDelete,
    });

    mgr.delete('language');

    expect(persistDelete).toHaveBeenCalledWith('settings:language');
  });

  it('delete: swallows persistence delete error gracefully', () => {
    const persistDelete = vi.fn().mockImplementation(() => {
      throw new Error('disk full');
    });
    const mgr = new SettingsManager({
      get: vi.fn().mockReturnValue(null),
      set: vi.fn(),
      delete: persistDelete,
    });

    expect(() => mgr.delete('theme')).not.toThrow();
    expect(mgr.has('theme')).toBe(false);
  });

  it('delete: does not call persistence.delete when method absent', () => {
    const persistSet = vi.fn();
    const mgr = new SettingsManager({ get: vi.fn().mockReturnValue(null), set: persistSet });

    expect(() => mgr.delete('theme')).not.toThrow();
  });

  // ===== secretStore（safeStorage 加密）测试 =====
  // 回归：2026-08-14 修复——settings key 含点号（pi.apiKey）不合法 ST6 白名单，
  // secret name 需做 `settings/<点转下划线>` 映射，否则读写抛 Invalid secret name 导致 apiKey 无法落盘。

  function createSecretStoreMock() {
    return {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      has: vi.fn().mockReturnValue(false),
    };
  }

  it('secret: set writes apiKey to secretStore with dot-free mapped name', async () => {
    const secretStore = createSecretStoreMock();
    const mgr = new SettingsManager(
      { get: vi.fn().mockReturnValue(null), set: vi.fn() },
      secretStore,
    );

    mgr.set('pi.apiKey', 'sk-test-123');
    // 等 fire-and-forget 的异步 set 完成
    await vi.waitFor(() => expect(secretStore.set).toHaveBeenCalled());

    expect(secretStore.set).toHaveBeenCalledWith('settings/pi_apiKey', 'sk-test-123');
  });

  it('secret: set with dot-free name must not throw (ST6 白名单校验)', () => {
    const secretStore = createSecretStoreMock();
    secretStore.set.mockRejectedValue(new Error('boom'));
    const mgr = new SettingsManager(
      { get: vi.fn().mockReturnValue(null), set: vi.fn() },
      secretStore,
    );

    // 失败仅记日志不抛（fire-and-forget .catch）
    expect(() => mgr.set('pi.apiKey', 'x')).not.toThrow();
  });

  it('secret: delete removes mapped name from secretStore', async () => {
    const secretStore = createSecretStoreMock();
    const mgr = new SettingsManager(
      { get: vi.fn().mockReturnValue(null), set: vi.fn() },
      secretStore,
    );

    mgr.delete('pi.apiKey');
    await vi.waitFor(() => expect(secretStore.delete).toHaveBeenCalled());
    expect(secretStore.delete).toHaveBeenCalledWith('settings/pi_apiKey');
  });

  it('secret: preload loads apiKey from mapped name', async () => {
    const secretStore = createSecretStoreMock();
    secretStore.get.mockResolvedValue('sk-preloaded');
    const mgr = new SettingsManager(
      { get: vi.fn().mockReturnValue(null), set: vi.fn() },
      secretStore,
    );

    await mgr.ensureSecretsLoaded();
    expect(secretStore.get).toHaveBeenCalledWith('settings/pi_apiKey');
    expect(mgr.get('pi.apiKey')).toBe('sk-preloaded');
  });
});
