import { PANE_FOCUS_RING_WIDTH } from '../../shared/pane-layout';

export function PaneFocusRing() {
  return (
    <div
      aria-hidden="true"
      data-pane-focus-ring=""
      className="pointer-events-none absolute inset-0 z-[80] border-primary/40"
      style={{ borderWidth: PANE_FOCUS_RING_WIDTH }}
    />
  );
}
