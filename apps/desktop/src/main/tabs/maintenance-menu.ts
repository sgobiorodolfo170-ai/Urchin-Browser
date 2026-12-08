/**
 * 工作区图标右键维护菜单（2026-12-08 用户指令：由悬浮球右键菜单迁入右侧边栏工作区图标）。
 *
 * 为什么是主进程原生 Menu 而不是渲染层浮层：菜单向左展开会覆盖网页区，而
 * BrowserView 永远渲染在主窗口 webContents 之上，React 浮层会被网页盖住。
 *
 * 动作都作用于「本窗口的全部工作区」，由上层注入的回调直接在主进程执行：
 * - 一键关闭：关闭全部标签（固定标签与 genoffice 编辑器按既有规则保留）；
 * - 一键冷冻 / 一键解冻：同一位置按状态二选一（冷冻后菜单变解冻，解冻后变回冷冻）；
 * - 一键释放：只释放闲置标签的渲染进程内存，不显示冷冻标识、不加交互限制，
 *   用户再次点击标签时自动重新加载。
 */
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

/** 菜单动作：由主进程接线（index.ts）注入，直接调用 TabManager。 */
export interface TabMaintenanceMenuActions {
  /** 关闭所有工作区的标签页（固定标签保留） */
  readonly closeAll: () => void;
  /** 冷冻所有工作区的后台标签 */
  readonly freezeAll: () => void;
  /** 解冻所有工作区的已冷冻标签 */
  readonly unfreezeAll: () => void;
  /** 释放闲置标签内存（点击标签即可继续使用） */
  readonly releaseIdle: () => void;
}

/**
 * 菜单状态（弹出前由 TabManager.getFreezeMenuState 计算）。
 *
 * `unfreeze`：窗口内已无「可冷冻」标签且存在已冷冻标签——该冷的都冷了，
 * 冷冻项切换为解冻，避免用户点一个必然 affected=0 的冷冻项。
 */
export interface TabMaintenanceMenuState {
  readonly freezeMode: 'freeze' | 'unfreeze';
}

/**
 * 构建菜单模板（导出供单测断言文案与顺序，不依赖 Electron Menu 实例）。
 *
 * 文案用「名称 + 括号说明」：三项语义相近（都作用于全部工作区），
 * 只靠名称无法让用户预期「冷冻」「解冻」与「释放」的差别。
 */
export function buildTabMaintenanceMenuTemplate(
  actions: TabMaintenanceMenuActions,
  state: TabMaintenanceMenuState,
): MenuItemConstructorOptions[] {
  const freezeItem: MenuItemConstructorOptions =
    state.freezeMode === 'unfreeze'
      ? {
          label: '一键解冻（解冻所有工作区的已冷冻标签）',
          click: () => actions.unfreezeAll(),
        }
      : {
          label: '一键冷冻（冷冻所有工作区的后台标签）',
          click: () => actions.freezeAll(),
        };
  return [
    { label: '一键关闭（关闭所有工作区的标签页）', click: () => actions.closeAll() },
    freezeItem,
    { type: 'separator' },
    {
      label: '一键释放（释放闲置标签内存，点击即可继续使用）',
      click: () => actions.releaseIdle(),
    },
  ];
}

/**
 * 在主窗口处弹出维护菜单。
 *
 * popup 不传坐标 = 跟随当前鼠标位置（右键发生时鼠标就在工作区图标上）。
 */
export function popupTabMaintenanceMenu(
  win: BrowserWindow,
  actions: TabMaintenanceMenuActions,
  state: TabMaintenanceMenuState,
): void {
  const menu = Menu.buildFromTemplate(buildTabMaintenanceMenuTemplate(actions, state));
  menu.popup({ window: win });
}
