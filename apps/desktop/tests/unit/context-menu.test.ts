/**
 * 右键菜单模块单元测试
 *
 * 验证：
 * 1. buildMenuTemplate——复制/粘贴/保存网页三项 + 分隔线，按 editFlags 置灰、内部页禁用保存
 *    （另含翻译项与「问二丫」项：有选区且已注入时出现）
 * 2. sanitizeFilename——Windows 非法字符清洗与空串回退
 * 3. saveCurrentPage——默认目录 <数据目录>/saved-pages/、取消、补扩展名、savePage('HTMLComplete')
 * 4. installTabContextMenu——对新建与存量 tab 的 webContents 挂接 context-menu 监听
 * 5. handleContextMenu——弹出坐标按 offset 补偿、复制/粘贴/保存动作分发、内部页禁止保存
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildMenuTemplate,
  sanitizeFilename,
  saveCurrentPage,
  installTabContextMenu,
  handleContextMenu,
  type ContextMenuTemplateItem,
  type ContextMenuTabInfo,
} from '../../src/main/context-menu';
import { TabManager } from '../../src/main/tabs/tab-manager';
import type { BrowserViewLike, WebContentsLike } from '../../src/main/tabs/types';

/**
 * 菜单运行时共享 mock（vi.hoisted：必须在 vi.mock factory 之前初始化）。
 * showSaveDialog / buildFromTemplate / fromWebContents 供各测试用例配置返回值与捕获模板。
 */
const contextMenuRuntime = vi.hoisted(() => {
  const runtime: {
    showSaveDialog: ReturnType<typeof vi.fn>;
    lastTemplate: ContextMenuTemplateItem[] | null;
    lastPopup: { x: number; y: number } | null;
    ownerWindow: unknown;
  } = {
    showSaveDialog: vi.fn(),
    lastTemplate: null,
    lastPopup: null,
    ownerWindow: null,
  };
  return runtime;
});

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (template: ContextMenuTemplateItem[]) => {
      contextMenuRuntime.lastTemplate = template;
      return {
        popup: (opts: { x?: number; y?: number }) => {
          contextMenuRuntime.lastPopup = { x: opts.x ?? 0, y: opts.y ?? 0 };
        },
      };
    },
  },
  dialog: {
    showSaveDialog: (...args: unknown[]) =>
      contextMenuRuntime.showSaveDialog(...args) as Promise<unknown>,
  },
  BrowserWindow: {
    fromWebContents: () => contextMenuRuntime.ownerWindow,
  },
}));

