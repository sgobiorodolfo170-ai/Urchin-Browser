# 二丫原子动作清单 · RPC 基线报告（ALL-01 第 1 步）

> 生成器：`scripts/erya-action-manifest.mjs`；清单：`action-manifest.json`。
> 基线：v0.4.0-dev.363 · 主 IPC 166 通道 · 日历合同 14 通道 · 设计基线 160 行。
> 本报告只覆盖 RPC 面；NF 非 RPC、设置键、GenOffice、工作台尚未展开，不能当作全量覆盖。

## 1. 覆盖概览

| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 清单总行 | 192 | 含退役通道 |
| U 分母候选 | 153 | 排除内部 I 与退役通道 |
| 已登记工具（preview） | 12 | registry.ts 当前 29 个工具中已映射的动作 |
| 计划工具 | 127 | 有拟 toolId，尚未登记 |
| 无工具（含交接/受控分支） | 14 | 需领域适配或人工接管 |
| 已验收 V | 0 | 尚无逐动作验收，不发布覆盖率比例 |
| 仅人工交接 H | 6 | 不计入自动覆盖 |
| unknown | 0 | RPC 面已清零；字段级细节见下方限制 |

## 2. 分布

| 维度 | 分布 |
| --- | --- |
| 策略 | H:37 · N:19 · R:34 · W:63 |
| 阶段 | A:5 · B/E:12 · C:16 · E:92 · F:22 · G:6 |
| 能力状态 | deprecated:12 · implemented:180 |
| 工具状态 | none:14 · planned:127 · preview:12 |

## 3. 2026-12-05 新增通道的首轮决定

以下通道不在设计文档 §2.2 的 160 行基线内，按当前源码补齐接入决定；均尚未登记为二丫工具。

| actionId | 通道 | 策略 | 调用模式 | toolId | 阶段 |
| --- | --- | --- | --- | --- | --- |
| N-backup.create | backup.create | W | approval | native.backup.create | F |
| N-backup.restart | backup.restart | H | approval | native.backup.restart | F |
| N-backup.restoreFromFile | backup.restoreFromFile | H | approval | native.backup.restoreFromFile | F |
| N-download.close | download.close | N | auto | native.download.close | E |
| N-download.installMedia | download.installMedia | H | approval | native.download.installMedia | F |
| N-download.mediaState | download.mediaState | R | auto | native.download.mediaState | E |
| N-download.open | download.open | N | auto | native.download.open | E |
| N-download.preview | download.preview | R | auto | native.download.preview | E |
| N-download.scan | download.scan | R | auto | native.download.scan | E |
| N-download.start | download.start | W | approval | native.download.start | E |
| N-mail.source.read | mail.source.read | R | auto | native.mail.source.read | C |
| N-tab.maintenance | tab.maintenance | H | approval | native.tab.maintenance | E |
| N-tab.moveToPane | tab.moveToPane | W | approval | native.tab.moveToPane | E |
| N-tab.moveToWorkspace | tab.moveToWorkspace | W | approval | native.tab.moveToWorkspace | E |
| N-tab.setFrozen | tab.setFrozen | W | approval | native.tab.setFrozen | E |
| N-tab.setPinned | tab.setPinned | W | approval | native.tab.setPinned | E |
| N-tab.transferToPane | tab.transferToPane | W | approval | native.tab.transferToPane | E |
| N-ui.find.close | ui.find.close | N | auto | native.ui.find.close | E |
| N-ui.find.open | ui.find.open | N | auto | native.ui.find.open | E |
| N-ui.find.query | ui.find.query | R | auto | native.ui.find.query | E |
| N-ui.pointer.centerInSidebar | ui.pointer.centerInSidebar | I | internal | — | E |
| N-ui.sessionLayout.get | ui.sessionLayout.get | R | auto | native.ui.sessionLayout.get | E |
| N-ui.sessionLayout.set | ui.sessionLayout.set | W | approval | native.ui.sessionLayout.set | E |
| N-ui.splitLayout.get | ui.splitLayout.get | R | auto | native.ui.splitLayout.get | E |
| N-ui.splitLayout.set | ui.splitLayout.set | W | approval | native.ui.splitLayout.set | E |
| N-ui.statusbar.ball.menu | ui.statusbar.ball.menu | I | internal | — | E |
| N-workspace.icon.select | workspace.icon.select | W | approval | native.workspace.icon.select | E |
| N-workspace.metrics | workspace.metrics | R | auto | native.workspace.metrics | E |
| N-workspace.partitions.inspect | workspace.partitions.inspect | R | auto | native.workspace.partitions.inspect | F |
| N-workspace.partitions.quarantine | workspace.partitions.quarantine | H | approval | native.workspace.partitions.quarantine | F |
| N-workspace.partitions.restore | workspace.partitions.restore | H | approval | native.workspace.partitions.restore | F |
| N-workspace.restoreTabs | workspace.restoreTabs | W | approval | native.workspace.restoreTabs | E |

## 4. 待展开面（不计入本报告分母）

- NF 非 RPC 动作（笔记/任务/画布/查看器/系统/DevTools/扩展等）
- 23 个可见设置键的 read/update/reset 子动作
- GenOffice Home 91 个方法
- GenOffice Editor 能力矩阵
- Pi / DSH 工作台任务协议
- NF-ERYA-INPUT / BUBBLE / SETTINGS / DATA 增量

## 5. 已登记但尚未映射到 RPC 动作的工具

这些工具属于 NF 领域动作或设计表未列的新工具，需在 ALL-01 后续步骤补齐 actionId：

- mail.draft.create
- mail.draft.get
- mail.draft.update
- note.create
- note.read
- note.update
- notebook.create
- notebook.rename
- sticky.create
- sticky.layout
- sticky.move
- sticky.read
- sticky.update
- task.complete
- task.create
- task.read
- task.update

## 6. 当前限制（不能宣称 ALL-01 完成）

- 前置/后置条件、取消/补偿、回执查询、测试 ID 与最近验证记录仍为 `template-only`/`pending`。
- 动作名暂用通道名，尚未做业务语义命名与别名归并。
- 资源归属按领域默认值推导，需逐动作核验（尤其跨工作区/无痕边界）。
- 检查脚本尚未接入 `pnpm verify` 硬门禁；本报告不提供 0/100 等猜测覆盖率。
