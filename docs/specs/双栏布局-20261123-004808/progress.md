# 双栏布局执行记录（阶段 3）

- 工作区 ID：`双栏布局-20261123-004808`
- 输入：[feature-spec.md](feature-spec.md)、[tasks.md](tasks.md)
- 规则：每批记录改动文件、测试结果、行为变化点与待人工验收项；单栏行为等价是每批硬门禁。

## 批 1：主进程地基（per-pane 模型，无 UI 变化）

### 完成任务

- T1.1 pane 状态模型与类型（`PaneId` / `DEFAULT_PANE_ID` / `paneKey`）
- T1.2 TabManager 活动模型改 per-pane
- T1.3 布局状态按栏 + 分栏状态
- T1.4 view-integration 支持双活动 BrowserView 与双栏矩形

### 设计要点（单栏 = 只有 left 栏的特例）

- 所有未显式指定 paneId 的调用默认 left，行为与改造前完全等价；
- 激活互斥从「窗口」改为「栏」：`activeTabPerPane`（key = windowId:paneId），双栏各有一个活动标签；
- 关闭接任 `pickAdjacentActiveId` 限本栏，单栏时与旧逻辑（含跨工作区回退）逐值一致；
- 布局按栏 `layoutByPane`，`computeViewBounds` 在 split disabled 时用原公式；split enabled 时按 ratio 分配内容区、各减本栏 rightWidth，leftWidth 为窗口级共享（取 left 栏）；
- 双栏挂载走 `contentView.addChildView`（setBrowserView 为单视图模型），切回单栏自动卸载遗留子视图；
- 所有 `tab.paneId` 读取处 `?? left` 兜底，兼容旧 mock / 反序列化数据。

### 改动文件

- `main/tabs/types.ts`：`PaneId` / `DEFAULT_PANE_ID` / `paneKey`；Tab、TabSnapshot、CreateTabOptions 增 paneId
- `main/tabs/tab-manager.ts`：per-pane 激活/接任/query/resolveWorkspace/快照
- `main/tabs/view-integration.ts`：layoutByPane、SplitLayoutState、computeViewBounds 双栏、updateActiveViewBounds 多活动、mountTabView 双栏挂载与单栏清理；导出 computeViewBounds 供测试
- `main/tabs/index.ts`：导出 getSplitLayout/setSplitLayout/PaneId 等
- `main/bootstrap/handlers.ts`：`ui.layout.setState` 支持可选 paneId（缺省 left），保留 noop 短路
- `packages/ipc-contract/src/schemas/ipc-schema.ts`：`tabSnapshotSchema` 与 `uiLayoutSetStateReqSchema` 增可选 paneId（**zod 响应校验会剥离未声明字段，契约必须声明**）
- `renderer/tabs/types.ts`：快照增可选 paneId
- 测试：`tab-ipc-handlers.test.ts`、`page-context-ipc-handlers.test.ts` 快照补 paneId；新增 `pane-layout.test.ts`（5 例）、`tab-manager-pane.test.ts`（3 例）

### 测试与验证（2026-11-23）

- typecheck ✅；lint ✅（修复一处 prefer-optional-chain）；format:check ✅
- 双栏能力单测 8 例全过；相关回归 180 例全过（tab-manager/view-integration/tab-ipc/page-context/App/use-workspaces/layout-noop）
- desktop 全量单测：1995/1999 通过，4 个失败全在 mail-oauth（`ENETUNREACH 127.0.0.1` 环境回环，与本次无关，同修复工作区既有结论）
- 构建：`pnpm build` desktop 各部分（tsc/renderer/main/preload/provider）全过；pi-web 首次因 esbuild 服务偶发失败，单独重跑 `build:pi-web` 成功，产物完整
- 人工验收：单栏无任何行为变化（重点：标签激活/关闭接任、侧栏宽度、网页矩形、工作区切换）

### 行为变化点

- 本批无用户可见变化；分栏能力处于 dormant（split disabled），由批 2 的切换按钮开启。

### 遗留与新增

- 契约响应剥离字段是本次实际踩到的坑：凡快照/布局新增字段必须同步 `ipc-schema`，否则到不了渲染层（已记录，供后续批次注意）。
## 批 2：UI 小样与双栏渲染

### 完成

- T2.1 UI 小样 `ui-mockup.html`（单/双栏切换、焦点、分隔条、镜像）——用户已确认「符合预期」
- T2.2 切换按钮：RightSidebar 展开态与折叠态均新增单/双栏按钮（工作区按钮下方、新建标签上方）
- T2.3 双栏渲染：mainRow 左栏按比例 + 分隔条拖拽 + RightPaneView（右栏独立右侧栏状态）
- T2.4 栏内标签：右栏镜像当前工作区、各自激活不同标签、新建标签落焦点栏、切回单栏焦点接管

