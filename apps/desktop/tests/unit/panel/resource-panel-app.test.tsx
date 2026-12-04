/* eslint-disable
  @typescript-eslint/require-await,
  @typescript-eslint/non-nullable-type-assertion-style
  -- 测试 mock（invoke mock 回调无 await）与 DOM 断言（closest 收窄）
*/
/**
 * 下载管理面板（ResourcePanelApp：资源列表 / 下载列表 双选项卡）交互测试
 *
 * 下载列表行为自 bookmark-panel-app.test.tsx 迁移（2026-11-24 起下载列表由
 * ResourcePanelApp 承载，BookmarkPanelApp 仅保留收藏夹/历史两 tab）。
 * 断言语义与迁移前一致：选项菜单打开设置、行状态元信息与操作按钮、
 * 未知总量的不定进度、操作刷新语义（show 不刷新）、500ms 轮询随卸载停止。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { DownloadItem } from '@urchin/ipc-contract';
import { ResourcePanelApp } from '../../../src/renderer/panel/ResourcePanelApp';

const invoke = vi.fn();
/** 主进程 → 面板页面的选项卡推送回调（clipper:select-tab） */
let selectTabListener: ((payload: unknown) => void) | undefined;
const on = vi.fn((channel: string, callback: (payload: unknown) => void) => {
  if (channel === 'clipper:select-tab') selectTabListener = callback;
  return () => {
    selectTabListener = undefined;
  };
});

/** 资源 tab 挂载即扫描：合法空响应与就绪媒体组件，避免 zod 解析失败走错误分支 */
const EMPTY_SCAN = { resources: [] };
const MEDIA_READY = { state: 'ready', version: '7.0.0', receivedBytes: 1, totalBytes: 1 };

const DL_PROGRESS: DownloadItem = {
  id: 'dl-1',
  filename: 'setup.exe',
  url: 'https://dl.example.com/setup.exe',
  state: 'progressing',
  receivedBytes: 512 * 1024,
  totalBytes: 1024 * 1024,
  savePath: 'C:\\dl\\setup.exe',
  startTime: 1,
};
const DL_DONE: DownloadItem = {
  id: 'dl-2',
  filename: 'doc.pdf',
  url: 'https://dl.example.com/doc.pdf',
  state: 'completed',
  receivedBytes: 1024 * 1024,
  totalBytes: 1024 * 1024,
  savePath: 'C:\\dl\\doc.pdf',
  startTime: 1,
  endTime: 2,
};

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'download.scan') return EMPTY_SCAN;
    if (channel === 'download.mediaState') return MEDIA_READY;
    if (channel === 'download.list') return { downloads: [] };
    if (channel === 'tab.list') return { tabs: [{ id: 9, active: true }] };
    return {};
  });
  on.mockClear();
  selectTabListener = undefined;
  Object.defineProperty(window, 'urchin', {
    value: { invoke, on },
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

describe('ResourcePanelApp · tab 结构', () => {
  it('hides filtered noise by default and opens a safe image preview without selecting it', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan')
        return {
          resources: [
            {
              id: 'photo',
              url: 'https://example.com/photo.jpg',
              name: 'photo',
              category: 'picture',
              stream: false,
            },
            {
              id: 'icon',
              url: 'https://example.com/icon.jpg',
              name: 'icon',
              category: 'picture',
              stream: false,
              excludedReason: '图标或页面装饰',
            },
          ],
        };
      if (channel === 'download.preview') return { dataUrl: 'data:image/jpeg;base64,AA==' };
      if (channel === 'download.mediaState') return MEDIA_READY;
      return {};
    });
    render(<ResourcePanelApp />);
    await screen.findByLabelText('选择 photo');
    expect(screen.queryByLabelText('选择 icon')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/显示被过滤资源/));
    expect(screen.getByLabelText('选择 icon')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('预览 photo').querySelector('img')).not.toBeNull(),
    );
    fireEvent.click(screen.getByLabelText('预览 photo'));
    expect(screen.getByRole('dialog', { name: '图片预览' })).toBeInTheDocument();
    expect(screen.getByLabelText('选择 photo')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('关闭图片预览'));
    expect(screen.queryByRole('dialog', { name: '图片预览' })).not.toBeInTheDocument();
  });
  it('renders resource and downloads tabs, lazy-loading downloads on activation', async () => {
    render(<ResourcePanelApp />);
    // 挂载即扫描资源 tab；下载列表未激活不拉取
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.scan')).toBe(true);
    });
    expect(invoke.mock.calls.some(([ch]) => ch === 'download.list')).toBe(false);

    // 切下载列表 → download.list；空列表显示空态
    fireEvent.click(screen.getByText('下载列表'));
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.list')).toBe(true);
    });
    expect(await screen.findByText('暂无下载记录')).toBeInTheDocument();
  });

  it('opens directly on the downloads tab (tab=downloads) without scanning the page', async () => {
    // 下载动作自动弹出：主进程以 ?tab=downloads 加载，首帧即下载列表
    window.history.replaceState({}, '', '/panel.html?mode=downloads&tabId=1&tab=downloads');
    render(<ResourcePanelApp />);
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.list')).toBe(true);
    });
    expect(screen.getByRole('tab', { name: '下载列表' })).toHaveAttribute('aria-selected', 'true');
    // 下载列表首屏不必探查网页（也避免标签失效时闪出错误条）
    expect(invoke.mock.calls.some(([ch]) => ch === 'download.scan')).toBe(false);
  });

  it('switches tab in place when main pushes clipper:select-tab', async () => {
    render(<ResourcePanelApp />);
    await screen.findByText('资源列表');
    expect(screen.getByRole('tab', { name: '资源列表' })).toHaveAttribute('aria-selected', 'true');

    // 面板已打开时又有下载动作 → 主进程推送切 tab（不重建窗口）
    expect(selectTabListener).toBeTypeOf('function');
    act(() => {
      selectTabListener?.({ tab: 'downloads' });
    });
    expect(screen.getByRole('tab', { name: '下载列表' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.list')).toBe(true);
    });
  });
});

