// Native NSIS UI: self-drawn installation page with single-line live details.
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
static Image* art[4];
static InstallProgress progress;
static int slideIndex, rangeMax = 100, previousPosition;
static bool finished, awaitingExtractor, paused, active;
static ULONGLONG lastSlide, detailSince;
static wchar_t phase[256], detailText[4096];
static HINSTANCE instance;
static const wchar_t* artFiles[] = {L"onboarding.png", L"ai-reading.png", L"workspace.png", L"office.png"};
static const int artIndex[] = {0,1,1,1,2,2,2,1,3,3,3,2,2,2,0,0};
static const wchar_t* steps[][3] = {
  {L"打开感兴趣的网页",L"连接你的 AI 服务",L"建立第一个工作区"},
  {L"打开一篇文章",L"进入 AI 面板提问",L"回到原文核对要点"},
  {L"选择 AI 服务",L"填写连接信息",L"选择模型并开始对话"},
  {L"找到相关资料",L"请 AI 提炼观点",L"逐条核对原始依据"},
  {L"按项目建立空间",L"整理相关页面",L"切换任务保留现场"},
  {L"打开参考页面",L"启用双栏对照",L"一边阅读一边整理"},
  {L"集中相关标签",L"按任务分组整理",L"关闭已完成的页面"},
  {L"发现有用内容",L"剪藏收集素材",L"保留原始来源"},
  {L"打开办公文件",L"阅读与编辑内容",L"保存你的工作成果"},
  {L"写下标题",L"列出关键提纲",L"逐段补充笔记"},
  {L"打开 PDF 资料",L"双栏放置笔记",L"核对数字与引用"},
  {L"打开目标网页",L"启动开发者工具",L"检查页面与网络"},
  {L"选择需要的扩展",L"阅读权限说明",L"验证功能兼容性"},
  {L"Ctrl + L 地址栏",L"Ctrl + T 新标签",L"Ctrl + F 页内查找"},
  {L"收藏常用页面",L"集中管理下载",L"给资料起清晰名字"},
  {L"打开一个网页",L"配置 AI 并提问",L"开始你的探索"}
};
static_assert(sizeof(steps) / sizeof(steps[0]) == slideCount, "Every slide needs a guide");
static_assert(sizeof(artIndex) / sizeof(artIndex[0]) == slideCount, "Every slide needs artwork");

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
    g.Clear(Color(247, 249, 246));
    SolidBrush white(Color(255, 254, 250)), green(Color(28, 116, 89));
    Pen border(Color(219, 229, 220)); g.DrawRectangle(&border, 0, 0, 979, 639);
    g.FillEllipse(&green, 30, 23, 23, 23);
    text(g, L"U", 34, 22, 20, 26, 17, Color(255, 255, 255), true);
    text(g, L"顽童浏览器", 65, 23, 180, 28, 19, Color(29, 63, 50), true);
    text(g, L"URCHIN BROWSER", 230, 30, 210, 20, 10, Color(106, 127, 115));
    text(g, L"正在安装 · 好奇即将启程", 680, 29, 232, 24, 12, Color(95, 117, 105));
    text(g, L"—", 939, 23, 28, 28, 17, Color(80, 106, 92));
    g.FillRectangle(&white, 28, 78, 924, 422);
    const Slide& s = slides[slideIndex];
    Image* picture = art[artIndex[slideIndex]] ? art[artIndex[slideIndex]] : art[0];
    if (picture && picture->GetLastStatus() == Ok) g.DrawImage(picture, Rect(474, 90, 460, 307));
    text(g, s.tag, 58, 112, 390, 24, 13, Color(44, 134, 100), true);
    text(g, s.title, 55, 155, 420, 88, 31, Color(25, 58, 44), true);
    text(g, s.body, 58, 247, 410, 87, 16, Color(86, 104, 93));
    text(g, s.tip, 58, 349, 402, 50, 12, Color(85, 126, 105));
    for (int i = 0; i < 3; ++i) {
      int x = 58 + i * 293;
      SolidBrush light(Color(233, 243, 233)); g.FillEllipse(&light, x, 416, 25, 25);
      wchar_t n[4]; wsprintfW(n, L"%d", i + 1);
      text(g, n, (float)x + 8, 419, 20, 22, 12, Color(28, 116, 89), true);
      text(g, steps[slideIndex][i], (float)x + 36, 419, 242, 30, 13, Color(68, 98, 78));
    }
    for (int i = 0; i < slideCount; ++i) {
      SolidBrush dot(i == slideIndex ? Color(34, 139, 109) : Color(205, 221, 207));
      g.FillEllipse(&dot, 61 + i * 15, 474, 5, 5);
    }
    wchar_t counter[32]; wsprintfW(counter, L"%02d / %02d", slideIndex + 1, slideCount);
    text(g, counter, 325, 466, 110, 22, 12, Color(108, 129, 113));
    text(g, L"‹", 839, 459, 25, 35, 26, Color(54, 108, 77));
    text(g, paused ? L"▶" : L"Ⅱ", 878, 469, 25, 22, 12, Color(54, 108, 77));
    text(g, L"›", 919, 459, 25, 35, 26, Color(54, 108, 77));
    text(g, phase, 40, 518, 810, 27, 14, Color(48, 91, 65));
    wchar_t percent[16]; wsprintfW(percent, L"%d%%", progress.shown);
    text(g, percent, 884, 511, 84, 35, 24, Color(22, 112, 80), true);
    SolidBrush track(Color(221, 232, 222)); g.FillRectangle(&track, 40, 558, 900, 7);
    if (progress.shown) g.FillRectangle(&green, 40, 558, 900 * progress.shown / 100, 7);
    text(g, L"安装详情", 40, 590, 80, 22, 11, Color(115, 133, 120));
    Font font(L"Microsoft YaHei UI", 12, FontStyleRegular, UnitPixel);
    RectF measured; g.MeasureString(detailText, -1, &font, PointF(0, 0), &measured);
    float offset = 0;
    if (measured.Width > 810 && GetTickCount64() - detailSince > 1500) {
      ULONGLONG elapsed = GetTickCount64() - detailSince - 1500;
      offset = (float)((elapsed * 40 / 1000) % (ULONGLONG)(measured.Width + 80));
    }
    GraphicsState clip = g.Save(); g.SetClip(Rect(126, 584, 814, 30));
    text(g, detailText, 126 - offset, 589, measured.Width + 15, 24, 12, Color(112, 132, 119));
    if (offset > 0) text(g, detailText, 126 - offset + measured.Width + 80, 589, measured.Width + 15, 24, 12, Color(112, 132, 119));
    g.Restore(clip);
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
  for (int i = 0; i < 4; ++i) {
    wchar_t file[1200]; wsprintfW(file, L"%s\\%s", folder, artFiles[i]);
    art[i] = new Image(file);
    if (art[i]->GetLastStatus() != Ok) { delete art[i]; art[i] = nullptr; }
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
  for (int i = 0; i < 4; ++i) { delete art[i]; art[i] = nullptr; }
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
