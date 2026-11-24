// Native NSIS UI extension. No browser, network, .NET or additional runtime.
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
struct Saved { HWND hwnd; RECT rect; };
static Saved saved[64];
static int savedCount;
static HWND parent, page, nativeBar, panel;
static RECT originalWindow;
static ULONG_PTR gdip;
static Image* art;
static InstallProgress progress;
static int slideIndex, ticks, rangeMax = 100;
static bool finished;
static bool awaitingExtractor;
static int previousPosition;
static wchar_t phase[256];
static HINSTANCE instance;

static void pop(Stack** stack, wchar_t* dest, int capacity) {
  if (!stack || !*stack) { *dest = 0; return; }
  Stack* top = *stack;
  lstrcpynW(dest, top->text, capacity);
  *stack = top->next;
  GlobalFree(top);
}
static void text(Graphics& g, const wchar_t* value, float x, float y, float w, float h,
                 float size, Color color, bool bold = false) {
  Font font(L"Microsoft YaHei UI", size, bold ? FontStyleBold : FontStyleRegular, UnitPixel);
  SolidBrush brush(color);
  RectF box(x, y, w, h);
  g.DrawString(value, -1, &font, box, nullptr, &brush);
}
static LRESULT CALLBACK progressProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp,
                                    UINT_PTR, DWORD_PTR) {
  if (msg == PBM_SETRANGE32) { rangeMax = (int)lp; awaitingExtractor = false; }
  if (msg == PBM_SETRANGE) { rangeMax = HIWORD(lp); awaitingExtractor = false; }
  LRESULT result = DefSubclassProc(hwnd, msg, wp, lp);
  if (!finished && msg == PBM_SETPOS) {
    // Between the phase hook and the extractor, NSIS still reports script
    // instruction positions. Wait for the extractor's reset/range handover.
    if (awaitingExtractor && (int)wp < previousPosition) awaitingExtractor = false;
    previousPosition = (int)wp;
    // NSIS's instruction counter keeps emitting 0..30000 while an extractor
    // temporarily owns a smaller range. Do not mistake its clamped value for
    // an archive reaching 100%.
    if (!awaitingExtractor && (int)wp >= 0 && (int)wp <= rangeMax) progress.observe((int)wp, rangeMax);
  } else if (!finished && (msg == PBM_DELTAPOS || msg == PBM_STEPIT)) {
    progress.observe((int)SendMessageW(hwnd, PBM_GETPOS, 0, 0), rangeMax);
  }
  return result;
}
static LRESULT CALLBACK panelProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == WM_APP + 1) {
    awaitingExtractor = true;
    previousPosition = (int)SendMessageW(nativeBar, PBM_GETPOS, 0, 0);
    progress.beginExtraction();
    lstrcpynW(phase, (const wchar_t*)lp, 256);
    InvalidateRect(hwnd, nullptr, FALSE);
    return 0;
  }
  if (msg == WM_APP + 2) {
    finished = true; progress.complete(); lstrcpyW(phase, L"安装完成，准备开始探索");
    InvalidateRect(hwnd, nullptr, FALSE); UpdateWindow(hwnd);
    return 0;
  }
  if (msg == WM_TIMER) {
    progress.tick();
    if (++ticks % 167 == 0 && !finished) slideIndex = (slideIndex + 1) % slideCount;
    wchar_t accessible[512];
    wsprintfW(accessible, L"%s %d%% — %s", phase, progress.shown, slides[slideIndex].title);
    SetWindowTextW(hwnd, accessible);
    InvalidateRect(hwnd, nullptr, FALSE);
    return 0;
  }
  if (msg == WM_ERASEBKGND) return 1;
  if (msg == WM_PAINT) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(hwnd, &ps);
    RECT rc; GetClientRect(hwnd, &rc);
    Bitmap buffer(rc.right, rc.bottom);
    Graphics g(&buffer);
    g.ScaleTransform(rc.right / 700.0f, rc.bottom / 310.0f);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetTextRenderingHint(TextRenderingHintClearTypeGridFit);
    g.Clear(Color(250, 249, 245));
    if (art && art->GetLastStatus() == Ok) g.DrawImage(art, Rect(410, 5, 290, 210));
    const Slide& s = slides[slideIndex];
    text(g, L"URCHIN BROWSER  /  顽童浏览器", 22, 15, 420, 20, 11, Color(62, 108, 94));
    text(g, s.tag, 22, 47, 380, 20, 12, Color(41, 126, 101));
    text(g, s.title, 20, 75, 400, 45, 25, Color(24, 49, 42), true);
    text(g, s.body, 22, 124, 390, 66, 14, Color(77, 94, 88));
    text(g, s.tip, 22, 196, 650, 25, 12, Color(83, 110, 100));
    for (int i = 0; i < slideCount; ++i) {
      SolidBrush dot(i == slideIndex ? Color(34, 139, 109) : Color(207, 221, 215));
      g.FillEllipse(&dot, 22 + i * 13, 231, 5, 5);
    }
    text(g, phase, 22, 252, 590, 22, 13, Color(39, 75, 62));
    wchar_t percent[16]; wsprintfW(percent, L"%d%%", progress.shown);
    text(g, percent, 630, 248, 65, 28, 18, Color(24, 101, 78), true);
    SolidBrush track(Color(223, 232, 226)), fill(Color(34, 139, 109));
    g.FillRectangle(&track, 22, 284, 656, 7);
    if (progress.shown) g.FillRectangle(&fill, 22, 284, 656 * progress.shown / 100, 7);
    Graphics output(dc); output.DrawImage(&buffer, 0, 0);
    EndPaint(hwnd, &ps);
    return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}
