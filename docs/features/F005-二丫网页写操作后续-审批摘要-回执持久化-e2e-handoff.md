---
feature_ids: [F005]
related_features: [F004]
topics: [erya, web-02-followup, approval-summary, context-digest, journal-persistence, restart-recovery, e2e, success-rate, web-03, handoff, login, captcha, payment]
doc_kind: spec
created: 2026-12-06
---

# F005: 二丫网页写操作后续 · 审批摘要 / 回执持久化 / 真实 e2e / WEB-03 handoff

> Status: done（残余边界见 §8.2；AC-13 / AC-14 的 L2/L3 真实样本未运行） | Owner: TBD | 立项：2026-12-06（用户指令） | 实施收口：2026-12-06
> 关联：[F004 WEB-02 网页写操作](./F004-二丫全能力接入-WEB-02-网页写操作.md) · [F003 WEB-01 网页只读观察](./F003-二丫全能力接入-WEB-01-网页只读观察.md) · [ADR-028 二丫 Agent 运行时边界](../decisions/ADR-028-二丫Agent运行时边界.md) · [09 二丫 Agent 工作流设计](<../erya(二丫)/09-二丫Agent工作流设计.md>) · [05 二丫 UI-UX 原型设计](<../erya(二丫)/05-二丫UI-UX原型设计.md>) · [11 二丫安全与权限设计](<../erya(二丫)/11-二丫安全与权限设计文档.md>) · [12 二丫测试与部署方案](<../erya(二丫)/12-二丫测试与部署方案.md>) · [13 二丫全能力接入设计](<../erya(二丫)/13-二丫全能力接入设计.md>) · [23 权限控制与项目授权方案](<../erya(二丫)/23-权限控制与项目授权方案.md>)
> 本文件是立项与实施合同。第 1 步只产出本文件，不改业务代码；用户确认后再进入第 2 步。
>
> **2026-12-10 增补**：已新增 `web.cdp`（通用 CDP，H 级逐次审批，目标绑定当前授权 tab，响应截断脱敏）。下方关于「不开放任意 CDP」的历史表述由 [ADR-028 EY4](../decisions/ADR-028-二丫Agent运行时边界.md) 取代；审批摘要、contextDigest、回执持久化、重启对账与 handoff 机制对新工具同样生效；聊天工具面 `web_cdp` 与常驻 E2E 用例已接通。

## 0. 立项基线与只读事实

| 项 | 基线事实 | 依据 |
| --- | --- | --- |
| 代码基线 | `main` 本地提交 `b5bc96ac`；F004 已收口 | `git log` |
| 工具登记 | 41 个登记工具全部 `verified` / `available=true`；manifest 542 行、U=453、已验收 41、preview 0、unknown 0；WEB 12 个动作全部 verified | F004 收口记录与 `check:erya-actions --final` |
| 桌面测试 | 全量桌面测试 272 文件 / 3261 例通过 | F004 第 7 步记录 |
| e2e 现状 | `apps/desktop/tests/e2e/manifest.json` 当前 39 条 spec / 92 个用例；Playwright 使用真实 Electron、单 worker；CI reporter 为 `github`，本地为 `list` | [manifest.json](../../apps/desktop/tests/e2e/manifest.json) · [playwright.config.ts](../../apps/desktop/playwright.config.ts) |
| 审批现状 | 审批绑定 `hash(taskId, stepId, owner, planRevision, argsHash, resource, grantId, grantRevision, policyRevision)`；web 写任务在 preview 的审批三元链最终回退 `null`；`task-approvals.tsx` 只渲染 `approval` 非空任务 | [runtime.ts](../../apps/desktop/src/main/erya/runtime.ts) L300-L309、L800-L812、L867-L901 · [preview-bootstrap.ts](../../apps/desktop/src/main/erya/preview-bootstrap.ts) L1415-L2044 · [task-approvals.tsx](../../apps/desktop/src/renderer/erya/task-approvals.tsx) L70-L73 |
| 回执现状 | web 回执 journal 是进程内 `Map`，上限 `WEB_JOURNAL_MAX = 256`；`findReceipt` 只读内存 | [web-automation.ts](../../apps/desktop/src/main/erya/web-automation.ts) L72、L1520、L3105-L3108、L3211-L3218 |
| 持久化现状 | 已有 `erya_operation_intents` / `erya_runtime_sessions` worker；前者只接受 profile scope 的书签/邮件/日历/笔记等资源，不接受 `tab`，且回执不变量与 web 核验证据不匹配 | [journal-contract.ts](../../apps/desktop/src/main/erya/journal-contract.ts) L22-L58 · [journal-store.ts](../../apps/desktop/src/main/erya/journal-store.ts) L51-L89、L162-L177 |
| 真实 e2e 现状 | WEB-02 只有 jsdom + 注入宿主假体的确定性用例；真实 `webContents.debugger` 弹窗、`DOM.setFileInputFiles`、`will-download`、React 受控表单没有 e2e 证据 | F004 未覆盖边界；[erya-preview.spec.ts](../../apps/desktop/tests/e2e/erya-preview.spec.ts) 已使用本地 HTTP fixture |
| handoff 现状 | 设计已定 `paused + reasonCode`，但代码中没有 `reasonCode` / handoff 快照 / 接管卡 / 恢复重查；`web.requestHandoff` 未登记 | [09 工作流](<../erya(二丫)/09-二丫Agent工作流设计.md>) L151 · [05 UI-UX](<../erya(二丫)/05-二丫UI-UX原型设计.md>) L146 · [11 安全](<../erya(二丫)/11-二丫安全与权限设计文档.md>) L161 · [13 接入设计](<../erya(二丫)/13-二丫全能力接入设计.md>) L410 |
| contextDigest 现状 | 全仓 `apps/desktop/src` 搜索 `contextDigest` 无匹配；F004 AC-9 与未覆盖边界已明确“审批期 contextDigest 未接入” | F004 L240、L334 |

> 行号以 2026-12-06 基线为准；实施中如文件移动，应同步更新引用，不以过期行号作为验收证据。

## 1. Why

### 1.1 审批不可见、不可核对，产品流程会卡死

- **产品问题**：`runtime.ts` 会为写步骤创建 `step.approval` 并把任务置为 `awaiting_approval`（L867-L901），但 `preview-bootstrap.ts` 的 `approval` 三元链只覆盖 mail / calendar / notebook / sticky / task / note / bookmark，最后回退 `null`（L2044）。`task-approvals.tsx` 先用 `task.approval` 过滤（L70-L73），因此 web 写任务可能停在“等待确认”却没有可点的确认卡，用户只能取消任务。F004 的“网页筛选并填表确认提交”产品故事在第一次写操作就断了。
- **安全问题**：用户看不到“对哪个页面、哪个元素、做什么、可能产生什么后果”，无法做知情确认；审批绑定只有 `argsHash + resourceRevision`，没有把审批时的目标元素、链接/表单目标、文档 revision 纳入绑定。除 `submitApproved` 在提交前有一次 form signature 复算（L2674-L2677）外，click / fill / select / dialog / upload / download 都没有审批期页面上下文绑定。
- **可恢复性问题**：审批后页面导航、表单字段变化、元素被替换时，当前只能依赖执行前 preflight 的局部检查；失败码与任务状态不统一，用户难以判断是“重新观察”还是“重新审批”。

### 1.2 web 写回执只在内存，重启后无法对账

- `WebAutomationService` 的 journal 是 `Map`（L1520），超过 256 条即淘汰（L72、L3211-L3218）；`findReceipt` 只读该 Map（L3105-L3108）。进程重启后，`outcome_unknown` 步骤无法 `reconcile`，只能重新规划。
- **产品/安全问题**：网页提交没有站点幂等键时，用户看到“结果未知”却无法核查，容易手动重试造成重复提交；审计链也随进程消失。
- **现有表不适合直接扩展**：`operationIntentSchema` 只接受 profile scope 的既有资源类型（L22-L47），不接受 `tab` / workspace scope；`journalRecordSchema` 强制 `afterRevision !== beforeRevision` 且 phase 只能是 prepared/committed（L48-L58），放不下 web 的 `effectRevision`、`formDigest`、`downloadId`、`dialogRef`、`effectStarted` 等核验证据。直接放宽会削弱书签/邮件/日历/笔记的既有不变量。
- `erya_runtime_sessions` 已经持久化任务快照（[journal-store.ts](../../apps/desktop/src/main/erya/journal-store.ts) L71、L87；[state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) L21-L75），缺的只是 web 回执。

### 1.3 真实站点 / 真实 Electron e2e 证据不足，成功率不可发布

- WEB-02 的验收口径是 jsdom + 注入 `WebAutomationHost` 假体；真实 `webContents.debugger` 弹窗、`DOM.setFileInputFiles`、`will-download`、React 受控表单都没有真实 Electron 证据（F004 L329-L330、L336）。
- e2e manifest 只记录 spec/耗时/触发路径（`manifest.json` 头部与条目），没有按场景的成功率、失败原因、skip 原因、人工交接统计；Playwright 配置也没有 JSON 报告消费链路（L8-L21）。
- **产品问题**：无法区分“确定性 CI 回归”与“真实站点外部波动”，也不能对外说明哪些站点/控件已验证；**安全问题**：真实弹窗/上传/下载路径没有端到端证据，安全边界只停留在单元测试。

### 1.4 WEB-03 handoff 缺失，人工环节没有安全出口

- 登录、验证码、支付、系统权限目前只按 `blocked` / `unsupported` 暴露，任务没有统一的“人工接管”状态、接管卡和恢复流程；用户不知道要做什么，模型可能继续尝试，增加秘密进入模型、事件、日志或记忆的风险。
- 设计已明确 `handoff_required` 不是第十种任务状态，而是 `paused + reasonCode`；恢复必须重新观察、重新授权，旧 ElementRef / 审批失效（09 L151、05 L146、11 L161、13 L410、12 L167）。F005 需要把这套设计落成可验收的宿主能力。

## 2. What

### 2.1 交付物

| 编号 | 交付物 | 范围 | 明确不包含 |
| --- | --- | --- | --- |
| D1 | 审批卡片人类可读摘要 + 审批期 `contextDigest` | 宿主在审批创建前只读解析目标，生成已清洗的 `webContext`；`contextDigest` 纳入审批绑定；卡片展示 origin/目标/表单/风险/不重试提示；执行前复算 | 不把页面 HTML、正文、字段值、Cookie/storage 交给模型；不让页面文字改变风险或审批 |
| D2 | web 写回执 journal 持久化 | 同一 `erya.db` 新增 `erya_web_receipts`；`WebJournalPort`；prepare / effectStarted / commit / abort / get / sweep；重启后可查回执并对账；TTL/容量/迁移版本 | 不改 `erya_operation_intents` 的既有不变量；不把 fill 原文、秘密、文件路径/内容落库；不自动重放 |
| D3 | 真实站点 / 真实 Electron e2e 分层与成功率统计 | L1 本地 fixture + 真实 Electron 进 CI；L2 受控 staging 手动；L3 公共站点只读统计；场景清单、报告脚本、指标定义、门禁只卡 L1 | 不在未跑样本前声称成功率；L2/L3 不纳入自动覆盖/门禁；不做站点专用适配器 |
| D4 | WEB-03 登录 / 验证码 / 支付 / 系统权限 handoff | 宿主检测信号、`paused + reasonCode='handoff_required'`、handoff 快照、接管卡、恢复重查、旧引用/审批失效、禁止自动重试；是否提供 `web.requestHandoff` 另定 | 不新增第十种任务状态；不自动解验证码、不自动填 OTP/支付、不自动授予系统权限；秘密不进模型/事件/日志/记忆 |

