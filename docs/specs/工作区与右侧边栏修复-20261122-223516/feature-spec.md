# 工作区与右侧边栏：阻塞 / 卡死 / 逻辑错误修复方案

- 工作区 ID：`工作区与右侧边栏修复-20261122-223516`
- 阶段：1（需求规格）· 后续 `tasks.md`、`progress.md` 均放本目录
- 输入：本会话对 `renderer/workspaces/*`、`renderer/sidebar/RightSidebar.tsx`、`renderer/tabs/*`、`main/workspaces/*`、`main/tabs/*`、`main/index.ts`、`main/bootstrap/handlers.ts`、`App.tsx` 的缺陷调查（11 项）
- 性质：逻辑与性能修复，**无视觉设计变更**；凡涉及交互行为变化处单独标注「行为变化」，供人工验收重点确认

## 1. 目标与非目标

### 目标

1. 消除工作区切换的状态回拉，滚轮/点击连续切换不抖动、不卡死、标签不串工作区。
2. 消除侧栏拖拽与展开动画期间主进程每帧同步写日志造成的卡顿。
3. 启动不再一次性加载全部工作区的全部网页标签，且未访问工作区的快照在后续退出时不丢失。
4. 修复 P1 交互缺陷（总览页打开延迟、拖拽后首次点击被吞、触摸板误切工作区、快照内存）。
5. 修复 P2 健壮性问题（渲染期副作用、删除/清空提示、幽灵工作区标签、孤儿分区目录）。

### 非目标

- 不重做工作区/右侧边栏的信息架构与视觉样式。
- 不引入标签休眠（后台标签自动销毁）机制；后台标签保活策略维持现状。
- 不改变 `startup.restoreTabs` 对默认工作区的既有语义。
- 多窗口布局还原与跨工作区 active 现场还原不在本批（D2 已确认另立项），已登记于 [docs/备忘录.md](../../备忘录.md)。

## 2. 批次划分总览

| 批次 | 内容 | 对应调查项 | 优先级 |
| ---- | ---- | ---- | ---- |
| 批 1 | 工作区切换回拉 + 布局 IPC/日志卡顿 | ① ② | P0 |
| 批 2 | 启动懒恢复（含 TP4 死代码处置） | ③ ④ | P0 |
| 批 3 | 总览页截图异步化、click 拦截残留、滚轮误触、快照内存 | ⑤ ⑥ ⑦ ⑧ | P1 |
| 批 4 | updater 副作用、删除/清空提示与孤儿分区、tab.create 校验 | ⑨ ⑩ ⑪ | P2 |

批间无强制依赖，但批 2 依赖批 1 的 pending 切换机制（懒恢复路径复用同一状态机），故顺序执行。

## 3. 批 1：P0 卡死与卡顿

### 3.1 工作区切换状态回拉

**根因**：`use-workspaces.ts:167-177` 切换时立即 `setCurrentWorkspaceId(B)`，而 `use-workspaces.ts:93-99` 的跟随 effect 在活动标签尚未切换完成时把 id 拉回 A；`handleCycleWorkspace`（`:240-251`）以被回拉的 id 计算下一个，快速滚轮只能 A↔B 往复；回拉窗口期内 `handleNewTab`（`App.tsx:1131-1144`）会把新标签建到旧工作区。

**方案（pending 切换状态机，单一真源仍在 useWorkspaces）**：

1. 新增 `pendingWorkspaceSwitchRef: MutableRefObject<string | null>`，记录「已发起、未被 activated 事件确认」的目标工作区。
2. `handleSwitchWorkspace`：入口设置 pending = 目标 id，再 `setCurrentWorkspaceId`；目标有标签走 `doSelectTab`，空工作区走新建/懒恢复，两条路径都视为同一 pending。
3. 跟随 effect（`:93-99`）改为：
   - pending 非空且活动标签属于 pending 目标 → 清 pending，正常同步；
   - pending 非空且活动标签不属于目标 → 直接 return（不回拉）；
   - pending 为空 → 维持现有跟随行为。
4. pending 清除的兜底路径（缺一就会重新引入卡死）：
   - `doSelectTab` / 新建标签 IPC 抛错 → 清 pending，并按当前实际活动标签同步 `currentWorkspaceId`；
   - 设置 pending 时启动约 1500ms 超时定时器，到期未确认则清 pending 并回退同步（防 IPC 静默失败永久锁定）；组件卸载清定时器；
   - 工作区被删除走 fallback effect（`:232-237`）时先清 pending。
