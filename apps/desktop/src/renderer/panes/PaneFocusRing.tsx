import { PANE_FOCUS_RING_WIDTH } from '../../shared/pane-layout';

export function PaneFocusRing() {
  return (
    // 2026-12-05 用户指令：焦点外框仅作栏位标识，层级压到 0——
    // 必须低于所有弹窗/浮层（下拉 z-20、遮罩 z-40、对话框 z-50），不得遮挡弹窗。
    <div
      aria-hidden="true"
      data-pane-focus-ring=""
      className="pointer-events-none absolute inset-0 z-0 border-primary/40"
      style={{ borderWidth: PANE_FOCUS_RING_WIDTH }}
    />
  );
}
