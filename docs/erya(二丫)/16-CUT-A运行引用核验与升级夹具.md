# CUT-A 运行引用核验与升级夹具

日期：2026-11-24。负责人：Codex。源码基线：`f6c1066f`，本轮只新增测试、夹具与记录，未改变应用业务代码或迁移真实档案。关联：[15 切割设计](./15-CUT-01归属清单与合同设计.md)。状态：CUT-A 本轮核验与夹具准备完成；CUT-B 数据升级及 CUT-C 入口切割待实施。

## 运行引用核验

核验路径：空白隔离档案启动 → 点击地址栏 AI 占位按钮 → 点击左侧栏 π → Pi 页面渲染并进入 WebSocket 已连接状态。未发送模型请求、未配置账号密钥，不访问日常数据。观察从 Shell 就绪后开始，不覆盖观察器安装前的启动阶段。

> 2026-11-30 现状补充：地址栏旧占位入口已由“切换二丫模式”替代；`erya-cut-a.spec.ts` 已同步点击二丫开关，并继续断言旧 AI 通道拒绝与 Pi 入口可连接。上段保留 2026-11-24 的历史核验路径。

`tests/e2e/erya-cut-a.spec.ts` 在 Electron 测试进程中装饰已注册 invoke handler，只统计通道名及次数，原样转交参数与返回值，不保存参数。使用 Electron 私有 `_invokeHandlers` 仅作测试诊断；若注册表不再可观察则显式失败，不能把观察器失效当作零调用。观察器随测试应用退出销毁，不存在于产品代码。

| 观察项                                                                         | 结果                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------- |
| ai.chat.start/abort、ai.agent.start/abort、ai.screenshot/uploadFile/setWorkdir | 七个旧通道均仍注册；观察窗口内各0次            |
| provider.list/rescan/config.get/config.set、pi.providers                       | 均仍注册；观察窗口内各0次                      |
| pihost.launch                                                                  | 1次                                            |
| pihost.status                                                                  | 4次                                            |
| pihost.stop                                                                    | 0次；退出由既有应用清理负责                    |
| 页面结果                                                                       | `.bar-item-conn.ok` 出现，现役 Pi 页面完成连接 |

另以当前源码重构建 renderer 并启用 sourcemap，核对264个去重来源：`use-module-openers.ts` 存在，`renderer/host-impl.ts` 不在构建来源中。与全仓工厂引用扫描一致：旧宿主适配没有出现在此次 renderer 构建中，但主进程旧 handler 仍注册。

**处置结论**：不需要为该路径新增 pi.agent 或 pi.input 替身；CUT-C 优先退役遗留 host、旧点式 RPC 及共用旧 port，再保留独立的 pihost 工作台。不能仅凭这些结果删除 Provider 的内部配置源或 Pi 存量数据，也不能声称所有插件、第三方调用者和异常路径已穷尽。GenOffice 冒号协议继续独立保留。删除前应复核当前全仓引用，并更新本特征测试的注册断言为旧入口拒绝；观察无调用的断言继续保留。

## 升级夹具

入口：`apps/desktop/tests/helpers/pi-upgrade-fixture.ts`。旧 Pi v1 SQL 固定在 `tests/fixtures/pi-upgrade/legacy-pi-v1.sql`，由基线 MIGRATIONS_AI v1 的表/索引定义整理，后续不随现役 migration 自动变更。主库使用当前主库 migration 建立兼容宿主，再注入合成旧设置；它不是完整历史用户备份，也不证明每种旧键的历史归属。

每个夹具由 mkdtemp 创建独占绝对根，布局为 `data/urchin.db`、`userData/pi/ai.db`，冲突案例另外建立 `userData/pi/pi.db`。使用 Node 22.22.2 的 node:sqlite 原生 SQLite；不开 Electron 日常档案、不依赖 Electron ABI 的 better-sqlite3。连接关闭后按真实路径核对临时根边界再清理。

