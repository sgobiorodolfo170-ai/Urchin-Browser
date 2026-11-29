export const SESSION_SPLITTER_WIDTH = 6;
export const DEFAULT_SESSION_LIST_WIDTH = 188;
export const MIN_SESSION_LIST_WIDTH = 140;
export const MIN_HISTORY_WIDTH = 200;
const COMPACT_LAYOUT_WIDTH = 420;
const COMPACT_MIN_SESSION_LIST_WIDTH = 112;
const COMPACT_MIN_HISTORY_WIDTH = 180;

export function sessionListBounds(totalWidth: number): {
  minimum: number;
  maximum: number;
  historyMinimum: number;
} {
  const compact = totalWidth < COMPACT_LAYOUT_WIDTH;
  const minimumList = compact ? COMPACT_MIN_SESSION_LIST_WIDTH : MIN_SESSION_LIST_WIDTH;
  const historyMinimum = compact ? COMPACT_MIN_HISTORY_WIDTH : MIN_HISTORY_WIDTH;
  const layoutWidth = Math.max(totalWidth, minimumList + SESSION_SPLITTER_WIDTH + historyMinimum);
  const usable = Math.max(0, layoutWidth - SESSION_SPLITTER_WIDTH);
  const minimum = Math.min(minimumList, usable * 0.45);
  const maximum = Math.max(minimum, usable - historyMinimum);
  return { minimum, maximum, historyMinimum };
}

export function normalizeSessionListWidth(value: unknown, totalWidth: number): number {
  const { minimum, maximum } = sessionListBounds(totalWidth);
  const width =
    typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_SESSION_LIST_WIDTH;
  return Math.min(maximum, Math.max(minimum, width));
}

export function resizeSessionListWidth(
  currentWidth: number,
  delta: number,
  totalWidth: number,
): number {
  return normalizeSessionListWidth(currentWidth + delta, totalWidth);
}