/** 创建 mock WebContents（context-menu 监听记录 + copy/paste/savePage mock）。 */
function createMockWebContents(): WebContentsLike & {
  _contextMenuListeners: ((...args: unknown[]) => void)[];
  copy: ReturnType<typeof vi.fn>;
  paste: ReturnType<typeof vi.fn>;
  savePage: ReturnType<typeof vi.fn>;
  _emitContextMenu: (params: Record<string, unknown>) => void;
} {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const contextMenuListeners: ((...args: unknown[]) => void)[] = [];
  return {
    loadURL: (url: string) => {
      void url;
      return Promise.resolve();
    },
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    stop: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    canGoBack: () => false,
    canGoForward: () => false,
    destroy: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
      if (event === 'context-menu') contextMenuListeners.push(handler);
    },
    once: (event: string, handler: (...args: unknown[]) => void) => {
      const arr = listeners.get(event) ?? [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    executeJavaScript: vi.fn().mockResolvedValue(null),
    getURL: vi.fn().mockReturnValue('about:blank'),
    copy: vi.fn(),
    paste: vi.fn(),
    savePage: vi.fn().mockResolvedValue(undefined),
    get _contextMenuListeners() {
      return contextMenuListeners;
    },
    _emitContextMenu: (params: Record<string, unknown>) => {
      contextMenuListeners.forEach((fn) => fn({}, params));
    },
  };
}

/** 创建 mock BrowserView。 */
function createMockBrowserView(): BrowserViewLike {
  const webContents = createMockWebContents();
  return { webContents, setBounds: vi.fn() };
}

/** 收集菜单项的 label / enabled。 */
function resolveItems(items: ContextMenuTemplateItem[]): {
  labels: string[];
  enabled: Record<string, boolean>;
} {
  const labels: string[] = [];
  const enabled: Record<string, boolean> = {};
  for (const item of items) {
    if ('type' in item) {
      labels.push('---');
    } else {
      labels.push(item.label);
      enabled[item.label] = item.enabled;
    }
  }
  return { labels, enabled };
}

/** 触发菜单模板中的 click（按 label 定位）。 */
function clickItem(items: ContextMenuTemplateItem[], label: string): void {
  const item = items.find((i) => 'label' in i && i.label === label);
  expect(item).toBeDefined();
  if (item && 'label' in item) item.click?.();
}

describe('buildMenuTemplate', () => {
  const actions = { copy: vi.fn(), paste: vi.fn(), save: vi.fn() };
  const externalTab: ContextMenuTabInfo = { url: 'https://example.com/page', title: '示例' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render copy / paste / save with separator', () => {
    const { labels } = resolveItems(buildMenuTemplate({}, externalTab, actions));
    expect(labels).toEqual(['复制', '粘贴', '---', '保存网页为…']);
  });

  it('should disable copy when editFlags.canCopy is false', () => {
    const { enabled } = resolveItems(
      buildMenuTemplate({ editFlags: { canCopy: false, canPaste: true } }, externalTab, actions),
    );
    expect(enabled['复制']).toBe(false);
    expect(enabled['粘贴']).toBe(true);
  });

  it('should disable paste when editFlags.canPaste is false', () => {
    const { enabled } = resolveItems(
      buildMenuTemplate({ editFlags: { canCopy: true, canPaste: false } }, externalTab, actions),
    );
    expect(enabled['粘贴']).toBe(false);
  });

  it('should keep copy/paste enabled when editFlags missing (test mock compatibility)', () => {
    const { enabled } = resolveItems(buildMenuTemplate({}, externalTab, actions));
    expect(enabled['复制']).toBe(true);
    expect(enabled['粘贴']).toBe(true);
  });

  it('should disable save for urchin:// internal pages', () => {
    const internalTab: ContextMenuTabInfo = { url: 'urchin://newtab', title: '新标签页' };
    const { enabled } = resolveItems(buildMenuTemplate({}, internalTab, actions));
    expect(enabled['保存网页为…']).toBe(false);
  });

  it('should keep save enabled when tab is undefined', () => {
    const { enabled } = resolveItems(buildMenuTemplate({}, undefined, actions));
    expect(enabled['保存网页为…']).toBe(true);
  });

  it('should invoke action callbacks on click', () => {
    const items = buildMenuTemplate({}, externalTab, actions);
    clickItem(items, '复制');
    clickItem(items, '粘贴');
    clickItem(items, '保存网页为…');
    expect(actions.copy).toHaveBeenCalledTimes(1);
    expect(actions.paste).toHaveBeenCalledTimes(1);
    expect(actions.save).toHaveBeenCalledTimes(1);
  });
});

