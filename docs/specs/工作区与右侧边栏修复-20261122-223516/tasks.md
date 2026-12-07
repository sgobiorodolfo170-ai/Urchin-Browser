# 编码任务规划（阶段 2）

- 工作区 ID：`工作区与右侧边栏修复-20261122-223516`
- 输入：[feature-spec.md](feature-spec.md)（阶段 1，D1–D4 已确认）
- 执行规则：按批 1 → 2 → 3 → 4 顺序；每批内任务可按依赖微调；每批结束跑 `pnpm verify`，批 1/2 追加构建启动供人工验收；执行过程记录写入同目录 `progress.md`（阶段 3 创建）。
- 确认要求：本文档经用户确认后才进入阶段 3 编码。

未完成事项采用 [2026-11-24 后续批次](#后续批次) 的方案和验收口径。

## 批 1：P0 切换回拉 + 布局卡顿

### T1.1 useWorkspaces pending 切换状态机
- 文件：`apps/desktop/src/renderer/workspaces/use-workspaces.ts`
- 要点：
  - 新增 `pendingWorkspaceSwitchRef`（目标工作区 id | null）与超时定时器 ref；
  - `handleSwitchWorkspace` 入口设置 pending 再 `setCurrentWorkspaceId`；目标有标签走 `doSelectTab`、空工作区走新建，均纳入同一 pending；
  - 跟随 effect（原 `:93-99`）：pending 非空且活动标签属于目标 → 清 pending；不属于目标 → 直接 return；为空 → 原逻辑；
  - 兜底：IPC 抛错清 pending 并按实际活动标签回退同步；1500ms 超时清 pending 回退；卸载清定时器；fallback effect（工作区被删）先清 pending；
  - `handleCycleWorkspace` 基准改 `pending ?? currentWorkspaceId`，并在其内部加 120ms 节流（全项目只此一处节流，批 3 不再另加）。
- 验收：spec §3.1 三条单测场景（连续 5 次 cycle、空工作区新建归属、失败回退不锁定）。

### T1.2 notifyLayout 五元组去重
- 文件：`apps/desktop/src/renderer/App.tsx`（`notifyLayout`，约 `:791-806`）
- 要点：ref 记录上次发送的 left/right/bottomHeight/bookmarksBarHeight/browserViewHidden，完全一致则跳过；rAF 与 pointermove 两通道共用；不加延时。
- 验收：重复调用同值只发一次 IPC（单测/计数断言）。

### T1.3 主进程布局 handler 短路 + 日志降级
- 文件：`apps/desktop/src/main/bootstrap/handlers.ts`（`ui.layout.setState`，约 `:863-892`）
- 要点：与 `getLayoutState()` 五元组一致则直接返回现状，跳过 `refreshAllViewBounds` 与三个 `refreshPosition`；`layout state updated` 日志 `info` → `debug`；setBounds 语义不变。
- 验收：同值重复调用不触发刷新（单测）；默认 INFO 级别下日志文件不再出现该条。

### T1.4 批 1 测试与验证
- 新增/扩展单测：pending 状态机、notifyLayout 去重、布局短路；
- 跑 `pnpm verify`；`pnpm e2e:select --dry-run --json` 选择 `workspaces`、`tab-close-activation` 及布局相关用例执行；
- 构建启动，人工验收：连续滚轮切换、空工作区新建归属、侧栏拖拽/展开流畅度；
- 更新 `progress.md`，列出行为变化点。

## 批 2：P0 启动懒恢复（依赖批 1）

### T2.1 IPC 契约 `workspace.restoreTabs`
- 文件：`packages/ipc-contract/src/schemas/ipc-schema.ts`
- 要点：请求 `{ windowId: number, workspaceId: string }`；响应 `{ restored: boolean, activeTabId: number | null }`；注册通道；preload 不改。

### T2.2 主进程 pending 快照存储
- 文件：`apps/desktop/src/main/workspaces/`（新增 `pending-workspace-tabs.ts` 或并入现有模块）、`main/bootstrap/app-context.ts`
- 要点：`Map<workspaceId, { url, title, active }[]>`；提供 set / take（取出即删）/ delete / mergeForSave 接口；挂 app-context。

### T2.3 启动恢复段改造
- 文件：`apps/desktop/src/main/index.ts`（约 `:1647-1687`）
- 要点：只为默认工作区创建标签（仍受 `startup.restoreTabs` 控制，含保底 newtab 与激活）；非默认工作区快照经原有校验（url/workspaceId 合法、registry.has、排除 ai/workspaces/genoffice）后写入 pending，不创建标签、不 loadURL。

### T2.4 `workspace.restoreTabs` handler + 删除清 pending
- 文件：`apps/desktop/src/main/workspaces/register-handlers.ts`
- 要点：take 到快照则逐条创建（active:false），记录首个 id，激活快照 active 项、无 active 项时激活首个；返回 restored/activeTabId；无快照返回 `restored:false`；`workspace.remove` 增加删除该工作区 pending。

### T2.5 退出保存合并 pending
- 文件：`apps/desktop/src/main/lifecycle/cleanup.ts`（约 `:140-157`）
- 要点：`query({})` 真实标签与 pending 未恢复快照合并写 `session.lastTabs`；保留原有 url 过滤；同工作区以真实标签为准。

### T2.6 renderer 空工作区改走 restoreTabs + 死代码移除
- 文件：`apps/desktop/src/renderer/workspaces/use-workspaces.ts`、`apps/desktop/src/renderer/App.tsx`
- 要点：空工作区分支先 `await workspace.restoreTabs`，`restored:false` 再新建 newtab；与 T1.1 pending 机制衔接（恢复期间不回拉）；删除 `savedTabsByWorkspaceRef` 全部声明/传参/清理/类型与相关注释。

### T2.7 批 2 测试与验证
- 单测：pending take 一次性、激活兜底（含无 active 标志）、remove 清 pending、cleanup 合并不丢快照；
- e2e：`session-restore.spec.ts` 扩展「切入恢复后退出再启动，未访问工作区快照仍在」，`workspaces.spec.ts` 全量；
- `pnpm verify` + 选择性 e2e；构建启动人工验收：冷启动只加载默认工作区、切入恢复正确、连续两次重启不丢标签；
- 更新 `progress.md`。

## 批 3：P1 交互缺陷

### T3.1 总览页先开页后补截图
- 文件：`apps/desktop/src/renderer/workspaces/use-workspaces.ts`（`handleOpenWorkspacesPage`）
- 要点：先 `tab.create`/激活总览页，再后台 `captureWorkspaceSnapshot`；inFlight 跳过沿用缓存；卡片拿到新图后刷新。
- 验收：mock capture 延迟，断言 tab.create 不被阻塞。

### T3.2 `suppress-next-click` 工具与两处替换
- 文件：新增 `apps/desktop/src/renderer/lib/suppress-next-click.ts`；改 `tabs/use-tab-drag.ts`、`workspaces/WorkspaceOverviewPage.tsx`
- 要点：命名 handler + `{capture:true, once:true}` + `setTimeout(0)` 兜底移除；两处内联实现替换。
- 验收：拖拽后未派发 click 时，下一次单击正常激活。

### T3.3 滚轮方向过滤
- 文件：`apps/desktop/src/renderer/workspaces/WorkspaceBar.tsx`、`WorkspaceSwitcher.tsx`
- 要点：`deltaY === 0` 返回；`|deltaY| < |deltaX|` 返回；不新增节流（T1.1 已统一）。
- 验收：横向/斜向 wheel 不触发 onCycle。

### T3.4 快照尺寸与卡片 memo
- 文件：`apps/desktop/src/renderer/workspaces/window-snapshot.ts`、`WorkspaceOverviewPage.tsx`
- 要点：最大宽 1280 → 960、JPEG 质量 0.85 → 0.8；卡片组件按 snapshot memo。

### T3.5 批 3 测试与验证
- 单测：suppress-next-click、滚轮过滤、总览页开启顺序；
- `pnpm verify` + 选择性 e2e（workspaces 总览相关）；更新 `progress.md` 并列行为变化点。

## 批 4：P2 健壮性

### T4.1 setActiveTabId 移出 setTabs updater
- 文件：`apps/desktop/src/renderer/App.tsx`（约 `:536`、`:542`）
- 要点：在 flush 内按事件快照直接设置，created/activated/removed 语义等价；补 StrictMode 回归用例。

### T4.2 删除/清空前置禁用与提示
- 文件：`apps/desktop/src/renderer/workspaces/WorkspaceManagerDialog.tsx`、`App.tsx`
- 要点：新增 `hasOpenTabs` prop（App 按 tabs + workspaceId 计算）；有标签时禁用删除/清空并就地提示原因。

### T4.3 启动清理孤儿分区目录
- 文件：`apps/desktop/src/main/workspaces/`（新增清理函数）+ `main/index.ts` 启动调用
- 要点：扫描 `<sessionData>/Partitions/`，删除 registry 不存在的 `urchin-workspace-*` 目录；仅启动执行；失败告警不阻断。

### T4.4 tab.create 工作区存在性校验
- 文件：`apps/desktop/src/main/tabs/register-handlers.ts`（依赖注入处同步改）、`renderer/workspaces/use-workspaces.ts`
- 要点：`req.workspaceId` 存在且 `registry.has` 为假时抛 `NOT_FOUND`；renderer `handleOpenInWorkspace` 捕获后提示并 `refreshWorkspaces()`。

### T4.5 批 4 测试与收尾
- 单测：updater 等价性、hasOpenTabs 禁用、孤儿目录清理、tab.create 校验；
- `pnpm verify` + 选择性 e2e；`progress.md` 汇总四批交付说明与全部行为变化点，提交人工验收。

## 依赖与备注

- T2.6 依赖 T1.1（pending 机制）、T2.1/T2.4（新 IPC）；T2.5 依赖 T2.2；
- T3.3 依赖 T1.1（节流唯一入口）；T3.1 与 T1.1 同文件，注意按最终代码合并，不互相覆盖；
- 每批只改本批文件清单，跨批发现新问题先记入 `progress.md`，不擅自扩范围；
- 构建注意：`build:main` 后需补 `build:pi-web`，避免 π 功能回归（宿主环境既有坑）。

## 后续批次

后续批次已于 2026-11-24 完成实现与定向验收；保留以下方案作为长期维护口径。

### T3.4 与 T1.4 卡片性能与侧栏测量（已验收）

- **2026-11-24 实测**。三张卡片的快照更新前后通过 React Profiler 和逐卡渲染计数核对。更新单卡时，渲染由三张降到一张，总览页各提交一次。Electron 两窗口布局的几何、IPC 和原生视图计数见 [批 5 收尾验收](../双栏布局-20261123-004808/progress.md#批-5-收尾验收2026-11-24)。
- **2026-11-24 补充**。窗口缩放、分隔条和侧栏尺寸变化会触发焦点栏预览补采；E2E 验证缩放后预览宽度和左右栏像素归属。
- 以工作区和快照更新为卡片渲染边界，保持未变化卡片的输入稳定。用 React Profiler 比较相同工作区数量和操作下的变化，单卡快照更新时确认其他卡片没有额外提交。
- 在隔离数据目录中拖宽侧栏、展开折叠和拖动分隔条，记录布局 IPC 次数、网页矩形及默认日志级别的输出。验收重复尺寸不会触发主进程重新布局，网页不会盖住侧栏，另一栏和另一窗口的尺寸维持正确。保留测试条件和前后测量数据。

### T4.3 孤儿分区识别与可恢复隔离（已实现）

- **2026-11-24 实现**。注册表保留首次运行、合法、损坏和未知版本的可信状态；不可信时只报告并保留原记录。扫描仅处理分区根下严格命名的自定义工作区目录，拒绝符号链接/重解析点和路径逃逸。
- **确认与恢复**。工作区管理对话框展示候选和已隔离项；确认后同盘重命名到隔离区并写入台账。恢复前检查原路径冲突，冲突时停止且不覆盖；永久删除未实现。

- **识别条件**。注册表初始化时保留原始记录的读取和校验结果。当前注册表遇到非法记录会回退到默认工作区，仅凭回退后的列表不能判断哪些分区可移走。读取失败、首次运行无可信记录或遇到未知版本时只报告，跳过移动。
- **隔离与恢复**。在首次解析自定义工作区 Session 前检查具体数据目录。只扫描分区根下的工作区目录，复核实际路径、有效工作区、待恢复快照、默认分区和 Windows 重解析点。候选目录先提供清单，执行时移到同盘隔离目录并记录来源、工作区 ID 与结果。隔离后可按原路径恢复，原路径有新数据时停止。永久删除保留为独立确认操作。
- **验收**。在临时目录测试有效分区、错误或空注册表、遗留快照、重解析点、重复执行、移动中断以及恢复冲突。断言有效或无法判定的目录保持原位，隔离项可以恢复。

### T4.3a 遗留分区条目可读化与永久删除（2026-12-07 已实现）

- **命名与悬停**。候选与已隔离条目统一显示「分区目录 mtime 到秒 · cookie-N」，替代不可读的工作区 UUID；悬停卡片列出只读统计得到的 Cookie 域名（站点名 + `https://` 网址）与条数。Cookie 库缺失、锁定、损坏或原生模块不可用时降级为 0 条/空列表，不阻断扫描。
- **永久删除**。新增 `workspace.partitions.delete` 通道，`scope` 取 `candidate`（必须是当前 inspect 认定的孤儿）或 `quarantined`（必须在台账中）。两者均要求注册表可信、目标为普通目录且路径不逃逸；UI 二次确认后才发起，删除不可恢复。隔离区删除先摘台账再删目录，删失败回滚台账。
- **取代口径**。本节取代 T4.3 中「永久删除未实现」的表述：用户 2026-12-07 明确要求增加删除按钮，隔离仍保留可恢复语义，删除是独立的新操作。

### T4.2、T4.4 与 T4.5 健壮性收尾（已实现）

- **2026-11-24 实现**。`workspace.list` 返回所有窗口的打开标签数；对话框显示其他窗口占用并禁用删除/清空，主进程最终校验保持不变。右键打开失败显示可见提示并刷新权威列表。

- 对话框显示其他窗口仍开着该工作区的情况，沿用主进程的最终校验。向右键打开入口补上工作区已删除时的可见反馈，并刷新列表。
- 用定向测试覆盖新建失败、工作区删除与切入并发、对话框跨窗提示与清理入口。文档记录实际完成项与验收依据。
