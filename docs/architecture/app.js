const A = (window.__ARCH__ = {});

A.main = [
  {
    id: 'windows', k: 'M1', n: '窗口生命周期',
    t: 'windows/ · 多窗口与状态记忆',
    d: ['创建/销毁 BrowserWindow，记忆窗口尺寸与位置，托盘驻留开关。'],
    u: ['关闭窗口前先保存会话，再清标签（防空集合覆盖会话的既有缺陷修复）', '托盘驻留时进程全保留，不进入退出清理'],
    c: 'src/main/windows/, lifecycle/window-session.ts',
  },
  {
    id: 'tabs', k: 'M2·M3', n: '标签与导航',
    t: 'tabs/ · 3,213 行，浏览器核心',
    d: ['每个标签持有一个 WebContentsView，经 contentView.addChildView 挂载；单栏是双栏的特例。'],
    u: ['活动标签按 windowId:paneId 分键维护，每栏各一套', 'remove() 先摘集合再销毁，destroyed 事件自愈摘除（僵尸标签根因修复）', '外部网页视图绝不注入 preload（固化教训）'],
    c: 'src/main/tabs/tab-manager.ts, create-browser-view.ts, view-integration.ts',
  },
  {
    id: 'workspaces', k: 'TP7', n: '工作区',
    t: 'workspaces/ · 会话隔离',
    d: ['每个标签带 workspaceId；非默认工作区用 persist: 分区，Cookie 与存储完全隔离。'],
    u: ['无痕工作区单独 ID，快捷键跳过', '分区损坏可隔离/恢复（partitions.quarantine / restore）'],
    c: 'src/main/workspaces/, shared/pane-layout.ts',
  },
  {
    id: 'storage', k: 'M8', n: '存储层',
    t: 'storage/ · 4,285 行',
    d: ['better-sqlite3 同步 API + safeStorage（Windows DPAPI）加密密钥。'],
    u: ['多库划分：主库 / pi 库 / 二丫 erya.db', '迁移带版本号，二丫日志另起 worker 线程'],
    c: 'src/main/storage/, erya/journal-worker.ts',
  },
  {
    id: 'settings', k: 'M7', n: '设置',
    t: 'settings/ · 主进程为源',
    d: ['分层默认值 + 用户覆盖，主进程持有真源，渲染层订阅变更。'],
    u: ['内部页状态复用 settings 键（notebook.state / transit.items）', '写入后广播，多窗口同步'],
    c: 'src/main/settings/',
  },
  {
    id: 'bookmarks', k: 'M5', n: '书签',
    t: 'bookmarks/ · CRUD + 文件夹',
    d: ['内存索引 + SQLite 持久化，收藏夹面板为独立子窗口入口。'],
    u: ['面板独立打包 panel.html，不加载主 App 重依赖', '图标走主进程 favicon 缓存', 'React 浮层盖不住网页视图，面板必须是独立 BrowserWindow'],
    c: 'src/main/bookmarks/, panel/bookmark-panel.ts, renderer/panel/',
  },
  {
    id: 'history', k: 'M6', n: '历史',
    t: 'history/ · 访问记录',
    d: ['按域名/时间查询，隐私模式跳过记录。'],
    u: ['与地址栏补全共用（v0.1 仅历史匹配）'],
    c: 'src/main/history/',
  },
  {
    id: 'downloads', k: 'M23', n: '下载',
    t: 'downloads/ · will-download 接管',
    d: ['进度、暂停/取消、打开目录；普通链接直接落下载目录，Blob 保持分类。'],
    u: ['下载生命周期是手写状态机（XState 未引入）', '资源探索支持批量套图与秒级时间戳命名'],
    c: 'src/main/downloads/',
  },
  {
    id: 'mail', k: 'M25', n: '邮箱',
    t: 'mail/ · 引擎在主进程',
    d: ['IMAP 收信 + SMTP 发信 + MIME 解析，UI 在渲染进程，存储复用 M8 的 mail_* 表。'],
    u: ['全 MIT 依赖：imapflow / nodemailer / postal-mime', '正文经 urchin://mail-content/<token> 提供，不直塞 DOM'],
    c: 'src/main/mail/, renderer/mail/',
  },
  {
    id: 'calendar', k: 'M28', n: '智能日历',
    t: 'calendar/ · 本地优先',
    d: ['月/周/日视图、事件 CRUD、重复与例外、持久提醒、备份恢复。'],
    u: ['Main CalendarService 经 M17 typed IPC 访问主库，migration 5/6', '半开区间、跨天、时区、冲突检测、软删除与审计', 'AI 只导出预备契约，不接占位助手'],
    c: 'src/main/calendar/, contracts/L-智能日历.md',
  },
  {
    id: 'translate', k: 'M24', n: '网页翻译',
    t: 'translate/ · 2,251 行',
    d: ['谷歌/微软免费双引擎互为兜底，整页替换与恢复、划词翻译。'],
    u: ['executeJavaScript 注入路线', '自动翻译 opt-in 默认关闭'],
    c: 'src/main/translate/',
  },
];
A.main.push(
  {
    id: 'clipper', k: 'M26', n: '剪藏',
    t: 'clipper/ · Defuddle 抽取',
    d: ['地址栏剪藏面板，Markdown / MHTML / PDF / 截图四种格式。'],
    u: ['默认存 documents/clipper，路径可配置', '自动解除前端复制限制', 'MHTML 只读查看器 + 单实例真实文件路由'],
    c: 'src/main/clipper/',
  },
  {
    id: 'files', k: 'M27·', n: '文件查看/编辑',
    t: 'files/ · 阅读优先',
    d: ['打开入口四个：侧栏 / Ctrl+O / 拖放 / 地址栏路径。'],
    u: ['外部入口默认落本查看器，仅 docx/pptx/xlsx 直进 GenOffice（ADR-021）', '渲染通道由 shared/file-routing.ts 单点决定', '草稿自动保存与清理'],
    c: 'src/main/files/, shared/file-routing.ts',
  },
  {
    id: 'genoffice', k: 'GF1-6', n: 'GenOffice 融合',
    t: 'genoffice/ · WebContentsView 混挂',
    d: ['md/pdf/html/docx/pptx/xlsx 六编辑器以 WebContentsView 嵌入标签体系。'],
    u: ['宿主运行时加载自包含嵌入包 @genoffice/urchin-embed', '不 import vendor 依赖树，pnpm genoffice:build 重建产物', 'GenOffice 旧剪贴板 API 是 Electron 升级硬阻塞'],
    c: 'src/main/genoffice/, vendor/genoffice/',
  },
  {
    id: 'devtools', k: 'M15', n: 'DevTools',
    t: 'devtools/ · 原生独立窗口',
    d: ['CDP 采集 + 检视面板（网络 / 控制台 / 求值）。'],
    u: ['一期已验收（P0·Win11），Win10 延期候补', '关闭显式等待工具 webContents 销毁，owner 窗口关闭时清理全部标签'],
    c: 'src/main/devtools/, renderer/devtools/',
  },
  {
    id: 'update', k: 'M20', n: '自动更新',
    t: 'update/ · electron-updater 双通道',
    d: ['dev 预发布与 stable 两段检查，blockmap 差分，手动确认安装。'],
    u: ['国内优先 AtomGit、GitHub 兜底，locale/时区判定', '版本号从 CHANGELOG 表尾派生并做 stable 基线门禁', '签名校验随代码签名留到 v0.4'],
    c: 'src/main/update/, scripts/build-version.mjs',
  },
  {
    id: 'extension', k: 'M9·M10', n: '扩展兼容',
    t: 'extensions/ · MV3 manifest 校验（未接线）',
    d: ['仅有 MV3 manifest 解析与权限白名单校验；未接入 session.loadExtension，扩展不会实际加载。'],
    u: ['ExtensionLoader 无任何调用方，目录加载 / 生命周期 / 独立 webContents 均未发生', 'chrome.* 兼容层仅有类型占位（packages/chrome-types），无运行时实现'],
    c: 'src/main/extensions/, packages/chrome-types/',
  },
  {
    id: 'protocol', k: '—', n: '自定义协议',
    t: 'protocol/ · 单 scheme 多路由',
    d: ['urchin:// 由主进程 protocol.handle 统一路由，GenOffice 另用 genoffice-app://。'],
    u: ['registerSchemesAsPrivileged 每进程只允许调用一次，必须先于 whenReady', '路由：newtab/settings/mail/notebook/file-viewer/capture-overlay/zoom/pi-*/transit-drag 等'],
    c: 'src/main/protocol/index.ts',
  },
  {
    id: 'ipc', k: 'M17', n: 'IPC 路由',
    t: 'packages/ipc-contract · 4,499 行',
    d: ['zod schema 单一真源，registerHandler / typedInvoke 双向校验。'],
    u: [
      '187 条通道（ipcSchema 显式 173 + 日历 14）、26 个域（按通道首段前缀分组）；另有 6 条契约层外裸 ipcMain.handle 通道未纳入计数（偏差 G-18）',
      '2026-12-08：悬浮球机制删除，移除 6 条通道（ui.statusbar.ball.* 5 条 + ui.statusbar.collapse）；新增 ui.statusbar.anchors（弹窗按钮锚点上报）与 ui.workspace.maintenanceMenu（工作区图标右键维护菜单）',
      '2026-12-09：新增 file.resourceToken（file-resource 协议令牌闸门，修空 Referer 可被 referrerpolicy=no-referrer 绕过）',
      '2026-12-09：新增 file.image.read / file.image.write / file.image.saveAs（查看器内图片编辑器：读 base64 / 覆盖写回 / 另存为）',
      '2026-12-10：新增 phone-link 域 5 条通道（手机扫码互传：start / stop / status / pickFiles / fileAction）',
      'preload 只暴露 typedInvoke，不给 ipcRenderer',
      '通道漂移由类型系统 + 运行时 parse 双重拦截',
    ],
    c: 'packages/ipc-contract/src/',
  },
  {
    id: 'erya', k: '二丫', n: '原生 AI 助手',
    t: 'erya/ · 9,921 行 / 42 模块',
    d: ['对话、任务、策略与授权、记忆、笔记/便利贴/画布、日历、邮件多域工具。'],
    u: ['单通道 erya.preview 用 action 判别式联合承载 36 个动作', '日志落 worker_threads（erya-journal-worker）', '出站内容逐次确认，工具执行走域适配器 + 独立结果验证器'],
    c: 'src/main/erya/, shared/erya-*.ts',
  },
  {
    id: 'pihost', k: 'pi', n: 'pi 托管服务',
    t: 'pi-web-host/ · 63,445 行',
    d: ['utilityProcess 拉起自研服务：HTTP 静态 + /ws，随机端口 + 32 字节 token。'],
    u: ['以普通网页标签打开，与浏览器主体隔离', '服务常驻，点 pi 直接开聊天页（ADR-015）', 'Agent 桥接 @earendil-works/pi-coding-agent 1.4.0'],
    c: 'packages/pi-web-host/, src/main/pi-web-host/',
  },
  {
    id: 'dsh', k: 'dsh', n: 'DeepSeek Harness',
    t: 'deepseek-harness/ · 便携 node.exe',
    d: ['直启 dsh web 子命令，捕获 stdout 解析认证 URL，关标签即停。'],
    u: ['必须用便携 node.exe：dsh 依赖原生 addon，拒绝 Electron V8', '版本三源一致由 pnpm check:dsh（G17）门禁', 'vendor 树不在版本控制内，pnpm sync:dsh 拉取'],
    c: 'src/main/deepseek-harness/',
  },
  {
    id: 'screenshot', k: '—', n: '截图 / 地址栏 / 缩放',
    t: 'screenshots/ status-bar/ zoom/',
    d: ['整屏框选截图、标题栏地址栏（独立透明子窗口，悬浮于主窗口自绘标题栏带之上）、每 webContents 独立 zoomFactor。'],
    u: [
      '地址栏卡片高 = 标题栏高 40px，水平 3/5 中区宽居中；建议 / toast / 页内查找面板向下展开',
      '收藏夹 / 剪藏 / 下载弹窗跟随地址栏对应按钮下方（ui.statusbar.anchors 上报按钮矩形，无锚点回退旧几何）',
      '二丫模式窗口铺满「标题栏带 + 网页区」，地址栏仍在标题栏，输入区弹窗位置不随地址栏变化',
      '地址栏子窗口只加载 StatusBarRoot 轻量 chunk，降低悬浮层内存',
      '缩放范围 25%-500%',
    ],
    c: 'src/main/screenshots/, status-bar/, zoom/',
  },
  {
    id: 'interaction', k: '—', n: '右键菜单 / 中转拖拽',
    t: 'context-menu/ transit/ · 无 preload 注入',
    d: ['原生右键菜单（复制/粘贴/保存网页/加入中转区）与页面拖拽入中转区，二者写同一份数据。'],
    u: ['popup 坐标须按 BrowserView 偏移补偿，否则偏左约 44px（左侧栏宽度）', '「加入中转区」经 addToTransit 可选注入，未注入则该项不出现', 'savePage 直接写 saved-pages/，不触发 will-download、不接 DownloadManager'],
    c: 'src/main/context-menu/, transit/',
  },
  {
    id: 'favicons', k: '—', n: '网站图标缓存',
    t: 'favicons/ · 双校验 + 哈希落盘',
    d: ['主进程按标签工作区 session 拉取图标，魔数校验后以源 URL 的 SHA-256 落盘，经 urchin://favicon/<hash> 供标签栏/书签/历史共用。'],
    u: ['显式拒绝 SVG：特权协议下远程 SVG 作顶层文档可执行脚本', '渲染层直连远程图标会落默认 session，工作区 Cookie 失效', '上限 1 MiB / 8s；失败返回 undefined 由 UI 回退占位图'],
    c: 'src/main/favicons/',
  },
  {
    id: 'runtime', k: '—', n: '运行时与兼容层',
    t: 'runtime/ stubs/ polyfills/ · 加载期兜底',
    d: ['便携 node.exe 路径解析与可运行性探测；undici 顶层加载缺失的桩与垫片。'],
    u: ['存在≠可运行：必须 spawn node.exe --version（5s 超时）', 'runtime.portableNode 无状态不缓存，如实反映当前机器', 'Electron 43 已内置 node:sqlite / markAsUncloneable，桩与垫片保留但正常路径不生效'],
    c: 'src/main/runtime/, stubs/, polyfills/',
  }
);
A.bus = [
  { n: 'ipcMain.handle', s: 'RPC · 双向 zod' },
  { n: 'MessagePort', s: '流式 token 直通' },
  { n: 'utilityProcess.fork', s: '进程隔离' },
  { n: 'webContents.send', s: '单向事件推送' },
];