describe('sanitizeFilename', () => {
  it('should strip Windows-illegal characters', () => {
    expect(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });

  it('should strip illegal chars to underscores (valid filename)', () => {
    expect(sanitizeFilename('***')).toBe('___');
  });

  it('should fall back to default name for whitespace-only result', () => {
    expect(sanitizeFilename('   ', 'page')).toBe('page');
  });
});

describe('saveCurrentPage', () => {
  const testTab: ContextMenuTabInfo = { url: 'https://example.com', title: '示例标题' };

  function createDeps() {
    return {
      getDataDir: () => 'C:\\urchin-data',
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    contextMenuRuntime.ownerWindow = null;
  });

  it('should default to <dataDir>/saved-pages (independent of download dir)', async () => {
    const wc = createMockWebContents();

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: 'C:\\urchin-data\\saved-pages\\示例标题.html',
    });

    await saveCurrentPage(wc as never, testTab, createDeps());

    expect(contextMenuRuntime.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'C:\\urchin-data\\saved-pages\\示例标题.html',
      }),
    );
  });

  it('should pass owner window when available', async () => {
    const wc = createMockWebContents();
    const owner = { isDestroyed: () => false };
    contextMenuRuntime.ownerWindow = owner;

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: 'C:\\saved\\示例标题.html',
    });

    await saveCurrentPage(wc as never, testTab, createDeps());

    expect(contextMenuRuntime.showSaveDialog).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ defaultPath: 'C:\\urchin-data\\saved-pages\\示例标题.html' }),
    );
  });

  it('should return saved:false and not save when dialog canceled', async () => {
    const wc = createMockWebContents();

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: true,
      filePath: null,
    });

    const result = await saveCurrentPage(wc as never, testTab, createDeps());

    expect(result).toEqual({ saved: false });
    expect(wc.savePage).not.toHaveBeenCalled();
  });

  it('should append .html when user stripped the extension', async () => {
    const wc = createMockWebContents();

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: 'C:\\saves\\page',
    });

    const result = await saveCurrentPage(wc as never, testTab, createDeps());

    expect(wc.savePage).toHaveBeenCalledWith('C:\\saves\\page.html', 'HTMLComplete');
    expect(result).toEqual({ saved: true, path: 'C:\\saves\\page.html' });
  });

  it('should keep existing extension untouched', async () => {
    const wc = createMockWebContents();

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: 'C:\\saves\\page.htm',
    });

    await saveCurrentPage(wc as never, testTab, createDeps());

    expect(wc.savePage).toHaveBeenCalledWith('C:\\saves\\page.htm', 'HTMLComplete');
  });
});

describe('installTabContextMenu', () => {
  function createTabManager(): TabManager {
    return new TabManager(() => createMockBrowserView());
  }

  function createDeps() {
    return { getDataDir: () => 'C:\\data' };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should attach context-menu listener to existing tabs at install time', () => {
    const tabManager = createTabManager();
    const tab = tabManager.create({ windowId: 1, url: 'https://example.com' });
    const wc = tab.webContents as unknown as ReturnType<typeof createMockWebContents>;

    expect(wc._contextMenuListeners).toHaveLength(0);
    installTabContextMenu(tabManager, createDeps());
    expect(wc._contextMenuListeners).toHaveLength(1);
  });

  it('should attach listener to tabs created after install', () => {
    const tabManager = createTabManager();
    installTabContextMenu(tabManager, createDeps());

    const tab = tabManager.create({ windowId: 1, url: 'https://example.com' });
    const wc = tab.webContents as unknown as ReturnType<typeof createMockWebContents>;
    expect(wc._contextMenuListeners).toHaveLength(1);
  });

  it('should execute copy/paste on the tab webContents via menu click', () => {
    const tabManager = createTabManager();
    installTabContextMenu(tabManager, createDeps());
    const tab = tabManager.create({ windowId: 1, url: 'https://example.com' });
    const wc = tab.webContents as unknown as ReturnType<typeof createMockWebContents>;

    wc._emitContextMenu({ x: 10, y: 20, editFlags: { canCopy: true, canPaste: true } });

    const items = contextMenuRuntime.lastTemplate;
    expect(items).not.toBeNull();
    clickItem(items!, '复制');
    clickItem(items!, '粘贴');
    expect(wc.copy).toHaveBeenCalledTimes(1);
    expect(wc.paste).toHaveBeenCalledTimes(1);
  });

  it('should compensate popup coordinates by BrowserView offset', () => {
    const tabManager = new TabManager(() => ({
      webContents: createMockWebContents(),
      setBounds: vi.fn(),
      getBounds: () => ({ x: 44, y: 0, width: 900, height: 700 }),
    }));
    installTabContextMenu(tabManager, createDeps());
    const tab = tabManager.create({ windowId: 1, url: 'https://example.com' });
    const wc = tab.webContents as unknown as ReturnType<typeof createMockWebContents>;

    contextMenuRuntime.lastPopup = null;
    wc._emitContextMenu({ x: 100, y: 200, editFlags: { canCopy: true, canPaste: true } });

    expect(contextMenuRuntime.lastPopup).toEqual({ x: 144, y: 200 });
  });
});