### 主进程新增

- `ui.splitLayout.set/get` IPC（含切回单栏时 `TabManager.focusPaneForSinglePane`：焦点栏活动标签接管为 left、非焦点栏仅取消激活不关闭）
- `tab.create` 契约与 handler 透传 paneId；`ui.layout.setState` 已支持按栏

### renderer 新增

- `panes/use-split-panes.ts`：split 状态 + 每栏活动标签记录（activeTabId 始终=焦点栏）
- `panes/RightPaneView.tsx`：右栏容器（ContentArea + 独立右侧栏状态）
- App：tab:event activated 按栏分发、右栏镜像标签列表、分隔条比例、新建标签 paneId

### 验证

- typecheck / lint / format 全过；相关单测 68 例全过（App 55 + use-workspaces + pane-layout + tab-manager-pane）；App 两处新建标签断言补 paneId: 'left'
- 构建成功（含 build:pi-web）

### 行为变化点（人工验收）

1. 右侧边栏新增「双栏布局/单栏布局」按钮（工作区按钮下方、新建标签上方）；
2. 切双栏：右栏镜像当前工作区、两栏可各自激活不同标签、中间分隔条可拖比例；
3. 每栏右侧栏可独立展开/折叠/调宽；
4. 切回单栏：保留焦点栏内容，另一栏标签不关闭；
5. 单栏下一切行为与之前一致。

### 遗留

- 批 3 待做：焦点栏完整归属（地址栏/AI 等）、每栏独立工作区切换；
- 批 2 右栏为镜像模式（工作区跟随左栏），批 3 才支持独立工作区。
## 批 2 修复（验收问题 1/3/4/5 + 独立工作区，2026-11-23）

### 根因与修复

| 验收问题 | 根因 | 修复 |
| ---- | ---- | ---- |
| 双栏创建失败 / 一边卡死 | 网页标签用 `BrowserView`，`contentView.addChildView` 只接受 `WebContentsView`，Electron 报 conversion failure | **网页标签迁移到 `WebContentsView`**，统一 contentView 挂载模型（单栏挂一个、双栏挂两个）；新增 `remountActiveViews` 分栏切换重挂 |
| 左区右侧栏调宽挤压右区 | 左栏 ContentArea 与右侧栏是同级 flex 项，调宽连带挤压右区 | 左栏改为独立容器，调宽只在左栏内部挤压 |
| 双栏工作区同时切换 | 右栏为镜像模式，且 useWorkspaces 跟随 effect 把右栏活动标签工作区同步到左栏 | **实现 `switchRightWorkspace` 右栏独立工作区**；跟随 effect 对右栏活动标签跳过（不同步左栏）；右栏标签过滤/新建/切换均用 rightWorkspaceId |
| 分隔条不清晰 | 无背景色与边框 | 加粗 2px + 边框 + 底色 + 悬停高亮 |

### e2e 验证（`tests/e2e/split-panes.spec.ts`，全过）

- 切双栏：右栏真实标签创建成功（paneId=right，WebContentsView 挂载无 conversion failure），左栏有内容不空白；
- 右栏独立切换工作区B：右栏新标签 workspaceId = B，左栏标签 workspaceId 保持 default（不同时切换）；
- 切回单栏：`splitLayout.enabled=false`，右栏标签（含工作区B）保留不关闭，焦点栏活动标签接管正常；
- typecheck / build（含 build:pi-web）全过。

### 遗留

- ~~右栏折叠态的 WorkspaceSwitcher 滚轮/点击仍复用左栏处理~~；批 3 已收敛（见下）。

## 批 3：焦点栏与栏内工作区

### 完成

- T3.1 焦点栏模型与可见标识：窗口级 `focusedPane`，点击栏内任意处聚焦；焦点栏加 ring 高亮边框（左右栏各自条件渲染）
- T3.2 单例功能/快捷键跟随焦点栏：App 的 `activeTabId` 始终表示焦点栏活动标签（recordActivated 按栏分发），地址栏/状态栏/AI/翻译/下载/收藏/查找/截图等消费方自然跟随；渲染层快捷键仅 Ctrl+O（全局）
- T3.3 右栏独立工作区收敛：
  - 右栏 `onCycleWorkspace`/`onSwitcherCycle` 改用 `handleCycleRightWorkspace`（基于右栏 rightWorkspaceId 循环，不触碰左栏）
  - 右栏折叠态工作区图标点击改由 RightPaneView 内部处理：cards 模式打开总览页、wheel 模式展开/折叠本栏右侧栏
  - 右栏展开态 WorkspaceBar 选择工作区 → `split.switchRightWorkspace`（独立）