5. `handleCycleWorkspace` 计算基准改为 `pendingRef.current ?? currentWorkspaceId`，使 pending 期间的连续滚轮基于目标继续推进；可选叠加 120ms 节流（与批 3 滚轮改造同处实施，避免重复改）。
6. `handleNewTab` 不需要改：pending 期间 `currentWorkspaceId` 已是目标且不被回拉，自然归属正确。验收需覆盖此场景。

**涉及文件**：`apps/desktop/src/renderer/workspaces/use-workspaces.ts`；测试 `tests/unit/` 新增或扩展 useWorkspaces 用例（hook 测试设施按现有 App.test.tsx 模式）。

**行为变化**：切换工作区后侧栏高亮立即落在目标工作区，不再闪回；连续滚轮可依次经过多个工作区。

**验收**：
- 模拟激活事件延迟 300ms，连续触发 5 次 cycle，最终依次经过 5 个工作区且高亮无回跳（单测）。
- 切到空工作区，在新建标签 IPC 完成前点「新建标签」，两个标签都归属目标工作区（单测）。
- 激活 IPC 失败时 1500ms 内状态回退到实际活动标签工作区，不锁定（单测）。

### 3.2 布局 IPC 每帧同步写日志

**根因**：`App.tsx:1219`（rAF）与 `App.tsx:1031`（pointermove）每帧发 `ui.layout.setState`；`bootstrap/handlers.ts:878` 每次 `log.info` → `log-store.ts:117` `appendFileSync` 同步落盘 + JSON 序列化 + 递归脱敏，另有全窗口 `refreshAllViewBounds` 与三次 `refreshPosition`。

**方案**：

1. **renderer 统一去重**：`notifyLayout`（`App.tsx:791-806`）内记录上次发送的五元组（left/right/bottom/bookmarksBarHeight/browserViewHidden），值未变直接不发；rAF 通道与 pointermove 通道共用同一去重，IPC 量至少减半。不额外加延时节流，避免布局跟手性回退。
2. **主进程日志降级**：`bootstrap/handlers.ts:878` 的 `layout state updated` 由 `log.info` 改为 `log.debug`；`tab-manager`/`view-integration` 不在本批调整。
3. **主进程短路**：`ui.layout.setState` handler 中，若五元组与 `getLayoutState()` 完全一致，直接返回现状，跳过 `refreshAllViewBounds` 与三个 `refreshPosition`。
4. `refreshAllViewBounds` / `refreshPosition` 的调用时机与 setBounds 语义不变，防止网页覆盖侧栏的既有修复回退。

**涉及文件**：`App.tsx`、`main/bootstrap/handlers.ts`；单测覆盖去重与短路。

**验收**：
- 连续拖拽侧栏宽度 5 秒，`logs/app-*.log` 中 `layout state updated` 不再出现（默认 INFO 级别），IPC 次数明显少于 pointermove 次数（可用计数断言的集成测试或手工日志核对）。
- 现有布局相关 e2e（侧栏展开/折叠、拖拽调宽、BrowserView 不覆盖侧栏）全绿。

## 4. 批 2：启动懒恢复（含 TP4 死代码处置）

**根因**：`main/index.ts:1654-1679` 启动时同步恢复所有工作区标签，`tab-manager.ts:275-279` 对后台标签同样立即 `loadURL`；`startup.restoreTabs=false` 管不到自定义工作区。renderer 侧的 TP4 懒恢复分支（`use-workspaces.ts:178-204`）因 `savedTabsByWorkspaceRef` 无填充点成为死代码，且激活兜底写错。

**方案（D1 已确认选 A：主进程持有待恢复快照，新增一个 IPC）**：

