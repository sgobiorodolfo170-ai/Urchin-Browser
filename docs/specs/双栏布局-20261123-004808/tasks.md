# 双栏布局编码任务规划（阶段 2）

- 工作区 ID：`双栏布局-20261123-004808`
- 输入：[feature-spec.md](feature-spec.md)（阶段 1，J1–J6 已确认，§7 边界已确认）
- 执行规则：按批 1 → 5 顺序；每批结束跑 `pnpm verify`（环境性回环失败按既有结论记录，不阻塞）；每批构建启动供人工验收；批 2 必须先出 UI 小样并经用户确认再实施；执行记录写入同目录 `progress.md`（阶段 3 创建）。
- 确认要求：本文档经用户确认后才进入阶段 3 编码。
- 独立边界：不改动「工作区与右侧边栏修复」工作区未完成的批 2–4；如依赖其懒恢复机制，只在接口处预留，不提前实现。

## 批 1：主进程地基（无 UI 变化，单栏行为必须等价）

### T1.1 pane 状态模型与类型
- 文件：`apps/desktop/src/main/tabs/`（新增 pane 相关类型，或独立 `main/panes/`）
- 要点：paneId（left/right）、focusedPaneId、splitRatio、每栏 workspaceId/activeTabId/rightSidebar；窗口级状态容器与默认值（单栏=left 焦点）。

### T1.2 TabManager 活动模型改 per-pane
- 文件：`main/tabs/tab-manager.ts`
- 要点：activate 互斥范围从「窗口」改为「栏」；每栏一个活动标签；标签增加 paneId 归属；query 支持按栏过滤；关闭活动标签接任按本栏列表；单栏路径行为完全等价。

### T1.3 布局状态按栏
- 文件：`main/tabs/view-integration.ts`、`main/bootstrap/handlers.ts`、契约 `packages/ipc-contract`
- 要点：layoutState 从全局单值改为按栏；computeViewBounds 支持两个网页矩形；`ui.layout.setState` 向后兼容（无 paneId 视为 left/单栏）；保留 T1.2 修复的 noop 短路。

### T1.4 view-integration 支持双活动 BrowserView
- 文件：`main/tabs/view-integration.ts`
- 要点：按栏挂载/显示各栏活动标签 view，非本栏活动不遮挡；单栏路径与现有一致。

### T1.5 批 1 回归
- 单测：per-pane 激活/接任、布局按栏计算、契约兼容；既有 tab-manager/view-integration/App 测试全绿；构建启动确认单栏无任何行为变化。

## 批 2：UI 小样与双栏渲染

### T2.1 UI 小样确认（前置门禁）
- 产出：双栏静态/交互原型（布局切换按钮位置、双栏结构、分隔条、焦点标识、镜像示意），先给用户看，确认后才进入 T2.2。

### T2.2 布局切换按钮
- 文件：`renderer/sidebar/RightSidebar.tsx` 或工作区按钮所在组件
- 要点：位于「新建标签」上方、工作区按钮下方；单/双栏图标与 title；切双栏默认 50:50 并镜像当前工作区；切回单栏保留焦点栏、非焦点栏标签不关闭。

### T2.3 双栏渲染与分隔条
- 文件：`renderer/App.tsx`、`renderer/sidebar/`（新增 Pane 容器组件）
- 要点：两栏「网页区 + 右侧边栏」；中间分隔条拖拽调比例；每栏独立右侧栏宽度/折叠。

### T2.4 栏内标签行为
- 要点：每栏标签列表、新建/关闭、拖拽排序独立；同工作区镜像列表同源同步；批 1 的布局去重/滚轮节流按栏生效。

### T2.5 批 2 验证与人工验收
- 单测 + 构建启动验收：切换、双栏结构、比例拖拽、切回不关标签。

## 批 3：焦点栏与栏内工作区

### T3.1 焦点栏模型与标识
- 要点：窗口级 focusedPaneId；点击栏内任意位置聚焦；焦点栏可见标识。

### T3.2 单例功能跟随焦点栏
- 文件：`renderer/App.tsx` 及地址栏/状态栏/AI/翻译/下载/收藏/查找/截图相关调用点
- 要点：全部单例功能作用于焦点栏活动标签；快捷键按焦点栏。

### T3.3 每栏独立工作区切换
- 文件：`renderer/workspaces/use-workspaces.ts`
- 要点：pending 切换状态机按栏实例化；全局工作区高亮跟随焦点栏；同工作区镜像各自激活不同标签。

### T3.4 批 3 验证与人工验收
- 单测 + 构建启动验收：焦点切换、单例归属、两栏不同工作区隔离、镜像同步。

## 批 4：栏间拖拽与跨工作区迁移

### T4.1 栏间拖拽手势
- 文件：`renderer/tabs/use-tab-drag.ts`、栏容器
- 要点：标签可拖到另一栏右侧栏；不破坏既有排序与拖出成新窗口。

### T4.2 同工作区移动
- 要点：仅改栏归属，session 不变。

### T4.3 跨工作区迁移 IPC
- 文件：`main/workspaces/` 或 `main/tabs/`、契约、`main/tabs/register-handlers.ts`
- 要点：按标签域名（含上级域）读取源分区 cookies → 写入目标分区 → 删除源侧；目标分区重建标签并按当前 URL 重载；返回迁移数量。

### T4.4 迁移结果提示
- 要点：toast 告知「已迁移 N 个 cookies，其他站点数据不迁移，部分站点可能需重新登录」。

### T4.5 批 4 验证与人工验收
- 单测（cookies 迁移/源侧删除/同工作区无迁移）+ 构建启动验收拖拽与提示。

## 批 5：持久化恢复与总验收

### T5.1 ui.splitLayout 持久化与启动恢复
- 要点：布局模式/比例/各栏工作区/活动标签/右侧栏状态持久化；启动恢复双栏；为懒恢复预留接口（非焦点栏延后加载），不提前实现修复工作区的批 2。

### T5.2 快照与总览适配
- 文件：`renderer/workspaces/use-workspaces.ts`、`window-snapshot.ts`
- 要点：双栏下按焦点栏 + 窗口 Chrome 采集；总览页行为不回归。

### T5.3 总回归与交付
- `pnpm verify`、相关 e2e（环境允许时）、构建启动总验收：spec §8 全部验收标准；progress.md 汇总行为变化点。

## 依赖与备注

- 批 2 依赖批 1 的 per-pane 模型；批 3 依赖批 2 的栏容器；批 4 依赖批 3 的焦点/栏归属；批 5 依赖前四批。
- T2.1 小样未确认前不得进入 T2.2 及之后 UI 编码。
- 单栏回归是每批硬门禁：任何一批导致单栏行为变化即返工。
- 构建注意：`build:main` 后补 `build:pi-web`；e2e 在本宿主环境间歇性无法启动，按修复工作区既有结论处理。