describe('ResourcePanelApp · 下载列表', () => {
  it('should open download directory settings from the options list even when empty', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan') return EMPTY_SCAN;
      if (channel === 'download.mediaState') return MEDIA_READY;
      if (channel === 'download.list') return { downloads: [] };
      if (channel === 'tab.list') return { tabs: [{ id: 9, active: true }] };
      return {};
    });
    render(<ResourcePanelApp />);
    fireEvent.click(screen.getByText('下载列表'));

    await screen.findByText('暂无下载记录');
    fireEvent.click(screen.getByRole('button', { name: '下载选项' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '下载目录关联设置' }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('tab.loadUrl', {
        tabId: 9,
        url: 'urchin://settings?tab=data',
      });
      expect(invoke).toHaveBeenCalledWith('download.close', {});
    });
  });

  it('should render rows with per-state meta and action buttons', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan') return EMPTY_SCAN;
      if (channel === 'download.mediaState') return MEDIA_READY;
      if (channel === 'download.list') return { downloads: [DL_PROGRESS, DL_DONE] };
      return {};
    });
    render(<ResourcePanelApp />);
    fireEvent.click(screen.getByText('下载列表'));

    await screen.findByText('setup.exe');
    expect(screen.getByText('doc.pdf')).toBeInTheDocument();

    // progressing：大小 + 首轮速度采样为 0 → 显示 …；按钮 暂停/取消
    const progressRow = screen.getByText('setup.exe').closest('.dl-item')!;
    expect(progressRow.className).not.toContain('indeterminate');
    expect(
      within(progressRow as HTMLElement).getByText(/512.0 KB \/ 1.0 MB · …/),
    ).toBeInTheDocument();
    expect(within(progressRow as HTMLElement).getByText('暂停')).toBeInTheDocument();
    expect(within(progressRow as HTMLElement).getByText('取消')).toBeInTheDocument();

    // completed：已完成 · 大小；按钮 📂
    const doneRow = screen.getByText('doc.pdf').closest('.dl-item')!;
    expect(within(doneRow as HTMLElement).getByText('已完成 · 1.0 MB')).toBeInTheDocument();
    expect(within(doneRow as HTMLElement).getByTitle('在文件夹中显示')).toBeInTheDocument();

    // 进度条填充 50%（jsdom CSSOM 会把 50.0% 规范化为 50%，故用 parseFloat 比较）
    const fill = progressRow.querySelector('.progress-bar-fill') as HTMLElement;
    expect(Number.parseFloat(fill.style.width)).toBeCloseTo(50);
  });

  it('should show indeterminate bar for unknown total size', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan') return EMPTY_SCAN;
      if (channel === 'download.mediaState') return MEDIA_READY;
      if (channel === 'download.list') {
        return {
          downloads: [{ ...DL_PROGRESS, totalBytes: 0 }],
        };
      }
      return {};
    });
    render(<ResourcePanelApp />);
    fireEvent.click(screen.getByText('下载列表'));

    const row = (await screen.findByText('setup.exe')).closest('.dl-item')!;
    expect(row.className).toContain('indeterminate');
    const fill = row.querySelector('.progress-bar-fill') as HTMLElement;
    // 未知总量：不定进度动画（无内联宽度，宽度由 CSS !important 接管）
    expect(fill.style.width).toBe('');
  });

  it('should invoke pause/resume/show actions and clear', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan') return EMPTY_SCAN;
      if (channel === 'download.mediaState') return MEDIA_READY;
      if (channel === 'download.list') return { downloads: [DL_PROGRESS, DL_DONE] };
      return {};
    });
    render(<ResourcePanelApp />);
    fireEvent.click(screen.getByText('下载列表'));
    await screen.findByText('setup.exe');
    const listCallsAfterLoad = invoke.mock.calls.filter(([ch]) => ch === 'download.list').length;

    // 暂停 → download.pause + 刷新
    fireEvent.click(screen.getByText('暂停'));
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.pause')).toBe(true);
    });
    const pause = invoke.mock.calls.find(([ch]) => ch === 'download.pause');
    expect(pause![1]).toEqual({ id: 'dl-1' });
    await waitFor(() => {
      expect(invoke.mock.calls.filter(([ch]) => ch === 'download.list').length).toBeGreaterThan(
        listCallsAfterLoad,
      );
    });

    // 📂 在文件夹中显示 → download.showInFolder，且不触发刷新（原语义 act !== 'show'）
    const showCallsBefore = invoke.mock.calls.filter(([ch]) => ch === 'download.list').length;
    fireEvent.click(screen.getByTitle('在文件夹中显示'));
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.showInFolder')).toBe(true);
    });
    expect(invoke.mock.calls.filter(([ch]) => ch === 'download.list').length).toBe(showCallsBefore);

    // 清空已结束的下载 → download.clear + 刷新
    fireEvent.click(screen.getByText('清空已结束的下载'));
    await waitFor(() => {
      expect(invoke.mock.calls.some(([ch]) => ch === 'download.clear')).toBe(true);
    });
  });

  it('should poll download.list every 500ms while active and stop on unmount', async () => {
    vi.useFakeTimers();
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'download.scan') return EMPTY_SCAN;
      if (channel === 'download.mediaState') return MEDIA_READY;
      if (channel === 'download.list') return { downloads: [DL_PROGRESS] };
      return {};
    });
    const { unmount } = render(<ResourcePanelApp />);
    fireEvent.click(screen.getByText('下载列表'));
    // 冲刷首拉微任务（fake timers 下不用 findBy*：其内部依赖定时器）
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('setup.exe')).toBeInTheDocument();
    const afterLoad = invoke.mock.calls.filter(([ch]) => ch === 'download.list').length;

    // 500ms 轮询间隔（DOWNLOAD_POLL_MS，约束不变）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(invoke.mock.calls.filter(([ch]) => ch === 'download.list').length).toBe(afterLoad + 1);

    // 卸载 → 轮询停止（DownloadsTab 切离/卸载 stopPolling）
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(invoke.mock.calls.filter(([ch]) => ch === 'download.list').length).toBe(afterLoad + 1);
  });
});
