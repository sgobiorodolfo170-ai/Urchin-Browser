/**
 * 标签内存自动回收器单元测试（2026-12-04 用户指令；ADR-029）。
 *
 * 覆盖：设置值归一化、0 值关闭、按窗口逐个释放、只回调有实际回收的窗口、
 * start/stop 幂等。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  IdleReclaimer,
  normalizeAutoReleaseMinutes,
  AUTO_RELEASE_DEFAULT_MINUTES,
  AUTO_RELEASE_MAX_MINUTES,
} from '../../src/main/tabs/idle-reclaimer';
import type { TabSnapshot } from '../../src/main/tabs/types';

/** 构造最小快照（回收器只读取 windowId）。 */
function snapshot(id: number, windowId: number): TabSnapshot {
  return {
    id,
    windowId,
    url: 'https://example.com',
    title: '',
    active: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    indexInWindow: 0,
    workspaceId: 'default',
    paneId: 'left',
    viewKind: 'browser',
    dirty: false,
    pinned: false,
    frozen: false,
  };
}

describe('normalizeAutoReleaseMinutes', () => {
  it('falls back to the default for missing or invalid values', () => {
    expect(normalizeAutoReleaseMinutes(undefined)).toBe(AUTO_RELEASE_DEFAULT_MINUTES);
    expect(normalizeAutoReleaseMinutes(null)).toBe(AUTO_RELEASE_DEFAULT_MINUTES);
    expect(normalizeAutoReleaseMinutes('')).toBe(AUTO_RELEASE_DEFAULT_MINUTES);
    expect(normalizeAutoReleaseMinutes('abc')).toBe(AUTO_RELEASE_DEFAULT_MINUTES);
    expect(normalizeAutoReleaseMinutes(-5)).toBe(AUTO_RELEASE_DEFAULT_MINUTES);
  });

  it('keeps 0 as "disabled" and clamps the upper bound', () => {
    expect(normalizeAutoReleaseMinutes(0)).toBe(0);
    expect(normalizeAutoReleaseMinutes('15')).toBe(15);
    expect(normalizeAutoReleaseMinutes(9999)).toBe(AUTO_RELEASE_MAX_MINUTES);
    expect(normalizeAutoReleaseMinutes(12.6)).toBe(13);
  });
});

describe('IdleReclaimer', () => {
  function createReclaimer(minutes: number) {
    const query = vi.fn(() => [snapshot(1, 1), snapshot(2, 1), snapshot(3, 7)]);
    const releaseIdleTabs = vi
      .fn()
      .mockImplementation((windowId: number) =>
        windowId === 1 ? { affected: 2, skipped: 1 } : { affected: 0, skipped: 1 },
      );
    const onReleased = vi.fn();
    const reclaimer = new IdleReclaimer({
      tabManager: { query, releaseIdleTabs },
      getMinutes: () => minutes,
      onReleased,
    });
    return { reclaimer, query, releaseIdleTabs, onReleased };
  }

  it('does nothing when auto release is disabled (0)', () => {
    const { reclaimer, releaseIdleTabs } = createReclaimer(0);
    reclaimer.tick();
    expect(releaseIdleTabs).not.toHaveBeenCalled();
  });

  it('releases idle tabs per window and reports only windows with work done', () => {
    const { reclaimer, releaseIdleTabs, onReleased } = createReclaimer(30);
    reclaimer.tick();

    expect(releaseIdleTabs).toHaveBeenCalledTimes(2);
    expect(releaseIdleTabs).toHaveBeenCalledWith(1, 30 * 60_000);
    expect(releaseIdleTabs).toHaveBeenCalledWith(7, 30 * 60_000);
    expect(onReleased).toHaveBeenCalledTimes(1);
    expect(onReleased).toHaveBeenCalledWith(1, { affected: 2, skipped: 1 });
  });

  it('starts and stops idempotently', () => {
    const { reclaimer } = createReclaimer(30);
    expect(() => {
      reclaimer.start();
      reclaimer.start();
      reclaimer.stop();
      reclaimer.stop();
    }).not.toThrow();
  });
});
