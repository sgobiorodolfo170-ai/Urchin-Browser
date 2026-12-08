/** 地址栏与书签栏共用的宽度规则（不依赖 Electron，可在两侧进程使用）。 */
export const STATUS_BAR_SHADOW_PAD = 8;

/** 保证地址输入框可用的最小卡片宽度；不足时仍受中区可用空间限制。 */
const MIN_BAR_WIDTH = 496;
const WIDTH_RATIO = 0.6;

/** 返回可见卡片宽度，不含透明阴影边距。 */
export function computeStatusBarCardWidth(middleWidth: number): number {
  const maxBarWidth = Math.max(0, middleWidth - STATUS_BAR_SHADOW_PAD * 2);
  return Math.max(
    0,
    Math.min(Math.max(Math.round(middleWidth * WIDTH_RATIO), MIN_BAR_WIDTH), maxBarWidth),
  );
}
