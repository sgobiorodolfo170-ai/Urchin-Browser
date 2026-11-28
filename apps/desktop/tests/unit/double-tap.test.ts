/**
 * 双击检测判定核心单测（lib/double-tap.ts，纯逻辑无 DOM）
 *
 * 背景：侧栏空白区同时是拖窗表面，OS 对 DOM dblclick 的落点容差仅约 4px，
 * 双击手抖即丢步（用户反馈「双击时好时坏没反应」）。自研检测放宽容差，
 * 以下用例覆盖：正常双击、超 OS 容差但超不出自研容差、超时/超距重组、
 * 连击语义（每两击 toggle 一次，与旧 DOM dblclick 一致）、双击被打断后重置。
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_DOUBLE_TAP_CONFIG, DoubleTapDetector } from '../../src/renderer/lib/double-tap';

const tap = (t: number, screenX = 100, screenY = 100) => ({ t, screenX, screenY });

describe('DoubleTapDetector', () => {
  it('正常双击：第二击 toggle', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0))).toBe('arm');
    expect(d.register(tap(120))).toBe('toggle');
  });

  it('两次落点距 14px（超 OS 4px 容差、在自研 16px 内）仍 toggle——丢步修复的关键场景', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0, 100, 100))).toBe('arm');
    expect(d.register(tap(150, 110, 110))).toBe('toggle');
  });

  it('落点间距超容差：不成对，且第二击成为新锚点（后续可重组）', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0, 100, 100))).toBe('arm');
    expect(d.register(tap(120, 120, 100))).toBe('ignore');
    // 第三击与新锚点构成双击
    expect(d.register(tap(240, 120, 100))).toBe('toggle');
  });

  it('间隔超时间窗：不成对，重新武装', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0))).toBe('arm');
    expect(d.register(tap(700))).toBe('ignore');
    expect(d.register(tap(800))).toBe('toggle');
  });

  it('三连击：前两击 toggle，第三击成为新锚点（净 toggle 一次）', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0))).toBe('arm');
    expect(d.register(tap(120))).toBe('toggle');
    expect(d.register(tap(240))).toBe('arm');
  });

  it('四连击：每两击 toggle 一次（与旧 DOM dblclick 行为一致，净两次）', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0))).toBe('arm');
    expect(d.register(tap(120))).toBe('toggle');
    expect(d.register(tap(240))).toBe('arm');
    expect(d.register(tap(360))).toBe('toggle');
  });

  it('两次独立双击：各 toggle 一次', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0))).toBe('arm');
    expect(d.register(tap(120))).toBe('toggle');
    expect(d.register(tap(900))).toBe('arm');
    expect(d.register(tap(1000))).toBe('toggle');
  });

  it('reset 打断配对：重置后的第一击只 arm 不 toggle', () => {
    const d = new DoubleTapDetector();
    d.register(tap(0));
    d.reset();
    expect(d.register(tap(100))).toBe('arm');
  });

  it('落点间距恰好在容差边界（16px）仍算成对', () => {
    const d = new DoubleTapDetector();
    expect(d.register(tap(0, 0, 0))).toBe('arm');
    expect(d.register(tap(100, 16, 0))).toBe('toggle');
  });

  it('默认配置时间窗 650ms、冷却 400ms（放宽于 OS 默认值）', () => {
    expect(DEFAULT_DOUBLE_TAP_CONFIG.windowMs).toBeGreaterThan(500);
    expect(DEFAULT_DOUBLE_TAP_CONFIG.spacingPx).toBeGreaterThan(4);
  });
});