describe('handleContextMenu', () => {
  const deps = { getDataDir: () => 'C:\\data' };

  beforeEach(() => {
    vi.clearAllMocks();
    contextMenuRuntime.ownerWindow = null;
  });

  it('should popup menu with params coordinates when no offset', () => {
    const wc = createMockWebContents();

    handleContextMenu(
      wc as never,
      { x: 50, y: 60, editFlags: { canCopy: true, canPaste: true } } as never,
      undefined,
      deps,
    );

    expect(contextMenuRuntime.lastPopup).toEqual({ x: 50, y: 60 });
  });

  it('should add offset to popup coordinates', () => {
    const wc = createMockWebContents();

    handleContextMenu(
      wc as never,
      { x: 50, y: 60, editFlags: { canCopy: true, canPaste: true } } as never,
      undefined,
      deps,
      { x: 44, y: 10 },
    );

    expect(contextMenuRuntime.lastPopup).toEqual({ x: 94, y: 70 });
  });

  it('should execute copy / paste on click', () => {
    const wc = createMockWebContents();
    const tabInfo: ContextMenuTabInfo = { url: 'https://example.com', title: '示例' };

    handleContextMenu(
      wc as never,
      { x: 0, y: 0, editFlags: { canCopy: true, canPaste: true } } as never,
      tabInfo,
      deps,
    );

    const items = contextMenuRuntime.lastTemplate;
    expect(items).not.toBeNull();
    clickItem(items!, '复制');
    clickItem(items!, '粘贴');
    expect(wc.copy).toHaveBeenCalledTimes(1);
    expect(wc.paste).toHaveBeenCalledTimes(1);
  });

  it('should not save for urchin:// internal pages even when save clicked', () => {
    const wc = createMockWebContents();
    const internalTab: ContextMenuTabInfo = { url: 'urchin://newtab', title: '新标签页' };

    handleContextMenu(
      wc as never,
      { x: 0, y: 0, editFlags: { canCopy: true, canPaste: true } } as never,
      internalTab,
      deps,
    );

    const items = contextMenuRuntime.lastTemplate;
    expect(items).not.toBeNull();
    clickItem(items!, '保存网页为…');
    expect(contextMenuRuntime.showSaveDialog).not.toHaveBeenCalled();
    expect(wc.savePage).not.toHaveBeenCalled();
  });

  it('should save for external pages when save clicked', async () => {
    const wc = createMockWebContents();
    const externalTab: ContextMenuTabInfo = { url: 'https://example.com', title: '示例' };

    contextMenuRuntime.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: 'C:\\saved\\示例.html',
    });

    handleContextMenu(
      wc as never,
      { x: 0, y: 0, editFlags: { canCopy: true, canPaste: true } } as never,
      externalTab,
      deps,
    );

    const items = contextMenuRuntime.lastTemplate;
    expect(items).not.toBeNull();
    clickItem(items!, '保存网页为…');
    // 保存为异步流程（对话框 → savePage），等待微任务完成后再断言
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wc.savePage).toHaveBeenCalledWith('C:\\saved\\示例.html', 'HTMLComplete');
  });
});

// ===== 翻译菜单项（M24 dev.81） =====

