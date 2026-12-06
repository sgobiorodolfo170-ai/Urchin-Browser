// Native NSIS UI: self-drawn installation page with single-line live details.
// 配色取自应用主图标（暖橙 / 珊瑚 / 琥珀 / 米白），插图为真实功能截图。
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <commctrl.h>
#include <gdiplus.h>
#include "progress.h"
#include "slides.h"
#pragma comment(lib, "comctl32.lib")
#pragma comment(lib, "gdiplus.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
using namespace Gdiplus;

struct Stack { Stack* next; wchar_t text[1]; };
struct Saved { HWND hwnd; bool visible; };
static Saved saved[64];
static int savedCount;
static HWND parent, page, nativeBar, panel;
static RECT originalWindow;
static LONG_PTR originalFrame;
static ULONG_PTR gdip;
static Image* art[16];
static Image* brandIcon;
static InstallProgress progress;
static int slideIndex, rangeMax = 100, previousPosition;
static bool finished, awaitingExtractor, paused, active;
static ULONGLONG lastSlide, detailSince;
static wchar_t phase[256], detailText[4096];
static HINSTANCE instance;

// 截图与页面一一对应：第 N 页用第 N 张图。
static const wchar_t* artFiles[] = {
  L"01-home.png", L"02-erya.png", L"03-settings-ai.png", L"04-read.png",
  L"05-workspaces.png", L"06-split.png", L"07-tabs.png", L"08-clipper.png",
  L"09-office-home.png", L"10-markdown.png", L"11-docs.png", L"12-bookmarks.png",
  L"13-notes.png", L"14-devtools.png", L"15-downloads.png", L"16-about.png"
};
static const wchar_t* brandFile = L"brand-icon.png";
static const wchar_t* steps[][3] = {
  {L"打开常用网站",L"切换工作区",L"新建标签页"},
  {L"唤起二丫",L"说出你的问题",L"确认后执行"},
  {L"打开设置",L"填写服务信息",L"选择模型"},
  {L"打开一篇文章",L"找到关键段落",L"记下你的想法"},
  {L"新建工作区",L"整理相关标签",L"随时切换回来"},
  {L"开启双栏",L"左边放参考资料",L"右边写结论"},
  {L"展开右侧栏",L"看清每个标题",L"切回需要的页面"},
  {L"打开剪藏面板",L"选择保存方式",L"留下来源链接"},
  {L"打开文档中心",L"选择文件类型",L"直接开始编辑"},
  {L"写下标题",L"列出提纲",L"逐段补充内容"},
  {L"打开 Word 文档",L"直接编辑内容",L"保存你的成果"},
  {L"打开书签面板",L"按文件夹整理",L"一键回到常去页面"},
  {L"打开速记",L"写下要点",L"回到刚才的页面"},
  {L"打开开发者工具",L"定位问题",L"验证修改结果"},
  {L"打开下载面板",L"查看任务进度",L"打开所在文件夹"},
  {L"打开设置",L"进入关于页",L"检查更新"}
};
static_assert(sizeof(steps) / sizeof(steps[0]) == slideCount, "Every slide needs a guide");
static_assert(sizeof(artFiles) / sizeof(artFiles[0]) == slideCount, "Every slide needs artwork");
static_assert(sizeof(art) / sizeof(art[0]) == slideCount, "Artwork slots must match slides");

// 主图标色板（取自 apps/desktop/src/renderer/public/ball-icon.png 采样）。
static const Color kBg(252, 247, 242);        // 暖米白底
static const Color kCard(255, 255, 255);
static const Color kBorder(240, 226, 214);
static const Color kFrame(232, 217, 204);     // 截图描边
static const Color kInk(90, 42, 26);          // 深暖棕（标题）
static const Color kInkSoft(122, 98, 87);     // 正文
static const Color kMuted(160, 138, 126);     // 次要信息
static const Color kAccent(238, 122, 60);     // 主橙（进度条 / 当前页）
static const Color kAccentDeep(217, 98, 43);  // 深橙（百分比 / 序号）
static const Color kAccentInk(194, 84, 31);   // 橙棕（标签 / 控件）
static const Color kChip(255, 241, 230);      // 步骤圆点底
static const Color kTrack(245, 231, 219);     // 进度槽

