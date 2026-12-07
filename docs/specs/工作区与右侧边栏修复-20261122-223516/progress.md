# 执行记录（阶段 3）

- 工作区 ID：`工作区与右侧边栏修复-20261122-223516`
- 输入：[feature-spec.md](feature-spec.md)、[tasks.md](tasks.md)
- 规则：每批记录改动文件、测试结果、行为变化点与待人工验收项；跨批新发现的问题记「遗留与新增」，不擅自扩范围。

## 批 1：P0 切换回拉 + 布局卡顿（编码完成，验证中）

### 完成任务

- T1.1 useWorkspaces pending 切换状态机
- T1.2 notifyLayout 五元组去重
- T1.3 主进程布局 handler 短路 + 日志降级

### 改动文件

| 文件 | 改动 |
| ---- | ---- |
| `apps/desktop/src/renderer/workspaces/use-workspaces.ts` | 新增 `pendingWorkspaceSwitchRef` + 1500ms 超时定时器 + tabs/activeTabId 镜像 ref；`beginPendingSwitch` / `cancelPendingSwitch` / `revertToActiveWorkspace`；跟随 effect 在 pending 期间不回拉、激活确认后清 pending；`handleSwitchWorkspace` 接入 pending 并对新建/懒恢复失败回退；`handleOverviewSwitch` 同样接入并补 try/catch；fallback effect（工作区被删）先清 pending；`handleCycleWorkspace` 基准改 `pending ?? current` 并加 120ms 节流（唯一入口） |
| `apps/desktop/src/renderer/App.tsx` | `notifyLayout` 改用 `createLayoutDeduper` 按五元组 key 去重，失败 reset 允许重试 |
| `apps/desktop/src/renderer/lib/layout-dedupe.ts` | 新增去重器（可单测） |
| `apps/desktop/src/main/tabs/view-integration.ts` | 新增 `LayoutStateUpdate` 类型与 `isLayoutUpdateNoop` 纯函数 |
| `apps/desktop/src/main/tabs/index.ts` | 导出 `isLayoutUpdateNoop` |
| `apps/desktop/src/main/bootstrap/handlers.ts` | `ui.layout.setState`  noop 短路（跳过全量刷新与三次 refreshPosition）；`layout state updated` 日志 info → debug |

### 测试

- 新增 `tests/unit/use-workspaces.test.tsx`（5 例：pending 不回拉、连续滚轮经过 4 个工作区、超时回退、空工作区新建归属、新建失败回退）
- 新增 `tests/unit/layout-dedupe.test.ts`（3 例）、`tests/unit/layout-noop.test.ts`（6 例）
- 相关回归：`use-workspaces` / `layout-dedupe` / `layout-noop` / `view-integration`（28）/ `App.test.tsx`（55）全过
- `eslint.config.js` ignores 增加 `.codeartsdoer/**`，`.prettierignore` 增加 `.codeartsdoer/`、`.arts/`（agent 工具临时产物非源码，否则 lint/format 门禁必失败）

### verify 结果（2026-11-22）

| 门禁 | 结果 |
| ---- | ---- |
| typecheck / check:src / lint / format:check | ✅ 通过 |
| check:docs / check:e2e-manifest / check:dsh | ✅ 通过 |
| desktop 全量单测 + coverage | 1987/1991 通过；4 个失败全在 `mail-oauth.test.ts`，`connect ENETUNREACH 127.0.0.1` 回环网络问题，与本批无关 |
| packages/pi-web-host | 82 个失败同为 `ENETUNREACH 127.0.0.1`，重跑复现，环境性回环问题，与本批无关 |
| 构建 `pnpm build`（含 build:pi-web） | ✅ 成功 |
| 手动启动 Electron（生产模式、临时数据目录） | ✅ 正常：窗口显示、日志走到 workspace.list |
| e2e `workspaces.spec.ts` + `tab-close-activation.spec.ts` | ⚠ 环境不稳定无法作为验收依据：Playwright 在启动早期即 kill Electron（CDP 回环连接失败），同一命令单用例时而过时而不，手动启动应用正常；与用例数、workers 无关 |

结论：本批改动的功能验证由单测覆盖（97 例相关 + App 55 例全绿），e2e 与回环型单测失败均为宿主环境问题，留待 CI 或人工环境复跑。

### 行为变化点（人工验收对照）