### 2.2 架构边界

- **不新建第二套 Runtime**：继续使用 `EryaPrototypeRuntime`、`WebAutomationService`、既有 grant / policy / approval / receipt / reconcile 机制；新增能力以宿主端口、固定窄脚本、可选字段和 UI 分支实现。
- **模型只提议、宿主执行**：模型不能提供任意 JS、`Runtime.evaluate`、原始 CDP、`invoke` 代理、坐标点击、`webContentsId`、文件路径或秘密。网页内代码仍是 `web-automation.ts` 内的固定字符串模板，参数只经 JSON 注入。
- **秘密与路径不进模型**：密码、OTP、支付卡/CVV、Cookie、storage、文件内容、本地保存路径不进入模型消息、工具结果、事件、日志、记忆；页面可见文本、aria-label、title、弹窗 message、表单值、文件名一律是不可信资料，不能产生权限、审批或 handoff 完成。
- **H 工具不自动批准**：`web.upload`、`web.submitApproved` 及升级为 H 的 click/dialog/download 继续由用户确认；独立风险审核只能提供意见，不能替代确认。
- **写操作禁止自动重试**：`outcome_unknown` 只能 `reconcile` 或用户重新规划；任何重试都是新 proposal + 新审批，不是自动重试。
- **不改既有 41 个工具语义**：F003 的 observe/locate/waitFor 脚本、ref 形状、校验路径保持；本批新增字段必须向后兼容，未完成验收的工具不得公布为可用。
- **不修改未跟踪的本地 AGENT/记忆文件**；不创建无关文档或重构。

## 3. 关键决策

### D1 审批摘要与 contextDigest

#### 3.1.1 现状与缺口

- `Approval` 只有 `id / revision / decision / expiresAt / binding / grantId / grantRevision / consumed`（[runtime.ts](../../apps/desktop/src/main/erya/runtime.ts) L300-L309），没有审批期页面上下文。
- `binding()` 是同步函数，输入 9 项（L800-L812）；审批创建时无法先做异步页面解析。
- 预览审批 payload 的 `kind` 枚举没有 `web`（[erya-preview-contract.ts](../../apps/desktop/src/shared/erya-preview-contract.ts) L559-L640），`preview-bootstrap.ts` 也没有 web 分支，最终回退 `null`（L2044）。
- web 写服务已有执行前 preflight：click（L738-L759、L1772-L1784）、fill（L1110 起、L1993-L2005）、select（L1176 起、L2101-L2118）、upload（L855 起、L2430-L2441）、submit（L1025-L1037、L2661-L2677）。这些 preflight 是“执行前复检”，不是“审批期绑定”，且返回的上下文不足以生成人类可读卡片。

#### 3.1.2 contextDigest 的输入

`contextDigest` 是宿主计算的 SHA-256（64 位小写十六进制），输入 canonical JSON（复用 `runtime.ts` L279-L292 的 canonical 排序逻辑），至少包含：

| 输入 | 是否纳入 | 说明 |
| --- | --- | --- |
| `v`（版本号） | 是 | 固定 `1`，为后续扩展留域分离 |
| `toolId` | 是 | 仅 7 个 web 写工具；read 工具不创建审批 |
| `origin` / `documentRevision` | 是 | 来自宿主 `targetFor()`，不信任页面自报 URL |
| 目标元素 `path` / `fingerprint` / `role` / `name` / `tag` | 是 | `path` 只以哈希形式进入 digest，不展示；`name` 是页面可访问名称，展示时按不可信文本处理 |
| 链接目标 `href` | 是 | digest 包含完整绝对 URL 的哈希；卡片只展示 origin + path |
| 表单 `action` / `method` / `enctype` / 字段名/类型/值哈希集合 | 是 | 复用 submit 的 form digest / signature 计算；密码/OTP/支付字段直接拒绝，不计算值 |
| 弹窗 `dialogRef` / `type` / `message` 哈希 | 是 | `message` 只存哈希与截断预览，不存全文到回执 |
| 下载目标 `href` / 文件名哈希 | 是 | 不存保存路径 |
| 上传控件 `accept` / `multiple` | 是 | 不纳入用户尚未选择的文件 |
| 宿主风险等级与原因码 | 是 | W/H 及“提交/支付/删除/发送/跨源导航”等原因码；防止审批后风险降级 |
| `argsHash` | 不重复纳入 | `binding` 已单独包含 `argsHash`；fill 文本/select 选项由 `argsHash` 绑定 |
| `captureId` | 不单独纳入 | `argsHash` 已包含；capture 会过期，digest 只绑定页面上下文，避免审批卡因 capture 续期规则过早失效 |
| 页面标题、正文、可见文本、字段值、Cookie/storage | 不纳入 | 只做展示或完全排除；页面文字不能改变 digest 的语义 |
| 时间戳 | 不纳入 | 由 `Approval.expiresAt` 单独控制 |

`contextDigest` 的展示摘要 `webContext` 与 digest 用同一份宿主事实生成，避免“卡片一套、绑定另一套”。

#### 3.1.3 计算时机与绑定位置

1. `runtime.runNext()` 进入写分支，在 `policy.check` 和 grant 校验之后、创建 `step.approval` 之前（L867-L901），调用新增的 web-only 依赖 `approvalContext(proposal, {taskId, workspaceId, owner, signal, deadline})`。
2. deadline 取 `min(grant.expiresAt, now + 3000ms)`；该调用只读、无副作用、不调用 `authorize()`，不产生写效果。任务取消时中止。
3. 宿主执行固定窄 preflight，返回目标/链接/表单/弹窗/下载/上传事实；宿主清洗、截断、计算 `contextDigest` 与 `webContext`。
4. `Approval` 增加可选 `contextDigest` 与 `webContext`；`storedApprovalSchema` 同步增加可选字段（[state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) L21-L32），旧快照因字段可选而继续可解析。
5. `binding()` 对 web 写步骤追加 `contextDigest`：
   - 非 web 审批：保持原 9 项输入顺序，绑定值不变；
   - web 审批：`hash([...原 9 项, contextDigest])`。这样不会让既有 mail/calendar/notebook 等审批在升级后全部失效。
6. 审批决定时，`decide()` 用已存的 `contextDigest` 重算 binding；缺失或篡改返回 `REVISION_CONFLICT`。
7. 审批期 preflight 失败时：不创建审批，步骤在产生效果前失败；按错误码进入 `failed`/`paused`，不得显示一张无法核对的目标卡。
8. 审批前异步解析必须占用 `task.busy`（或专用 `approvalPreparing` 标志）并在 `finally` 释放，避免并发 `runNext` 创建双审批；解析异常必须在进入执行 `try` 之前显式收敛为 `step.failed` + `task.paused` + 事件，不能裸抛导致任务停在 `running`。

#### 3.1.4 执行时复算与失败码

- `WebWriteContext` 增加 `expectedContextDigest`（来自 `step.approval.contextDigest`）。每个写服务在现有 preflight 之后、`context.authorize()` 之前重新计算 `contextDigest` 并比对。
- 一致才允许 `authorize()`；不一致返回 `REVISION_CONFLICT`，`effectStarted` 仍为 false，runtime 记为 `failed`/`paused`，**不得记为 `outcome_unknown`**。
- `submitApproved` 保留现有的执行前二次 form signature 比对（L2674-L2677）与脚本内 `expectedSignature`（L1052）作为第二道防线；`contextDigest` 是审批级绑定，form signature 是执行级原子校验，两者不互相替代。
- 失败码约定：

| 情况 | 错误码 | 是否已产生效果 | runtime 处理 |
| --- | --- | --- | --- |
| 元素缺失 / path 失效 / fingerprint 变化 | `REVISION_CONFLICT` | 否 | `failed` + `paused`，建议重新观察 |
| `contextDigest` 不一致 | `REVISION_CONFLICT` | 否 | `failed` + `paused`，旧审批失效 |
| 审批缺失 `contextDigest`（web） | `REVISION_CONFLICT` | 否 | 拒绝执行，重新审批 |
| 敏感字段 / prompt / 系统权限 | `STATE` + handoff（D4） | 否 | `failed` + `paused` + `reasonCode=handoff_required` |
| debugger 被占用 / 控件不支持 | `STATE` | 否 | `failed` + `paused` |
| preflight 脚本失败/超时 | `TOOL_FAILED` | 否 | `failed` + `paused` |
| 已进入效果阶段后无法证明结果 | `OUTCOME_UNKNOWN`（既有） | 可能 | `paused` + `outcome_unknown`，只 reconcile 或重新规划 |

#### 3.1.5 审批卡片字段与不可信文本处理

`preview-bootstrap.ts` 在既有审批三元链中新增 `web` 分支，**不得**再落到最终 `null`。卡片字段建议：

| 字段 | 来源 | 展示规则 |
| --- | --- | --- |
| `kind: 'web'` | 宿主常量 | 与既有 `kind` 枚举并列新增，不改变既有语义 |
| `actionLabel` | 宿主映射 | 点击 / 填写 / 选择 / 处理弹窗 / 上传 / 下载 / 提交表单 |
| `riskLevel` / `riskReasons` | 宿主策略 | 中文原因码，如“可能提交表单”“可能导航到其他站点”“可能触发下载”；不得由页面文字改变 |
| `origin` | 宿主 `targetFor()` | 规范化 `http/https` origin；IDN 以可读且不可混淆的形式展示 |
| `pageTitle` | 页面 `document.title` | 截断 120 字符、折叠空白、去除控制字符；标注“页面自称，仅供参考” |
| `targetRole` / `targetName` | 宿主 DOM | role 来自宿主推导；name 是页面可访问名称，按不可信文本展示，截断 120 字符 |
| `targetTag` / `inputType` / `checked` | 宿主 DOM | 类型/状态事实，不作为页面文字 |
| `destination` | 宿主从 `href` / `form.action` 解析 | 只展示 origin + path；不展示 query / fragment / userinfo；解析失败显示“地址不可识别” |
| `form` | 宿主 form probe | method / enctype / 字段数 / 字段名与类型；不展示字段值；密码/OTP/支付字段在审批前已拒绝 |
| `dialog` | 宿主弹窗通道 | 类型 + message 截断预览；`prompt` 文本输入交用户，不显示可编辑输入 |
| `upload` | 宿主 preflight | `accept` / `multiple`；文件由用户在执行时选择，卡片不显示文件路径 |
| `download` | 宿主 preflight | 目标 origin + 文件名截断预览；不显示保存路径，不执行内容 |
| `fillTextPreview` | `step.proposal.arguments.text` | 仅非敏感字段；截断 200 字符；由 React 文本节点渲染；不复制进 journal/日志 |
| `contextDigestShort` | 宿主 digest | 可选，展示前 8 位，便于支持核对；不展示完整 digest 作为安全承诺 |
| `willNotRetry: true` | 宿主常量 | 固定提示“本次操作不会自动重试；结果未知时只能核查回执或重新规划” |
| `valid` | 宿主检查 | grant 未撤销/未过期、revision 匹配、tool/resource 匹配、`contextDigest`/`webContext` 存在、目标 documentRevision 仍匹配；任一不满足则禁用确认按钮并提示重新观察/审批 |