1. 主进程恢复段改为只创建默认工作区标签（仍受 `startup.restoreTabs` 控制）；非默认工作区的快照校验后存入主进程侧 `pendingWorkspaceTabs: Map<workspaceId, SavedTab[]>`（挂 app-context，不持久化新格式，仍复用 `session.lastTabs`）。
2. 新增 IPC `workspace.restoreTabs { windowId, workspaceId } → { restored: boolean, activeTabId: number | null }`：
   - 主进程从 pending 取出该工作区快照并立即删除（只恢复一次），逐条创建标签（首个创建的记录 id），激活快照中 `active:true` 者，**无 active 标志时激活首个创建的标签**（修复原死代码的激活兜底错误）；
   - pending 无该工作区时返回 `restored:false`，调用方走新建 newtab 分支。
   - 契约：`packages/ipc-contract/src/schemas/ipc-schema.ts` 增加 schema 与通道注册；preload 无需改（通用 invoke/on）。
3. `use-workspaces.ts` 的空工作区分支改为：先 `await workspace.restoreTabs`，`restored:false` 再新建 newtab；删除 `savedTabsByWorkspaceRef` 及其在 `App.tsx:144-147` 的声明、传参、`handleRemoveWorkspace` 中的清理（死代码整体移除，hook 头注释同步更正）。
4. **退出不丢快照（本批关键约束）**：`cleanup.ts:140-157` 保存时，把 pending 中尚未恢复的工作区快照与 `query({})` 的已打开标签合并后写入 `session.lastTabs`；同一工作区已有真实标签时以真实标签为准（pending 对应条目在恢复时已删除，正常不会冲突；工作区被删除时其 pending 一并清除）。这样保留原「未访问工作区也进入下一次退出快照」的语义。
5. `workspace.remove` handler 增加清除该工作区 pending 的步骤，防止已删工作区的快照在退出时复活。

**为什么不选 renderer 填充方案（备选 B，仅记录）**：renderer 用既有 `settings.get('session.lastTabs')` 自行分组填充 `savedTabsByWorkspaceRef`，改动更小，但退出时需 renderer 参与合并未恢复快照，`beforeunload` 时机不可靠，且多窗口各自持有副本会互相覆盖；主进程持有 pending 可保持保存链路单一真源，故不推荐 B。

**行为变化**：启动后只有默认工作区的网页标签真实加载；首次切入某自定义工作区时才创建并加载其标签（有一次性加载延迟，属预期）。`startup.restoreTabs=false` 时自定义工作区也不再启动即加载，但快照仍保留、切入时可恢复。

**验收**：
- 预置 3 个工作区各 2 个网页标签，重启后主进程仅创建默认工作区标签；切入第二工作区后其 2 个标签恢复且激活项正确；无 active 标志的快照激活首个标签。
- 切入恢复后不重启直接退出、再启动，未访问的第三工作区快照仍在（连续两次重启不丢标签，对齐现有 `session-restore.spec.ts` 场景并扩展）。
- 删除含 pending 快照的工作区后退出，快照不复活。
- 既有 `workspaces.spec.ts`、`session-restore.spec.ts` 全绿。

## 5. 批 3：P1 交互缺陷

### 5.1 总览页打开前同步 await 截图（调查⑤）

- `use-workspaces.ts:460-468` 调整顺序：先 `tab.create` 打开/激活总览页，再后台调用 `captureWorkspaceSnapshot`，完成后 `setWorkspaceSnapshots` 更新卡片；inFlight 期间跳过本次采集，沿用缓存快照。
- **行为变化**：总览页立即可见，当前工作区卡片可能先显示旧图/占位后刷新。
- 验收：打开总览页不被 capturePage 阻塞（可用 mock 延迟断言 tab.create 先于 capture 完成）。

### 5.2 拖拽后残留 click 拦截器吞点击（调查⑥）

- 新增 `renderer/lib/suppress-next-click.ts`：注册 `{capture:true, once:true}` 拦截的同时，用 `setTimeout(0)` 兜底移除同一命名 handler（浏览器事件序列中 click 先于 timer 派发，正常拦截不受影响；未派发 click 时拦截器不残留）。
- 替换 `use-tab-drag.ts:193-200` 与 `WorkspaceOverviewPage.tsx:218-226` 两处内联实现。
- 验收：拖拽排序松手后未产生 click 的场景，下一次单击卡片可正常激活/切换。

### 5.3 触摸板横向/斜向滚动误切工作区（调查⑦）

- `WorkspaceBar.tsx:48-53`、`WorkspaceSwitcher.tsx:49-52`：`deltaY === 0` 直接返回；`|deltaY| < |deltaX|` 视为横向手势不切换；两处切换加 120ms 节流（与批 1 的 cycle 节流合并实现，只改一次）。
- 验收：模拟横向 wheel 不触发 onCycle；纵向快速滚动按节流节奏切换且不回跳（依赖批 1）。

