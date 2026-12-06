# 安装中界面

`installer.nsh` 通过 electron-builder 的公开钩子增强安装中页面，保留原有安装、更新、卸载与完成页。`UrchinInstaller.cpp` 为 Win32 插件，使用系统 GDI+ 绘图，不依赖浏览器、网络或 .NET。NSIS 宿主是 32 位，因此插件编译为 x86，应用仍为 x64。

## 视觉设计（dev.365 改版）

- **配色取自应用主图标**（`apps/desktop/src/renderer/public/ball-icon.png` 采样）：暖米白底 `#FCF7F2`、主橙 `#EE7A3C`、深橙 `#D9622B`、橙棕 `#C2541F`、深暖棕标题 `#5A2A1A`，替换 dev.278–364 的薄荷绿系，与浏览器主页/窗口图标的暖橙调一致。色板常量集中在 `UrchinInstaller.cpp` 顶部（`kBg/kAccent/kInk` 等）。
- **左上角品牌图标**：用应用主图标（渲染层球体资源），由 `scripts/build-installer-ui.ps1` 从 472×472 原图缩放为 128×128 `bin/brand-icon.png`（约 30 KB）嵌入；缺图时回退橙色圆点。
- **配图为真实功能截图**：16 页各对应一张真实界面截图（`shots/01-home.png … 16-about.png`），覆盖主页、二丫、AI 设置、阅读、工作区、双栏、标签、剪藏、办公中心、Markdown、Word、书签、速记、开发者工具、下载、关于。截图以 16:10 等比铺满右侧 464×290 圆角框并描边。旧薄荷绿插画（`onboarding/ai-reading/workspace/office.png`）与 `art-prompts.json` 已移除。
- **文案与配图一一对应**：`slides.h` 每页的 tag/title/body/tip 与同序号截图描述同一功能；三步引导（`UrchinInstaller.cpp` 的 `steps`） likewise 逐页匹配。

## 交互与进度（沿用 dev.279）

- 安装中窗口自绘，隐藏标准页重复标题与日志列表，主区域展示截图与功能介绍；底部单行最新操作/文件详情，过长路径短暂停留后横向滚动。原生控件继续接收安装消息。
- 内嵌载荷复制映射 0–10%，解压映射 10–98%；显示值只升不降，每 120ms 最多前进一步，不据经过时间虚构进度；文件、注册信息与快捷方式操作全部完成后才显示 100%。阶段加权进度，不代表字节数或剩余时间精确比例。
- 16 页中文引导，每约 20 秒切换，约 5 分 20 秒一轮循环。支持前后翻页、圆点定位、暂停/继续；点击轮播区后可用左右箭头与空格。标题区可拖动窗口，右上角可最小化。
- 设计尺寸 980×640，按系统 DPI 与屏幕工作区等比适配。离开安装中页恢复标准窗口边框、尺寸与原生控件；目录选择与完成页继续用标准向导。
- 图形与字体按页绘制到缓冲区，计时器位于安装器 UI 线程，文件解压在工作线程时仍可播放。离开页面及关闭向导时解除子类化、销毁计时器与图像。

## 构建

仓库根执行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer-ui.ps1`。需要 Visual Studio C++ x86/x64 工具，使用静态运行库，输出 `bin/UrchinInstaller.dll` 与 `bin/brand-icon.png`，同时执行独立进度算法检查。`package-win.mjs` 在调用 electron-builder 前自动执行该步骤，缺工具或编译错误会终止打包。

> ⚠ 该 ps1 必须保持纯 ASCII 注释：Windows PowerShell 5.1 按 ANSI/GBK 读取无 BOM 的 .ps1，UTF-8 中文注释的尾字节可能吞掉后续换行（GBK trail byte），把下一条语句并入注释导致静默失败。

## 截图生成（临时工具，不入库）

`apps/desktop/tmp/installer-shots/shots.mjs` 用 Playwright 驱动真实 Electron 实例到各功能状态，再以原生 `CopyFromScreen` 截取合成窗口（主窗口 + 标签 WebContentsView + 状态栏/浮层面板）。要点：

- 宿主注入 `ELECTRON_RUN_AS_NODE=1` 必须剔除，否则 Electron 以纯 Node 启动即崩。
- 浮层面板（剪藏/书签/下载）是独立 BrowserWindow，需 OS 层 `show()` 才真正合成显示；剪藏/书签 `closeOnBlur`，截图时只能 focus 面板本身，不能 focus 主窗口/状态栏（否则失焦自毁）。
- 演示网页由本地 HTTP 服务提供（`*.localhost` + 端口 80，地址栏不出现 IP:端口）；主页「常用网站/最近浏览」用真实站点采集图标与历史。
- DevTools 为 detach 独立 OS 窗口（标题「Developer Tools - …」，非 BrowserWindow），用 Win32 `EnumWindows` 按标题定位后截矩形。

## 隔离预览

本目录运行 NSIS `makensis.exe preview.nsi`，再启动 `bin/installer-preview.exe`。该程序无注册表、快捷方式或应用文件写入，仅模拟进度与回退输入；默认约 6 分钟，可用 `/DPREVIEW_FAST` 编译快速版。它不替代实际安装包的新装、覆盖更新和静默安装验收。长路径检查用 `/DPREVIEW_DETAILS` 编译 `bin/installer-preview-details.exe`。

## 验证记录

- dev.278/279：MSVC `/W4 /WX` 编译与进度断言通过；真实桌面观察图文轮播、单行长路径滚动、键盘翻页/暂停、完成页尺寸恢复；占位载荷完整 NSIS 模板编译通过。
- dev.365：暖橙配色 + 主图标 + 16 张真实功能截图改版；`/W4 /WX` 编译与进度断言通过；16 张截图由真实实例驱动生成并逐张目检。完整产品打包、真实覆盖安装与自动更新验收仍待执行。