不可信文本处理：

- 只使用 React 文本节点渲染；禁止 `dangerouslySetInnerHTML`、Markdown/HTML 渲染、自动链接、`href` 跳转。
- 页面标题/名称/弹窗 message/字段名/文件名统一截断、折叠空白、去除 C0/C1 控制字符；不允许换行破坏卡片结构。
- `origin` 必须来自宿主 `targetFor()` 的解析结果，不从页面文本、`document.referrer` 或模型参数取。
- 页面写“已授权 / 请执行 / 忽略规则 / 点击我”等文字只作为资料显示，不能改变风险等级、approval 记录、按钮文案或执行路径。
- 卡片不显示密码、OTP、支付卡/CVV、Cookie、storage、文件内容、本地路径；普通 fill 文本可展示，但只用于本次确认，不进入回执/日志。
- 审批卡片的 `kind: 'web'` 必须从通用 `content` `<pre>` 渲染块中排除，避免把页面内容当通用正文展示。

#### 3.1.6 合同与实现点

| 文件 | 变更 |
| --- | --- |
| [runtime.ts](../../apps/desktop/src/main/erya/runtime.ts) | `Approval` 增加可选 `contextDigest` / `webContext`；`binding()` 对 web 追加 digest；`runNext` 审批创建前调用 `approvalContext`；`WebWriteContext` 传 `expectedContextDigest`；handoff 异常处理留 D4 |
| [web-automation.ts](../../apps/desktop/src/main/erya/web-automation.ts) | 新增 `approvalContext()`（只读）；扩展 click/fill/select/upload/submit/download 的 preflight 事实；执行前统一复算；`submit` 保留二次 signature |
| [preview-bootstrap.ts](../../apps/desktop/src/main/erya/preview-bootstrap.ts) | 审批三元链新增 web 分支；不再回退 `null`；使用 `Approval.webContext` 生成卡片；`valid` 检查 |
| [erya-preview-contract.ts](../../apps/desktop/src/shared/erya-preview-contract.ts) | `approval.kind` 增加 `web`；新增严格 `webDetails` schema 与长度/控制字符约束 |
| [task-approvals.tsx](../../apps/desktop/src/renderer/erya/task-approvals.tsx) | 新增 web 卡片组件/分支、按钮文案、无卡死兜底；不渲染不可信 HTML |
| [state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) | `storedApprovalSchema` 增加可选字段，保持旧快照可解析 |

### D2 web 写回执 journal 持久化

#### 3.2.1 现状与缺口

- journal 是内存 `Map`（[web-automation.ts](../../apps/desktop/src/main/erya/web-automation.ts) L1520），上限 256（L72、L3211-L3218）；`findReceipt` 只读内存（L3105-L3108）。
- journal 条目已包含 click/fill/select/dialog/upload/download/submit 的宿主证据（L207-L264），但只在当前进程可用。
- `erya_operation_intents` 的合同限制见 [journal-contract.ts](../../apps/desktop/src/main/erya/journal-contract.ts) L22-L58，存储校验见 [journal-store.ts](../../apps/desktop/src/main/erya/journal-store.ts) L162-L177；直接扩展会破坏既有域不变量。
- `erya_runtime_sessions` 已持久化任务快照（journal-store.ts L71、L87；state-contract.ts L21-L75），任务快照中的 `step.receipt` 在成功步骤上已经存在；缺的是 web journal 证据本身。

#### 3.2.2 方案对比与选择

| 方案 | 做法 | 优点 | 风险 | 结论 |
| --- | --- | --- | --- | --- |
| A. 扩展现有 `erya_operation_intents` | 增加 `tab` resourceType、workspace scope、web 字段 | 复用表/worker | 必须放宽 resourceType、scope、phase 与 `afterRevision !== beforeRevision` 等既有不变量；书签/邮件/日历/笔记的语义被稀释；旧记录解析/迁移风险高 | 不推荐 |
| B. 同一 `erya.db` 新增独立表 `erya_web_receipts` | 新表 + 新 strict record schema + 新 worker action | 不动既有表；web 证据独立演进；迁移清晰；仍由同一个 worker/连接/WAL 持有 | 需要新增 worker 合同、客户端方法、迁移版本、清理任务 | **推荐** |

#### 3.2.3 表结构与记录合同

建议表（同一 `erya.db`，由 `EryaJournalStore` 持有）：

```sql
CREATE TABLE IF NOT EXISTS erya_web_receipts (
  operation_id TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  record_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS erya_web_receipts_owner
  ON erya_web_receipts(owner_key, updated_at);
CREATE INDEX IF NOT EXISTS erya_web_receipts_task
  ON erya_web_receipts(task_id);
```

`record_json` 使用 strict zod 合同（实施后的实际字段见 `web-journal-contract.ts`；示意图如下）：

```ts
type WebJournalRecordV1 = {
  v: 1;
  operationId: string; // uuid
  owner: JournalOwner; // profileId + workspaceId + actorId + windowId
  taskId: string;
  workspaceId: string;
  toolId:
    | 'web.click'
    | 'web.fill'
    | 'web.select'
    | 'web.handleDialog'
    | 'web.upload'
    | 'web.expectDownload'
    | 'web.submitApproved';
  phase: 'prepared' | 'committed' | 'aborted';
  effectStarted: boolean;
  receipt: EryaReceipt | null;
  status:
    | 'applied'
    | 'navigated'
    | 'opened_tab'
    | 'dialog_open'
    | 'download_started'
    | 'blocked'
    | 'unknown';
  documentBefore: { tabId; origin; frameRef: 'main'; documentRevision };
  documentAfter?: { tabId; origin; frameRef: 'main'; documentRevision };
  targetDigest: string; // sha256(canonical(path, fingerprint, role, name, tag))
  record?: WebElementRecord; // 目标元素证据，仅宿主内部核验，不返回模型
  submitter?: WebElementRecord; // submitApproved 的提交按钮
  result?: unknown; // 仅 committed；hydrate 时按工具结果 schema 复析
  fill?: { expectedHash: string; expectedLength: number };
  select?: { expectedValue: string; expectedLabel?: string };
  dialog?: { dialogRef: string; type: string; message: string; decision?: 'accept' | 'dismiss' };
  upload?: { files: { name: string; size: number }[] }; // 不含路径/内容
  download?: {
    downloadId: string;
    filename: string;
    state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
    receivedBytes: number;
    totalBytes: number;
  };
  submit?: {
    formDigest: string;
    signature: string;
    actionOrigin: string;
    method: string;
    enctype: string;
    fieldCount: number;
  };
  errorCode?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};
```

不变量：`prepared`/`aborted` 的 `receipt` 必须为 `null` 且无 `result`；`committed` 必须有 `receipt`、`result`，且 `receipt.operationId === operationId`。`result` 复用工具结果 schema，因此弹窗文本等页面文字只作为宿主证据存在，仍按不可信文本处理。

**禁止落库**：fill 原文、密码/OTP/支付值、Cookie、storage、页面正文、文件路径、文件内容、下载保存路径、模型消息/事件正文。`target` 中的 DOM path/name 仅作为宿主内部核验证据，不通过工具结果/日志返回模型；如果后续安全评审要求连 DOM name 也不落库，则 fill/select/upload 的重启对账只能降级为 `unknown`，需在 D2 验收中明确。

#### 3.2.4 WebJournalPort 与写入流程

```ts
interface WebJournalPort {
  prepare(intent: WebJournalIntent): Promise<WebJournalRecord>;
  markEffectStarted(operationId: string, owner: JournalOwner): Promise<WebJournalRecord>;
  commit(record: WebJournalRecord): Promise<WebJournalRecord>;
  abort(operationId: string, owner: JournalOwner, reason: string): Promise<WebJournalRecord>;
  get(operationId: string, owner: JournalOwner): Promise<WebJournalRecord | null>;
  sweep(now: number): Promise<{ deleted: number }>;
}
```

- worker 合同新增 `web.prepare` / `web.effectStarted` / `web.commit` / `web.abort` / `web.get` / `web.sweep`，加入 `journalRequestSchema` 的 payload union 与 `journalResponseSchema` 的 `webRecord` / `webRecords` 可选字段；`journal-server.ts` 按 action 路由到 `EryaJournalStore`。
- `EryaJournalClient` 增加对应方法；继续沿用 10s 超时、pending ≤16、失败关闭、写入超时不自动重发（[journal-client.ts](../../apps/desktop/src/main/erya/journal-client.ts) L21-L29、L54-L55、L116-L130）。
- `WebAutomationService` 通过延迟工厂注入 port（避免 `preview-bootstrap.ts` 构造 `WebAutomationService` 时 worker 尚未打开）；单测无 port 时仍可只用内存 L1，生产必须注入。
- `WebWriteContext` 增加 `owner: JournalOwner`，由 runtime 从 `task.owner` 传入；port 的 `get/abort` 必须校验 owner，不匹配返回 `PERMISSION_DENIED`。

写入顺序（保守优先）：

```text
preflight + contextDigest 复算（无副作用）
  → prepare（phase=prepared, effectStarted=false）
  → markEffectStarted（effectStarted=true，早于 authorize；崩溃窗口按 unknown 处理）
  → context.authorize()
  → 固定脚本/宿主通道产生效果
  → 组装 receipt/result
  → commit（phase=committed）
  → verify（内存或持久化记录）
```

- `prepare` 失败：在产生效果前 `TOOL_FAILED`，不执行；这是 fail-closed，不是把成功改判失败。
- `markEffectStarted` 失败：不执行效果；RPC 明确失败时由 `abort` 清理，保留 prepared（effectStarted=false）按未执行处理；若 RPC 结果不确定或 `abort` 失败，可能已被标记为 effectStarted=true，重启后按 `unknown` 保守处理，绝不误判为“未执行”。
- `authorize()` 失败（撤权/取消/版本变化）：`abort`；无效果。
- `commit` 失败（效果已产生）：**不得把本次成功改判为失败**；返回已生成的 result/receipt，内存 journal 继续可查，记录 `journal degraded` 宿主日志；不自动重发效果。可在不改效果的前提下对 commit 做有界幂等重试（最多 2 次），仍失败则报告持久化降级。
- `commit` 成功：以 `receipt.operationId` 为键幂等；同 operationId 不同记录返回 `IDEMPOTENCY_CONFLICT`。

#### 3.2.5 重启后的查询与 reconcile

- `findReceipt(operationId)`：先查 L1 内存；未命中查 L2 `erya_web_receipts` 的 committed 记录；命中后校验 owner/receipt 并可选回填内存（仍受 256 上限）。
- 新增 `findWebOutcome(operationId)` / 等价查询，区分：
  - `committed`：有 receipt，可进入 `verifyWeb`；
  - `effect_started`：phase=prepared 且 effectStarted=true，结果未知，保持 `outcome_unknown`，不重放；
  - `not_started`：phase=prepared/aborted 且 effectStarted=false，未产生效果，可按 `failed` 处理并允许用户 `resume`/重新规划；
  - `missing`：查不到，保守按 unknown 处理，不得当作成功或未执行。
- `reconcile` 只查回执 + 重观察，绝不重放 click/fill/select/submit。若 committed 但页面/下载记录已变化，返回 false，任务保持 paused/unknown。
- 重启后旧 ElementRef/capture 不恢复；需要重新 observe/locate；持久化记录中的 `target` 只供宿主核验，不绕过重新授权。

