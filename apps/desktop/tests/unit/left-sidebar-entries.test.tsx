/**
 * 左侧栏功能按钮区（2026-12-07 用户指令）
 *
 * 覆盖两项回归点：
 * 1. 按压效果：功能入口区所有按钮都挂 `ui-press-inset`（按下时下沉 + 内阴影凹陷）。
 *    （原「禁用占位按钮除外」随 2026-12-10 手机互传启用而失效：功能入口区已无禁用按钮。）
 * 2. GenOffice 图标：入口改用 GenOffice 官方图标（vendor genoffice 主页左上角 logo 的
 *    240×240 图形标记，public/genoffice-icon.svg），不再是 lucide 的通用 FileText。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LeftSidebar } from '../../src/renderer/sidebar/LeftSidebar';
import { ThemeProvider } from '../../src/renderer/theme/theme-provider';
import type { DoubleTapHandlers } from '../../src/renderer/lib/use-double-tap';

const noopDoubleTap: DoubleTapHandlers = {
  onPointerDown: () => undefined,
  onPointerUp: () => undefined,
  onPointerCancel: () => undefined,
};

/** 功能入口区（aria-label="功能入口"）内所有直接子按钮 */
function entryButtons(): HTMLButtonElement[] {
  const grid = screen.getByLabelText('功能入口');
  return Array.from(grid.querySelectorAll(':scope > button'));
}

beforeEach(() => {
  Object.defineProperty(window, 'urchin', {
    value: {
      invoke: vi.fn().mockResolvedValue({}),
      on: vi.fn().mockReturnValue(() => undefined),
      onMessagePort: vi.fn().mockReturnValue(() => undefined),
      platform: 'win32',
      versions: { electron: '32.0.0', chrome: '128.0.0', node: '22.0.0' },
    },
    writable: true,
    configurable: true,
  });
  localStorage.clear();
});

function renderSidebar(onOpenGenOfficeHome = vi.fn()): ReturnType<typeof render> {
  return render(
    <ThemeProvider defaultTheme="light">
      <LeftSidebar
        expanded
        hovered={false}
        retracting={false}
        width={220}
        resizing={false}
        onResizeStart={() => undefined}
        onResizeMove={() => undefined}
        onResizeEnd={() => undefined}
        asideRef={{ current: null }}
        piServiceState="stopped"
        dshServiceState="stopped"
        onToggle={() => undefined}
        onMouseEnter={() => undefined}
        onMouseLeave={() => undefined}
        doubleTap={noopDoubleTap}
        onOpenDeepSeekHarness={() => undefined}
        onOpenPi={() => undefined}
        onOpenNotebook={() => undefined}
        onOpenGenOfficeHome={onOpenGenOfficeHome}
        onOpenMail={() => undefined}
        onOpenPhoneLink={() => undefined}
        onOpenSettings={() => undefined}
      />
    </ThemeProvider>,
  );
}

describe('左侧栏功能按钮区', () => {
  it('所有功能按钮都带按压凹陷样式，且不再有禁用占位', () => {
    renderSidebar();
    const buttons = entryButtons();
    // dsh / pi / GenOffice / 速记 / 邮箱 / 手机互传 / 主题 / 设置
    expect(buttons.length).toBeGreaterThanOrEqual(8);

    for (const button of buttons) {
      expect(button.disabled).toBe(false);
      expect(button.className).toContain('ui-press-inset');
    }
  });

  it('手机互传入口使用手机图标并触发打开回调', () => {
    const onOpen = vi.fn();
    render(
      <ThemeProvider defaultTheme="light">
        <LeftSidebar
          expanded
          hovered={false}
          retracting={false}
          width={220}
          resizing={false}
          onResizeStart={() => undefined}
          onResizeMove={() => undefined}
          onResizeEnd={() => undefined}
          asideRef={{ current: null }}
          piServiceState="stopped"
          dshServiceState="stopped"
          onToggle={() => undefined}
          onMouseEnter={() => undefined}
          onMouseLeave={() => undefined}
          doubleTap={noopDoubleTap}
          onOpenDeepSeekHarness={() => undefined}
          onOpenPi={() => undefined}
          onOpenNotebook={() => undefined}
          onOpenGenOfficeHome={() => undefined}
          onOpenMail={() => undefined}
          onOpenPhoneLink={onOpen}
          onOpenSettings={() => undefined}
        />
      </ThemeProvider>,
    );
    const entry = screen.getByLabelText('手机互传');
    expect(entry.querySelector('svg')).not.toBeNull();
    fireEvent.click(entry);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('GenOffice 入口使用 GenOffice 官方图标资源，而非通用文件图标', () => {
    renderSidebar();
    const entry = screen.getByLabelText('GenOffice 文档');
    const icon = entry.querySelector('img');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('src')).toBe('./genoffice-icon.svg');
    expect(icon?.className).toContain('h-5');
    // 官方 logo 为纯黑白，暗色主题整体反相（与 GenOffice 主页 --logo-invert 同策略）
    expect(icon?.className).toContain('dark:invert');
    expect(entry.querySelector('svg')).toBeNull();
  });

  it('点击 GenOffice 入口仍触发打开主页回调（图标替换不改交互）', () => {
    const onOpen = vi.fn();
    renderSidebar(onOpen);
    fireEvent.click(screen.getByLabelText('GenOffice 文档'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
