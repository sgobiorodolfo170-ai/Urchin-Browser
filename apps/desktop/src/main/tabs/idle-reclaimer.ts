/**
 * 标签内存自动回收（2026-12-04 用户指令；决策见 ADR-029）。
 *
 * 语义边界（与「冷冻」严格区分）：
 * - 回收 = 结束闲置标签的渲染进程释放内存，**不**显示冷冻雪花、**不**限制拖拽/关闭、
 *   **不**要求先解冻；用户再次点击该标签时 setActive 自动重载（TabManager.resumeReleasedTab）。
 * - 只回收「闲置」标签：活动标签（含双栏两栏各自的）、固定、已冷冻/已释放、genoffice、
 *   内部页、正在播放音频/视频的标签一律跳过（判定集中在 TabManager.isReleasable）。
 *
 * 设置项 `tabs.autoReleaseMinutes`（分钟，0 = 关闭，默认 30）每轮重新读取，
 * 因此设置页改完立即生效，无需重启定时器。
 *
 * 为什么是轮询而不是每标签 setTimeout：标签数量与激活次数都不可控，逐标签定时器
 * 需要反复清理/重建，漏清一个就是内存泄漏；一次性 60s 轮询的实现面最小，且
 * 回收本身是分钟级动作，60s 的判定延迟无感。
 */
import { createLogger } from '@urchin/logger';
import type { BulkTabResult } from './types';
import type { TabManager } from './tab-manager';

const log = createLogger('idle-reclaimer');

/** 默认自动回收阈值（分钟）：与 DEFAULT_SETTINGS 的 tabs.autoReleaseMinutes 保持一致 */
export const AUTO_RELEASE_DEFAULT_MINUTES = 30;
/** 上限（12 小时）：超过此值等同「几乎不回收」，再大没有实际意义 */
export const AUTO_RELEASE_MAX_MINUTES = 720;
/** 一轮扫描间隔（ms）：回收是分钟级动作，60s 粒度足够且开销可忽略 */
const TICK_INTERVAL_MS = 60_000;

/**
 * 归一化设置值：缺失/非法（含负数）回退默认 30，0 表示关闭，超上限截断。
 * 导出供主进程读取与单测复用同一口径。
 */
export function normalizeAutoReleaseMinutes(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return AUTO_RELEASE_DEFAULT_MINUTES;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return AUTO_RELEASE_DEFAULT_MINUTES;
  return Math.min(AUTO_RELEASE_MAX_MINUTES, Math.round(n));
}

export interface IdleReclaimerOptions {
  readonly tabManager: Pick<TabManager, 'query' | 'releaseIdleTabs'>;
  /** 读取 `tabs.autoReleaseMinutes`（分钟；0 = 关闭）；每轮调用一次。 */
  readonly getMinutes: () => number;
  /** 扫描间隔（默认 60s；单测注入更短值）。 */
  readonly intervalMs?: number;
  /** 实际回收发生时的回调（主进程入口用于给渲染层 toast 反馈）。 */
  readonly onReleased?: (windowId: number, result: BulkTabResult) => void;
}

/**
 * 标签内存自动回收器：start() 后按间隔扫描所有窗口的闲置标签。
 *
 * 单例挂在 AppContext.disposeIdleReclaimer 上，退出清理时 stop()。
 */
export class IdleReclaimer {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: IdleReclaimerOptions) {}

  /** 启动轮询（幂等：重复调用不会叠加定时器）。 */
  start(): void {
    if (this.timer) return;
    const interval = this.options.intervalMs ?? TICK_INTERVAL_MS;
    this.timer = setInterval(() => this.tick(), interval);
    // 定时器不应阻止进程退出（Electron 主进程 Node 环境下 unref 可用）
    this.timer.unref?.();
    log.info('idle reclaimer started', { intervalMs: interval });
  }

  /** 停止轮询（幂等）。 */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    log.info('idle reclaimer stopped');
  }

  /** 执行一轮扫描（导出为公开方法便于单测直接驱动，不依赖真实时钟）。 */
  tick(): void {
    const minutes = normalizeAutoReleaseMinutes(this.options.getMinutes());
    if (minutes <= 0) return;
    const idleMs = minutes * 60_000;
    const windowIds = new Set(this.options.tabManager.query({}).map((tab) => tab.windowId));
    for (const windowId of windowIds) {
      const result = this.options.tabManager.releaseIdleTabs(windowId, idleMs);
      if (result.affected === 0) continue;
      log.info('released idle tabs', {
        windowId,
        released: result.affected,
        skipped: result.skipped,
        thresholdMinutes: minutes,
      });
      this.options.onReleased?.(windowId, result);
    }
  }
}

/**
 * 创建并启动回收器，返回停止函数（与 AppContext 的 dispose* 约定一致）。
 */
export function startIdleReclaimer(options: IdleReclaimerOptions): () => void {
  const reclaimer = new IdleReclaimer(options);
  reclaimer.start();
  return () => reclaimer.stop();
}