A.procs = [
  {
    id: 'renderer', n: 'Renderer', pkg: 'apps/desktop/src/renderer',
    d: ['只渲染外壳：侧栏、标签条、自绘标题栏、各内部页；地址栏是独立子窗口。网页本体是原生视图，不在这里。'],
    u: ['99 个 tsx 文件', '状态用 useState + window.urchin.on 订阅主进程推送的镜像', '主窗口外还有 5 个独立子窗口入口（4 个按 ?view= 分流 + panel.html）'],
    tag: '崩溃只影响该窗口',
  },
  {
    id: 'piweb', n: 'pi-web-host', pkg: 'packages/pi-web-host',
    d: ['自研托管服务：内建 HTTP 静态服务 + /ws，Token 鉴权后回写 HttpOnly Cookie。'],
    u: ['127.0.0.1 随机端口，token 由服务端每次启动生成', '前端 apps/pi-web 由它托管，浏览器以普通标签访问', '数据落 userData/pi/self-host'],
    tag: '常驻 · 崩溃可重启',
  },
];

A.subwindows = [
  { id: 'statusbar', n: '标题栏地址栏', q: '?view=statusbar' },
  { id: 'clipperwin', n: '剪藏面板', q: '?view=clipper' },
  { id: 'translatecard', n: '翻译卡', q: '?view=translate-card' },
  { id: 'eryabubble', n: '二丫气泡', q: '?view=erya-assistant' },
  { id: 'panelwin', n: '收藏夹面板', q: 'panel.html' },
];