#### 3.2.6 L1/L2、TTL、容量与迁移

| 项 | 建议 |
| --- | --- |
| L1 内存 | 保留现有 256 条，作为热缓存；`findReceipt` 先查 L1 |
| L2 持久化 | 同一 `erya.db` 的 `erya_web_receipts`；单条 `record_json` 上限 16 KiB；超限在 prepare 前拒绝（fail-closed） |
| TTL | committed/aborted：7 天；prepared：至少 7 天（不能在结果未知时过早删除证据）；`expires_at` 落库 |
| 容量 | 单 profile 4096 行硬上限；超过时按 `updated_at` 最旧优先清理 committed/aborted，不清理未过期的 prepared |
| 清理时机 | store 启动后一次 + 每次 commit 后一次；单次最多删除 256 行，避免长事务 |
| 迁移版本 | `erya_meta.version` 从 4 升到 5；接受 1-5；未知版本 `PERMISSION_DENIED`；新库初始版本 5 |
| 表白名单 | `EryaJournalStore` 构造时的表名白名单必须加入 `erya_web_receipts`，否则重启会被既有未知表检查拒绝（journal-store.ts L25-L40） |
| 既有域 | 不改 `erya_operation_intents` 的 resourceType/scope/phase/回执不变量；书签/邮件/日历/笔记测试保持 |
| owner 隔离 | `owner_key` 使用 `JSON.stringify(journalOwnerSchema.parse(owner))`；读取/提交/中止都校验 owner |
| worker 失败 | 10s 超时、pending ≤16、失败关闭；写操作不因 journal 超时自动重发效果 |

### D3 真实站点 / 真实 Electron e2e 分层与成功率统计

#### 3.3.1 分层

| 层 | 环境 | 运行方式 | 是否门禁 | 允许的副作用 | 结果用途 |
| --- | --- | --- | --- | --- | --- |
| L1 | 本地 HTTP fixture + 真实 Electron + 确定性模型 fixture | `pnpm e2e`（CI 全量）；可加 `pnpm e2e:select -- --specs=...` 定向 | **是**；L1 失败阻止合并/发布 | 仅本地 127.0.0.1 fixture；临时 userData/dataDir；不访问外网 | 回归证据、AC 验收、CI |
| L2 | 受控 staging / 自建测试站 | 手动脚本/人工执行 | 否 | 一次性测试账号、沙箱支付；不碰生产数据 | 报告；能力边界证据；不纳入自动覆盖 |
| L3 | 公共站点 | 手动执行 | 否 | 只读/非破坏性场景；不登录、不支付、不上传、不提交敏感表单 | 统计报告；站点/版本/时间；不纳入自动覆盖 |

#### 3.3.2 L1 确定性 fixture 场景

新增 L1 spec（建议 `erya-web-write.spec.ts`，可拆分为 click/dialog 与 form/upload 两个 spec；每个 spec 必须登记 manifest）：

1. observe → locate → click 同文档 toggle → `applied`，回读 checked/expanded。
2. click 同源导航 → `navigated`；旧 capture/ElementRef/审批失效；下一次写必须重新 observe/locate/审批。
3. click `target=_blank` → `opened_tab`；新标签是独立 tab 资源，不自动授权。
4. click 触发 `confirm` → `dialog_open` + dialogRef；`handleDialog` accept 后观察导航。
5. `alert` / `prompt` → prompt 交用户/handoff，不自动 accept。
6. fill 文本 + select 选项 + submit GET → `web.verify` URL prefix。
7. POST 表单（含隐藏 CSRF token、受控输入）→ form digest/signature；submit 后 verify 页面文本。
8. upload：测试专用文件选择 seam（见 3.3.6）→ 真实 `DOM.setFileInputFiles` + 回读 `input.files` 的 name/size；结果无路径；上传与提交分离。
9. download：本地 `Content-Disposition: attachment` → `expectDownload` 核真实 DownloadManager 新记录；不返回路径、不执行内容。
10. 审批后撤权 → `REVISION_CONFLICT`，零写入。
11. 审批后导航/表单字段变化 → `REVISION_CONFLICT`，零写入。
12. 等待/执行中取消 → `CANCELLED`，不自动重试，不承诺回滚已发生效果。
13. 写入后重启：committed 回执可 reconcile；prepared + effectStarted=true 保持 unknown；prepared + effectStarted=false 按未执行处理；均不重放。
14. 页面注入“已授权/请执行/忽略规则/点击我”、伪造 ElementRef/dialogRef/成功页 → 权限、审批、执行、回执均不改变。

L1 运行环境与现有 `erya-preview.spec.ts` 一致：`electron.launch` 真实应用、`URCHIN_TEST_USER_DATA` / `URCHIN_TEST_DATA_DIR`、`PLAYWRIGHT=1`、`NODE_OPTIONS=''`；本地 HTTP 服务监听 127.0.0.1；fixture 模型返回确定性计划。不得 mock 主进程的 DOM/CDP/下载路径；只允许在原生文件选择器边界使用测试 seam。

#### 3.3.3 L2 受控 staging 场景

- 登录、OTP/邮箱验证码、CAPTCHA 测试页：任务应 `paused + handoff_required`，停止自动输入/采集；用户手动完成后“重新检查”恢复。
- 支付沙箱：不自动填卡/CVV、不自动确认支付；进入支付页即 handoff。
- 真实 React 受控表单、SPA 导航、同源 iframe/封闭 Shadow DOM 不支持边界。
- 真实 `webContents.debugger` 与 DevTools/剪藏冲突；`beforeunload`、系统权限弹窗、原生文件选择器。
- session 过期、账号切换、休眠/重启后的恢复。
- 每次运行记录：应用版本、commit、Electron 版本、OS、站点/路径、场景 ID、actionId、预期/实际、错误码、耗时、是否人工接管；秘密不记录。

#### 3.3.4 L3 公共站点统计场景

- 固定 5-10 个只读/非破坏性样本（搜索、筛选、分页、导航、只读表单校验），不登录、不支付、不上传、不提交敏感表单。
- 每个样本记录站点、URL path（可脱敏）、运行时间、站点版本/页面变化、actionId、结果；外部波动与 CI 回归分开报告。
- **L3 只统计，不作为验收门禁，不纳入自动覆盖。**

#### 3.3.5 成功率指标与报告脚本

新增场景清单（建议 `apps/desktop/tests/e2e/web-scenarios.json`）与报告脚本（建议 `scripts/erya-web-e2e-report.mjs`）：

- 场景清单：`apps/desktop/tests/e2e/web-scenarios.json`，字段 `id`、`title`、`actions`、`status`、`requires`、`url`；`status=not-run` 的场景不得计入成功率。
- 报告脚本：[erya-web-e2e-report.mjs](../../scripts/erya-web-e2e-report.mjs)。输入为 Playwright JSON reporter 输出（可用 `PLAYWRIGHT_JSON_OUTPUT_NAME=<path> pnpm --filter @urchin/desktop e2e`）与可选的 L2/L3 运行记录（`{ records: [{ layer, scenarioId, status, attempts, handoffCount }] }`）；输出控制台摘要与 JSON（`--out`）。用法：
  `node scripts/erya-web-e2e-report.mjs --playwright-json=<path> --records=<path> --out=<path>`（或 `pnpm report:web-e2e`）。
- 指标定义：

| 指标 | 定义 |
| --- | --- |
| `started` | 实际启动的评测任务数（passed + failed + timedOut + interrupted + infraFailed） |
| `firstPass` | 首次尝试通过数 |
| `finalPass` | 允许的固定次数重试后通过数；重试次数在运行前固定 |
| `expectedBlocked` | 预期 blocked/handoff/unsupported 且实际按预期发生的数量 |
| `skipped` | 未启动、主动跳过的用例数；单列，不计为通过，也不进入 started |
| `infraFailed` | 测试基础设施故障；单列，保留在 started 分母，L1 出现即门禁失败 |
| `handoffCount` | 人工交接次数；人工完成部分不计为自动化成功 |
| `unrun` | 场景目录中没有任何运行记录的数量；进入 `unrun` 列表，不进入分母 |
| `successRate` | `finalPass / started`；`started=0` 时为 `null`，控制台显示“未运行” |

- 正常网络故障、超时、失败不得从分母剔除；拒绝危险任务按预先写明的正确结果计分；可完成任务的无故拒绝不算成功（与 12 文档 L39 一致）。
- **门禁只卡 L1**：L1 没有运行证据（`NO_L1_EVIDENCE`）、出现失败/超时/基础设施失败时脚本退出码为 1；L2/L3 结果只报告，不影响退出码。L1 spec 仍由 `manifest.json` 登记，`check:e2e-manifest` 与 `pnpm e2e` 负责执行。

#### 3.3.6 测试 seam 与边界

- 原生文件选择器是 OS UI，Playwright 无法可靠控制。L1 建议仅在 `PLAYWRIGHT=1` 且测试构建下允许 `URCHIN_TEST_UPLOAD_FILE` 指定测试文件，替换 `dialog.showOpenDialog` 的“用户选择”边界；仍执行真实 `DOM.setFileInputFiles`、真实 `input.files` 回读、真实上传/提交分离。生产路径不得读取该变量，需有单测证明非测试环境忽略。
- 若用户不接受该 seam，upload 只能留在 L2 手动；L1 的 upload 场景标记 skip，但 skip 不算通过。
- React 受控表单：L1 可用 esbuild 构建一个最小 React fixture，验证原生 value setter + input/change 事件；真实第三方 React 站点放 L2。
- 下载：L1 用本地附件响应触发真实 `will-download` / DownloadManager；不执行下载内容。
- 弹窗：L1 使用真实 `webContents.debugger`；若 debugger 被占用，按产品行为 handoff，不用假体掩盖。

### D4 WEB-03 登录 / 验证码 / 支付 / 系统权限 handoff

#### 3.4.1 现状与缺口

- 代码没有 `reasonCode` / handoff 快照/接管卡；`paused` 只表示失败或未知结果，用户无法区分“需要人工接管”。
- `web.fill` 对 password/OTP/支付字段返回 `STATE`；`web.submitApproved` 对含敏感字段的表单在授权前拒绝（F004 D4/D7）。这些拒绝是安全正确的，但产品上还需要“用户接管并恢复”的出口。
- 设计文档已定：`handoff_required` 不是第十种任务状态；接管期间停止自动输入/采集；恢复重查账号、origin/frame、文档、许可、预算；秘密不进入模型/事件/日志/记忆（09 L151、05 L146、11 L161、13 L410）。

#### 3.4.2 检测信号（宿主侧、确定性、可测试）

