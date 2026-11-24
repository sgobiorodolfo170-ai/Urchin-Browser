# 安装中界面

`installer.nsh` 通过 electron-builder 的公开钩子增强安装中页面，保留原有安装、更新、卸载与完成页。`UrchinInstaller.cpp` 为 Win32 插件，使用系统 GDI+ 绘图，不依赖浏览器、网络或 .NET。NSIS 宿主是 32 位，因此插件编译为 x86，应用仍为 x64。

- 原生详情列表默认展开，解压前恢复 `SetDetailsPrint both`，显示当前操作和文件详情。
- 内嵌载荷复制映射到 0–10%，解压映射到 10–98%；显示值只升不降，每 120ms 最多前进一步。等待实际进展时允许停留，不根据经过时间虚构进度。成功执行完文件、注册信息与快捷方式操作后才显示 100%。这是阶段加权进度，不代表字节数或剩余时间的精确比例。
- 16 页中文引导，每约 20 秒切换，约 5 分 20 秒一轮，持续循环。内容在 `slides.h`，不承诺不确定的模型能力或扩展兼容性。
- 标准窗口按系统 DPI 扩大；屏幕工作区放不下时保留标准安装界面，避免隐藏操作按钮。
- 图形和字体按页绘制到缓冲区，计时器位于安装器 UI 线程，文件解压在工作线程时仍可播放。离开页面及关闭向导时解除子类化、销毁计时器和图像。

构建：仓库根执行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer-ui.ps1`。需要 Visual Studio C++ x86/x64 工具，使用静态运行库，输出 `bin/UrchinInstaller.dll`，同时执行独立的进度算法检查。`package-win.mjs` 在调用 electron-builder 前自动执行该步骤，缺工具或编译错误会终止打包。

隔离预览：在本目录运行 NSIS `makensis.exe preview.nsi`，再启动 `bin/installer-preview.exe`。该程序无注册表、快捷方式或应用文件写入，仅模拟进度与回退输入；默认约 6 分钟，可用 `/DPREVIEW_FAST` 编译快速版。它不替代实际安装包的新装、覆盖更新和静默安装验收。

插画 `onboarding.png` 使用内置 imagegen 生成，提示词：

> Use case: ads-marketing. Create one polished wide 3:2 landscape illustration for Urchin Browser installer onboarding. No text, no letters, no logos, no watermark. A luminous mint and teal glass browser window floating among soft ivory clouds, three small translucent cards suggesting an AI sparkle, an open document, and a compass. Refined editorial 3D illustration, gentle studio lighting, warm off-white backdrop, emerald and seafoam accents, subtle peach highlights, generous whitespace, premium calm desktop software aesthetic. It will be used as a reusable illustration alongside separately typeset Chinese usage tips.

2026-11-24 验证记录：MSVC `/W4 /WX` 编译与进度断言通过；独立演示的图文轮播、详情列表和完成页尺寸恢复已在真实桌面观察；使用占位载荷的 electron-builder 26.18.0 完整 NSIS 模板编译通过（含卸载器与 blockmap）；文档漂移、脚本语法与相关格式检查通过。自审按性能、架构、健壮性顺序完成，修正了安装阶段权重、量程切换、UI 线程通信与退出清理。未执行完整产品打包、真实覆盖安装或自动更新验收。