A.flows = [
  {
    n: '打开一个网址', desc: 'React 外壳 → 主进程 → 原生视图',
    s: [
      '地址栏提交，渲染层走 preload 的 <b>typedInvoke</b>（不直接接触 ipcRenderer）',
      '<b>tab.create</b> / <b>tab.loadUrl</b> 的 req 经 zod parse，不合规立即 reject',
      'TabManager 创建 <b>WebContentsView</b>（sandbox + contextIsolation + 无 preload）',
      'view-integration 按栏位算 bounds，经 <b>contentView.addChildView</b> 挂载到窗口',
      'res 再经 zod parse 回渲染层；同时 <b>webContents.send(\'tab:event\')</b> 广播状态',
      '渲染层用返回的快照覆盖本地镜像，React 重绘标签条与地址栏',
    ],
  },
  {
    n: '二丫发起一次对话', desc: '单通道判别式联合，36 个动作',
    s: [
      '气泡窗口发 <b>erya.preview</b>，action = <b>chat.send</b>',
      '主进程 <b>EryaOutboundGate</b> 逐次确认精确外发内容（不默认授予工具权限）',
      '<b>EryaChatSession</b> 组系统提示 + 上下文（页面/笔记/任务/日历按需选取）',
      '模型调用经 <b>network-model</b> 适配器，出站前过 <b>outbound-safety</b> 校验',
      '工具调用走 <b>域适配器</b>（bookmark / note / task / calendar / mail / canvas）',
      '写操作由 <b>独立结果验证器</b>回读确认，再落 <b>worker 线程</b>的 erya.db 日志',
    ],
  },
  {
    n: 'pi 对话页', desc: '独立进程 + 普通标签',
    s: [
      '点左栏 pi 图标 → <b>pihost.launch</b>（幂等，已运行则复用）',
      '主进程 <b>utilityProcess.fork</b> 拉起 <b>dist/main/pi-web-host.js</b>',
      'host 生成 32 字节 token，stdout 输出 <b>pi-web-host ready: http://127.0.0.1:&lt;port&gt;/?token=…</b>',
      '主进程正则捕获 URL（含 chunk 截断防护），返回给渲染层',
      '以 <b>tab.create</b> 打开该 URL —— 就是普通网页标签，与浏览器主体隔离',
      '首个有效请求回写 HttpOnly Cookie；后续 HTTP 与 WS upgrade 均校验',
    ],
  },
  {
    n: '双栏布局', desc: '每栏独立活动标签',
    s: [
      '渲染层调 <b>ui.splitLayout.set</b>（enabled + ratio）',
      '主进程按 <b>windowId:paneId</b> 维护每栏活动标签',
      '两个 WebContentsView 同时挂在同一窗口的 contentView 上',
      '分隔条宽度 <b>SPLIT_DIVIDER_WIDTH = 8</b> 由 shared/pane-layout.ts 共用，主进程算 bounds 与渲染层画线同源',
      '点击栏内任意处 → 焦点栏切换；单例功能（如查找）跟随焦点栏',
    ],
  },
  {
    n: '关闭标签（僵尸标签加固）', desc: '一条已被真实缺陷验证过的路径',
    s: [
      '渲染层 <b>tab.close</b> → TabManager.remove()',
      '先 <b>isDestroyed</b> 判定 + try/catch，销毁成败都要完成清理',
      '<b>先摘集合再销毁</b>：避免 destroy() 同步派发 destroyed 时自愈监听重入导致二次 removed',
      '<b>wc.on(\'destroyed\')</b> 自愈摘除，任何来源的销毁都收敛为正常 removed（幂等守卫）',
      '<b>saveWindowSession</b> 经 <b>isTabAlive()</b> 过滤僵尸记录，防固化进会话',
      '失败补 toast，消除静默失败',
    ],
  },
  {
    n: '自动更新', desc: '双通道 + 双源',
    s: [
      '启动后按通道检查：dev 先查 dev.yml，无更新再查 latest；stable 只查 latest',
      '<b>build-version.mjs</b> 从 CHANGELOG 表尾派生 channel / releaseType',
      '打包后校验 exe + blockmap + 对应 yml，拒绝另一通道的 yml',
      '国内（locale/时区判定）优先 <b>AtomGit</b>，失败自动回退 GitHub',
      'blockmap 差分下载 → 手动确认 → 安装',
    ],
  },
];
A.stack = [
  {
    n: '核心选型', rows: [
      ['Electron', '43.8.8', 'Chromium 150.0.7871.250 / Node 24.22；目标 45.2.3，受 GenOffice 旧剪贴板 API 阻塞'],
      ['React', '18.3.1', '只渲染外壳，网页走原生视图'],
      ['TypeScript', '5.9.3', 'strict 模式'],
      ['zod', '3.25.76', 'IPC / Provider / 持久化契约基石'],
      ['Vite', '5.4.21', 'main / preload / renderer / pi-web 四目标构建'],
      ['electron-builder', '26.18.0', 'NSIS，仅 Windows x64'],
      ['better-sqlite3', '13.1.1', '主进程同步 SQLite'],
      ['Vitest', '2.1.9', '单测，274 个文件'],
      ['Playwright', '1.65.0', 'E2E，40 条 spec'],
      ['Tailwind CSS', '3.4.19', '无重型组件库'],
    ],
  },
  {
    n: '内置 / 融合', rows: [
      ['pi coding agent', '1.4.0', 'vendor/pi 源码内置，vite 别名直打 TS'],
      ['DeepSeek Harness', '0.2.2-rc.2', 'vendor 不在版本控制内，pnpm sync:dsh 拉取'],
      ['GenOffice', '固定 commit', 'vendor/genoffice 镜像 5942 文件 + 补丁清单'],
      ['imapflow / nodemailer / postal-mime', '—', '邮箱，全 MIT'],
      ['defuddle + turndown', '—', '剪藏正文抽取与 Markdown 转换'],
      ['node-pty / ssh2', '1.1.0 / 1.17.0', 'pi 运行时原生依赖'],
      ['marked', '18.0.5', '本地文件 Markdown 渲染'],
    ],
  },
  {
    n: '工程门禁', rows: [
      ['pnpm workspace', '9.12', 'apps/* + packages/* + vendor/pi/packages/*'],
      ['ESLint', '9.12', 'flat config'],
      ['Prettier', '3.3', '全仓格式统一'],
      ['Husky + lint-staged', '9.1 / 15.2', 'pre-commit 只跑 lint + format'],
      ['commitlint', '19.5', 'Conventional Commits'],
      ['tsup', '8.5.1', '仅用于 ipc-contract 的 build:dts'],
    ],
  },
];