describe('buildMenuTemplate 翻译项', () => {
  const baseTab: ContextMenuTabInfo = { id: 1, url: 'https://example.com/', title: 'Example' };
  const baseActions = { copy: vi.fn(), paste: vi.fn(), save: vi.fn() };

  it('should append 翻译选中文字 with trimmed selection when wired', () => {
    const translateSelection = vi.fn();
    const items = buildMenuTemplate({ selectionText: ' Hello world ' }, baseTab, {
      ...baseActions,
      translateSelection,
    });
    const item = items.find((i) => 'label' in i && i.label === '翻译选中文字');
    expect(item).toBeDefined();
    if ('click' in item!) item.click?.();
    expect(translateSelection).toHaveBeenCalledWith('Hello world');
  });

  it('should show 恢复原文 instead of 翻译页面 while translation is active', () => {
    const restore = vi.fn();
    const items = buildMenuTemplate({}, baseTab, {
      ...baseActions,
      restore,
      isTranslating: () => true,
    });
    expect(items.some((i) => 'label' in i && i.label === '恢复原文')).toBe(true);
    expect(items.some((i) => 'label' in i && i.label === '翻译页面')).toBe(false);
  });

  it('should show enabled 翻译页面 on http page when inactive', () => {
    const translatePage = vi.fn();
    const items = buildMenuTemplate({}, baseTab, { ...baseActions, translatePage });
    const item = items.find((i) => 'label' in i && i.label === '翻译页面');
    expect(item).toMatchObject({ enabled: true });
  });

  it('should disable 翻译页面 on internal urchin:// pages', () => {
    const items = buildMenuTemplate(
      {},
      { ...baseTab, url: 'urchin://settings' },
      {
        ...baseActions,
        translatePage: vi.fn(),
      },
    );
    const item = items.find((i) => 'label' in i && i.label === '翻译页面');
    expect(item).toMatchObject({ enabled: false });
  });

  it('should omit all translate items when no translate actions wired', () => {
    const items = buildMenuTemplate({}, baseTab, baseActions);
    expect(
      items.some(
        (i) =>
          'label' in i &&
          (i.label === '翻译页面' || i.label === '翻译选中文字' || i.label === '恢复原文'),
      ),
    ).toBe(false);
  });

  it('handleContextMenu should pass tabId and offset-compensated coords to translateSelection', async () => {
    const translate = {
      isActive: vi.fn().mockReturnValue(false),
      translatePage: vi.fn(),
      translateSelection: vi.fn(),
      restore: vi.fn(),
    };
    const wc = {
      copy: vi.fn(),
      paste: vi.fn(),
      savePage: vi.fn(),
    } as unknown as Electron.WebContents;
    handleContextMenu(
      wc,
      {
        x: 5,
        y: 6,
        selectionText: 'Hi',
        editFlags: { canCopy: true, canPaste: false },
      } as Electron.ContextMenuParams,
      baseTab,
      { getDataDir: () => 'C:/data', translate },
      { x: 10, y: 20 },
    );
    clickItem(contextMenuRuntime.lastTemplate!, '翻译选中文字');
    // 选区几何采集是异步的（executeJavaScript），派发在微任务里
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 无 executeJavaScript（测试替身）：几何缺省，第五参为 undefined
    expect(translate.translateSelection).toHaveBeenCalledWith(1, 'Hi', 15, 26, undefined);
  });

  it('handleContextMenu should pass offset-compensated selection geometry to translateSelection', async () => {
    const translate = {
      isActive: vi.fn().mockReturnValue(false),
      translatePage: vi.fn(),
      translateSelection: vi.fn(),
      restore: vi.fn(),
    };
    const wc = {
      copy: vi.fn(),
      paste: vi.fn(),
      savePage: vi.fn(),
      executeJavaScript: vi.fn().mockResolvedValue({
        x: 100,
        y: 200,
        width: 320,
        height: 69,
        lines: 3,
      }),
    } as unknown as Electron.WebContents;
    handleContextMenu(
      wc,
      {
        x: 5,
        y: 6,
        selectionText: 'Hello',
        editFlags: { canCopy: true, canPaste: true },
      } as unknown as Electron.ContextMenuParams,
      baseTab,
      { getDataDir: () => 'C:/data', translate },
      { x: 10, y: 20 },
    );
    clickItem(contextMenuRuntime.lastTemplate!, '翻译选中文字');
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 选区几何随行（x/y 已按 BrowserView 偏移补偿；宽高/行数原样）
    expect(translate.translateSelection).toHaveBeenCalledWith(1, 'Hello', 15, 26, {
      x: 110,
      y: 220,
      width: 320,
      height: 69,
      lines: 3,
    });
  });
});