static void save(HWND hwnd, HWND relative) {
  if (!hwnd || savedCount == 64) return;
  Saved& item = saved[savedCount++]; item.hwnd = hwnd;
  GetWindowRect(hwnd, &item.rect);
  MapWindowPoints(nullptr, relative, (POINT*)&item.rect, 2);
}
static void move(HWND hwnd, int x, int y, int w, int h) {
  if (hwnd) MoveWindow(hwnd, x, y, w, h, TRUE);
}
static BOOL CALLBACK findPage(HWND hwnd, LPARAM) {
  if (GetDlgItem(hwnd, 1004) && GetDlgItem(hwnd, 1016)) { page = hwnd; return FALSE; }
  return TRUE;
}
extern "C" __declspec(dllexport) void __cdecl Start(HWND hwnd, int, wchar_t*, Stack** stack, void*) {
  if (panel) return;
  wchar_t path[1024]; pop(stack, path, 1024);
  parent = hwnd; page = nullptr;
  EnumChildWindows(parent, findPage, 0);
  if (!page) return; // Graceful fallback: keep the standard installer usable.
  progress = InstallProgress(); slideIndex = ticks = 0; finished = awaitingExtractor = false; rangeMax = 100;
  lstrcpyW(phase, L"正在准备安装，请稍候…");
  GdiplusStartupInput startup;
  if (GdiplusStartup(&gdip, &startup, nullptr) != Ok) return;
  art = new Image(path); WNDCLASSW cls = {}; cls.lpfnWndProc = panelProc; cls.hInstance = instance;
  cls.lpszClassName = L"UrchinInstallerPanel"; cls.hCursor = LoadCursor(nullptr, IDC_ARROW);
  RegisterClassW(&cls);
  GetWindowRect(parent, &originalWindow);
  RECT oldPage; GetWindowRect(page, &oldPage);
  int oldW = oldPage.right - oldPage.left, oldH = oldPage.bottom - oldPage.top;
  // Work in physical pixels derived from NSIS's already DPI-scaled page.
  int newW = oldW * 140 / 100, bannerH = newW * 310 / 700;
  int dx = newW - oldW, dy = bannerH + oldH / 3;
  savedCount = 0;
  for (HWND child = GetWindow(parent, GW_CHILD); child; child = GetWindow(child, GW_HWNDNEXT)) save(child, parent);
  int topCount = savedCount;
  for (HWND child = GetWindow(page, GW_CHILD); child; child = GetWindow(child, GW_HWNDNEXT)) save(child, page);
  RECT work; SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  int width = originalWindow.right - originalWindow.left + dx;
  int height = originalWindow.bottom - originalWindow.top + dy;
  // Small screens: leave the original layout intact instead of clipping buttons.
  if (width > work.right - work.left || height > work.bottom - work.top) {
    delete art; art = nullptr; GdiplusShutdown(gdip); gdip = 0; return;
  }
  move(parent, work.left + (work.right - work.left - width) / 2,
       work.top + (work.bottom - work.top - height) / 2, width, height);
  for (int i = 0; i < topCount; ++i) {
    Saved& a = saved[i]; int w = a.rect.right - a.rect.left, h = a.rect.bottom - a.rect.top;
    if (a.hwnd == page) move(a.hwnd, a.rect.left, a.rect.top, w + dx, h + dy);
    else if (a.rect.top >= oldPage.bottom - originalWindow.top - 35)
      move(a.hwnd, a.rect.left + (w < oldW / 2 ? dx : 0), a.rect.top + dy, w + (w >= oldW / 2 ? dx : 0), h);
    else if (w >= oldW / 2) move(a.hwnd, a.rect.left, a.rect.top, w + dx, h);
  }
  nativeBar = GetDlgItem(page, 1004);
  ShowWindow(nativeBar, SW_HIDE);
  ShowWindow(GetDlgItem(page, 1027), SW_HIDE);
  HWND detail = GetDlgItem(page, 1016), status = GetDlgItem(page, 1006);
  move(status, 0, bannerH + 6, newW, 22);
  move(detail, 0, bannerH + 30, newW, oldH + dy - bannerH - 30);
  ShowWindow(detail, SW_SHOW);
  rangeMax = (int)SendMessageW(nativeBar, PBM_GETRANGE, FALSE, 0);
  SetWindowSubclass(nativeBar, progressProc, 1, 0);
  panel = CreateWindowExW(0, cls.lpszClassName, phase, WS_CHILD | WS_VISIBLE,
                          0, 0, newW, bannerH, page, nullptr, instance, nullptr);
  SetTimer(panel, 1, 120, nullptr);
}
extern "C" __declspec(dllexport) void __cdecl Phase(HWND, int, wchar_t*, Stack** stack, void*) {
  wchar_t value[256]; pop(stack, value, 256);
  if (panel) SendMessageW(panel, WM_APP + 1, 0, (LPARAM)value);
}
extern "C" __declspec(dllexport) void __cdecl Complete(HWND, int, wchar_t*, Stack**, void*) {
  if (!panel) return;
  SendMessageW(panel, WM_APP + 2, 0, 0);
}
extern "C" __declspec(dllexport) void __cdecl Stop(HWND, int, wchar_t*, Stack**, void*) {
  if (!panel) return;
  KillTimer(panel, 1); RemoveWindowSubclass(nativeBar, progressProc, 1);
  DestroyWindow(panel); panel = nullptr;
  delete art; art = nullptr; GdiplusShutdown(gdip); gdip = 0;
  for (int i = 0; i < savedCount; ++i) {
    Saved& a = saved[i]; move(a.hwnd, a.rect.left, a.rect.top, a.rect.right - a.rect.left, a.rect.bottom - a.rect.top);
  }
  move(parent, originalWindow.left, originalWindow.top, originalWindow.right - originalWindow.left, originalWindow.bottom - originalWindow.top);
  ShowWindow(nativeBar, SW_SHOW);
}
BOOL WINAPI DllMain(HINSTANCE dll, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) instance = dll;
  return TRUE;
}
