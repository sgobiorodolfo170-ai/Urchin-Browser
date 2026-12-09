/**
 * 工作区图标右键维护菜单单元测试（2026-12-08 用户指令：由悬浮球菜单迁入右侧边栏）。
 *
 * 验证：
 * 1. 模板为「一键关闭 / 一键冷冻 / 一键解冻 / 分隔线 / 一键释放」固定顺序与文案；
 * 2. 每项点击触发对应动作（动作由主进程注入，直接作用于 TabManager）；
 * 3. 冷冻与解冻是两个独立菜单项（2026-12-09 用户指令），不随状态互相转换；
 * 4. popupTabMaintenanceMenu 用主窗口弹出原生菜单。
 */
import { describe, it, expect, vi } from 'vitest';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';

const menuRuntime = vi.hoisted(() => {
  const runtime: {
    template: MenuItemConstructorOptions[] | null;
    popup: ((opts: { window?: unknown }) => void) | null;
  } = { template: null, popup: null };
  return runtime;
});

vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => {
      menuRuntime.template = template;
      return {
        popup: (opts: { window?: unknown }) => menuRuntime.popup?.(opts),
      };
    },
  },
}));

import {
  buildTabMaintenanceMenuTemplate,
  popupTabMaintenanceMenu,
} from '../../src/main/tabs/maintenance-menu';

function createActions() {
  return {
    closeAll: vi.fn(),
    freezeAll: vi.fn(),
    unfreezeAll: vi.fn(),
    releaseIdle: vi.fn(),
  };
}

describe('工作区维护菜单', () => {
  it('lists close / freeze / unfreeze / release in the documented order', () => {
    const template = buildTabMaintenanceMenuTemplate(createActions());

    expect(template.map((item) => item.type ?? 'item')).toEqual([
      'item',
      'item',
      'item',
      'separator',
      'item',
    ]);
    expect(template[0]!.label).toContain('一键关闭');
    expect(template[1]!.label).toContain('一键冷冻');
    expect(template[2]!.label).toContain('一键解冻');
    expect(template[4]!.label).toContain('一键释放');
  });

  it('keeps freeze and unfreeze as two separate items', () => {
    const template = buildTabMaintenanceMenuTemplate(createActions());

    expect(template[1]!.label).toContain('一键冷冻');
    expect(template[1]!.label).not.toContain('一键解冻');
    expect(template[2]!.label).toContain('一键解冻');
    expect(template[2]!.label).not.toContain('一键冷冻');
  });

  it('routes each item to its action', () => {
    const actions = createActions();
    const template = buildTabMaintenanceMenuTemplate(actions);

    (template[0]!.click as () => void)();
    (template[1]!.click as () => void)();
    (template[2]!.click as () => void)();
    (template[4]!.click as () => void)();

    expect(actions.closeAll).toHaveBeenCalledTimes(1);
    expect(actions.freezeAll).toHaveBeenCalledTimes(1);
    expect(actions.unfreezeAll).toHaveBeenCalledTimes(1);
    expect(actions.releaseIdle).toHaveBeenCalledTimes(1);
  });

  it('pops the menu on the main window', () => {
    const win = { id: 'main-window' } as unknown as BrowserWindow;
    const popup = vi.fn();
    menuRuntime.popup = popup;

    popupTabMaintenanceMenu(win, createActions());

    expect(menuRuntime.template).not.toBeNull();
    expect(popup).toHaveBeenCalledWith({ window: win });
  });
});
