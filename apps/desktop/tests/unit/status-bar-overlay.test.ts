/**
 * StatusBarOverlay 几何计算单元测试
 *
 * 覆盖（2026-12-09 用户指令：窗口去边条 + 二丫输入区贴底、地址栏保位）：
 * 1. computeStatusBarBounds：3/5 宽 + 居中 + 卡片顶对齐标题栏顶 + 面板向下展开
 * 2. computeConversationPanelBounds：二丫模式沿用基础卡片几何、窗口只向下延伸、
 *    右侧追加预览带、底缘 = 主机内容区底
 * 3. computeStatusBarPanelHeight：建议/提示展开高度
 */
import { describe, it, expect } from 'vitest';
import {
  computeStatusBarBounds,
  computeConversationPanelBounds,
  computeStatusBarPanelHeight,
} from '../../src/main/status-bar/status-bar-overlay';

const CONTENT = { x: 0, y: 0, width: 1280, height: 800 };
const LAYOUT = { leftWidth: 44, rightWidth: 44 };
// 2026-12-09 起主窗口外框宽度为 0（取消悬浮卡片边条）
const FRAME = 0;
const TITLEBAR = 40;
const SHADOW_PAD = 8;

describe('status-bar-overlay geometry', () => {
  it('should size bar to 3/5 of middle width plus shadow padding', () => {
    const middle = 1280 - FRAME * 2 - LAYOUT.leftWidth - LAYOUT.rightWidth; // 1192
    const barWidth = Math.round(middle * 0.6); // 715
    const bounds = computeStatusBarBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      panelHeight: 0,
    });
    expect(bounds.width).toBe(barWidth + SHADOW_PAD * 2);
  });

  it('should center horizontally within the middle column', () => {
    const middle = 1280 - FRAME * 2 - LAYOUT.leftWidth - LAYOUT.rightWidth;
    const barWidth = Math.round(middle * 0.6);
    const bounds = computeStatusBarBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      panelHeight: 0,
    });
    // 左缘 = frame + leftWidth + (middle - barWidth)/2 - shadowPad
    expect(bounds.x).toBe(
      Math.round(FRAME + LAYOUT.leftWidth + (middle - barWidth) / 2 - SHADOW_PAD),
    );
  });

  it('should place the card top on the title bar top', () => {
    const bounds = computeStatusBarBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      panelHeight: 0,
    });
    // 窗口顶 = 标题栏顶 − 阴影边距；卡片顶 = 窗口顶 + 阴影边距 = 标题栏顶
    expect(bounds.y + SHADOW_PAD).toBe(CONTENT.y + FRAME);
    // 卡片高 = 标题栏高：窗口基础高 = 阴影边距 × 2 + 40
    expect(bounds.height).toBe(SHADOW_PAD * 2 + TITLEBAR);
  });

  it('should grow downward by panelHeight', () => {
    const base = computeStatusBarBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      panelHeight: 0,
    });
    const expanded = computeStatusBarBounds({
      contentBounds: CONTENT,
      ...LAYOUT,
      panelHeight: 332,
    });
    expect(expanded.width).toBe(base.width);
    expect(expanded.y).toBe(base.y);
    expect(expanded.height).toBe(base.height + 332);
  });

  it('should never grow past the content area', () => {
    const bounds = computeStatusBarBounds({
      contentBounds: { x: 0, y: 0, width: 1280, height: 400 },
      ...LAYOUT,
      panelHeight: 640,
    });
    expect(bounds.height).toBeLessThanOrEqual(400 - FRAME * 2);
  });

  it('computeStatusBarPanelHeight: suggestions > toast, none=0', () => {
    expect(computeStatusBarPanelHeight({ suggestionsOpen: true, toast: null })).toBe(332);
    expect(computeStatusBarPanelHeight({ suggestionsOpen: false, toast: { text: 'x' } })).toBe(44);
    expect(computeStatusBarPanelHeight({ suggestionsOpen: true, toast: { text: 'x' } })).toBe(332);
    expect(computeStatusBarPanelHeight({ suggestionsOpen: false, toast: null })).toBe(0);
  });
});

describe('status-bar-overlay geometry · 窄窗口下地址栏可用（2026-11-09 CI 回归）', () => {
  // 背景：CI 的 runner 屏幕 1024×768，主窗口被压到 1024×720；launch.spec 会展开右侧栏，
  // 中区只剩 ~620px，旧算法 3/5 → 372px 卡片。卡片内固定件（导航/动作按钮）不参与收缩，
  // 唯一的弹性项 address <input> 被压成 width:0 —— E2E 四个 spec 因此全红（input×1 box width=0）。
  const CI_CONTENT = { x: 0, y: 0, width: 1024, height: 720 };
  const CI_LAYOUT = { leftWidth: 44, rightWidth: 360 };

  it('should keep the card at least min-width when the middle column is narrow', () => {
    const middle = CI_CONTENT.width - FRAME * 2 - CI_LAYOUT.leftWidth - CI_LAYOUT.rightWidth; // 620
    const ratioWidth = Math.round(middle * 0.6) + SHADOW_PAD * 2;
    const bounds = computeStatusBarBounds({
      contentBounds: CI_CONTENT,
      ...CI_LAYOUT,
      panelHeight: 0,
    });
    expect(bounds.width).toBeGreaterThan(ratioWidth);
    // 卡片固定件预算约 386px，窗口宽 ≥ 500 才留得下可见的地址输入框
    expect(bounds.width).toBeGreaterThanOrEqual(500);
  });

  it('should stay inside the middle column on ultra-narrow windows', () => {
    const content = { x: 0, y: 0, width: 640, height: 480 };
    const layout = { leftWidth: 44, rightWidth: 200 };
    const middle = content.width - FRAME * 2 - layout.leftWidth - layout.rightWidth; // 396
    const bounds = computeStatusBarBounds({
      contentBounds: content,
      ...layout,
      panelHeight: 0,
    });
    expect(bounds.width).toBeLessThanOrEqual(middle);
    expect(bounds.x).toBeGreaterThanOrEqual(FRAME + layout.leftWidth - SHADOW_PAD);
  });
});

describe('status-bar-overlay 二丫模式窗口（2026-12-09 用户指令：地址栏保位 + 输入区贴底）', () => {
  const base = computeStatusBarBounds({
    contentBounds: CONTENT,
    ...LAYOUT,
    panelHeight: 0,
  });

  it('should keep the address bar card geometry unchanged', () => {
    const panel = computeConversationPanelBounds({
      contentBounds: CONTENT,
      base,
      previewLaneWidth: 248,
    });
    // 点击二丫按钮时地址栏卡片不得位移/变形：x / y / 卡片宽全部沿用基础几何
    expect(panel.x).toBe(base.x);
    expect(panel.y).toBe(base.y);
    expect(panel.width).toBe(base.width + 248);
  });

  it('should extend the window down to the host content bottom', () => {
    const panel = computeConversationPanelBounds({
      contentBounds: CONTENT,
      base,
      previewLaneWidth: 248,
    });
    // 输入区 bottom:0 → 窗口底缘 = 主机内容区底（外框宽度为 0）
    expect(panel.y + panel.height).toBe(CONTENT.y + CONTENT.height - FRAME);
  });

  it('should never shrink below the base card window', () => {
    const panel = computeConversationPanelBounds({
      contentBounds: { y: 0, height: 10 },
      base,
      previewLaneWidth: 0,
    });
    expect(panel.height).toBe(base.height);
  });
});
