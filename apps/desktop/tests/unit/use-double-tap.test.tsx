/**
 * useDoubleTap hook 单测（jsdom 事件注入）
 *
 * jsdom 无 PointerEvent 构造器，用 MouseEvent 派发 pointerdown/pointerup：
 * hook 只消费 button/screenX/screenY/clientX/clientY/target/isPrimary，
 * 其中 pointerId/isPrimary 缺省时 hook 按「单指针」处理（见 use-double-tap.ts）。
 * 覆盖：成对 toggle 并回传坐标、交互元素豁免、漂移超限重置、
 * pointerCancel 重置、非主键忽略、toggle 回调始终取最新引用。
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useDoubleTap, type DoubleTapPoint } from '../../src/renderer/lib/use-double-tap';

function Harness({
  onToggle,
  exclude,
}: {
  onToggle: (point: DoubleTapPoint) => void;
  exclude?: string;
}) {
  const handlers = useDoubleTap(onToggle, exclude);
  return (
    <div data-testid="surface" {...handlers}>
      <span data-testid="plain">blank</span>
      <button type="button" data-testid="btn">
        btn
      </button>
    </div>
  );
}

const press = (
  testId: string,
  coords: { screenX: number; screenY: number; clientX: number; clientY: number },
  button = 0,
): void => {
  const el = screen.getByTestId(testId);
  // jsdom 的 PointerEventInit.isPrimary 默认 false（真实 UA 派发恒为 true），
  // 显式传 true 才能通过 hook 的主指针守卫
  fireEvent.pointerDown(el, { button, pointerId: 1, isPrimary: true, ...coords });
  fireEvent.pointerUp(el, { button, pointerId: 1, isPrimary: true, ...coords });
};

const at = (x: number, y: number) => ({ screenX: x, screenY: y, clientX: x, clientY: y });

describe('useDoubleTap', () => {
  it('两击成对：toggle 一次并回传第二击坐标', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('plain', at(100, 100));
    press('plain', at(104, 102));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith({ clientX: 104, clientY: 102 });
  });

  it('双击之间手抖 12px（超 OS 容差）仍 toggle——丢步修复的关键场景', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('plain', at(100, 100));
    press('plain', at(112, 100));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('按在交互元素（button）上不参与双击', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('btn', at(100, 100));
    press('btn', at(102, 100));
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('交互元素按压会打断配对：button 夹在中间后，下一击只 arm', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('plain', at(100, 100)); // arm
    press('btn', at(100, 100)); // 打断
    press('plain', at(100, 100)); // 应只 arm，不成对
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('按压漂移超 10px 视为拖拽：不计点击（其后单击不成对）', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    // 拖拽按压（down→up 位移 30px）不应武装锚点
    const el = screen.getByTestId('plain');
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, isPrimary: true, ...at(100, 100) });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1, isPrimary: true, ...at(130, 100) });
    press('plain', at(100, 100)); // 若拖拽被误计入，这一击已成对 toggle
    expect(onToggle).not.toHaveBeenCalled();
    // 拖拽后的正常双击不受影响
    press('plain', at(100, 100));
    press('plain', at(102, 100));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('已武装锚点后插入拖拽按压：配对被打断', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('plain', at(100, 100)); // arm
    const el = screen.getByTestId('plain');
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, isPrimary: true, ...at(100, 100) });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1, isPrimary: true, ...at(135, 100) }); // 拖拽打断
    press('plain', at(100, 100)); // 只应重新 arm，不成对
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('pointerCancel 清除在册按压', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    const el = screen.getByTestId('plain');
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, isPrimary: true, ...at(100, 100) });
    fireEvent.pointerCancel(el);
    press('plain', at(100, 100)); // 无在册按压 → 只 arm
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('非左键按压忽略', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} />);
    press('plain', at(100, 100), 2);
    press('plain', at(100, 100), 2);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('toggle 回调始终取最新引用（避免过期闭包拿到旧状态）', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Harness onToggle={first} />);
    rerender(<Harness onToggle={second} />);
    press('plain', at(100, 100));
    press('plain', at(100, 100));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('自定义豁免选择器生效', () => {
    const onToggle = vi.fn();
    render(<Harness onToggle={onToggle} exclude="[data-excluded]" />);
    // plain 不匹配自定义选择器 → 正常成对
    press('plain', at(100, 100));
    press('plain', at(100, 100));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