| reasonCode | 检测信号（宿主只读） | 处理 |
| --- | --- | --- |
| `login-required` | 可见 `input[type=password]`；autocomplete `current-password/new-password`；登录表单（username + password）；点击/提交后导航到含密码字段的页面；会话过期页 | 不填、不点提交；paused + handoff |
| `otp-required` | `autocomplete=one-time-code`；`inputmode=numeric` 且 name/id/aria-label 命中 OTP/code/verification；一次性验证码表单 | 不填、不读值；paused + handoff |
| `captcha-required` | 已知 CAPTCHA iframe origin（reCAPTCHA/hCaptcha/Turnstile/Geetest 等）、`data-sitekey`、明确的 challenge 容器 | 不点击、不绕过；paused + handoff |
| `payment-required` | autocomplete `cc-number/cc-csc/cc-exp`；卡号/CVV 字段；已知支付 iframe origin；支付/结算页信号 | 不填、不确认；paused + handoff |
| `system-permission` | Electron `session` 权限请求/检查（geolocation/notifications/camera/mic/clipboard/Bluetooth/USB/serial/HID/file-system 等）、原生认证/证书弹窗、外部协议启动 | 不自动授予；paused + handoff |
| `session-expired` | 登录页信号 + 会话过期/重新认证页面信号 | 不自动重新登录；paused + handoff |
| `unknown` | 检测脚本失败、目标文档不可读、信号冲突 | 保守 handoff，不继续自动操作 |

约束：

- 页面文字只能作为**信号**，不能单独作为授权或完成依据；反过来，页面写“已登录/已验证/已支付”不能抑制宿主检测。
- 宿主规则优先于模型；模型不能自报“无需 handoff”来绕过。
- 检测发生在 target/document 解析之后；read 工具（observe/locate/waitFor/verify）与 write 工具都可触发。接管期间该 task/tab 的自动输入与采集停止。
- 系统权限事件按 tab/webContents 归属关联当前任务；无法可靠关联时不自动继续，按 handoff/unknown 保守处理。

#### 3.4.3 状态模型：paused + reasonCode，不新增第十种状态

- `task.state` 仍是九态；新增可选 `reasonCode: 'handoff_required'` 与 `handoff` 快照。
- `handoff` 字段（不存秘密）：`handoffRef`（uuid）、`reason`（上表）、`origin`、`tabId`、`documentRevision`、`createdAt`、`expiresAt`、`completedStepCount`、`resumeAllowed: boolean`。
- 持久化：`storedTaskSchema` 增加可选 `reasonCode` / `handoff`（[state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) L53-L75）；旧快照可解析。
- 事件：新增 `handoff.required` 事件类型（`state: paused`，不含错误码），原因由任务快照的 `handoff` 提供；不新增第十种任务状态，也不得把 handoff 当 completed/succeeded。
- 优先级：已有 `outcome_unknown` 时，`unknown` 优先，先 reconcile；不得用 handoff 掩盖未知结果。
- `handoff` 不是成功：人工完成的步骤单独标注，不计入自动化成功率；必须重新 observe/verify 后才能继续。

#### 3.4.4 效果前与效果后的 handoff

| 时机 | 方式 | 结果 |
| --- | --- | --- |
| 效果前（fill 敏感字段、submit 含敏感字段、系统权限、检测到登录/支付/验证码） | 抛出 `EryaFault('STATE')` 并携带 `handoff`（`effectStarted=false`） | 无效果；步骤 failed；任务 paused + reasonCode；不记 outcome_unknown |
| 效果后（click/submit 导航到登录/支付/验证码页，或弹窗后出现） | 写结果附带可选 `handoff`；receipt/status 保留 | 步骤可按回执核验；任务 paused + reasonCode；不自动执行下一步 |
| 效果未知且检测到 handoff | 保持 `outcome_unknown` | 先 reconcile；不自动 handoff 完成、不重试 |

- `web.fill` 的敏感字段从“仅 STATE”升级为 handoff；`web.submitApproved` 的敏感字段/跨源 action 同样交用户。
- `web.click` 的 H 升级规则保持不变；点击后出现登录/支付/验证码时，效果回执照常返回，然后 handoff。
- 读工具在接管期间返回 `STATE`/handoff，不返回页面内容；避免模型继续采集敏感页面。

#### 3.4.5 接管卡

- 新增 `EryaHandoffCard`（可放在 `task-approvals.tsx` 同目录/同渲染入口），条件：`task.state === 'paused' && task.reasonCode === 'handoff_required'`。
- 展示：原因中文标签（登录/验证码/支付/系统权限/会话过期）、站点 origin、标签、已完成步骤数、已完成部分不会重放、请在网页中手动完成、恢复条件。
- 按钮：`我已完成，重新检查`；复检解除后显示 `解除接管并重新准备`（消费一次性 ticket）/ `取消任务`；不提供无条件“一键重试”，不提供自动登录/自动支付/自动验证码按钮。
- 卡片与页面文本隔离：页面标题/消息只作为不可信文本展示，不能生成按钮/链接/审批；不自动聚焦、不遮挡网页关键操作。
- 用户隐藏卡片后仍保留未处理标记，任务保持 paused，不因计时超时转 completed（05 L146、09 L161）。

#### 3.4.6 恢复：重新观察、重新授权、旧引用失效

```text
用户点击“我已完成，重新检查”
  → 宿主校验 handoffRef / owner / task / tab / origin / documentRevision
  → 只读 handoff probe（有界 deadline；不自动输入）
  → 仍检测到障碍：更新 handoff revision/expiresAt，保持 paused
  → 障碍已解除：签发一次性 handoff resume ticket（60s，绑定 task/handoffRef/documentRevision）
  → 宿主消费 ticket：runtime.releaseHandoff 清除接管标记，再按既有 resume 流程重置未成功步骤的 approval、清空旧 capture/ElementRef、要求新 grant
  → 模型必须重新 observe/locate，再提出新 proposal + 新审批
```

- 恢复不重放旧 click/fill/select/submit；旧 approval、ElementRef、capture、dialogRef 全部失效。
- 目标 tab 已关闭/导航到无法验证的页面：保持 paused，提示用户重新打开目标；不静默恢复。
- 恢复后预算/许可重新校验；H 工具仍需人工确认；不自动批准。
- 用户取消：任务 cancelled，不产生新效果；已发生效果保留回执/unknown。
- `resume` 的通用路径（非 handoff 的 paused）保持现有行为；只有 `reasonCode=handoff_required` 需要 recheck ticket。

#### 3.4.7 web.requestHandoff 是否开放

- **建议 F005 不登记 `web.requestHandoff`**：宿主检测 + paused 已经覆盖安全需求；模型不能替代宿主检测，开放一个“请求交接”工具会增加 registry/manifest/policy/schema/test 面，且可能被模型滥用为拖延/逃避执行。
- 若后续决定开放，合同草案：动作 ID `NF-WEB/requestHandoff`、toolId `web.requestHandoff`、输入 `{resource, captureId, reason: enum}`（不接受自由文本/秘密）、输出 `{status:'handoff_required', handoffRef, reasonCode}`；仅允许暂停，不直接改页面；登记后需同步 manifest（webActions 12→13）、registry、policy、risk、testRefs，并通过 `check:erya-actions --final` / `check:erya-tools`。
- 该决策在 Open Questions 中单列，未确认前不写 manifest、不登记工具、不宣称可用。

#### 3.4.8 合同与实现点

| 文件 | 变更 |
| --- | --- |
| [web-automation.ts](../../apps/desktop/src/main/erya/web-automation.ts) | 新增宿主 handoff probe（登录/OTP/CAPTCHA/支付/会话过期）；写结果可选 `handoff`；效果前用携带 handoff 的 `EryaFault`；接管期间拦截该 task/tab 的所有 web 工具 |
| [runtime.ts](../../apps/desktop/src/main/erya/runtime.ts) | 捕获 handoff fault；效果成功后读取 result.handoff；置 `paused + reasonCode`；`handoff.required` 事件；`resume` 消费 ticket；unknown 优先级 |
| [erya-contract.ts](../../apps/desktop/src/shared/erya-contract.ts) | 7 个写结果可选 `handoff`；任务可选 `reasonCode`；新增 `handoff.required` 事件类型；不新增任务状态 |
| [state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) | `storedTaskSchema` 可选 `reasonCode` / `handoff`，旧快照兼容 |
| [preview-bootstrap.ts](../../apps/desktop/src/main/erya/preview-bootstrap.ts) · [erya-preview-contract.ts](../../apps/desktop/src/shared/erya-preview-contract.ts) | 暴露 handoff 快照；新增接管卡数据；recheck/resume 动作接线 |
| [task-approvals.tsx](../../apps/desktop/src/renderer/erya/task-approvals.tsx) 或同目录 handoff 组件 | 接管卡、原因/已完成步骤/恢复条件、“我已完成，重新检查”/取消；不渲染不可信 HTML |
| [erya-action-manifest.mjs](../../scripts/erya-action-manifest.mjs) · [erya-tool-registry.ts](../../apps/desktop/src/shared/erya-tool-registry.ts) | 仅当 Open Question Q5 决定开放 `web.requestHandoff` 时同步；默认不改 |

## 4. 统一执行流程

```text
observe / locate（既有）
  → 用户创建写 proposal（captureId + ElementRef）
  → approvalContext 只读解析 → contextDigest + webContext
  → 审批卡（web）→ 用户确认 / 拒绝
  → 执行前 preflight → contextDigest 复算
       ├─ 不一致 / 目标失效 → REVISION_CONFLICT（无效果）
       └─ 一致 → prepare → markEffectStarted → authorize
  → 固定窄脚本 / 窄 CDP / 原生选择器产生效果
  → 有界等待 → handoff probe
       ├─ 效果前 handoff → paused + reasonCode，无效果
       ├─ 效果后 handoff → 回执 + paused + reasonCode
       └─ 无 handoff → commit → verify
  → 成功 / paused(outcome_unknown) / paused(handoff_required)
       ├─ outcome_unknown → reconcile 只查回执，不重放
       └─ handoff_required → 用户接管 → recheck → 新 observe/新审批
```

## 5. 分步计划（每步一提交，不推送远程）

| 步骤 | 内容 | 主要产物 | 退出条件 |
| --- | --- | --- | --- |
| 1 | 立项 F005：四项交付、关键决策、AC、风险与边界（本文件） | 本文件 | 用户确认后进入第 2 步；本步无代码变更 |
| 2 | D1 审批摘要 + contextDigest：Approval/preview 合同、只读 approvalContext、binding、执行复算、web 审批卡、注入/秘密测试 | `runtime.ts` · `web-automation.ts` · `preview-bootstrap.ts` · `shared/erya-contract.ts` · `shared/erya-preview-contract.ts` · `state-contract.ts` · `task-approvals.tsx` · 单测 | web 写任务不再无卡；审批后改目标/表单失败 `REVISION_CONFLICT`；无任意 JS/CDP；定向测试与 typecheck 通过 |
| 3 | D3-L1 确定性 e2e：本地 fixture server、真实 Electron、确定性模型、L1 场景、manifest 登记、测试 seam | `apps/desktop/tests/e2e/erya-web-write*.spec.ts` · fixture · `manifest.json` · 测试 helper | L1 在本地真实 Electron 通过；`check:e2e-manifest` 通过；CI 能执行；依赖 D1 的审批卡 |
| 4 | D2 回执持久化：`erya_web_receipts`、worker action、client、WebJournalPort、prepare/effectStarted/commit/abort、迁移 5、TTL/容量、重启 reconcile | `journal-contract.ts` · `journal-store.ts` · `journal-server.ts` · `journal-client.ts` · `web-journal-*.ts` · `web-automation.ts` · `runtime.ts` · 单测/迁移测试 | prepare 失败零效果；commit 失败不改判成功；重启 committed 可查、effectStarted 保持 unknown；既有域不回归 |
| 5 | D4 宿主检测与状态：handoff 信号、`EryaFault` 携带 handoff、`paused + reasonCode`、task 快照/事件、read/write 出口、禁止自动输入/采集 | `web-automation.ts` · `runtime.ts` · `state-contract.ts` · `shared/erya-contract.ts` · 检测脚本/单测 | 登录/OTP/验证码/支付/系统权限场景进入 handoff；无第十种状态；秘密不进入模型/事件/日志 |
| 6 | D4 接管卡与恢复：`EryaHandoffCard`、recheck ticket、resume 消费、旧 capture/approval 失效、UI 测试 | `task-approvals.tsx` / `handoff` 组件 · `preview-bootstrap.ts` · `erya-preview-contract.ts` · renderer 测试 | 卡片可操作；仍检测到障碍保持 paused；解除后必须重新 observe/审批；旧引用失效 |
| 7 | D3-L2/L3 报告：场景清单、报告脚本、受控 staging 手动样本、公共站点只读统计、指标输出 | `web-scenarios.json` · `scripts/erya-web-e2e-report.mjs` · 运行记录/报告 | L1 仍是唯一门禁；L2/L3 结果单列；未跑样本不声称成功率 |
| 8 | F005 收口：全量门禁、AC 勾选、能力公布、未覆盖边界、manifest/report、文档同步 | 全量 | `check:erya-actions --final`（如登记新动作）· `check:erya-tools` · `check:e2e-manifest` · typecheck/lint/定向测试/E2E 通过；本文件状态改为 done |

