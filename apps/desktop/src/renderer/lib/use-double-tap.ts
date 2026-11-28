/**
 * 按需挂载的双击检测 hook（pointer 事件实现，替代 DOM onDoubleClick）。
 *
 * 适用场景：表面同时承担「按住拖窗」（use-window-drag）与「双击切换」两种
 * 手势，DOM dblclick 受系统 4px 落点容差与拖窗微动干扰容易丢步（机制与
 * 现象见 lib/double-tap.ts 顶部说明）。本 hook 与拖窗逻辑互相独立、可叠加：
 * 调用方把返回的三个 handler 与 windowDrag 的同名 handler 依次绑定在同一
 * 元素上即可。
 *
 * - 按压期间漂移 ≤ driftPx 即算一次有效点击（即便该按压已触发过窗口微动）
 * - 按在交互元素上（excludeSelector）不参与双击并打断配对
 * - toggle 回调走最新引用（ref 中转），避免拿到过期闭包里的旧状态
 */
import { useCallback, useRef } from 'react';
import { DEFAULT_DOUBLE_TAP_CONFIG, DoubleTapDetector, type DoubleTapConfig } from './double-tap';

export interface DoubleTapHandlers {
  readonly onPointerDown: (e: React.PointerEvent) => void;
  readonly onPointerUp: (e: React.PointerEvent) => void;
  readonly onPointerCancel: (e: React.PointerEvent) => void;
}

/** toggle 回调只需要点击坐标（如 centerSidebarPointer 需要保留指针高度） */
export interface DoubleTapPoint {
  readonly clientX: number;
  readonly clientY: number;
}

/** 按压中的在册记录：目标元素用于交互元素豁免，屏幕坐标用于漂移结算 */
interface PendingPress {
  readonly target: Element;
  readonly screenX: number;
  readonly screenY: number;
}

const LEFT_BUTTON = 0;

export function useDoubleTap(
  onToggle: (point: DoubleTapPoint) => void,
  /** 交互元素选择器：按在这些元素上的按压不参与双击（各自处理自己的点击/双击） */
  excludeSelector = 'button, [role="separator"], [data-tab-card]',
  config: DoubleTapConfig = DEFAULT_DOUBLE_TAP_CONFIG,
): DoubleTapHandlers {
  const detectorRef = useRef(new DoubleTapDetector(config));
  const pendingRef = useRef<Map<number, PendingPress>>(new Map());
  // 最新回调中转：onToggle 通常依赖组件状态（如 rightExpanded），直接闭包
  // 会在状态更新后拿到过期值，导致 toggle 方向判断错误
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // 仅主键（鼠标左键/触摸主指）参与双击；jsdom 测试环境无 PointerEvent，
    // isPrimary 缺省视为 true 以便单测注入
    if (e.button !== LEFT_BUTTON || e.isPrimary === false) return;
    pendingRef.current.set(e.pointerId, {
      target: e.target as Element,
      screenX: e.screenX,
      screenY: e.screenY,
    });
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      const press = pendingRef.current.get(e.pointerId);
      pendingRef.current.delete(e.pointerId);
      if (!press) return;
      // 漂移超阈值 = 真实拖拽（拖窗/滑动）：不参与双击，并打断未完成的配对
      const drift = Math.hypot(e.screenX - press.screenX, e.screenY - press.screenY);
      if (drift > config.driftPx) {
        detectorRef.current.reset();
        return;
      }
      // 按在交互元素上：各自处理自己的点击/双击，并打断配对
      if (press.target.closest(excludeSelector)) {
        detectorRef.current.reset();
        return;
      }
      const verdict = detectorRef.current.register({
        t: performance.now(),
        screenX: e.screenX,
        screenY: e.screenY,
      });
      if (verdict === 'toggle') {
        onToggleRef.current({ clientX: e.clientX, clientY: e.clientY });
      }
    },
    [config, excludeSelector],
  );

  const onPointerCancel = useCallback((e: React.PointerEvent) => {
    pendingRef.current.delete(e.pointerId);
    detectorRef.current.reset();
  }, []);

  return { onPointerDown, onPointerUp, onPointerCancel };
}
