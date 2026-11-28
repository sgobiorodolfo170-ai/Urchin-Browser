/**
 * 双击检测判定核心（纯逻辑，可单测）。
 *
 * 为什么侧栏双击不直接用 DOM onDoubleClick（2026-11-29，用户反馈
 * 「双击右侧栏时好时坏没反应」）：
 * - 侧栏空白区同时是拖窗表面（use-window-drag，按压移动 ≥3px 即开始拖窗并
 *   移动窗口），双击时手抖很容易让其中一按变成拖窗；
 * - 操作系统对双击两次落点的容差仅约 4px（SM_CXDOUBLECLK）、时间窗取系统
 *   双击速度设置，任一超出 DOM dblclick 就不派发 → toggle 步静默丢失，
 *   表现为「双击没反应，重试才成功」。
 * - 自研检测放宽容差（落点间距 16px / 时间窗 650ms），且只要求按压期间
 *   漂移 ≤10px 即算一次有效点击——即便这次按压已触发过窗口微动仍计入，
 *   与拖窗判定（≥3px 即拖）解耦。
 */

/** 一次有效点击（pointerup 结算后的记录）。坐标用屏幕系：拖窗会改变窗口
 *  客户区，客户系坐标不可用于两次点击的间距判定。 */
export interface TapRecord {
  /** performance.now() 时间戳 */
  readonly t: number;
  readonly screenX: number;
  readonly screenY: number;
}

export interface DoubleTapConfig {
  /** 两次点击最大间隔（ms）。Windows 默认双击时长 500ms，放宽到 650ms */
  readonly windowMs: number;
  /** 两次点击落点最大间距（px，屏幕系）。OS 默认约 4px，放宽到 16px */
  readonly spacingPx: number;
  /** 单次按压内最大漂移（px，屏幕系），由调用方结算后过滤，超限按压不进入本核心 */
  readonly driftPx: number;
}

export const DEFAULT_DOUBLE_TAP_CONFIG: DoubleTapConfig = {
  windowMs: 650,
  spacingPx: 16,
  driftPx: 10,
};

/** 单次点击的裁决：arm=记为新锚点等待配对；toggle=与锚点构成双击；ignore=不成对/冷却吞掉 */
export type TapVerdict = 'arm' | 'toggle' | 'ignore';

/**
 * 纯判定核心：逐次投喂点击记录，返回该次点击的裁决；无 DOM 依赖，便于单测。
 *
 * 注：刻意不做 toggle 后冷却——快速「展开→再双击折叠」是真实操作
 * （间隔可 <400ms），冷却会把第二次 toggle 吞掉，重蹈「双击丢步」；
 * 连击四下的「来回抵消」与旧 DOM dblclick 行为一致（每两击 toggle 一次），
 * 非本次修复目标。
 */
export class DoubleTapDetector {
  private anchor: TapRecord | null = null;

  constructor(private readonly config: DoubleTapConfig = DEFAULT_DOUBLE_TAP_CONFIG) {}

  /** 打断当前配对（真实拖拽/按在交互元素上/指针取消时调用） */
  reset(): void {
    this.anchor = null;
  }

  register(tap: TapRecord): TapVerdict {
    const anchor = this.anchor;
    this.anchor = null;
    if (!anchor) {
      this.anchor = tap;
      return 'arm';
    }
    const withinWindow = tap.t - anchor.t <= this.config.windowMs;
    const withinSpacing =
      Math.hypot(tap.screenX - anchor.screenX, tap.screenY - anchor.screenY) <=
      this.config.spacingPx;
    if (!withinWindow || !withinSpacing) {
      // 与锚点不成双击：本次点击成为新锚点（慢速连击可从中段重组新配对）
      this.anchor = tap;
      return 'ignore';
    }
    return 'toggle';
  }
}