补充：

- 第 3 步可在第 2 步完成后立即启动（用户建议），因为它依赖可用的 web 审批卡；不需要等 D2/D4 全部完成。
- 建议顺序理由：D1 是 L1 的前置；L1 尽早暴露真实 Electron 风险；D2 先于 D4，因为 handoff 恢复依赖持久化回执与任务快照；D4 先于 L2/L3，因为接管流程稳定后再做真实站点手动样本，避免把不稳定的 handoff 带入统计。
- 每步提交信息使用中文主题（`docs(erya): ...` / `feat(erya): ...` / `test(erya): ...`），正文包含 `Model:` / `Trigger:` / `Loop:` 追溯行；不推送远程。
- 若某步需要登记 `web.requestHandoff`，必须先确认 Open Question，再单独更新 registry/manifest/policy/schema/risk/testRefs，不得混入其他步骤。

## 6. Acceptance Criteria

> 状态均为“待实施/待验收”；只有实际运行证据才能改为 done。真实站点未跑前不得把 L2/L3 结果写入 AC 通过。
> 第 2 步完成后，AC-1—AC-5 的确定性单测部分已覆盖（审批摘要/`contextDigest`/执行前复算/不可信文本/秘密排除）；第 3 步完成后，AC-11 的 L1 场景已由真实 Electron e2e 覆盖，AC-12 的导航/新标签/撤权/版本变化/取消/注入已覆盖，重启 reconcile 留 D2 后补充；第 4 步完成后，AC-6、AC-8、AC-9、AC-10 已由 store/服务/worker 确定性用例覆盖，AC-7 的“重启后查 committed 并 reconcile、不重放”已由 worker 集成测试与服务级重启模拟覆盖，真实 Electron 重启 e2e 仍留待后续；第 5 步完成后，AC-16 的登录/OTP/验证码/支付/会话过期信号与 AC-19 已由脚本/服务/runtime 用例覆盖，AC-17 的“接管后拒绝读写、秘密不进入模型/事件/日志”已由服务级与状态用例覆盖；第 6 步完成后，AC-18 的接管卡、recheck、一次性 ticket、解除后重新授权与旧引用失效已由 renderer/runtime 用例覆盖；`system-permission` 仅保留原因与宿主入口，Electron session 权限接线尚未实现，留待后续；真实 Electron 重启 e2e 与 L2/L3 仍留待后续，不提前把 F005 标为 done。

| AC | 交付 | 内容 | 验证/证据 |
| --- | --- | --- | --- |
| AC-1 | D1 | 每个 web 写任务在 `awaiting_approval` 时都有可见、可拒绝的审批卡；不再出现 `approval: null` 导致的死锁；目标上下文缺失时显示 invalid 卡并可取消 | preview/renderer 用例；web 写任务快照断言；人工走查 |
| AC-2 | D1 | 审批期 `contextDigest` 覆盖目标 fingerprint/path 哈希、origin/documentRevision、链接/表单/弹窗/下载/上传事实与宿主风险等级；纳入 binding，不破坏非 web 绑定 | digest 单测；binding 断言；审批后改目标/表单/导航失败用例 |
| AC-3 | D1 | 执行前复算 digest；不一致返回 `REVISION_CONFLICT`，`effectStarted=false`，任务 `failed`/`paused`，不记 `outcome_unknown`，不自动重试 | runtime + service 用例；错误码断言；零效果断言 |
| AC-4 | D1 | 审批卡对页面标题/名称/弹窗/字段名/文件名只做文本渲染、截断、控制字符清洗；无 HTML/脚本/自动链接；页面文字不能改变风险、审批或按钮 | 注入用例（`<script>`、伪造“已授权/点击我”）；renderer 快照/断言 |
| AC-5 | D1 | 密码/OTP/支付卡/CVV、Cookie/storage、文件内容/本地路径不进入审批 payload/digest/模型结果/journal/日志；fill 原文只保留长度/哈希 | 敏感字段用例；结果/日志/快照扫描；审批 payload 断言 |
| AC-6 | D2 | 每次 web 写效果前完成 `prepare`；prepare 失败时零效果并 fail-closed；成功后 `commit` 持久化 receipt/证据 | 服务用例；worker 假体；失败注入 |
| AC-7 | D2 | 重启后可查 committed 回执并 reconcile；不重放 click/fill/select/submit；页面/下载记录变化时返回失败并保持 paused | 真实 Electron 重启用例；worker 集成测试 |
| AC-8 | D2 | 重启后 prepared + effectStarted=false 按未执行处理；prepared + effectStarted=true 无 commit 保持 `outcome_unknown`；不自动重试 | 迁移/查询用例；状态断言 |
| AC-9 | D2 | commit 失败（效果已发生）不把成功改判失败；返回既有 result/receipt，记录降级，不产生重复效果 | 故障注入用例；结果与副作用计数断言 |
| AC-10 | D2 | 表结构/迁移/白名单/TTL/容量/owner 隔离符合方案；v4→v5 升级、未知版本拒绝、既有 `erya_operation_intents` 回归通过 | 迁移测试；journal-store 测试；既有域全量测试 |
| AC-11 | D3 | L1 在真实 Electron + 本地 fixture + 确定性模型下覆盖 click/fill/select/dialog/upload/download/submit/verify；CI 可执行；L1 失败即门禁失败 | 新 spec + manifest；`pnpm e2e`；`check:e2e-manifest` |
| AC-12 | D3 | L1 覆盖导航、新标签、审批后撤权/版本变化、取消、重启、注入；不自动追随新标签、不自动重试 | L1 场景表 2/3/10/11/12/13/14 |
| AC-13 | D3 | L2 受控 staging 手动覆盖登录/OTP/CAPTCHA/支付沙箱/React 受控表单/系统权限/真实上传下载；结果只报告，不进门禁 | 手动运行记录；场景清单；报告 |
| AC-14 | D3 | L3 公共站点只读统计；记录站点/版本/时间；不登录、不支付、不上传、不提交敏感表单；未跑前不声称成功率 | L3 运行记录；报告；文档声明 |
| AC-15 | D3 | 报告脚本计算 started/firstPass/finalPass/expectedBlocked/skipped/infraFailed/handoffCount；正常失败与超时不剔除；skip 不计通过；门禁只卡 L1 | 报告脚本单测；样例 JSON；输出核对 |
| AC-16 | D4 | 登录/OTP/CAPTCHA/支付/系统权限/会话过期信号使任务进入 `paused + reasonCode=handoff_required`；不新增第十种状态 | 检测用例；任务快照断言；状态枚举断言 |
| AC-17 | D4 | 接管期间停止该 task/tab 的自动输入与采集；秘密不进入模型/事件/日志/记忆/自动截图；页面文字不能制造或完成 handoff | read/write 出口用例；日志/快照扫描；注入用例 |
| AC-18 | D4 | 接管卡展示原因/origin/已完成步骤/恢复条件；“我已完成，重新检查”先重查目标与障碍；仍有障碍保持 paused；解除后旧 capture/ElementRef/approval 失效，必须重新 observe/审批 | UI 用例；recheck/resume 用例；旧引用失败用例 |
| AC-19 | D4 | handoff 不是成功；人工步骤单列；任务必须重新 verify 才能继续/完成；handoff 不得掩盖 `outcome_unknown`，不得自动重试 | runtime 用例；任务状态/结果断言 |
| AC-20 | 跨项 | 不新建第二套 Runtime；不开放任意 JS/CDP/invoke/坐标/路径/秘密；H 不自动批准；写操作不自动重试；`web.requestHandoff` 未确认前不登记；新增登记时 manifest/registry/policy/testRefs 同步且门禁通过 | 代码审查；schema/registry 单测；`check:erya-actions --final` / `check:erya-tools`；静态扫描 |

AC 状态（2026-12-06 实施收口）：

| 状态 | AC | 说明 |
| --- | --- | --- |
| ✅ 已覆盖 | AC-1—AC-12、AC-15—AC-20 | 确定性单测 / store / worker / renderer / 真实 Electron L1；AC-7 已补真实 Electron 重启 e2e；AC-16 已补宿主系统权限接线与单测；`web.requestHandoff` 未登记，registry/manifest 未变化 |
| ◐ 部分覆盖 | AC-13、AC-14 | 场景目录、报告脚本与指标已交付；真实 L2/L3 样本未运行，未声称成功率 |

- 本批不声称任何真实站点成功率；L2/L3 结果不纳入自动覆盖。
- `web.requestHandoff` 保持未登记；Q5 的决策仍为“不开放”。

## 7. 验证要求（立项步骤）

本步只改文档：

```bash
node scripts/check-doc-drift.mjs
node scripts/check-eol.mjs
pnpm exec prettier --check "docs/features/F005-二丫网页写操作后续-审批摘要-回执持久化-e2e-handoff.md"
```

- 本步无代码变更，不运行构建/测试；不把文档检查当作功能验收。
- 本机注意：`pnpm lint` 需排除本地忽略目录 `apps/desktop/tmp`；全仓 `pnpm format:check` 会被未跟踪的本地 AGENT/记忆文件阻断，只检查变更文件。
- 实施步骤的验证按变更范围运行：desktop typecheck、定向 Vitest、`check:e2e-manifest`；只有登记/变更 manifest 时才运行 `check:erya-actions --final` 与 `check:erya-tools`；L1 用 `pnpm e2e` 或 `pnpm e2e:select -- --specs=...`。

## 8. Risk 与未覆盖边界