A.gaps = [
  {
    sev: 'high', n: 'Zustand 实际未安装',
    doc: 'docs/03-技术栈 T3：「Zustand ^5 作主全局状态」，决策索引同口径，§6 还写着「Zustand transient updates 示例已落地」',
    real: 'apps/desktop 与全仓源码 zustand 引用数为 0；依赖已于 e1259876（dev.23「清理死依赖」）删除，pnpm-lock.yaml 无此包',
    fix: '✅ 2026-12-09：13 份文档按「主进程唯一真源 + 渲染层 useState 镜像 + settings 键持久化」收口（03 T3/§6、决策索引 T3/TP2、00、02、07、契约 B/D/E/G、新模块接入约束声明、AGENTS §六、邮箱规划、日历方案）；契约代码块保留为设计期示意并加实装注记。是否引入 Zustand 另行立项评估',
    c: 'src/renderer/App.tsx:637 · git show e1259876',
  },
  {
    sev: 'high', n: '@mozilla/readability 从未引入',
    doc: 'docs/03-技术栈 §2：「页面正文抽取 @mozilla/readability · M14 demo 必须」',
    real: 'extractor.ts 顶部明确写「暂不引入 @mozilla/readability」，实际走 DOM 简化抽取（extraction_method: dom-simplified）；lockfile 无该包',
    fix: '✅ 2026-12-08：docs/03 §2 已改「无依赖，走 DOM 简化抽取」并注明与契约 F 实装注记一致',
    c: 'src/main/page-context/extractor.ts:14',
  },
  {
    sev: 'high', n: 'Tiptap 依赖已不存在',
    doc: 'docs/03-技术栈 §2：保留「@tiptap/react@2 + starter-kit + extension-link + tiptap-markdown 作保底」',
    real: 'desktop package.json 与 lockfile 均无 tiptap；renderer/files/editor 只有 PlainTextEditor.tsx，源码 tiptap 引用 0',
    fix: '✅ 2026-12-08：docs/03 §2 已改为「无依赖 / 已退役（由 GenOffice 编辑器承载）」，保留历史选型说明',
    c: 'apps/desktop/src/renderer/files/editor/',
  },
  {
    sev: 'high', n: 'M13 AI Side Panel 已退役，文档仍列',
    doc: 'docs/04 模块表 M13 标「✓（demo）」；docs/03 目录树仍列 packages/ai-extension 与 packages/summary-agent',
    real: '两个包目录均不存在；AI助手与pi切割整改报告记录「包已删」，tsconfig 别名同步移除',
    fix: '✅ 2026-12-08：docs/03 §3 目录树已删 ai-extension / summary-agent 两行，并校正为实际 5 个包（含 pi-web-host）；04 模块表 M13 已改「已退役」（2026-10-30 切割）',
    c: 'docs/archive/AI助手与pi切割整改-报告-2026-11-01.md:48',
  },
  {
    sev: 'mid', n: 'Orchestrator 归属描述三种口径（文档侧已收口）',
    doc: 'docs/02 进程图画成独立 utility 进程；docs/04 模块表写「所在进程 = utility」；docs/03 §3 注说在主进程目录',
    real: 'new Orchestrator(...) 在 main/index.ts:1123 主进程内实例化；ai.* 通道数 0，ensureProviderLoaded 无外部调用方，仅剩实例化与退出清理',
    fix: '✅ 2026-12-02：04 M11 改「main（Provider 子进程 utility）／预留」+ 实装口径；02 §1.2 加偏差注记。✅ 2026-12-03：ADR-027 决定 M11 / M12 退役，04 / README / 契约 A、I 已同步。✅ 2026-12-03 代码清理完成：orchestrator 目录、两个契约包、build:provider、首启复制步骤与 provider:event 通道全部删除，本图 orchestrator 与 Provider 子进程节点同步移除',
    c: 'docs/decisions/ADR-027-M11编排器退役.md',
  },
  {
    sev: 'mid', n: 'packages/browser-host 空目录',
    doc: 'docs/03 目录树：「browser-host/ · Host API 契约接口」',
    real: '目录存在但 src/ 为空，未被 git 跟踪，全仓无 @urchin/browser-host 引用',
    fix: '删除该行（目录可一并清理）',
    c: 'packages/browser-host/',
  },
  {
    sev: 'mid', n: '主进程空目录 ai/',
    doc: 'docs/03 目录树：「main/ai/ · M11 AI IPC handlers / pi agent 工厂与事件桥」',
    real: 'apps/desktop/src/main/ai/ 为空且未被 git 跟踪（切割后残留）',
    fix: '删除该行，目录清理',
    c: 'apps/desktop/src/main/ai/',
  },
  {
    sev: 'mid', n: '覆盖率门槛落后版本阶梯两个版本',
    doc: 'docs/03 §4.1 阶梯：v0.1 ≥60% → v0.2 ≥65% → v0.3 ≥70% → v0.4 ≥75% → v1.0 ≥80%',
    real: 'apps/desktop/vitest.config.ts 的 thresholds 四维仍是 65，注释也仍写「门槛取 v0.2 阶梯值」——当前版本按阶梯应为 ≥75%，实际允许 10pp 退化而不阻断',
    fix: '先跑全量 pnpm test:coverage 取真实值，再决定抬 thresholds 到 75 还是补测试；两者必须成对修改（03 §4.1 与 vitest.config.ts）',
    c: 'apps/desktop/vitest.config.ts:54',
  },
  {
    sev: 'low', n: '测试文件数 120 已过时',
    doc: 'docs/03 §4.1 采集完整性前提：「apps/desktop 共 120 个测试文件，看 Test Files 是否为 120」',
    real: '现为 274 个 test 文件（含 50 个 .test.tsx）；判断基准应更新，否则采集不全时可能误判为通过',
    fix: '改为「以 vitest 实际收集数为准，与 274 数量级对齐」，或直接删掉具体数字只留判断方法',
    c: 'apps/desktop/tests/',
  },
  {
    sev: 'low', n: 'Electron 补丁号文档内漂移',
    doc: 'docs/03 §1 注写「43 线补丁升至 43.8.7」；ADR-017 表内「项目当前 43.8.0」',
    real: 'package.json ^43.8.7，lockfile 与安装版本均为 43.8.8',
    fix: '按事实登记表 F12 的约定，03 只记选型策略不复述补丁号；ADR-017 的「项目当前」改为引用 package.json',
    c: 'pnpm-lock.yaml:6741 · docs/事实登记表.md F12',
  },
  {
    sev: 'low', n: 'README 稳定版号落后',
    doc: 'README 首段：「本行更新于 2026-11-18，当前稳定版 v0.3.0」',
    real: 'v0.3.0 确实是最近 stable（2026-11-18），但代码已到 v0.4.0-dev.354（2026-12-02），dev 迭代 354 轮未在 README 体现',
    fix: '补一句「当前开发线 v0.4.0-dev」，或改为只引用 CHANGELOG 不给具体号',
    c: 'CHANGELOG.md 表尾',
  },
  {
    sev: 'high', n: '安全基线缺口未登记（G-13，已由 ADR-025 承接）',
    doc: 'docs/02 §4 安全边界只列渲染进程 / 扩展 / Provider / API Key；契约 B §4 把权限校验写成已有设计',
    real: '全仓无 setPermissionRequestHandler / setPermissionCheckHandler（媒体权限静默批准）、无 certificate-error 处理、主窗口无 will-navigate 锁；electron-builder.yml 无 electronFuses；安装包无签名',
    fix: '✅ 2026-12-03 决策：ADR-025 SE1–SE4；风险登记 05 §5。实施待排期（SE2 站点权限弹窗 → SE1 IPC 校验 → SE3 证书与导航；SE4 Fuses 以 pi-server 改用独立 node.exe 为前置）',
    c: 'packages/ipc-contract/src/server.ts · apps/desktop/electron-builder.yml · docs/decisions/ADR-025-Electron安全校验基线.md',
  },
  {
    sev: 'mid', n: '契约 B §4 权限校验从未实现（G-12）',
    doc: '契约 B §4 registerHandler 伪码含 requirePermission 与 ctx.permissions',
    real: '实装 registerHandler 对 event 直接 void，无来源 / 权限校验；仅日历 authorize、二丫身份校验、tab.transferToPane 主框架校验各自实现，无覆盖清单',
    fix: '✅ 2026-12-03：契约 B §4 加「设计期方案、从未实现」注记；统一默认校验见 ADR-025 SE1（待实施）',
    c: 'packages/ipc-contract/src/server.ts · docs/contracts/B-进程间通信协议.md',
  },
  {
    sev: 'mid', n: 'README 把 M11 / M12 写成完整交付（G-15，已修正）',
    doc: 'README 模块表：M11「完整（per-provider 子进程隔离…）」、M12「完整契约 v1」；架构亮点「per-provider 强隔离」',
    real: 'M11 从未加载过 Provider（ensureProviderLoaded 无调用方），且已决定退役（ADR-027）',
    fix: '✅ 2026-12-03：README 改「已退役」，架构亮点改为「AI 架构（二丫为主 AI、pi / dsh 为外挂）」与「多提供商」',
    c: 'README.md',
  },
  {
    sev: 'low', n: '网页标签视图类型口径残留（G-14，已修正）',
    doc: 'README M2「BrowserView + WebContentsView 混挂」；create-browser-view.ts 头注释「BrowserView 工厂」；契约 D §2 代码示意通篇 BrowserView',
    real: '2026-11-23 双栏布局起网页标签统一为 WebContentsView（create-browser-view.ts 实际 import）',
    fix: '✅ 2026-12-03：README 与头注释已更正，契约 D §2 加实装注记、代码示意保留为设计史，决策索引 TP1 标历史决策；残余 ipc-schema.ts 注释措辞随下次改动更正',
    c: 'apps/desktop/src/main/tabs/create-browser-view.ts · docs/contracts/D-标签管理.md',
  },
];
A.ipc = {
  ui: ['ui.find.close','ui.find.open','ui.find.query','ui.layout.setState','ui.panel.close','ui.panel.getPickerContext','ui.panel.saveBookmarkPicker','ui.panel.toggle','ui.pointer.centerInSidebar','ui.sessionLayout.get','ui.sessionLayout.set','ui.splitLayout.get','ui.splitLayout.set','ui.statusbar.action','ui.statusbar.anchors','ui.statusbar.getState','ui.statusbar.setExpanded','ui.statusbar.sync','ui.theme.set','ui.window.dragBy','ui.workspace.maintenanceMenu'],
  tab: ['tab.captureThumbnail','tab.close','tab.create','tab.detachDrag.cancel','tab.detachDrag.start','tab.getPageBackground','tab.goBack','tab.goForward','tab.list','tab.loadUrl','tab.maintenance','tab.moveToPane','tab.moveToWorkspace','tab.reload','tab.reorder','tab.setActive','tab.setFrozen','tab.setPinned','tab.stop','tab.transferToPane'],
  mail: ['mail.account.add','mail.account.delete','mail.account.list','mail.account.setPassword','mail.account.test','mail.attachment.fromPath','mail.attachment.select','mail.folder.list','mail.message.fetch','mail.message.list','mail.message.markRead','mail.message.send','mail.message.translate','mail.oauth.config.get','mail.oauth.config.set','mail.oauth.login','mail.source.read'],
  calendar: ['calendar.checkConflicts','calendar.createEvent','calendar.deleteEvent','calendar.dismissReminder','calendar.exportBackup','calendar.findFreeSlots','calendar.getEvent','calendar.importBackup','calendar.listCalendars','calendar.listEvents','calendar.listReminders','calendar.restoreEvent','calendar.saveCalendar','calendar.updateEvent'],
  download: ['download.cancel','download.clear','download.close','download.installMedia','download.list','download.mediaState','download.open','download.pause','download.preview','download.resume','download.scan','download.showInFolder','download.start'],
  workspace: ['workspace.clearData','workspace.create','workspace.icon.select','workspace.list','workspace.metrics','workspace.partitions.delete','workspace.partitions.inspect','workspace.partitions.quarantine','workspace.partitions.restore','workspace.remove','workspace.reorder','workspace.restoreTabs','workspace.update'],
  clipper: ['clipper.close','clipper.config','clipper.copy','clipper.listSubDirs','clipper.open','clipper.openMhtmlFile','clipper.page','clipper.saveMarkdown','clipper.saveSnapshot'],
  window: ['window.captureUi','window.close','window.create','window.createWithUrl','window.getCurrent','window.getState','window.minimize','window.toggleMaximize'],
  file: ['file.dir','file.image.read','file.image.saveAs','file.image.write','file.open','file.openExternal','file.openPath','file.read','file.resourceToken','file.saveAs','file.stat','file.write'],
  'file-association': ['file-association.getStatus','file-association.openSettings','file-association.register','file-association.setDefaultBrowser','file-association.unregister'],
  bookmark: ['bookmark.create','bookmark.delete','bookmark.list','bookmark.move','bookmark.openFolderMenuWindow','bookmark.search','bookmark.update'],
  history: ['history.clear','history.delete','history.list','history.record','history.search'],
  screenshot: ['screenshot.cancel','screenshot.capture','screenshot.confirm','screenshot.dragStart','screenshot.getImageData'],
  translate: ['translate.cardResize','translate.getStatus','translate.start','translate.stop','translate.translateSelection'],
  update: ['update.check','update.download','update.getState','update.install'],
  settings: ['settings.get','settings.getAll','settings.set'],
  import: ['import.bookmarksFromBrowser','import.bookmarksFromFile','import.detectBrowsers'],
  backup: ['backup.create','backup.restart','backup.restoreFromFile'],
  pihost: ['pihost.launch','pihost.status','pihost.stop'],
  dsh: ['dsh.launch','dsh.status','dsh.stop'],
  logs: ['logs.clientError','logs.info','logs.read'],
  editor: ['editor.cleanupDraft','editor.saveDraft'],
  dialog: ['dialog.selectDirectory'],
  page: ['page.extract'],
  runtime: ['runtime.portableNode'],
};

