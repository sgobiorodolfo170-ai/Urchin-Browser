/**
 * 剪藏面板几何：居中、底部贴状态栏、最小/最大尺寸；下载面板右缘贴齐避让滚动条。
 * 另覆盖下载动作自动弹出所需的 open(tab/focus) 与原地切 tab（selectTab）语义。
 */
import { describe, it, expect, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import {
  computeClipperPanelBounds,
  CLIPPER_PANEL_SELECT_TAB_CHANNEL,
  ClipperPanel,
  DOWNLOAD_PANEL_WIDTH,
  type ClipperPanelTab,
} from '../../../src/main/clipper/panel';

const CONTENT = { x: 0, y: 0, width: 1280, height: 800 };
const LAYOUT = { leftWidth: 44, rightWidth: 44, bottomHeight: 48 };

describe('clipper panel geometry', () => {
  it('should center within middle width and sit above bottom bar', () => {
    const bounds = computeClipperPanelBounds({ contentBounds: CONTENT, ...LAYOUT });
    const middle = 1280 - 44 - 44;
    expect(bounds.x).toBe(Math.round(44 + (middle - bounds.width) / 2));
    expect(bounds.y + bounds.height).toBe(800 - 48 - 8);
    expect(bounds.width).toBe(560);
  });

  it('should shrink to fit narrow windows', () => {
    const bounds = computeClipperPanelBounds({
      contentBounds: { x: 0, y: 0, width: 600, height: 500 },
      ...LAYOUT,
    });
    expect(bounds.width).toBeLessThanOrEqual(600 - 88 - 16);
    expect(bounds.height).toBeLessThanOrEqual(500 - 48 - 24);
  });

  it('should place the download panel at the page right edge past the scrollbar with 2/3 width', () => {
    expect(DOWNLOAD_PANEL_WIDTH).toBe(373);
    const bounds = computeClipperPanelBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      width: DOWNLOAD_PANEL_WIDTH,
      align: 'right-edge',
    });
    expect(bounds.width).toBe(373);
    // 网页（中区）右缘 = 1280 - 44（右栏）；面板右缘让出滚动条 17px + 间隙 8px，不遮挡页面滑块
    expect(bounds.x + bounds.width).toBe(1280 - 44 - 17 - 8);
    expect(bounds.y + bounds.height).toBe(800 - 48 - 8);
  });

  it('should clamp the download panel to the middle region left edge when the page is narrow', () => {
    // 中区宽 372 < 面板宽 + 滚动条 + 间隙时，右缘贴齐会让面板越过左栏，钳回中区左缘
    const bounds = computeClipperPanelBounds({
      contentBounds: { x: 0, y: 0, width: 460, height: 500 },
      ...LAYOUT,
      width: DOWNLOAD_PANEL_WIDTH,
      align: 'right-edge',
    });
    expect(bounds.x).toBe(44);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(460 - 44);
  });
});

/** 面板窗口替身：只实现 ClipperPanel 用到的成员，记录 show/showInactive/send */
function fakePanelWindow() {
  const sent: unknown[][] = [];
  const win = {
    destroyed: false,
    shown: 0,
    shownInactive: 0,
    isDestroyed: () => win.destroyed,
    destroy: () => {
      win.destroyed = true;
    },
    show: () => {
      win.shown++;
    },
    showInactive: () => {
      win.shownInactive++;
    },
    setBounds: () => undefined,
    on: () => undefined,
    once: () => undefined,
    webContents: {
      send: (...args: unknown[]) => sent.push(args),
      setWindowOpenHandler: () => undefined,
      on: () => undefined,
    },
    sent,
  };
  return win;
}

const HOST = {
  getContentBounds: () => CONTENT,
  on: () => undefined,
  removeListener: () => undefined,
};

/** 建面板：createWindow 返回替身，onLoad 由用例指定 */
function createPanel(onLoad: (win: unknown, tabId: number, tab: ClipperPanelTab) => Promise<void>) {
  const win = fakePanelWindow();
  const panel = new ClipperPanel({
    getParentWindow: () => HOST,
    preloadPath: 'preload.js',
    getLayout: () => LAYOUT,
    width: DOWNLOAD_PANEL_WIDTH,
    align: 'right-edge',
    onLoad,
    createWindow: () => win as unknown as BrowserWindow,
  });
  return { panel, win };
}

describe('clipper panel · tab 与焦点', () => {
  it('should pass the requested tab to onLoad and show without stealing focus', async () => {
    const onLoad = vi.fn(() => Promise.resolve());
    const { panel, win } = createPanel(onLoad);
    panel.open(7, { tab: 'downloads', focus: false });
    expect(onLoad).toHaveBeenCalledWith(win, 7, 'downloads');
    // 加载完成前不推送（推送会丢在未就绪的页面上）
    expect(panel.selectTab('downloads')).toBe(false);
    await vi.waitFor(() => expect(win.shownInactive).toBe(1));
    expect(win.shown).toBe(0);
    expect(panel.selectTab('downloads')).toBe(true);
    expect(win.sent.at(-1)).toEqual([CLIPPER_PANEL_SELECT_TAB_CHANNEL, { tab: 'downloads' }]);
  });

  it('should default to the resources tab and focus the window when opened by the user', async () => {
    const onLoad = vi.fn(() => Promise.resolve());
    const { panel, win } = createPanel(onLoad);
    panel.open(3);
    expect(onLoad).toHaveBeenCalledWith(win, 3, 'resources');
    await vi.waitFor(() => expect(win.shown).toBe(1));
    expect(win.shownInactive).toBe(0);
  });

  it('should refuse to switch tabs while the panel is closed', () => {
    const { panel } = createPanel(() => Promise.resolve());
    expect(panel.selectTab('downloads')).toBe(false);
  });
});
