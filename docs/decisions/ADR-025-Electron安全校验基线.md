# ADR-025 · Electron 安全校验基线（IPC 调用方校验、站点权限询问、证书与导航、Fuses 登记）

- 日期：2026-12-03。
- 状态：采用。SE1 / SE3 / SE4 为决策生效、实施待排期；SE2 为方向决策生效、功能待实施（登记于[备忘录](../备忘录.md)）。
- 授权：用户在架构方案复核讨论中逐条决定（2026-12-02 至 12-03，讨论稿 V0.2 第 9 节）：站点权限「不默认拒绝，做询问弹窗，并在设置页增加站点权限配置」；Fuses「记入风险登记册，暂不处理，只提醒」；弹窗上线前「不」做临时媒体拒绝。复核过程见[外部架构方案复核报告](../外部架构方案复核报告-2026-12-03.md)。
- 决策：SE1（IPC 调用方校验统一默认）、SE2（站点权限询问与设置）、SE3（证书错误与主窗口导航）、SE4（Fuses 仅登记）。
- 修订：2026-12-08（第三轮代码审查）——SE1 实施要求 1 补充枚举范围，须包含契约层外 6 条裸 `ipcMain.handle` 通道；依据见[偏差清单 G-18](../architecture/架构偏差清单.md)。属实施要求细化，未改 SE1–SE4 决策本身。

## 1. 背景：实测缺口（代码基准 v0.4.0-dev.354）

外部两份架构方案都指出 Electron 安全基线存在缺口。逐条在源码取证后，结论如下：

| 缺口 | 实测情况 | 出处 |
| --- | --- | --- |
| IPC 调用方校验无统一规则 | 契约层 `registerHandler` 对 `event` 直接 `void`，不检查来源；172 条通道中只有个别域自行实现——日历域 14 条经 `authorize(sender)`，二丫通道校验身份与工作区，`tab.transferToPane` 校验主框架——其余通道依赖「网页标签不挂 preload」这一前置事实，没有覆盖清单 | `packages/ipc-contract/src/server.ts`；`main/calendar/register-handlers.ts`；`main/erya/host-handlers.ts`；`main/bootstrap/handlers.ts` |
| 站点权限无任何规则 | 全仓无 `setPermissionRequestHandler` / `setPermissionCheckHandler`；Electron 默认行为是「无人处理即同意」，网页请求摄像头 / 麦克风 / 定位会被静默批准 | 全仓检索 |
| 证书错误与导航 | 全仓无 `certificate-error` 处理；主窗口没有 `will-navigate` 锁 | 全仓检索；`main/windows/create-window.ts` |
| Fuses 未配置 | `electron-builder.yml` 无 `electronFuses` 段；安装包无代码签名（CON-07，v0.4+ 引入） | `apps/desktop/electron-builder.yml` |

已具备、不需要重做的部分：主窗口 `sandbox` / `contextIsolation` 开启、`nodeIntegration` 关闭、`webSecurity` 开启；preload 只按 `location.protocol`（`file:` / `urchin:` / `localhost`）暴露 API；网页标签不挂 preload（固化教训）；GenOffice 仅开放 8 条通道白名单。

## 2. 决策

### SE1 · IPC 调用方校验统一默认

契约层 `registerHandler` 提供统一的默认来源校验：调用方必须是宿主受信的内部页（主窗口或已登记的内部 `webContents`），且 `senderFrame` 为主框架；不满足即返回 `PERMISSION_DENIED`。各域已有的授权逻辑（日历 `authorize`、二丫身份与工作区校验）作为**叠加**保留，不替换。

实施要求：

1. 实施时为全部通道生成一份校验覆盖清单，并以单测形式固化（枚举 `ipcSchema` 与日历通道，逐条断言走了默认校验或域授权）。**枚举范围必须同时包含契约层外的裸 `ipcMain.handle` 通道**——2026-12-08 第三轮复核发现 6 条：`erya.preview`（`main/erya/preview-bootstrap.ts:3733`）、`genoffice:home`（`main/genoffice/home-handlers.ts:824`）、`app:get-theme` / `app:get-auto-save-default` / `app:get-ai-panel-prefs` / `app:set-ai-panel-prefs`（`main/genoffice/host-channels.ts:96-99`）。其中 `genoffice:home` 分发 `deleteFiles` / `renameFile` / `movePaths` 等破坏性文件操作且当前无调用方校验，只枚举 `ipcSchema` 会结构性漏掉它（见[偏差清单 G-18](../architecture/架构偏差清单.md)）。
2. 该单测落地后登记到 AGENTS.md §九.4 硬门禁清单；在此之前 SE1 是已决策、未门禁的要求，不得宣称已受门禁保护。