static void pop(Stack** stack, wchar_t* dest, int capacity) {
  if (!stack || !*stack) { *dest = 0; return; }
  Stack* top = *stack; lstrcpynW(dest, top->text, capacity);
  *stack = top->next; GlobalFree(top);
}
static void text(Graphics& g, const wchar_t* value, float x, float y, float w, float h,
                 float size, Color color, bool bold = false) {
  Font font(L"Microsoft YaHei UI", size, bold ? FontStyleBold : FontStyleRegular, UnitPixel);
  SolidBrush brush(color); RectF box(x, y, w, h);
  g.DrawString(value, -1, &font, box, nullptr, &brush);
}
static void roundRect(GraphicsPath& path, float x, float y, float w, float h, float r) {
  path.AddArc(x, y, r * 2, r * 2, 180, 90);
  path.AddArc(x + w - r * 2, y, r * 2, r * 2, 270, 90);
  path.AddArc(x + w - r * 2, y + h - r * 2, r * 2, r * 2, 0, 90);
  path.AddArc(x, y + h - r * 2, r * 2, r * 2, 90, 90);
  path.CloseFigure();
}
static void changeSlide(int delta) {
  slideIndex = (slideIndex + delta + slideCount) % slideCount;
  lastSlide = GetTickCount64(); InvalidateRect(panel, nullptr, FALSE);
}
static LRESULT CALLBACK progressProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR, DWORD_PTR) {
  if (msg == PBM_SETRANGE32) { rangeMax = (int)lp; awaitingExtractor = false; }
  if (msg == PBM_SETRANGE) { rangeMax = HIWORD(lp); awaitingExtractor = false; }
  LRESULT result = DefSubclassProc(hwnd, msg, wp, lp);
  if (!finished && msg == PBM_SETPOS) {
    if (awaitingExtractor && (int)wp < previousPosition) awaitingExtractor = false;
    previousPosition = (int)wp;
    // NSIS keeps sending its 0..30000 instruction count while extractors may
    // own a smaller range. Ignore out-of-range values rather than clamping.
    if (!awaitingExtractor && (int)wp >= 0 && (int)wp <= rangeMax) progress.observe((int)wp, rangeMax);
  } else if (!finished && (msg == PBM_DELTAPOS || msg == PBM_STEPIT)) {
    progress.observe((int)SendMessageW(hwnd, PBM_GETPOS, 0, 0), rangeMax);
  }
  return result;
}
static void readDetail() {
  wchar_t current[4096] = {};
  GetWindowTextW(GetDlgItem(page, 1006), current, 4096);
  if (!*current) {
    HWND list = GetDlgItem(page, 1016);
    int count = ListView_GetItemCount(list);
    if (count > 0) ListView_GetItemText(list, count - 1, 0, current, 4096);
  }
  if (lstrcmpW(current, detailText)) {
    lstrcpyW(detailText, current); detailSince = GetTickCount64();
  }
}
static LRESULT CALLBACK panelProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_GETDLGCODE) return DLGC_WANTARROWS | DLGC_WANTCHARS;
  if (msg == WM_APP + 1) {
    awaitingExtractor = true;
    previousPosition = (int)SendMessageW(nativeBar, PBM_GETPOS, 0, 0);
    progress.beginExtraction(); lstrcpynW(phase, (const wchar_t*)lp, 256);
    InvalidateRect(hwnd, nullptr, FALSE); return 0;
  }
  if (msg == WM_APP + 2) {
    finished = true; progress.complete(); lstrcpyW(phase, L"安装完成，准备开始探索");
    InvalidateRect(hwnd, nullptr, FALSE); UpdateWindow(hwnd); return 0;
  }
  if (msg == WM_TIMER) {
    progress.tick(); readDetail();
    if (!paused && !finished && GetTickCount64() - lastSlide >= 20000) changeSlide(1);
    // NSIS can show its child page after the SHOW callback; keep the native
    // controls alive for progress/details but underneath our presentation.
    if (IsWindowVisible(page)) ShowWindow(page, SW_HIDE);
    wchar_t accessible[1024];
    wsprintfW(accessible, L"%s %d%% — %s。%s。左/右箭头翻页，空格暂停。", phase, progress.shown, slides[slideIndex].title, paused ? L"已暂停" : L"自动播放");
    SetWindowTextW(hwnd, accessible);
    if (!IsIconic(parent)) InvalidateRect(hwnd, nullptr, FALSE);
    return 0;
  }
  if (msg == WM_KEYDOWN) {
    if (wp == VK_LEFT) changeSlide(-1);
    if (wp == VK_RIGHT) changeSlide(1);
    if (wp == VK_SPACE) { paused = !paused; lastSlide = GetTickCount64(); }
    return 0;
  }
  if (msg == WM_LBUTTONDOWN) {
    RECT rc; GetClientRect(hwnd, &rc);
    float x = LOWORD(lp) * 980.0f / rc.right, y = HIWORD(lp) * 640.0f / rc.bottom;
    SetFocus(hwnd);
    if (y < 62 && x > 914) ShowWindow(parent, SW_MINIMIZE);
    else if (y < 62) { ReleaseCapture(); SendMessageW(parent, WM_SYSCOMMAND, SC_MOVE | HTCAPTION, 0); }
    else if (y >= 459 && y <= 493) {
      if (x > 824 && x < 864) changeSlide(-1);
      else if (x >= 864 && x < 904) { paused = !paused; lastSlide = GetTickCount64(); }
      else if (x >= 904 && x < 946) changeSlide(1);
      else if (x >= 58 && x <= 58 + slideCount * 15) {
        slideIndex = (int)((x - 58) / 15); if (slideIndex >= slideCount) slideIndex = slideCount - 1;
        lastSlide = GetTickCount64();
      }
      InvalidateRect(hwnd, nullptr, FALSE);
    }
    return 0;
  }
  if (msg == WM_ERASEBKGND) return 1;
  if (msg == WM_PAINT) {
    PAINTSTRUCT ps; HDC dc = BeginPaint(hwnd, &ps);
    RECT rc; GetClientRect(hwnd, &rc);
    Bitmap buffer(rc.right, rc.bottom); Graphics g(&buffer);
    g.ScaleTransform(rc.right / 980.0f, rc.bottom / 640.0f);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetTextRenderingHint(TextRenderingHintClearTypeGridFit);
    g.Clear(kBg);

    // 标题栏：左上角用应用主图标，缺图时回退橙色圆点。
    if (brandIcon && brandIcon->GetLastStatus() == Ok) {
      g.DrawImage(brandIcon, Rect(30, 19, 30, 30));
    } else {
      SolidBrush accent(kAccent); g.FillEllipse(&accent, 30, 21, 26, 26);
      text(g, L"U", 35, 21, 20, 26, 16, Color(255, 255, 255), true);
    }
    text(g, L"顽童浏览器", 70, 22, 180, 28, 19, kInk, true);
    text(g, L"URCHIN BROWSER", 234, 30, 210, 20, 10, kMuted);
    text(g, L"正在安装 · 好奇即将启程", 680, 29, 232, 24, 12, kInkSoft);
    text(g, L"—", 939, 23, 28, 28, 17, kAccentInk);

    // 主体卡片
    GraphicsPath cardPath; roundRect(cardPath, 28, 78, 924, 422, 16);
    SolidBrush card(kCard); g.FillPath(&card, &cardPath);
    Pen cardBorder(kBorder); g.DrawPath(&cardBorder, &cardPath);

    const Slide& s = slides[slideIndex];
    // 右侧功能截图：等比铺满 + 圆角裁剪 + 细描边（截图比例 16:10，与此框一致）。
    const float shotX = 464, shotY = 92, shotW = 464, shotH = 290;
    Image* picture = art[slideIndex] ? art[slideIndex] : art[0];
    GraphicsPath shotPath; roundRect(shotPath, shotX, shotY, shotW, shotH, 10);
    if (picture && picture->GetLastStatus() == Ok) {
      GraphicsState clip = g.Save();
      g.SetClip(&shotPath);
      g.DrawImage(picture, Rect((INT)shotX, (INT)shotY, (INT)shotW, (INT)shotH));
      g.Restore(clip);
    } else {
      SolidBrush placeholder(kChip); g.FillPath(&placeholder, &shotPath);
    }
    Pen shotFrame(kFrame); g.DrawPath(&shotFrame, &shotPath);

    // 左侧文案
    text(g, s.tag, 58, 108, 380, 24, 13, kAccentInk, true);
    text(g, s.title, 55, 146, 392, 88, 29, kInk, true);
    text(g, s.body, 58, 240, 382, 92, 15, kInkSoft);
    text(g, s.tip, 58, 342, 382, 44, 12, kAccentInk);

    // 三步引导
    for (int i = 0; i < 3; ++i) {
      int x = 58 + i * 293;
      SolidBrush chip(kChip); g.FillEllipse(&chip, x, 416, 25, 25);
      wchar_t n[4]; wsprintfW(n, L"%d", i + 1);
      text(g, n, (float)x + 8, 419, 20, 22, 12, kAccentDeep, true);
      text(g, steps[slideIndex][i], (float)x + 36, 419, 242, 30, 13, kInkSoft);
    }

    // 轮播指示与控件
    for (int i = 0; i < slideCount; ++i) {
      SolidBrush dot(i == slideIndex ? kAccent : Color(236, 220, 208));
      g.FillEllipse(&dot, 61 + i * 15, 474, 5, 5);
    }
    wchar_t counter[32]; wsprintfW(counter, L"%02d / %02d", slideIndex + 1, slideCount);
    text(g, counter, 325, 466, 110, 22, 12, kMuted);
    text(g, L"‹", 839, 459, 25, 35, 26, kAccentInk);
    text(g, paused ? L"▶" : L"Ⅱ", 878, 469, 25, 22, 12, kAccentInk);
    text(g, L"›", 919, 459, 25, 35, 26, kAccentInk);

    // 进度区
    text(g, phase, 40, 518, 810, 27, 14, kInk);
    wchar_t percent[16]; wsprintfW(percent, L"%d%%", progress.shown);
    text(g, percent, 884, 511, 84, 35, 24, kAccentDeep, true);
    SolidBrush track(kTrack); g.FillRectangle(&track, 40, 558, 900, 7);
    if (progress.shown) { SolidBrush fill(kAccent); g.FillRectangle(&fill, 40, 558, 900 * progress.shown / 100, 7); }
    text(g, L"安装详情", 40, 590, 80, 22, 11, kMuted);
    Font font(L"Microsoft YaHei UI", 12, FontStyleRegular, UnitPixel);
    RectF measured; g.MeasureString(detailText, -1, &font, PointF(0, 0), &measured);
    float offset = 0;
    if (measured.Width > 810 && GetTickCount64() - detailSince > 1500) {
      ULONGLONG elapsed = GetTickCount64() - detailSince - 1500;
      offset = (float)((elapsed * 40 / 1000) % (ULONGLONG)(measured.Width + 80));
    }
    GraphicsState detailClip = g.Save(); g.SetClip(Rect(126, 584, 814, 30));
    text(g, detailText, 126 - offset, 589, measured.Width + 15, 24, 12, kInkSoft);
    if (offset > 0) text(g, detailText, 126 - offset + measured.Width + 80, 589, measured.Width + 15, 24, 12, kInkSoft);
    g.Restore(detailClip);

    Graphics output(dc); output.DrawImage(&buffer, 0, 0);
    EndPaint(hwnd, &ps); return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}
