<p align="center">
  <img src="./apps/desktop/src/renderer/public/ball-icon.png" width="120" alt="顽童浏览器图标" />
</p>

<h1 align="center">顽童浏览器（Urchin Browser）</h1>

<p align="center">AI 原生 + 开发者友好的桌面浏览器，基于 Electron / 完整 Chromium 内核，仅面向 Windows x64。</p>

> 浏览器本体之外，它内置了受控 Agent「二丫」、GenOffice 六编辑器、多工作区隔离、速记与日历、原生 DevTools，以及 pi / DeepSeek Harness 两个外挂 Agent 的接入面。数据默认全部留在本机，模型提供商由用户自选。

**当前状态**：稳定版为 v0.3.0（2026-11-17，Releases 页 Latest）；之后以 `vX.Y.Z-dev.NNN` 开发预发布系列持续迭代（GitHub 标记 Pre-release，AtomGit 国内镜像同步）。最新版本号以 [Releases](https://github.com/sgobiorodolfo170-ai/Urchin-Browser/releases) 与 [CHANGELOG.md](./CHANGELOG.md) 表尾为准，逐条变更亦见其中。

## 界面预览

截图摄于 2026-12-07（Windows 11 开发实例），点击图片可查看原尺寸。**2026-12-08 起地址栏已移入主窗口标题栏、悬浮球已删除**（[ADR-030](./docs/decisions/ADR-030-悬浮球删除与地址栏移入标题栏.md)），下列截图为改动前的界面，尚未重拍。

<table>
  <tr>
    <td width="50%">
      <strong>主页与右侧标签栏</strong><br />
      常用网站与最近浏览按网站归集；标签竖排在右侧，可固定、冷冻或拖出成新窗口。
      <a href="./docs/screenshots/01-home.png"><img src="./docs/screenshots/01-home.png" alt="顽童浏览器主页：常用网站、最近浏览、左侧功能栏与右侧标签栏" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>二丫：地址栏上方的 AI 输入框</strong><br />
      读网页时直接提问，可附截图或 TXT / Markdown；回复气泡可拖出主窗口。
      <a href="./docs/screenshots/09-erya.png"><img src="./docs/screenshots/09-erya.png" alt="网页阅读时通过地址栏上方的二丫输入框提问" width="100%" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>多工作区总览</strong><br />
      每个工作区一套独立的 Cookie 与存储，同一站点可多账号并存；卡片显示实时内存与网络。
      <a href="./docs/screenshots/02-workspaces.png"><img src="./docs/screenshots/02-workspaces.png" alt="工作区总览页：卡片与内存指标" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>双栏布局</strong><br />
      两个标签并排显示，各自独立活动页，标签可跨栏、跨工作区拖动移交。
      <a href="./docs/screenshots/11-split-panes.png"><img src="./docs/screenshots/11-split-panes.png" alt="双栏布局：左右两栏同时阅读两篇文章" width="100%" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>GenOffice 办公中心</strong><br />
      Markdown、Word、Excel、PPT、PDF、HTML 六种编辑器嵌入标签体系，直接打开本地文件。
      <a href="./docs/screenshots/13-genoffice.png"><img src="./docs/screenshots/13-genoffice.png" alt="GenOffice 文档主页：六种编辑器入口与最近文件" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>网页剪藏</strong><br />
      地址栏一键剪藏为 Markdown / MHTML / PDF / 截图，保存路径可配置。
      <a href="./docs/screenshots/12-clipper.png"><img src="./docs/screenshots/12-clipper.png" alt="剪藏面板：正文预览与保存格式" width="100%" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>速记：笔记、任务与画布</strong><br />
      三栏布局：笔记本与页面树、笔记 / 任务清单、可放便利贴与图片音视频的无限画布。
      <a href="./docs/screenshots/05-notebook-canvas.png"><img src="./docs/screenshots/05-notebook-canvas.png" alt="速记三栏：任务清单与包含便利贴、音视频、图片的画布" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>收藏夹面板</strong><br />
      独立子窗口承载的书签与历史面板，图标按访问自动缓存。
      <a href="./docs/screenshots/14-bookmarks.png"><img src="./docs/screenshots/14-bookmarks.png" alt="收藏夹面板：书签列表与历史记录" width="100%" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>原生 DevTools</strong><br />
      F12 打开完整的 Chromium DevTools 独立窗口（Win11 已验收，Win10 延期候补）。
      <a href="./docs/screenshots/15-devtools.png"><img src="./docs/screenshots/15-devtools.png" alt="原生 DevTools 独立窗口" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>下载与资源探索</strong><br />
      下载列表支持暂停、续传；资源列表可批量勾选网页图片、脚本等资源落盘。
      <a href="./docs/screenshots/16-downloads.png"><img src="./docs/screenshots/16-downloads.png" alt="下载面板：资源列表与下载列表" width="100%" /></a>
    </td>
  </tr>
</table>

<details>
<summary>更多界面：二丫设置、pi 工作台、DeepSeek Harness、邮箱、中转区</summary>

<table>
  <tr>
    <td width="50%">
      <strong>二丫设置</strong><br />
      模型提供商、本地记忆与已登记工具集中在一页配置；添加服务地址、密钥和模型后即可与二丫对话。
      <a href="./docs/screenshots/10-erya-settings.png"><img src="./docs/screenshots/10-erya-settings.png" alt="设置页的二丫分区：工具登记、模型提供商与记忆管理" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>Pi 编程工作台</strong><br />
      pi coding agent 的网页前端，由浏览器常驻托管服务提供，以普通标签打开（2026-11-15 截图，地址栏令牌已遮盖）。
      <a href="./docs/screenshots/03-pi-workbench.png"><img src="./docs/screenshots/03-pi-workbench.png" alt="pi 编程工作台" width="100%" /></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>DeepSeek Harness</strong><br />
      在浏览器标签内运行 DSH，管理会话、工作区与插件（2026-11-15 截图）。
      <a href="./docs/screenshots/04-deepseek-harness.png"><img src="./docs/screenshots/04-deepseek-harness.png" alt="DeepSeek Harness 会话界面" width="100%" /></a>
    </td>
    <td width="50%">
      <strong>多服务商邮箱</strong><br />
      IMAP / SMTP 与 OAuth 登录，收信、发信与正文翻译（2026-11-15 截图）。
      <a href="./docs/screenshots/07-mail.png"><img src="./docs/screenshots/07-mail.png" alt="邮箱连接页" width="100%" /></a>
    </td>
  </tr>
</table>

</details>

## 它能做什么

| 能力域            | 已交付                                                                                                    | 说明                                                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 浏览器基础        | 多窗口 · 多标签 · 地址栏补全 · 书签 / 历史 · 下载管理 · 双栏布局 · 会话恢复 · 系统托盘                    | 每个网页标签是一个独立的 `WebContentsView`；标签支持固定、冷冻与「一键释放」回收内存；关闭窗口后按原样恢复标签与工作区                                                               |
| 工作区            | 多工作区 · 无痕工作区 · 总览页                                                                            | Cookie / localStorage / IndexedDB / Service Worker 按工作区完全隔离，同一站点可多账号并存；无痕工作区关闭全部标签即失效                                                              |
| 二丫（项目主 AI） | 对话与任务模式 · 本地记忆 · 多提供商 · 笔记 / 任务 / 便签 / 日历 / 邮件 / 书签工具 · 网页只读观察与写操作 | 受控 Agent 运行时：模型只输出计划，宿主逐步审批后执行；任意 OpenAI 兼容提供商（含本地 Ollama），密钥走系统加密存储；四档权限、项目授权与逐次外发确认                                 |
| 外挂 Agent        | pi coding agent · DeepSeek Harness                                                                        | 随上游迭代，各自在独立进程与标签内运行；宿主只负责启动、鉴权、状态与退出回收，不参与其 AI 能力（[ADR-026](./docs/decisions/ADR-026-外挂AI模块接入边界.md)）                          |
| 办公与知识        | GenOffice 六编辑器 · 本地文件查看 / 编辑 · 速记 · 智能日历 · 邮箱 · 网页剪藏 · 网页翻译                   | Markdown / docx / xlsx / pptx / pdf / html 编辑器以独立视图嵌入标签体系；速记含笔记本、任务清单与无限画布；日历支持重复、提醒与备份恢复                                              |
| 开发者            | 原生 DevTools · 类型化 IPC · MV3 manifest 校验（未接线）                                                  | F12 打开完整 Chromium DevTools 独立窗口；扩展仅有 MV3 manifest 校验代码与 `chrome.*` 类型占位，**尚未接入加载**（[ADR-022](./docs/decisions/ADR-022-原生DevTools与专属调试增强.md)） |
| 数据与更新        | 备份与恢复 · 跨浏览器导入 · 自动更新 · 数据目录可配置 · 整屏截图 · Windows 文件关联                       | 备份包不含任何密钥；可导入 Chrome / Edge / Firefox 书签与部分浏览器的 Cookie；应用内自动更新优先国内镜像、GitHub 兜底                                                                |

模块编号（M1–M28）、进程归属与逐项状态的真源是 [04-模块全景](./docs/04-模块全景.md)；本表只描述用户视角的能力。

## 架构一图

![顽童浏览器进程与视图模型](./docs/architecture/overview.svg)

- **主进程是唯一真源**：标签、窗口、设置、权限与各业务模块的数据都由主进程持有，渲染层只画外壳并接收推送的镜像。
- **网页不碰宿主**：网页标签启用 sandbox + contextIsolation 且不注入 preload；所有跨进程调用经 zod schema 双向校验。
- **二丫是项目原生 AI**：外发确认、权限审批、工具执行与回执都在主进程内完成，模型调用走 OpenAI 兼容 HTTP（[ADR-028](./docs/decisions/ADR-028-二丫Agent运行时边界.md)）。
- **外部 Agent 各自隔离**：pi 运行在 `utilityProcess` 托管服务中，DeepSeek Harness 以便携 `node.exe` 子进程运行，崩溃不影响浏览器主体。

可点击查看每个模块、IPC 通道与关键链路的交互版见 [架构实装图](./docs/architecture/architecture.html)。

### 二丫如何执行一次任务

![二丫受控执行闭环](./docs/architecture/erya-loop.svg)

模型永远只负责「提议」：每一步都要经过外发确认与宿主审批，执行结果由独立验证器回读确认后才生成回执；重启后自动对账，未知结果只核查、不重放。

## 下载与安装

Windows x64 安装包（NSIS，支持覆盖升级，覆盖安装不会删除已有数据）：

| 渠道                  | 地址                                                             | 用途                     |
| --------------------- | ---------------------------------------------------------------- | ------------------------ |
| GitHub Releases（主） | <https://github.com/sgobiorodolfo170-ai/Urchin-Browser/releases> | 主发布源、自动更新兜底源 |
| AtomGit 国内镜像      | <https://atomgit.com/daichuanmu/Urchin-Browser/releases>         | 国内下载与自动更新优先源 |

- 稳定版与开发版（`vX.Y.Z-dev.NNN`）均双库发布；开发版在 GitHub 标记为 Pre-release，仅供体验与验证。
- 代码、Issue、Pull Request 以 GitHub 为唯一真源；AtomGit 为**只读代码镜像**，不提 Issue / PR。
- 应用内自动更新：国内网络优先查 AtomGit Release，失败或无更新时回退 GitHub Releases；开发版先查 dev 通道、无更新再查稳定通道。

## 快速开始

### 环境要求

- Node.js ≥ 22、pnpm ≥ 9
- Windows 10 / 11 x64（macOS / Linux 尚未支持）

### 安装依赖

```bash
pnpm install
```

### 构建并启动

```bash
pnpm build
pnpm start
```

`pnpm start` 以生产模式启动已构建产物，是日常验收路径。

### 热更新开发模式

渲染层由 Vite 提供，主进程与 preload 走构建产物，需开两个终端：

```bash
# 终端 1：渲染层 dev server（localhost:5173）
pnpm --filter @urchin/desktop dev

# 终端 2：构建主进程与 preload（改动后重跑），再拉起 Electron（开发态自动连接 Vite）
pnpm --filter @urchin/desktop build:main
pnpm --filter @urchin/desktop build:preload
pnpm --filter @urchin/desktop dev:electron
```

GenOffice 编辑器依赖的嵌入产物不入库：首次运行如需在开发实例里使用编辑器，先执行 `pnpm genoffice:build`（耗时较长，产物缺失时自动回落到内置查看器）。

### 打包 Windows 安装包

```bash
pnpm package:win
```

产出位于 `apps/desktop/release-v24/`（NSIS 安装包 + win-unpacked 目录）。

## 开发命令

| 命令                        | 说明                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`                  | 仅启动渲染层 Vite dev server（完整开发模式见上节）                                        |
| `pnpm build`                | 构建 main / preload / renderer / pi-web                                                   |
| `pnpm start`                | 生产模式启动已构建产物                                                                    |
| `pnpm verify`               | 可选全链验证，由模型按风险决定是否运行（组成真源：根 `package.json` 的 `scripts.verify`） |
| `pnpm typecheck`            | 全工作区 TypeScript 类型检查                                                              |
| `pnpm lint` / `pnpm format` | ESLint 检查 / Prettier 格式化                                                             |
| `pnpm test:coverage`        | 单元测试 + 覆盖率报告                                                                     |
| `pnpm e2e`                  | Playwright E2E 全量（CI 入口；本地由模型判断是否需要全量）                                |
| `pnpm e2e:select`           | 本地按需选择 E2E 用例                                                                     |
| `pnpm check:docs`           | 文档漂移与索引完整性门禁                                                                  |
| `pnpm check:erya-actions`   | 二丫动作清单与 RPC 基线一致性                                                             |
| `pnpm genoffice:build`      | 重建 GenOffice 编辑器嵌入产物                                                             |
| `pnpm package:win`          | 打包 Windows 安装包                                                                       |

## 质量与已知边界

- 单元测试、E2E 用例清单、覆盖率阶梯与内存回归线各有真源，不在本页复述易漂移的数字：覆盖率门槛见 [03-技术栈 §4](./docs/03-技术栈.md)，E2E 清单见 `apps/desktop/tests/e2e/manifest.json`，内存回归线见 [ADR-019](./docs/decisions/ADR-019-内存回归线环境分线.md)，逐版本验收记录见 [CHANGELOG.md](./CHANGELOG.md)。
- 安全基线（[ADR-025](./docs/decisions/ADR-025-Electron安全校验基线.md)）仍在补齐：站点权限询问弹窗、IPC 调用方统一校验、证书错误处理与导航锁已登记待实施，当前网页请求摄像头 / 麦克风会被静默批准。
- 扩展兼容目前只有 MV3 manifest 校验代码与 `chrome.*` 类型占位，**扩展尚未实际加载**（`ExtensionLoader` 无调用方、未接入 `session.loadExtension`，见 [架构偏差清单 G-16](./docs/architecture/架构偏差清单.md)）；安装包尚未配置代码签名；macOS / Linux 未支持。待办与滞留事项统一登记在 [备忘录](./docs/备忘录.md)。

## 文档

完整设计文档体系位于 [`docs/`](./docs/文档索引.md)，覆盖：

- 产品定位与决策记录（[01](./docs/01-愿景与定位.md)）
- 架构与进程模型（[02](./docs/02-架构设计.md)）
- 技术栈与覆盖率门槛（[03](./docs/03-技术栈.md)）
- 模块全景与范围（清单与编号真源：[04](./docs/04-模块全景.md)）
- 接口契约 A-L（清单与状态真源：[文档索引 §接口契约](./docs/文档索引.md)）
- 决策留痕（ADR 清单与计数口径真源：[决策索引](./docs/decisions/决策索引.md)）
- 二丫产品、架构与全能力接入设计（[erya(二丫)/](<./docs/erya(二丫)/00-二丫AI助手开发准备总览.md>)）

## 开发规范

项目根目录的 `AGENTS.md` 是 AI Agent 全流程开发规范，项目级适配已于 2026-07-29 生效（量化门槛 / 工具名 / 流程裁剪，适配留痕见其「项目适配说明区」）。测试覆盖率门槛的单一真源为 [docs/03-技术栈 §4](./docs/03-技术栈.md)。

## License

详见 [LICENSE](./LICENSE)。
