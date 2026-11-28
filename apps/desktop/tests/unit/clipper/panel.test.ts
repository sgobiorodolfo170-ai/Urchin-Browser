/**
 * 剪藏面板几何：居中、底部贴状态栏、最小/最大尺寸；下载面板右缘贴齐避让滚动条。
 */
import { describe, it, expect } from 'vitest';
import { computeClipperPanelBounds, DOWNLOAD_PANEL_WIDTH } from '../../../src/main/clipper/panel';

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
