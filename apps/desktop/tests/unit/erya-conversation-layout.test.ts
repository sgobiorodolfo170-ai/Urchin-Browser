import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_LIST_WIDTH,
  MIN_HISTORY_WIDTH,
  MIN_SESSION_LIST_WIDTH,
  SESSION_SPLITTER_WIDTH,
  normalizeSessionListWidth,
  resizeSessionListWidth,
  sessionListBounds,
} from '../../src/renderer/erya/conversation-layout';

describe('conversation list layout', () => {
  it('uses the default width and preserves room for the conversation body', () => {
    expect(normalizeSessionListWidth(undefined, 800)).toBe(DEFAULT_SESSION_LIST_WIDTH);
    expect(800 - DEFAULT_SESSION_LIST_WIDTH - SESSION_SPLITTER_WIDTH).toBeGreaterThan(
      MIN_HISTORY_WIDTH,
    );
  });

  it('moves the divider in both directions', () => {
    expect(resizeSessionListWidth(188, 60, 800)).toBe(248);
    expect(resizeSessionListWidth(188, -60, 800)).toBe(MIN_SESSION_LIST_WIDTH);
  });

  it('clamps dragging and restores invalid or oversized persisted widths', () => {
    expect(resizeSessionListWidth(188, -10_000, 800)).toBe(MIN_SESSION_LIST_WIDTH);
    expect(normalizeSessionListWidth(10_000, 800)).toBe(
      800 - SESSION_SPLITTER_WIDTH - MIN_HISTORY_WIDTH,
    );
    expect(normalizeSessionListWidth(Number.NaN, 800)).toBe(DEFAULT_SESSION_LIST_WIDTH);
    const compact = sessionListBounds(320);
    expect(compact.historyMinimum).toBe(180);
    expect(normalizeSessionListWidth(10_000, 320)).toBe(compact.maximum);
    expect(320 - compact.maximum - SESSION_SPLITTER_WIDTH).toBeGreaterThanOrEqual(
      compact.historyMinimum,
    );
    expect(sessionListBounds(280)).toEqual({
      minimum: 112,
      maximum: 112,
      historyMinimum: 180,
    });
  });
});