1. 切换工作区后侧栏高亮立即落在目标工作区，不再闪回旧工作区；连续滚轮可依次经过多个工作区（120ms 节流）。
2. 激活/新建 IPC 失败时，约 1.5s 内或失败当即回退到实际活动标签所在工作区，不会卡在工作区高亮与内容不一致的状态。
3. 侧栏拖拽与展开/折叠动画行为不变，但主进程不再每帧写 `layout state updated` INFO 日志（降 DEBUG）。

### 待人工验收

- 连续滚轮/点击切换多个工作区，确认不抖动、不卡死；
- 切到空工作区，新建标签归属正确；
- 拖拽右侧栏宽度、展开/折叠，确认流畅且网页不覆盖侧栏。

### 遗留与新增

- 宿主环境 127.0.0.1 回环连接间歇不可达（影响 e2e 与 mail-oauth/pi-web-host 单测），与本批无关，未处理。

## 2026-11-23 · 懒恢复与交互收尾

- 主进程在启动时缓存自定义工作区快照，切入空工作区时按需恢复。创建中途失败会撤销已创建的标签，保留快照以供重试。退出时保存仍未访问的快照。
- 双栏与工作区定向 Electron 回归通过。启动恢复用例连续重启两次，确认自定义工作区标签此前尚未创建，首次切入时仍能恢复。
- 总览截图改为后台采集，补上拖拽 click 拦截清理及横向滚动过滤，并缩小快照尺寸。管理对话框对当前窗口仍有打开标签的工作区禁用删除与清空，主进程继续校验全部窗口。新建标签 IPC 校验工作区存在性。
- 卡片渲染性能、侧栏拖宽实测和孤儿分区隔离仍待完成。

## 2026-11-24 · 后续批次收口

- 卡片性能与侧栏几何完成实测：单卡快照更新只重渲染对应卡片；分隔条、侧栏展开/拖宽/折叠的原生矩形、IPC 次数和日志输出均按 [双栏收尾验收](../双栏布局-20261123-004808/progress.md#批-5-收尾验收2026-11-24) 记录。
- 孤儿分区维护已实现：注册表可信状态保护、候选检查、确认后同盘隔离、恢复台账和冲突保护；工作区管理对话框可直接操作，不执行永久删除。
- 跨窗口工作区保护已实现：列表返回所有窗口打开标签数，对话框显示其他窗口占用并禁用删除/清空；右键打开失败有可见提示并刷新列表。
- 窗口缩放、分隔条和侧栏尺寸变化会触发工作区预览补采；真实 Electron E2E 验证缩放后预览宽度与左右栏像素归属。
- 六组收尾 Electron 回归共 17 项全部通过，定向单测与 IPC 契约测试通过。

## 2026-12-07 · 遗留分区条目可读化与永久删除

- 用户指令：编辑工作区对话框的每条遗留分区改用「日期到秒 + cookie 条数」命名（例 `2026-12-07 14:23:45 · cookie-56`）；悬停显示 Cookie 域名（站点名 + `https://` 网址）与条数；「隔离」按钮前增加「删除」按钮，永久删除不可恢复。
- 实现：新增只读摘要模块 `workspace-partition-summary.ts`（目录 mtime + 只读 Cookies SQLite 的 `COUNT(*)` / `SELECT DISTINCT host_key`，兼容分区根与 `Network/` 两种落盘位置；原生模块缺失或库损坏时降级为 0 条，不阻断扫描）；契约 `workspacePartitionsInspectRes` 的候选/隔离项增加 `displayName` / `modifiedAt` / `cookieCount` / `sites`，新增 `workspace.partitions.delete` 通道（`scope: candidate | quarantined`）。
- 行为变化：候选行显示日期 + 条数而非工作区 id；候选与已隔离行均有「删除」按钮，均需二次确认，删除后不可恢复；隔离区删除先摘台账再删目录，失败回滚台账；注册表不可信/首次运行时隔离与删除均禁用。
- 验证：`workspace-partition-recovery.test.ts` 9 例通过（含显示名、站点透传、候选与隔离区删除、不可信注册表拒绝）；IPC 契约 46 例通过；`pnpm typecheck`、改动文件 ESLint 与 Prettier 通过；`check:erya-actions` 已重新生成清单（新通道登记为 H 风险）。UI 悬停卡片与删除确认尚未做人工点击验收。