### 验证

- typecheck / build（含 build:pi-web）全过
- e2e `split-panes.spec.ts` 全过：双栏显示、右栏独立切工作区B（左栏保持 default）、切回单栏标签保留
- 截图确认：左右两栏均有内容、左栏带蓝色焦点边框、中间分隔条清晰、两栏右侧边栏独立显示

### 待人工验收

1. 点击右栏任意处，焦点边框与底部地址栏/状态栏切换到右栏；
2. 右栏滚轮/点击切换工作区，左栏工作区不变；
3. 两栏各自打开不同工作区的网页标签，互不串数据；
4. 切回单栏，焦点栏内容保留、标签不关闭。

## 2026-11-23 · 原生网页焦点与单栏接管修复

- Codex 修复了批 3 的网页区焦点、独立活动标签和切回单栏行为。
- Electron 页面的焦点事件经现有标签事件通道转发给所属窗口。只有已挂载且可显示的网页标签参与分栏焦点同步。
- 两栏内容区和侧栏分别读取本栏活动标签，地址栏读取焦点栏。布局切换按钮保留点击前的焦点栏，切回单栏时先卸载右栏视图，再把接管的视图挂到左栏。重复刷新分栏布局时复用已经挂载的网页视图。
- 在现有双栏 E2E 中增加原生网页视图聚焦和切回单栏检查，并把该 spec 登记到 E2E manifest。
- 工作区回归发现创建成功后会用旧列表校验目标，导致未自动切换。创建入口使用 IPC 已确认的新工作区直接切换。Cookie 隔离和会话恢复用例从实际挂载的网页视图读取会话标题。
- 构建通过。双栏、工作区和关标签激活共 7 个 Electron E2E 通过。用例直接聚焦原生网页视图并验证焦点高亮、地址栏及单栏挂载。测试使用正常 Windows 启动环境，保留 Electron 自身的沙箱设置。

## 2026-11-23 · 共享标签与窗口隔离

- 同工作区的栏共享标签列表，每栏独立选中标签和记录最近活动。选择另一栏当前显示的标签时聚焦该栏，选择后台标签时在发起栏显示。
- 分栏开关、比例和网页边界输入按窗口维护。窗口关闭时清理关联状态。单栏接管将保留的标签归回左栏，继续使用单栏接任规则。
- 自定义工作区按需恢复接口接入左右两栏。分栏现场持久化、焦点栏快照适配和跨工作区 Cookie 移交仍待交付。
- 同工作区跨栏拖拽已实现。拖动活动标签时两栏交换活动视图，保留原生视图和会话。真实 Electron 用例覆盖往返拖拽和随后切回单栏。

## 2026-11-24 · 主窗口双栏现场恢复

- T5.1 由主进程在退出时用带版本的 `session.window` 一并保存标签和布局。旧 `session.lastTabs` 仍可读取。异常记录保存到 `session.windowRecovery`，可读标签按单栏方式恢复。
- 启动时恢复主窗口的分栏比例、焦点、每栏工作区和侧栏状态。焦点栏先恢复，另一栏可点击「恢复此栏」按需加载。仍未访问的标签随下次退出保存。其他窗口的标签保留在会话记录，自动重开多个窗口仍待单独立项。
- 同工作区共享列表中，点击已在另一栏显示的标签时，原生网页焦点与界面焦点一起切到宿主栏。
- Electron 重启用例覆盖同工作区和不同工作区两栏、右栏启动焦点、左右侧栏实际尺寸，以及连续两次重启后按需加载。单测覆盖旧记录、无效布局、保存失败和已删除工作区。

## 批 5 收尾验收（2026-11-24）

### 焦点和入口

