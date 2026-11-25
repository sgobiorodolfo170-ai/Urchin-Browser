/**
 * Urchin Browser · 渲染进程入口
 *
 * 依据：02-架构设计 §1 进程模型 / 04-模块全景 M2* Tab UI 镜像
 * v0.1 W2-D1：挂载 React + ThemeProvider + 全局样式
 *
 * 2026-10-23：底部状态栏改为独立透明子窗口悬浮于网页之上。该子窗口加载同一
 * index.html 并附加 ?view=statusbar 查询参数，此处按参数动态导入对应入口：
 * - 主窗口：动态导入 App（含完整功能模块，按需拆分 chunk）
 * - 状态栏子窗口：仅动态导入 StatusBarRoot（轻量 chunk，不加载 App/pi/AI 等，
 *   显著降低悬浮层渲染进程内存占用）
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import { displayNameForLocale } from '../shared/brand';
import { installGlobalErrorLogging } from './lib/client-error-logging';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

// 运行日志（设置 → 运行日志）：把渲染层 JS 异常与未处理 rejection 转交主进程落盘。
// 所有视图（主窗口 / 状态栏 / 悬浮球 / 剪藏 / 翻译卡）共用同一入口，故在此统一安装。
installGlobalErrorLogging();

const view = new URLSearchParams(location.search).get('view');
const isStatusBarView = view === 'statusbar';
const isBallView = view === 'statusbar-ball';
const isClipperView = view === 'clipper';
const isTranslateCardView = view === 'translate-card';
const isEryaView = view === 'erya-user' || view === 'erya-assistant';

// 主窗口入口：按 locale 设置浏览器名标题（子窗口 statusbar/ball/clipper/
// translate-card 各自在组件内设独立标题，不在此处覆盖）。index.html 静态
// <title> 为英文保底，React 加载后由此行按系统语言切换为中文。
if (!isStatusBarView && !isBallView && !isClipperView && !isTranslateCardView) {
  document.title = displayNameForLocale(navigator.language);
}

void (isEryaView
  ? import('./erya/bubble-app').then(({ EryaBubble }) =>
      createRoot(rootEl).render(
        <StrictMode>
          <EryaBubble />
        </StrictMode>,
      ),
    )
  : isStatusBarView
    ? import('./status-bar/status-bar-app').then(({ StatusBarRoot }) =>
        createRoot(rootEl).render(
          <StrictMode>
            <StatusBarRoot />
          </StrictMode>,
        ),
      )
    : isBallView
      ? import('./status-bar/status-bar-ball').then((mod) => {
          // status-bar-ball.tsx 自挂载（动态导入副作用）
          void mod;
        })
      : isClipperView
        ? import('./clipper/clipper-panel-app').then(({ ClipperPanelApp }) =>
            createRoot(rootEl).render(
              <StrictMode>
                <ClipperPanelApp />
              </StrictMode>,
            ),
          )
        : isTranslateCardView
          ? import('./translate/selection-card-app').then((mod) => {
              // selection-card-app.tsx 自挂载（动态导入副作用）
              void mod;
            })
          : import('./App').then(({ App }) =>
              import('./theme/theme-provider').then(({ ThemeProvider }) =>
                createRoot(rootEl).render(
                  <StrictMode>
                    <ThemeProvider>
                      <App />
                    </ThemeProvider>
                  </StrictMode>,
                ),
              ),
            ));