/** 二丫不在 ipcSchema 中：它复用单通道 erya.preview，用 action 判别式联合承载 36 个动作 */
A.eryaNote = { channel: 'erya.preview', actions: 36 };

A.domainNote = {
  ui: '布局/地址栏/主题/查找 + 工作区图标维护菜单，最大域',
  tab: '标签创建、导航、固定、冷冻、内存释放/维护、跨栏迁移',
  mail: '账号、OAuth、收发信、附件',
  calendar: 'M28 事件 CRUD + 冲突 + 备份',
  download: '下载生命周期与资源探索',
  workspace: 'TP7 分区隔离与恢复',
  clipper: 'M26 剪藏四种格式',
  window: '窗口生命周期',
  file: '本地文件读写',
  'file-association': '文件关联登记与默认浏览器',
  bookmark: 'M5 书签 CRUD',
  history: 'M6 历史',
  screenshot: '整屏框选截图',
  translate: 'M24 双引擎翻译',
  update: 'M20 双通道更新',
  settings: 'M7 设置',
  import: '跨浏览器数据导入',
  backup: '备份与恢复',
  pihost: 'pi 托管服务生命周期',
  dsh: 'DeepSeek Harness 生命周期',
  logs: '运行日志',
  editor: '草稿',
  dialog: '系统对话框',
  page: 'M14 页面正文抽取',
  runtime: '便携 Node 运行时',
  erya: '二丫：判别式联合，不进 ipcSchema',
};
/* ── 渲染 ── */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