| 入口 | 验收结果 |
| --- | --- |
| 地址栏、焦点回交和页面提取 | 左右两个原生网页均能取得焦点。地址栏、状态栏回交和 `tab.list` 的焦点查询均指向当前栏，`page.extract` 返回其 URL |
| pi 与 DeepSeek Harness | 聚焦右栏后从侧栏打开，服务页面在右栏显示。pi 实际渲染并完成 WebSocket 握手。DeepSeek Harness 验证认证跳转、重复入口复用和关闭标签后停止服务。模型推理调用留待模型配置验收 |
| 地址栏 AI 助手 | 当前入口为占位，原生 AI 助手的设计与验收由二丫规格管理。2026-11-30 复核：该入口已更名为“切换二丫模式”，旧占位文案不再出现在状态栏实际入口。 |
| 下载 | 左右两栏分别从默认与自定义会话下载，服务端收到对应会话的 Cookie，下载记录与落盘文件均正确。测试使用临时保存目录，下载列表为全局列表 |
| `Ctrl+O` | Shell 中右栏聚焦时启用，文件选择器返回本地测试文件并在右栏的工作区打开。测试桩返回文件路径，原生网页持有键盘焦点时的组合键和实际系统文件选择器留待验收 |
| 查找与标签快捷键 | `Ctrl+F` 打开悬浮查找框并调用焦点栏 `findInPage`；`Ctrl+T/W/Tab/1–8` 支持焦点栏标签操作；`Ctrl+Alt+左右/1–8` 切换焦点栏工作区。真实 Electron E2E 通过 |
| 会话与多窗口 | 连续两次重启、左栏按需恢复、共享标签及切回单栏由定向回归覆盖。两窗口的原生网页矩形已检查；悬浮状态栏与悬浮球按窗口独立创建、同步和回收，双窗口 E2E 通过 |

### 布局和卡片测量

- Windows、独立 Electron 档案、主窗口 1024 × 720。用本地网页读取原生视图矩形，拦截布局 IPC 并计数 `setBounds`、视图挂载。分隔条拖动 110 px，左侧窗格的右侧栏拖宽 60 px。基线样本含一次右栏悬停过渡。复测等待右栏宽度稳定，侧栏每步位移 10 px 后等待 DOM 与原生矩形对齐。

| 条件 | 修复前样本 | 修复后样本 |
| --- | ---: | ---: |
| 初始右栏网页起点相对分隔条右边缘 | 提前 4 px | 0 px |
| 分隔条位移相对鼠标拖动量 | 多 13.23 px | 0 px |
| 连续 5 次提交相同比例的原生矩形更新 | 12 次，含过渡窗口内的布局更新 | 0 次 |
| 分隔条拖动 10 步的分栏 IPC / 原生矩形更新 | 10 / 45 | 10 / 20 |
| 左侧窗格右侧栏展开的布局 IPC / 原生矩形更新 | 15 / 31 | 13 / 13 |
| 左侧窗格右侧栏拖宽 60 px 的布局 IPC / 原生矩形更新 | 12 / 24 | 6 / 6 |
| 侧栏拖动后的原生网页遮盖量（左 / 右） | 4.77 / 0 px | 0 / 0 px |
| 第二窗口的原生网页矩形 | `52,48,1176,738` | `52,48,1176,738` |

- 折叠使用 13 次布局 IPC 和 13 次原生矩形更新，收起后网页边界与 44 px 侧栏对齐。默认 INFO 日志中布局逐帧记录为 0 条，分隔条拖动期间网页视图重新挂载 0 次。React Profiler 对三张工作区卡片的快照更新记录到一次总览提交，卡片渲染次数由 3 降到 1。拖拽排序用例通过。

### 回归结果

- Browser 插件在本轮环境中不可用，桌面验证使用 Playwright Electron。双栏、重启、工作区、关闭标签与 pi 共 16 项通过，加上单独运行通过的 DeepSeek Harness 用例，覆盖 17 项。
- 定向桌面单测 133 项、IPC 契约测试 40 项通过。桌面主进程、预加载、界面以及 pi 本地产物构建通过。

## 2026-11-24 · 维护能力与快捷键收口

- 工作区注册表增加可信状态；损坏或未知版本时保留原始记录并跳过分区清理。孤儿分区仅在工作区管理对话框确认后同盘隔离，带恢复台账与冲突保护，不永久删除。
- 工作区列表返回所有窗口的打开标签数；删除/清空对话框显示跨窗占用并禁用危险操作，右键打开已删除工作区给出可见提示并刷新列表。
- 悬浮状态栏与悬浮球改为按 `windowId` 注册、同步和路由；关闭一个窗口只回收其悬浮组件，另一个窗口继续独立工作。
- 主进程输入层补齐 `Ctrl+T/W/Tab/1–8` 与 `Ctrl+Alt+左右/1–8`，动作按焦点栏和当前窗口分发，关闭/切换继续走脏编辑守卫。`Ctrl+F` 使用 Electron `findInPage`，查找框位于悬浮状态栏。
- 工作区预览在窗口缩放、分隔条或侧栏尺寸变化后自动补采；E2E 验证缩放前后预览宽度、左右栏遮盖和焦点栏像素归属。
- 收尾真实 Electron 回归：快捷键、双窗口悬浮组件、双栏、重启恢复、工作区、关标签激活六组共 17 项全部通过；定向桌面单测与 IPC 契约测试通过。