### 5.4 快照内存与重渲染（调查⑧）

- `window-snapshot.ts`：`MAX_SNAPSHOT_WIDTH` 1280 → 960，`JPEG_QUALITY` 0.85 → 0.8（卡片显示宽度约 300–400px，余量足够）。
- 总览页卡片组件对 `snapshot` 做 memo，避免单个工作区快照更新引起全部卡片重渲染。
- 不引入 blob URL 生命周期管理（收益/复杂度不成比例，如后续 profiling 仍超标再单独立项）。

## 6. 批 4：P2 健壮性

1. **渲染期副作用（⑨）**：`App.tsx:536`、`:542` 的 `setActiveTabId` 移出 `setTabs` updater，在 flush 内依据事件快照直接调用，保持 created/activated/removed 语义等价；补 StrictMode 下的渲染次数回归用例。
2. **删除/清空前置提示（⑩）**：`WorkspaceManagerDialog` 新增 `hasOpenTabs: boolean` prop（App 由 `tabs` 按 workspaceId 计算传入），有打开标签时禁用「删除」「清空数据」并就地提示「需先关闭该工作区全部标签」，不再等 confirm 后才报 IPC 错误。
3. **孤儿分区目录（⑩）**：启动时扫描 `<sessionData>/Partitions/`，删除 registry 中不存在的 `urchin-workspace-*` 目录（仅启动做，运行期不删，避免 session 仍被引用）；失败仅告警不阻断启动。
4. **幽灵工作区标签（⑪）**：`tab.create` handler 增加 `req.workspaceId` 存在性校验（`workspaceRegistry.has`，依赖未注入则补入 `TabHandlerDeps`），不存在抛 `NOT_FOUND`；renderer `handleOpenInWorkspace` 捕获后 toast 并 `refreshWorkspaces()`。

## 7. 决策点结论（2026-11-22 用户已确认）

| 编号 | 问题 | 结论 |
| ---- | ---- | ---- |
| D1 | 批 2 采用主进程 pending + 新 IPC（方案 A），还是 renderer 填充（方案 B） | **选 A**：新增 `workspace.restoreTabs` 通道，删除 renderer 死代码；退出快照合并由主进程统一负责 |
| D2 | 是否顺带修复「多窗口标签合并进主窗口、仅默认工作区还原 active 现场」 | **本批不做，单独立项**：已登记 [docs/备忘录.md](../../备忘录.md)，立项时基于批 2 的主进程 pending 机制扩展 |
| D3 | 批 4 是否随本次一起做 | **四个全做**（⑨ ⑩ ⑪ 含孤儿分区清理） |
| D4 | `startup.restoreTabs=false` 时自定义工作区是否保留「切入可恢复」 | **保留**：开关只控制启动时是否加载，快照保留，切入时仍可恢复 |

## 8. 测试与验证要求

- 每批完成后跑 `pnpm verify`（含 `check:e2e-manifest`），UI/交互相关批次追加 `pnpm e2e:select --dry-run --json` 选择受影响用例；批 1、批 2 必须覆盖 `workspaces.spec.ts`、`session-restore.spec.ts`、`tab-close-activation.spec.ts`。
- 新增单测：pending 切换状态机、notifyLayout 去重与主进程短路、懒恢复与退出合并、suppress-next-click、滚轮过滤。
- 批 1、批 2 完成后构建启动供人工验收，重点看：连续滚轮切换、空工作区新建归属、侧栏拖拽流畅度、冷启动标签加载量、两次连续重启不丢工作区标签。
- 所有交互行为变化点（§3.1、§4、§5.1）在交付说明中逐条列出，供人工验收对照，不攒到最后一批。

## 9. 风险与回滚

- 批 1 pending 机制若漏清会造成工作区锁定：已用「错误回退 + 超时 + 删除清理」三兜底对冲，单测必须覆盖每条路径。
- 批 2 改动启动与退出保存链路，风险最高：单独成批、单独验收；回滚时还原 `main/index.ts` 恢复段与 `cleanup.ts` 保存段即可回到全量恢复，新 IPC 可保留空转。
- 批 3 的滚轮节流与批 1 耦合，须在同一处一次改完，避免两处节流参数不一致。