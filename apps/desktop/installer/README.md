# 安装中界面

`installer.nsh` 通过 electron-builder 的公开钩子增强安装中页面，保留原有安装、更新、卸载与完成页。`UrchinInstaller.cpp` 为 Win32 插件，使用系统 GDI+ 绘图，不依赖浏览器、网络或 .NET。NSIS 宿主是 32 位，因此插件编译为 x86，应用仍为 x64。

- 安装中窗口自绘，隐藏标准页中重复的标题与大块日志列表，主区域展示大幅插画、功能介绍和三步引导；底部只保留一行最新操作/文件详情，过长路径在短暂停留后横向滚动。原生控件继续接收安装消息。
- 内嵌载荷复制映射到 0–10%，解压映射到 10–98%；显示值只升不降，每 120ms 最多前进一步。等待实际进展时允许停留，不根据经过时间虚构进度。成功执行完文件、注册信息与快捷方式操作后才显示 100%。这是阶段加权进度，不代表字节数或剩余时间的精确比例。
- 16 页中文引导，每约 20 秒切换，约 5 分 20 秒一轮，持续循环。每页附三步提示，按主题选用欢迎、AI 阅读、双栏工作区、集成办公四幅插画。插画表达使用场景，不是产品截图。内容在 `slides.h` 与 `UrchinInstaller.cpp`。
- 支持前后翻页、圆点定位、暂停/继续，点击轮播区域后可用左右箭头和空格操作。标题区域可拖动窗口，右上角可最小化。
- 安装中窗口以 980×640 为设计尺寸，按系统 DPI 与屏幕工作区等比适配。离开安装中页面时恢复标准窗口边框、尺寸与原生控件；目录选择与完成页继续使用标准向导。
- 图形和字体按页绘制到缓冲区，计时器位于安装器 UI 线程，文件解压在工作线程时仍可播放。离开页面及关闭向导时解除子类化、销毁计时器和图像。

构建：仓库根执行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer-ui.ps1`。需要 Visual Studio C++ x86/x64 工具，使用静态运行库，输出 `bin/UrchinInstaller.dll`，同时执行独立的进度算法检查。`package-win.mjs` 在调用 electron-builder 前自动执行该步骤，缺工具或编译错误会终止打包。

隔离预览：在本目录运行 NSIS `makensis.exe preview.nsi`，再启动 `bin/installer-preview.exe`。该程序无注册表、快捷方式或应用文件写入，仅模拟进度与回退输入；默认约 6 分钟，可用 `/DPREVIEW_FAST` 编译快速版。它不替代实际安装包的新装、覆盖更新和静默安装验收。

长路径检查使用 `/DPREVIEW_DETAILS` 编译 `bin/installer-preview-details.exe`，显示一条长文件路径 90 秒以观察单行滚动。原生列表保留在隐藏页中，不占用图文空间。

新增三幅插画的完整提示词见 `art-prompts.json`，均由内置 imagegen 生成，文件为 `ai-reading.png`、`workspace.png`、`office.png`。未使用外部图片下载或 API CLI。

插画 `onboarding.png` 使用内置 imagegen 生成，提示词：

> Use case: ads-marketing. Create one polished wide 3:2 landscape illustration for Urchin Browser installer onboarding. No text, no letters, no logos, no watermark. A luminous mint and teal glass browser window floating among soft ivory clouds, three small translucent cards suggesting an AI sparkle, an open document, and a compass. Refined editorial 3D illustration, gentle studio lighting, warm off-white backdrop, emerald and seafoam accents, subtle peach highlights, generous whitespace, premium calm desktop software aesthetic. It will be used as a reusable illustration alongside separately typeset Chinese usage tips.

2026-11-24 验证记录：MSVC `/W4 /WX` 编译与进度断言通过；独立演示的图文轮播、详情列表和完成页尺寸恢复已在真实桌面观察；使用占位载荷的 electron-builder 26.18.0 完整 NSIS 模板编译通过（含卸载器与 blockmap）；文档漂移、脚本语法与相关格式检查通过。自审按性能、架构、健壮性顺序完成，修正了安装阶段权重、量程切换、UI 线程通信与退出清理。未执行完整产品打包、真实覆盖安装或自动更新验收。

dev.279 自绘复核：原生编译与进度断言通过；真实桌面观察了大图文界面、主题插画切换、单行长路径的不同滚动位置，验证键盘翻页及空格暂停；快速演示完成页恢复了标准边框与可用的完成按钮。修正首屏父窗口尚未显示时的可见性保存方式，避免完成按钮被误隐藏；缺失主题图时回退欢迎插画，计时器失败可回到标准界面。静默演示退出码 0；占位载荷的完整 NSIS 模板再次编译通过。完整产品安装/覆盖更新和多 DPI 多显示器未做实机验收。