| 场景            | 合成输入                                                                 | CUT-B 应验证的目标行为（尚未实现）               |
| --------------- | ------------------------------------------------------------------------ | ------------------------------------------------ |
| legacy-only     | 旧库含会话/消息、已有pi.model、provider配置；主库含旧ai.model/providerId | 保留已有有效 Pi 配置；迁移明确归属项，新二丫空库 |
| conflict        | 旧 ai.db 和目标 pi.db 同时存在且 pi.model 不同                           | 不覆盖、不自动拼库，报告冲突                     |
| unknown         | 主库额外存在 settings:ai.unowned 对象值                                  | 保留并隔离待判，不按前缀重命名或删除             |
| malformed-value | settings:ai.corrupt 保存非法JSON                                         | 拒绝错误成功标记，保留样本并报告，不中断普通浏览 |
| WAL             | 连接保持打开，关闭自动checkpoint，已提交canary仍在WAL                    | 一致性备份和切换保留完整记录，禁止只拷主文件     |
| corrupt-file    | 独立文件包含合成非SQLite字节                                             | 完整性检查拒绝，不覆盖旧副本                     |

夹具不创建真实凭据或伪装成 safeStorage 密文。加密凭据迁移、旧 data/ai.db 目录分叉、磁盘不足、文件锁、迁移阶段中断与重启恢复仍属 CUT-B 新增场景。不要将夹具自身通过解释为数据升级实现通过。

## 验证记录

| 检查                    | 命令或证据                                                                                                                           | 结果                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| 夹具与现有设置/目录测试 | desktop下 `vitest run tests/unit/pi-upgrade-fixture.test.ts tests/unit/settings-manager-pi.test.ts tests/unit/data-location.test.ts` | 3文件20项通过；固定旧SQL后再次跑夹具6项通过                                 |
| WAL反例                 | 主连接未checkpoint时只复制主文件，副本查不到conversation_messages                                                                    | 反例成立，证明该备份方式不足                                                |
| 类型                    | `tsc --noEmit -p apps/desktop/tsconfig.json`                                                                                         | 通过                                                                        |
| 静态与文档检查          | 新增TS文件ESLint、Prettier、check:docs、git diff --check                                                                             | 通过                                                                        |
| 运行测试                | desktop下 `playwright test tests/e2e/erya-cut-a.spec.ts`                                                                             | 1项通过，使用双隔离环境变量                                                 |
| manifest                | `node scripts/check-e2e-manifest.mjs`                                                                                                | 29条与29个spec双向一致                                                      |
| 构建                    | main、preload、renderer及build-pi-web                                                                                                | 成功；存在既有大chunk、上游import.meta与sideEffects提示，不构成当前路径失败 |

首次 Vitest 因 Vite 5 未识别 node:sqlite 失败，改用 Node createRequire 原生加载。固定SQL加载时 Vite 对 new URL 做资源转换，改用 node:url 的 NodeURL，之后6项通过。首次 Electron 因 Windows AppContainer ACL 在应用启动前失败，受审查的沙箱外重跑通过；未修改目录ACL或禁用Chromium沙箱。首次新增代码的类型/ESLint问题已修正，后续复核记录随本次提交保存。

本轮不跑全量 verify/E2E：没有产品行为改动，选用与新增证据工具相关的检查。现有设置测试通过仅表示旧逻辑保持原状，不证明其覆盖优先级已符合 CUT-B 目标。

## 下一步

后续进展：[17 CUT-B纯升级计划器](./17-CUT-B纯升级计划器.md)已实现计划阶段；下方原下一步记录中的检查器、执行器与真实迁移尚待完成。

CUT-B 先实现纯升级计划器：输入显式历史来源、旧/新路径状态、具体白名单与迁移版本，输出 no-op/migrate/conflict/quarantine，不做副作用。对本轮夹具补齐计划结果测试，再实现一致性快照、持久阶段日志与原子切换。真实数据迁移单独审查，不在测试中使用安装版数据。