### SE2 · 站点权限：询问弹窗 + 设置页配置

- 摄像头、麦克风、定位、通知等权限默认**询问**；全屏、鼠标锁定、写剪贴板等无害权限默认允许。
- 询问以地址栏下方的权限气泡呈现，用户的选择按「站点 + 权限」持久化。
- 设置页新增「站点权限」区块：各权限的默认行为、已保存的站点决定（可逐条删除）、一键清除。
- 处理器必须挂在**每一个** session 上：默认 session、各工作区分区（`persist:urchin-workspace-<id>`）、无痕分区，缺一个就是一个绕过口。
- 过渡期不做临时拒绝（用户决定）。在弹窗上线之前，「网页可静默获得媒体权限」的窗口持续存在，已登记到[05-路线图 §5](../05-路线图.md#5-风险登记册)。

### SE3 · 证书错误与主窗口导航

- 证书校验失败一律按不信任处理（拒绝加载并记录），开发环境的本地调试例外只能通过显式开发开关打开，不得随安装包发布。
- 主窗口禁止导航到应用自身地址之外；实施时一并核对 `setWindowOpenHandler` 的现状。

### SE4 · Fuses：仅登记，不实施

关闭 RunAsNode 等保险丝是正确的加固方向，但 pi-server 当前依赖「把自身当 Node 启动子进程」（`ELECTRON_RUN_AS_NODE=1`，见 `eval-tool.ts`、`plugin-installer.ts`、device-center），现在关闭会直接破坏这些功能。本决策只登记前置条件，不排实施期：

1. 把 pi-server 三处子进程启动改为独立 `node.exe`（dsh 已是便携 Node 直启）。
2. 验证通过后再配置 `electronFuses`，并单独走一次打包核查。
3. asar 完整性相关保险丝与 pi-server 无关，可与上一步一并评估。

## 3. 已否决方案

- **站点权限默认全部拒绝、只放行无害项**：实施最快，但会让视频会议类网页在弹窗做出之前无法使用摄像头 / 麦克风；用户选择与 Chrome 一致的询问模式。
- **过渡期临时只拒绝摄像头 / 麦克风**：能堵住最敏感的口子，但会形成一段「规则与最终形态不同」的临时行为；用户决定不做。
- **立即关闭 RunAsNode**：会破坏 pi-server 的代码执行、插件安装与设备中心。
- **把 pi / dsh 的工具调用纳入统一网关**：与它们「随上游迭代的外挂」定位冲突，见 [ADR-026](./ADR-026-外挂AI模块接入边界.md)。

## 4. 风险与限制

- SE2 实施前存在媒体权限静默批准的窗口；建议把 SE2 排进最近的迭代。
- SE1 的统一默认校验可能暴露出个别依赖「宽来源」的内部调用（例如 DevTools 面板），实施时按实际报错逐个登记为例外，不得整体放宽。
- SE4 不实施期间，RunAsNode 仍是「应用内部代码执行 → 完全控制电脑」的捷径；它只在攻击者已经能在应用内部执行代码时才可被利用，属于纵深防御的一层，登记为已知风险。

## 5. 关联

- [ADR-026 外挂 AI 模块接入边界](./ADR-026-外挂AI模块接入边界.md)
- [ADR-017 Electron 版本升级策略](./ADR-017-Electron版本升级策略.md)
- [架构偏差清单](../architecture/架构偏差清单.md) G-12、G-13
- [05-路线图 §5 风险登记册](../05-路线图.md#5-风险登记册)
- [备忘录](../备忘录.md)（SE1 / SE2 实施待办）
- 决策索引：`SE1`–`SE4`