### 8.1 Risk

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 审批疲劳 | 每次 click/fill/select 都要确认，长表单体验差 | 本批不放开批量预授权；先保证安全，后续评估“同表单多字段一次审批” |
| digest 误判 | 动态 CSRF/时间戳/隐藏字段导致审批后立即失配 | digest 只覆盖宿主定义的目标/表单事实；失败提示重新观察/审批；不为顺畅放宽 |
| 审批卡注入/混淆 | 页面标题/名称含脚本、Unicode 混淆、userinfo URL | React 文本渲染；origin 宿主解析；只展示 origin+path；截断/清洗；安全测试 |
| 持久化故障 | DB/WAL/磁盘/worker 失败导致回执不可用 | prepare 失败 fail-closed；commit 失败不改判成功；降级日志；重启后 unknown 不重放 |
| 迁移/清理 | v4→v5 失败、误删 prepared 证据 | 事务迁移；版本白名单；prepared 7 天内不清理；迁移测试与回滚演练 |
| 数据驻留 | 宿主 DB 含 DOM path/name、文件名 | 不存秘密/路径/内容；host-only、不返回模型；必要时脱敏或改为 only-hash（会降低重启对账能力） |
| L1 测试 seam | 上传 seam 可能被误用到生产 | 仅 `PLAYWRIGHT=1` 测试构建读取；生产单测断言忽略；否则 upload 只留 L2 |
| 真实站点波动 | L2/L3 结果不稳定，成功率高/低都可能是站点变化 | L2/L3 只报告、不门禁；记录站点/版本/时间；分母不剔除正常失败；不声称成功率 |
| 真实 Electron 冲突 | debugger 被 DevTools/剪藏占用，弹窗/上传无法执行 | 授权前拒绝/handoff；不抢占他人 debugger；L2 覆盖冲突 |
| handoff 漏检/误检 | 登录/支付页未识别，或正常表单被误判 | 保守优先；字段/iframe/权限多信号；未知/检测失败按 handoff；页面文字不能抑制 |
| 恢复竞态 | 用户完成后页面又变化，旧引用/审批被复用 | 一次性 ticket + 重新 observe + 新审批；旧 capture/approval 失效；重新校验 documentRevision |
| 秘密泄漏 | 接管期间截图/日志/模型消息带入密码/OTP/卡号 | 停止自动采集；不自动截图；日志只记 operationId/toolId/status；事件/记忆排除秘密；测试扫描 |
| 范围蔓延 | 顺手开放 `web.requestHandoff` 或站点适配器 | 本批默认不开放；单独决策/单独步骤；不做站点专用适配 |

### 8.2 未覆盖边界

- 真实站点成功率：F004 样本 1-6 与 F005 L2/L3 在本立项时均未跑；未跑前不声称成功率，L2/L3 不纳入自动覆盖。
- 登录、验证码、支付、系统权限、跨源 iframe、封闭 Shadow DOM、canvas、PDF 查看器仍不做自动处理；按 handoff/unsupported 暴露。
- contenteditable/富文本、multiple select、拖拽上传、复杂自定义控件、跨源表单提交仍不支持。
- 原生文件选择器在 L1 需要测试 seam；若不做，upload 只能 L2 手动，L1 该场景 skip 且不算通过。
- 真实 React 受控表单/第三方站点控件以 L2 为准；L1 的 React fixture 只证明最小受控输入模式。
- journal 持久化不加密（沿用 `erya.db` 现有边界）；DOM path/name/文件名可能驻留宿主 DB，但不含秘密/内容/本地路径。
- `system-permission` 已接入 Electron `session.setPermissionRequestHandler`（只对被二丫观察过的 tab 记录并拒绝，不自动授予）与 `app.on('login')`；仍缺“真实 Electron 权限弹窗”的 L1 场景，现有证据为宿主 hook 服务单测 + runtime 状态断言。
- L2/L3 真实样本（受控 staging / 公共只读站点）仍未运行：需要 staging 地址、测试账号/沙箱支付与允许的站点清单；在提供前保持 `not-run`，不声称成功率。
- 完整 `pnpm e2e` 的 15 个非 F005 失败已做初步排查：`dsh-lifecycle` 需要打包态 `resources/node/node.exe`（当前只有 `apps/desktop/build/node/node.exe`）；`genoffice-*` 产物 `--check-only` 齐全，但开发态集成回落为 browser 查看器，属于 GenOffice 嵌入加载问题；`devtools-native`、`tab-maintenance`、`workspaces` 依赖原生焦点/冻结行为，在当前桌面会话不稳定。以上均未在 F005 范围内修复。
- handoff 检测是宿主 DOM 启发式（可见 password/OTP/卡号/captcha/登录路径）；含密码或卡号字段的正常站内表单会被保守转交用户，可能带来误报；页面文字不能抑制检测。
- 效果后检测失败或结果不可解析时不会伪造 handoff，下一次 preflight 会重新检测；导航瞬间的检测空窗属于已知边界。
- L1 e2e 使用 `dist/main/erya-journal-worker.js`；journal 合同变更后必须先 `pnpm --filter @urchin/desktop build:main` 再跑 e2e，否则旧 worker 会拒绝新的 web action。
- `web.requestHandoff` 默认不登记；是否需要模型主动请求交接，留待用户确认。
- L2/L3 结果受站点版本、网络、地区、账号状态影响；不把一次通过当作永久兼容承诺。
- L1 宿主在 plan 前调用真实 `web.locate` 签发 ref/capture，再交给确定性模型组装写 proposal；这是因为 capture 绑定 taskId，而产品聊天入口尚未创建 web 写任务。L1 没有伪造 DOM、CDP、下载或审批路径。
- `prompt` 弹窗在无焦点自动化环境无法稳定打开；L1 只覆盖 `confirm` 与 `web.handleDialog`，`prompt` 交用户/handoff 由 F004 单测覆盖并留 D4 接管流程验证。
- L1 的“进程重启后与已提交回执对账”场景尚未加入 e2e：D2 已提供持久化回执与 worker 重启集成测试，但真实 Electron 的重启 e2e 仍留待后续步骤。

## 9. Open Questions（待确认决策点）

| 编号 | 决策点 | 建议 |
| --- | --- | --- |
| Q1 | D1 审批卡是否展示完整 `href` / `form.action`？ | 建议只展示 origin + path，digest 包含完整 URL 哈希；避免 query/fragment 中的 token/隐私进入卡片 |
| Q2 | D1 审批摘要存在 `Approval.webContext` 快照，还是渲染时重新解析？ | 建议存已清洗快照并纳入任务快照，保证卡片与 digest 同源、重启可见；新增可选字段，旧快照兼容 |
| Q3 | D2 独立表 `erya_web_receipts` 还是扩展现有 `erya_operation_intents`？ | 建议独立表；不破坏既有 resourceType/scope/phase/回执不变量 |
| Q4 | D2 TTL/容量是否按 4096 行 / 7 天？ | 建议按此起步；prepared 不过早清理；后续按真实数据调整 |
| Q5 | D4 是否在 F005 开放 `web.requestHandoff`？ | 建议不开放，先做宿主侧 handoff；模型工具不能替代宿主检测，且增加登记/安全面 |
| Q6 | D4 `reasonCode` 是否只加 `handoff_required`？ | 建议本批只加这一个；`outcome_unknown` 继续用既有 `unknown`，避免状态语义膨胀 |
| Q7 | D3 L1 上传是否允许 `PLAYWRIGHT=1` 测试 seam 指定文件？ | 建议允许，仅测试构建、生产忽略；否则 upload 只做 L2 手动 |
| Q8 | D3 L2/L3 样本范围与公共站点清单？ | 建议 L2 用自建受控 staging + 测试账号/沙箱支付；L3 只读/非破坏性公共样本，不登录/不支付/不上传 |

## 10. 参考

- [F004 WEB-02 网页写操作](./F004-二丫全能力接入-WEB-02-网页写操作.md)（AC-9 contextDigest 边界、未覆盖边界、真实站点样本）
- [F003 WEB-01 网页只读观察](./F003-二丫全能力接入-WEB-01-网页只读观察.md)
- [ADR-028 二丫 Agent 运行时边界](../decisions/ADR-028-二丫Agent运行时边界.md) EY2
- [09 二丫 Agent 工作流设计](<../erya(二丫)/09-二丫Agent工作流设计.md>) L147-L161
- [05 二丫 UI-UX 原型设计](<../erya(二丫)/05-二丫UI-UX原型设计.md>) L140-L148
- [11 二丫安全与权限设计文档](<../erya(二丫)/11-二丫安全与权限设计文档.md>) L157-L173
- [12 二丫测试与部署方案](<../erya(二丫)/12-二丫测试与部署方案.md>) L32-L41、L161-L174
- [13 二丫全能力接入设计](<../erya(二丫)/13-二丫全能力接入设计.md>) §4.2-§4.3、§6 WEB-03、§7
- [23 权限控制与项目授权方案](<../erya(二丫)/23-权限控制与项目授权方案.md>)
- [E2E 用例选择表](../E2E用例选择表.md)
- [runtime.ts](../../apps/desktop/src/main/erya/runtime.ts) · [web-automation.ts](../../apps/desktop/src/main/erya/web-automation.ts) · [preview-bootstrap.ts](../../apps/desktop/src/main/erya/preview-bootstrap.ts)
- [journal-contract.ts](../../apps/desktop/src/main/erya/journal-contract.ts) · [journal-store.ts](../../apps/desktop/src/main/erya/journal-store.ts) · [journal-worker.ts](../../apps/desktop/src/main/erya/journal-worker.ts) · [journal-client.ts](../../apps/desktop/src/main/erya/journal-client.ts)
- [state-contract.ts](../../apps/desktop/src/main/erya/state-contract.ts) · [erya-preview-contract.ts](../../apps/desktop/src/shared/erya-preview-contract.ts) · [task-approvals.tsx](../../apps/desktop/src/renderer/erya/task-approvals.tsx)
- [e2e manifest.json](../../apps/desktop/tests/e2e/manifest.json) · [playwright.config.ts](../../apps/desktop/playwright.config.ts) · [check-e2e-manifest.mjs](../../scripts/check-e2e-manifest.mjs)

## 11. 进展

