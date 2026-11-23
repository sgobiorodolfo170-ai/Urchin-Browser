import { beforeEach, describe, expect, it, vi } from 'vitest';
import { centerSidebarPointer } from '../../src/renderer/panes/center-sidebar-pointer';

const invoke = vi.fn();

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({ ok: true });
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: { invoke },
  });
});

describe('centerSidebarPointer', () => {
  it('targets the expanded sidebar horizontal center and preserves the pointer height', () => {
    const sidebar = document.createElement('aside');
    sidebar.getBoundingClientRect = () => ({
      right: 1000,
      left: 880,
      top: 0,
      bottom: 600,
      width: 120,
      height: 600,
      x: 880,
      y: 0,
      toJSON: () => ({}),
    });
    centerSidebarPointer(sidebar, 120, 980, 240);
    expect(invoke).toHaveBeenCalledWith('ui.pointer.centerInSidebar', {
      x: 940,
      y: 240,
      sourceX: 980,
      sourceY: 240,
    });
  });

  it('does nothing when the sidebar is not mounted', () => {
    centerSidebarPointer(null, 120, 980, 240);
    expect(invoke).not.toHaveBeenCalled();
  });
});