let activeKey = null;

function showDetail(tag, title, bodyNode) {
  $('detail-tag').textContent = tag;
  $('detail-title').textContent = title;
  const b = $('detail-body');
  b.replaceChildren(bodyNode);
}

function detailFor(item, kind) {
  const frag = document.createDocumentFragment();
  if (item.t) {
    const p = el('p');
    p.innerHTML = item.t.replace(/`([^`]+)`/g, '<code>$1</code>');
    frag.appendChild(p);
  }
  const h1 = el('h5', null, kind === 'main' ? '职责' : '说明');
  frag.appendChild(h1);
  const ul1 = el('ul');
  (item.d || []).forEach((x) => ul1.appendChild(el('li', null, x)));
  frag.appendChild(ul1);

  if (item.u && item.u.length) {
    frag.appendChild(el('h5', null, '约束 / 现状'));
    const ul2 = el('ul');
    item.u.forEach((x) => ul2.appendChild(el('li', null, x)));
    frag.appendChild(ul2);
  }
  if (item.c) {
    frag.appendChild(el('h5', null, '源码位置'));
    const pre = el('pre', null, item.c);
    frag.appendChild(pre);
  }
  if (item.tag) {
    frag.appendChild(el('h5', null, '隔离等级'));
    frag.appendChild(el('p', null, item.tag));
  }
  return frag;
}

function setActive(key) {
  activeKey = key;
  document.querySelectorAll('[data-key]').forEach((n) => {
    n.dataset.active = String(n.dataset.key === key);
  });
}

function buildProc() {
  const mw = $('main-blocks');
  A.main.forEach((m) => {
    const b = el('button', 'blk');
    b.dataset.key = m.id;
    b.dataset.kind = 'main';
    const k = el('span', 'k', m.k);
    b.appendChild(k);
    b.appendChild(document.createTextNode(m.n));
    b.addEventListener('click', () => {
      setActive(m.id);
      showDetail(m.k + ' · ' + m.t, m.n, detailFor(m, 'main'));
    });
    mw.appendChild(b);
  });

  const bus = $('bus');
  A.bus.forEach((x) => {
    const w = el('div', 'bus-label');
    w.innerHTML = '<b>' + x.n + '</b><br>' + x.s;
    bus.appendChild(w);
  });

  const pw = $('procs');
  A.procs.forEach((p) => {
    const b = el('button', 'proc');
    b.dataset.key = p.id;
    b.dataset.kind = 'proc';
    const h = el('h4');
    h.appendChild(el('span', 'dot'));
    h.appendChild(document.createTextNode(p.n));
    b.appendChild(h);
    b.appendChild(el('span', 'pkg', p.pkg));
    b.appendChild(el('p', null, p.d[0]));
    b.appendChild(el('span', 'badge', p.tag));
    b.addEventListener('click', () => {
      setActive(p.id);
      showDetail('独立进程', p.n, detailFor(p, 'proc'));
    });
    pw.appendChild(b);
  });

  const sw = $('subwindows');
  A.subwindows.forEach((s) => {
    const b = el('button', 'blk');
    b.dataset.key = s.id;
    b.dataset.kind = 'sub';
    b.appendChild(el('span', 'k', s.q));
    b.appendChild(document.createTextNode(s.n));
    b.addEventListener('click', () => {
      setActive(s.id);
      const frag = document.createDocumentFragment();
      const p = el('p');
      p.innerHTML =
        '该子窗口加载同一个 <code>index.html</code>，由 <code>renderer/main.tsx</code> 按查询参数动态导入对应入口，避免主窗口把全部重依赖打进同一个渲染进程。';
      frag.appendChild(p);
      frag.appendChild(el('h5', null, '为什么这样做'));
      const ul = el('ul');
      [
        '地址栏子窗口只加载 StatusBarRoot 轻量 chunk，显著降低悬浮层内存',
        '各视图标题在组件内独立设置，不互相覆盖',
        '所有视图共用同一个全局错误上报安装点（installGlobalErrorLogging）',
      ].forEach((x) => ul.appendChild(el('li', null, x)));
      frag.appendChild(ul);
      frag.appendChild(el('h5', null, '源码位置'));
      frag.appendChild(el('pre', null, 'apps/desktop/src/renderer/main.tsx'));
      showDetail('子窗口', s.n, frag);
    });
    sw.appendChild(b);
  });
}

function buildFlows() {
  const host = $('flow-list');
  A.flows.forEach((f) => {
    const c = el('div', 'card flow');
    const h = el('h3');
    h.appendChild(el('span', 'dot'));
    h.appendChild(document.createTextNode(f.n));
    c.appendChild(h);
    c.appendChild(el('p', 'desc', f.desc));
    const ol = el('ol', 'steps');
    f.s.forEach((s) => {
      const li = el('li');
      li.innerHTML = s;
      ol.appendChild(li);
    });
    c.appendChild(ol);
    host.appendChild(c);
  });
}

function buildStack() {
  const host = $('stack-tables');
  A.stack.forEach((g) => {
    const c = el('div', 'card card-pad');
    c.style.marginBottom = '14px';
    const h = el('div', 'proc-title');
    h.appendChild(el('span', 'dot'));
    h.appendChild(document.createTextNode(g.n));
    c.appendChild(h);
    const tbl = el('table', 'ov-tbl');
    tbl.style.cssText = 'width:100%;border-collapse:collapse;margin-top:10px';
    g.rows.forEach(([k, v, note], i) => {
      const tr = el('tr');
      if (i) tr.style.borderTop = '1px solid var(--line)';
      const td1 = el('td', null, k);
      td1.style.cssText = 'padding:7px 10px 7px 0;color:var(--text);width:30%';
      const td2 = el('td', 'ov-mono', v);
      td2.style.cssText =
        'padding:7px 14px 7px 0;color:var(--accent);width:18%;white-space:nowrap';
      const td3 = el('td', null, note);
      td3.style.cssText = 'padding:7px 0;color:var(--text-faint)';
      tr.append(td1, td2, td3);
      tbl.appendChild(tr);
    });
    c.appendChild(tbl);
    host.appendChild(c);
  });
}

function buildGaps() {
  const host = $('gap-list');
  const order = { high: 0, mid: 1, low: 2 };
  const color = { high: 'var(--red)', mid: 'var(--amber)', low: 'var(--text-faint)' };
  const label = { high: '高', mid: '中', low: '低' };
  [...A.gaps]
    .sort((a, b) => order[a.sev] - order[b.sev])
    .forEach((g) => {
      const c = el('div', 'card card-pad');
      c.style.cssText = 'margin-bottom:11px;border-left:3px solid ' + color[g.sev];
      const h = el('div', 'ov-h');
      h.style.cssText = 'display:flex;align-items:center;gap:9px;margin-bottom:9px';
      const tag = el('span', 'ov-tag', label[g.sev]);
      tag.style.cssText =
        'padding:1px 6px;border-radius:4px;border:1px solid ' +
        color[g.sev] +
        ';color:' +
        color[g.sev];
      h.appendChild(tag);
      h.appendChild(document.createTextNode(g.n));
      c.appendChild(h);

      const rows = [
        ['文档写的', g.doc],
        ['代码实际', g.real],
        ['建议', g.fix],
      ];
      rows.forEach(([k, v]) => {
        const r = el('div');
        r.style.cssText = 'display:flex;gap:10px;margin-bottom:6px;line-height:1.55';
        const kk = el('span', 'ov-mono', k);
        kk.style.cssText = 'flex:none;width:56px;color:var(--text-faint);padding-top:2px';
        const vv = el('span', null, v);
        vv.style.color = 'var(--text-dim)';
        if (k === '建议') vv.style.color = 'var(--green)';
        r.append(kk, vv);
        c.appendChild(r);
      });
      const cc = el('div');
      cc.style.cssText = 'margin-top:7px';
      const code = el('code', null, g.c);
      cc.appendChild(code);
      c.appendChild(cc);
      host.appendChild(c);
    });
}

function buildIpc() {
  const domains = $('ipc-domains');
  const list = $('ipc-list');
  const search = $('ipc-search');
  const count = $('ipc-count');

  Object.keys(A.ipc).forEach((d) => {
    const b = el('button', 'blk ov-tag');
    b.style.cssText = 'padding:4px 9px';
    b.textContent = d + ' ' + A.ipc[d].length;
    b.dataset.domain = d;
    b.addEventListener('click', () => {
      search.value = d + '.';
      render();
    });
    domains.appendChild(b);
  });

  function render() {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    let total = 0;
    Object.entries(A.ipc).forEach(([d, chans]) => {
      const hit = q ? chans.filter((c) => c.toLowerCase().includes(q)) : chans;
      if (!hit.length) return;
      total += hit.length;
      const head = el('div');
      head.style.cssText =
        'display:flex;align-items:baseline;gap:10px;padding:9px 16px;background:rgba(255,255,255,.025);border-top:1px solid var(--line)';
      const name = el('span', 'ov-h ov-mono', d);
      name.style.cssText = 'color:var(--accent);font-weight:600';
      const note = el('span', 'ov-meta', A.domainNote[d] || '');
      note.style.cssText = 'color:var(--text-faint)';
      const num = el('span', 'ov-meta ov-mono', hit.length + ' 条');
      num.style.cssText = 'margin-left:auto;color:var(--text-faint)';
      head.append(name, note, num);
      list.appendChild(head);

      const grid = el('div');
      grid.style.cssText =
        'display:grid;grid-template-columns:repeat(auto-fill,minmax(258px,1fr));gap:5px;padding:10px 16px 13px';
      hit.forEach((c) => {
        const s = el('code', 'ov-code', c);
        s.style.cssText =
          'display:block;padding:3px 6px;background:rgba(100,210,255,.055);border:1px solid rgba(100,210,255,.13);border-radius:5px;color:#a9e2ff';
        grid.appendChild(s);
      });
      list.appendChild(grid);
    });
    count.textContent = total + ' 条（另有二丫单通道判别式联合）';
    if (!total) {
      const e = el('div', 'empty-hint', '没有匹配的通道');
      list.appendChild(e);
    }
  }

  search.addEventListener('input', render);
  render();
}

function initTabs() {
  const btns = [...document.querySelectorAll('nav.tabs button')];
  btns.forEach((b) => {
    b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      document.querySelectorAll('section.view').forEach((v) => {
        v.hidden = v.id !== 'view-' + b.dataset.view;
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

buildProc();
buildIpc();
buildFlows();
buildStack();
buildGaps();
initTabs();