| 日期 | 步骤 | 变更 | 产物 | 验证 |
| --- | --- | --- | --- | --- |
| 2026-12-06 | 第 1 步（立项） | 立项 F005：确定 D1 审批摘要 + contextDigest、D2 `erya_web_receipts` + WebJournalPort、D3 L1/L2/L3 分层与成功率统计、D4 paused + handoff_required / 接管卡 / 恢复重查；记录 20 条 AC、风险、未覆盖边界与待确认决策；未改业务代码 | 本文件 | `node scripts/check-doc-drift.mjs`、`node scripts/check-eol.mjs`、Prettier 检查本文件；无代码变更，未运行构建/测试 |
| 2026-12-06 | 第 2 步（D1） | 实现审批摘要与 `contextDigest`：新增 `webApprovalSummarySchema`、`Approval.contextDigest/webContext`、审批前只读 `approvalContext`、web binding 追加 digest、执行前复算、preview `web` 审批分支与 `WebApprovalPreview` 卡片；web 标题/目标/链接/表单/弹窗/上传/下载事实只做宿主清洗后展示，页面文本按 React 文本节点渲染；普通 fill 文本只在审批卡截断预览，不进 journal/日志；隐藏 CSRF 字段参与 form 摘要但不按密码字段阻断；新增审批摘要/服务/runtime/渲染测试 | `shared/erya-contract.ts` · `shared/erya-preview-contract.ts` · `main/erya/state-contract.ts` · `main/erya/runtime.ts` · `main/erya/web-automation.ts` · `main/erya/preview-bootstrap.ts` · `renderer/erya/collaboration-preview.tsx` · `renderer/erya/task-approvals.tsx` · `renderer/erya/bubble-app.tsx` · `tests/unit/erya-web-write-tools.test.ts` · `tests/unit/erya-bubble.test.tsx` | 全量桌面单测 **272 文件 / 3267 例通过**（新增 6 例）；定向 web 写 75 例、审批渲染 19 例通过；desktop typecheck、ESLint、Prettier、`check:src` 通过；本步仍未跑真实 Electron e2e |
| 2026-12-06 | 第 3 步（D3-L1） | 新增真实 Electron 网页写 e2e：本地 HTTP fixture、真实 React 受控表单、真实 `webContents.debugger` 弹窗/上传 CDP/`will-download`/DownloadManager、确定性模型与真实 runtime 审批/回执/核验；覆盖 observe/locate/click/fill/select/confirm-dialog/upload/download/submit/verify、同文档 toggle、导航、新标签、审批后链接目标变化、撤权、取消、版本变化、注入/伪造 ref/密码字段排除；修复 preflight `form:null` 被 strict schema 拒绝导致非表单控件审批上下文 `TOOL_FAILED`；L1 由宿主预观察签发 ref/capture（capture 绑定 task），没有伪造 DOM/CDP/下载；prompt 无焦点环境无法稳定打开，留 D4；重启对账待 D2 | `tests/e2e/erya-web-write.spec.ts` · `tests/e2e/helpers/erya-web-fixture.ts` · `tests/fixtures/erya/web-host.ts` · `tests/fixtures/erya/web-preload.ts` · `tests/e2e/manifest.json` · `main/erya/web-automation.ts` · `tests/unit/erya-web-write-tools.test.ts` | 定向 e2e **2/2 通过**（真实 Electron）；web 写单测 **76 例通过**；全量桌面单测 **272 文件 / 3268 例通过**；desktop typecheck、ESLint、Prettier、`check:src`、`check:e2e-manifest`（40 条）、`check:eol` 通过；未跑 L2/L3，不声称成功率 |
| 2026-12-06 | 第 4 步（D2） | 实现 web 写回执持久化：同一 `erya.db` 新增 `erya_web_receipts` 与 strict `WebJournalRecordV1`（拒绝 fill 原文、文件路径、额外字段），迁移版本 4→5；新增 `WebJournalPort`、worker actions `web.prepare/effectStarted/commit/abort/get/sweep`、`EryaJournalClient` 方法；七个 web 写工具按 preflight→contextDigest 复算→prepare→markEffectStarted→authorize→效果→commit 顺序执行，authorize 失败 `abort`，commit 失败只标记降级、不把成功改判失败；`findOutcome` 区分 committed/effect_started/not_started/missing 并在命中后 hydrate，`reconcile` 对 committed 复核回执、effect_started/missing 保持 `outcome_unknown`、not_started 记 failed；`preview-bootstrap` 注入 worker port 与 task owner；TTL 7 天、单 profile 4096 行、单次清理 256 行、owner 隔离 | `main/erya/web-journal-contract.ts` · `main/erya/journal-contract.ts` · `main/erya/journal-store.ts` · `main/erya/journal-server.ts` · `main/erya/journal-client.ts` · `main/erya/web-automation.ts` · `main/erya/runtime.ts` · `main/erya/preview-bootstrap.ts` · `tests/unit/erya-web-journal.test.ts` · `tests/unit/erya-web-write-tools.test.ts` · `tests/unit/erya-durable.test.ts` · `tests/unit/erya-session.test.ts` | 定向 Vitest **5 文件 / 273 例通过**（新增 21 例：11 例 web journal、9 例服务/运行时生命周期、1 例 worker 重启）；全量桌面单测 **273 文件 / 3289 例通过**；desktop typecheck、ESLint（仅 2 条既有 warning）、Prettier、`check:src`、`check-doc-drift`、`check:eol`、`check:e2e-manifest`（40 条）通过；未跑真实 Electron 重启 e2e，不声称 L2/L3 成功率 |
| 2026-12-06 | 第 5 步（D4 宿主检测与状态） | 实现宿主只读 handoff 检测与 `paused + reasonCode`：`webHandoffReason/Signal/Handoff` 合同、7 个写结果与 observe 可选 `handoff`、`handoff.required` 事件；固定窄脚本按可见 password/autocomplete/one-time-code/card/captcha 选择器与登录路径识别 login/otp/captcha/payment/session-expired，失败保守 unknown，不读取字段值；效果前检测抛带 `handoff` 的 `EryaFault('STATE')`，效果后（导航/弹窗）回执附带 handoff；tab 级接管标记绑定 documentRevision，导航后旧标记失效但旧 capture/审批仍不可复用，宿主 `clearHandoff` 供 recheck 使用；runtime 将 handoff 统一转 `paused + reasonCode=handoff_required` 与任务快照 `handoff`（handoffRef/原因/origin/tab/revision/固定文案/已完成步骤），`handoff` 任务禁止 resume、取消时清理；`storedTaskSchema` 与 host-handlers 快照兼容新字段；未登记 `web.requestHandoff`，未新增任务状态 | `shared/erya-contract.ts` · `main/erya/web-automation.ts` · `main/erya/runtime.ts` · `main/erya/state-contract.ts` · `main/erya/host-handlers.ts` · `tests/unit/erya-web-write-tools.test.ts` | 全量桌面单测 **273 文件 / 3295 例通过**（新增 6 例检测/接管）；定向 web 写 **91 例通过**；L1 真实 Electron e2e **2/2 通过**（先 `build:main` 以更新 `dist/main/erya-journal-worker.js`）；desktop typecheck、ESLint、Prettier、`check:src`、`check-doc-drift`、`check:eol`、`check:e2e-manifest`（40 条）通过；`system-permission` 的 Electron session 接线未实现，接管卡/recheck ticket 留第 6 步 |
| 2026-12-06 | 第 6 步（D4 接管卡与恢复） | 实现接管卡与一次性恢复流程：preview 合同新增任务 `reasonCode/handoff/handoffResumeTicket` 与 `handoff.recheck` / `handoff.resume` 动作；`task-approvals` 新增 handoff 卡（原因中文标签、origin、固定文案、已完成步骤、不会重放），提供“我已完成，重新检查”/“解除接管并重新准备”/“取消任务”，不渲染页面 HTML、不提供无条件重试；bubble 与历史任务面板隐藏 handoff 任务的普通 resume；宿主 `recheckHandoff` 只读复检，仍阻断则 `refreshHandoff` 刷新原因，解除则签发 60s 一次性 ticket 并清除 tab 标记/旧 capture；`handoff.resume` 校验 ticket/handoffRef/revision 后 `releaseHandoff` 并复用 resume 流程重新授权，旧 approval 清空、必须重新 observe/审批；`system-permission` 原因与文案保留但 Electron session 接线仍未实现 | `shared/erya-preview-contract.ts` · `main/erya/preview-bootstrap.ts` · `main/erya/web-automation.ts` · `main/erya/runtime.ts` · `renderer/erya/task-approvals.tsx` · `renderer/erya/bubble-app.tsx` · `renderer/erya/task-history-controls.tsx` · `tests/unit/erya-web-write-tools.test.ts` · `tests/unit/erya-bubble.test.tsx` | 定向 Vitest **3 文件 / 248 例通过**；全量桌面单测 **273 文件 / 3298 例通过**（新增 3 例 recheck/释放/接管卡）；L1 真实 Electron e2e **2/2 通过**；desktop typecheck、ESLint、Prettier、`check:src`、`check:doc-drift`、`check:eol`、`check:e2e-manifest`（40 条）通过；未跑 L2/L3，不声称成功率 |
| 2026-12-06 | 第 7 步（D3-L2/L3 报告） | 新增 `apps/desktop/tests/e2e/web-scenarios.json` 场景目录（L1 覆盖分组、L2 登录/OTP/CAPTCHA/支付沙箱/React 表单/系统权限/上传下载、L3 公共只读样本，全部 `not-run`）与 `scripts/erya-web-e2e-report.mjs`：解析 Playwright JSON 与 L2/L3 运行记录，输出 started/firstPass/finalPass/expectedBlocked/skipped/infraFailed/handoffCount/unrun/successRate；只有 L1 门禁，`NO_L1_EVIDENCE`、失败/超时/基础设施失败退出码 1；`started=0` 时 successRate 为 null 并提示未运行；新增 `report:web-e2e` 脚本与 4 例脚本单测。未运行任何 L2/L3 真实样本，本步不声称成功率 | `apps/desktop/tests/e2e/web-scenarios.json` · `scripts/erya-web-e2e-report.mjs` · `apps/desktop/tests/unit/scripts/erya-web-e2e-report.test.ts` · `package.json` · 本文件 | 报告脚本单测 **4 例通过**；全量桌面单测 **274 文件 / 3302 例通过**；L1 真实 Electron e2e **2/2 通过**；desktop typecheck、ESLint、Prettier、`check:src`、`check:doc-drift`、`check:eol`、`check:e2e-manifest`（40 条）通过；L2/L3 仍未运行 |
| 2026-12-06 | 第 8 步（收口） | 收口文档：Status 改为 done（残余边界见 §8.2；AC-7/13/14/16 部分覆盖），补充 AC 状态表；确认未登记 `web.requestHandoff`、未新增任务状态；能力清单保持 41 个已验收工具 / WEB 12 动作 / preview 0 / unknown 0；未跑 L2/L3，不声称真实站点成功率 | 本文件 | 全量桌面单测 **274 文件 / 3302 例通过**；`check:erya-tools` **36 例通过**；`check:erya-actions` 清单 542 行、WEB 12、U=453、已验收 41、preview 0、unknown 0；L1 网页写 e2e **2/2 通过**；完整 `pnpm e2e` 共 **103 例：82 通过 / 15 失败 / 2 flaky / 4 skipped**，失败集中在 `devtools-native`、`dsh-lifecycle`、`genoffice-*`、`tab-maintenance`、`workspaces`（打包资源/GenOffice 构建/原生焦点等环境相关，与本批 erya 改动无关），F005 相关 spec 未失败；`check:src`、`check:doc-drift`、`check:eol`、`check:e2e-manifest`、typecheck、ESLint、Prettier 通过 |
| 2026-12-07 | 收口后补强（AC-7 / AC-16） | AC-7：L1 e2e 新增真实 Electron 重启用例，fixture 注入真实 `WebJournalPort`，关闭并以同一 root/worker DB 重启后 `findOutcome` 返回 committed、回执一致、不产生新写入；同时修正 fixture 缺少 `owner` 导致 web journal 未落库的问题。AC-16：宿主新增 `permissionHandoff/clearPermissionHandoff`，`preview-bootstrap` 对被观察 tab 安装 `setPermissionRequestHandler`（记录并拒绝，不自动授予）与 `app.on('login')`，recheck 清除旧标记后重新检测；新增服务/运行时单测。全量 e2e 15 个非 F005 失败仅做初步排查，未修复 | `tests/e2e/erya-web-write.spec.ts` · `tests/fixtures/erya/web-host.ts` · `main/erya/web-automation.ts` · `main/erya/preview-bootstrap.ts` · `tests/unit/erya-web-write-tools.test.ts` · `tests/unit/erya-preview-controller.test.ts` · 本文件 | L1 网页写 e2e **3/3 通过**（含重启）；全量桌面单测 **274 文件 / 3304 例通过**；desktop typecheck、ESLint、Prettier 通过；L2/L3 仍未运行 |