// ===== 问二丫菜单项（2026-12-09） =====

describe('buildMenuTemplate 问二丫项', () => {
  const baseTab: ContextMenuTabInfo = { id: 7, url: 'https://example.com/', title: 'Example' };
  const baseActions = { copy: vi.fn(), paste: vi.fn(), save: vi.fn() };
  const labels = (items: ContextMenuTemplateItem[]) =>
    items.filter((i) => 'label' in i).map((i) => (i as { label: string }).label);

  it('should append 问二丫 after 翻译选中文字 with the trimmed selection when wired', () => {
    const askErya = vi.fn();
    const items = buildMenuTemplate({ selectionText: '  超文本传输协议  ' }, baseTab, {
      ...baseActions,
      translateSelection: vi.fn(),
      askErya,
    });
    expect(labels(items)).toEqual(['复制', '粘贴', '翻译选中文字', '问二丫', '保存网页为…']);
    const item = items.find((i) => 'label' in i && i.label === '问二丫');
    expect(item).toMatchObject({ enabled: true });
    if ('click' in item!) item.click?.();
    expect(askErya).toHaveBeenCalledWith('超文本传输协议');
  });

  it('should omit 问二丫 without a selection or when the action is not wired', () => {
    const withSelectionOnly = buildMenuTemplate({ selectionText: '术语' }, baseTab, baseActions);
    expect(labels(withSelectionOnly)).not.toContain('问二丫');
    const blankSelection = buildMenuTemplate({ selectionText: '   ' }, baseTab, {
      ...baseActions,
      askErya: vi.fn(),
    });
    expect(labels(blankSelection)).not.toContain('问二丫');
    // 未注入翻译时「问二丫」独立成组，分隔线不多出一条
    const askOnly = buildMenuTemplate({ selectionText: '术语' }, baseTab, {
      ...baseActions,
      askErya: vi.fn(),
    });
    expect(askOnly.filter((i) => 'type' in i && i.type === 'separator')).toHaveLength(2);
  });

  it('should show 问二丫 on internal pages too because the text is already selected', () => {
    const items = buildMenuTemplate(
      { selectionText: '工作区' },
      { ...baseTab, url: 'urchin://settings' },
      {
        ...baseActions,
        askErya: vi.fn(),
      },
    );
    expect(labels(items)).toContain('问二丫');
  });

  it('handleContextMenu should dispatch the tab id and the selection to askErya', () => {
    const askErya = vi.fn();
    const wc = {
      copy: vi.fn(),
      paste: vi.fn(),
      savePage: vi.fn(),
    } as unknown as Electron.WebContents;
    handleContextMenu(
      wc,
      {
        x: 5,
        y: 6,
        selectionText: 'HTTP',
        editFlags: { canCopy: true, canPaste: false },
      } as unknown as Electron.ContextMenuParams,
      baseTab,
      { getDataDir: () => 'C:/data', askErya },
    );
    clickItem(contextMenuRuntime.lastTemplate!, '问二丫');
    expect(askErya).toHaveBeenCalledWith(7, 'HTTP');
    // 页面无标签 id 时无法定位窗口：不注入动作，菜单项省略
    handleContextMenu(
      wc,
      { x: 5, y: 6, selectionText: 'HTTP' } as unknown as Electron.ContextMenuParams,
      undefined,
      { getDataDir: () => 'C:/data', askErya },
    );
    expect(labels(contextMenuRuntime.lastTemplate!)).not.toContain('问二丫');
  });
});