static BOOL CALLBACK findPage(HWND hwnd, LPARAM) {
  if (GetDlgItem(hwnd, 1004) && GetDlgItem(hwnd, 1016)) { page = hwnd; return FALSE; }
  return TRUE;
}
extern "C" __declspec(dllexport) void __cdecl Stop(HWND, int, wchar_t*, Stack**, void*);
extern "C" __declspec(dllexport) void __cdecl Start(HWND hwnd, int, wchar_t*, Stack** stack, void*) {
  if (panel) return;
  wchar_t folder[1024]; pop(stack, folder, 1024);
  parent = hwnd; page = nullptr; EnumChildWindows(parent, findPage, 0);
  if (!page) return;
  progress = InstallProgress(); slideIndex = 0; finished = awaitingExtractor = paused = false; rangeMax = 100;
  lastSlide = detailSince = GetTickCount64(); *detailText = 0;
  lstrcpyW(phase, L"正在准备安装，请稍候…");
  GdiplusStartupInput startup;
  if (GdiplusStartup(&gdip, &startup, nullptr) != Ok) return;
  for (int i = 0; i < slideCount; ++i) {
    wchar_t file[1200]; wsprintfW(file, L"%s\\%s", folder, artFiles[i]);
    art[i] = new Image(file);
    if (art[i]->GetLastStatus() != Ok) { delete art[i]; art[i] = nullptr; }
  }
  {
    wchar_t iconPath[1200]; wsprintfW(iconPath, L"%s\\%s", folder, brandFile);
    brandIcon = new Image(iconPath);
    if (brandIcon->GetLastStatus() != Ok) { delete brandIcon; brandIcon = nullptr; }
  }
  WNDCLASSW cls = {}; cls.lpfnWndProc = panelProc; cls.hInstance = instance;
  cls.lpszClassName = L"UrchinInstallerPanel"; cls.hCursor = LoadCursor(nullptr, IDC_ARROW);
  RegisterClassW(&cls);
  GetWindowRect(parent, &originalWindow);
  originalFrame = GetWindowLongPtrW(parent, GWL_STYLE) & (WS_CAPTION | WS_THICKFRAME);
  RECT work; SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  float scale = (originalWindow.right - originalWindow.left) / 500.0f;
  if (980 * scale > work.right - work.left - 40) scale = (work.right - work.left - 40) / 980.0f;
  if (640 * scale > work.bottom - work.top - 40) scale = (work.bottom - work.top - 40) / 640.0f;
  int width = (int)(980 * scale), height = (int)(640 * scale);
  savedCount = 0;
  for (HWND child = GetWindow(parent, GW_CHILD); child && savedCount < 64; child = GetWindow(child, GW_HWNDNEXT)) {
    // IsWindowVisible also checks ancestors; on a first-page SHOW callback
    // the parent may still be hidden. Preserve each control's own flag.
    saved[savedCount++] = {child, (GetWindowLongPtrW(child, GWL_STYLE) & WS_VISIBLE) != 0};
    ShowWindow(child, SW_HIDE);
  }
  nativeBar = GetDlgItem(page, 1004);
  active = true;
  rangeMax = (int)SendMessageW(nativeBar, PBM_GETRANGE, FALSE, 0);
  SetWindowSubclass(nativeBar, progressProc, 1, 0);
  SetWindowLongPtrW(parent, GWL_STYLE, GetWindowLongPtrW(parent, GWL_STYLE) & ~(WS_CAPTION | WS_THICKFRAME));
  SetWindowPos(parent, nullptr, work.left + (work.right - work.left - width) / 2,
               work.top + (work.bottom - work.top - height) / 2, width, height, SWP_FRAMECHANGED | SWP_NOZORDER);
  RECT client; GetClientRect(parent, &client);
  panel = CreateWindowExW(0, cls.lpszClassName, phase, WS_CHILD | WS_VISIBLE | WS_TABSTOP,
                          0, 0, client.right, client.bottom, parent, nullptr, instance, nullptr);
  if (panel && SetTimer(panel, 1, 120, nullptr)) SetFocus(panel);
  else Stop(nullptr, 0, nullptr, nullptr, nullptr);
}
extern "C" __declspec(dllexport) void __cdecl Phase(HWND, int, wchar_t*, Stack** stack, void*) {
  wchar_t value[256]; pop(stack, value, 256);
  if (panel) SendMessageW(panel, WM_APP + 1, 0, (LPARAM)value);
}
extern "C" __declspec(dllexport) void __cdecl Complete(HWND, int, wchar_t*, Stack**, void*) {
  if (panel) SendMessageW(panel, WM_APP + 2, 0, 0);
}
extern "C" __declspec(dllexport) void __cdecl Stop(HWND, int, wchar_t*, Stack**, void*) {
  if (!active) return;
  active = false;
  if (panel) { KillTimer(panel, 1); DestroyWindow(panel); panel = nullptr; }
  RemoveWindowSubclass(nativeBar, progressProc, 1);
  for (int i = 0; i < slideCount; ++i) { delete art[i]; art[i] = nullptr; }
  delete brandIcon; brandIcon = nullptr;
  GdiplusShutdown(gdip); gdip = 0;
  SetWindowLongPtrW(parent, GWL_STYLE, (GetWindowLongPtrW(parent, GWL_STYLE) & ~(WS_CAPTION | WS_THICKFRAME)) | originalFrame);
  SetWindowPos(parent, nullptr, originalWindow.left, originalWindow.top,
               originalWindow.right - originalWindow.left, originalWindow.bottom - originalWindow.top,
               SWP_FRAMECHANGED | SWP_NOZORDER);
  for (int i = 0; i < savedCount; ++i) ShowWindow(saved[i].hwnd, saved[i].visible ? SW_SHOW : SW_HIDE);
  // NSIS reuses IDOK as the finish action, even if it was hidden initially.
  ShowWindow(GetDlgItem(parent, IDOK), SW_SHOWNA);
  ShowWindow(GetDlgItem(parent, IDCANCEL), SW_SHOWNA);
}
BOOL WINAPI DllMain(HINSTANCE dll, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) instance = dll;
  return TRUE;
}
