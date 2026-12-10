/**
 * App 组件单元测试
 *
 * 验证：
 * 1. 初始化时通过 tab.list 加载标签列表
 * 2. 右侧栏渲染标签 + 新建按钮
 * 3. 下侧地址栏渲染后退/前进/刷新 + Omnibox
 * 4. 点击新建标签触发 tab.create
 * 5. 点击关闭标签触发 tab.close
 * 6. 点击标签触发 tab.setActive
 * 7. 主题切换按钮可用
 * 8. 订阅 tab:event 推送并更新 UI
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/theme/theme-provider';

interface TabSnapshot {
  readonly id: number;
  readonly windowId: number;
  readonly url: string;
  readonly title: string;
  readonly favicon?: string;
  readonly active: boolean;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly crashed: boolean;
  readonly indexInWindow: number;
  readonly paneId?: 'left' | 'right';
  readonly workspaceId?: string;
}

const mockInvoke = vi.fn();
const mockOn = vi.fn().mockReturnValue(() => undefined);
const mockOnMessagePort = vi.fn().mockReturnValue(() => undefined);
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
  mockInvoke.mockReset();
  mockOn.mockReset();
  mockOn.mockReturnValue(() => undefined);
  mockOnMessagePort.mockReset();
  mockOnMessagePort.mockReturnValue(() => undefined);
  Object.defineProperty(window, 'urchin', {
    value: {
      invoke: mockInvoke,
      on: mockOn,
      onMessagePort: mockOnMessagePort,
      platform: 'win32',
      versions: { electron: '32.0.0', chrome: '128.0.0', node: '22.0.0' },
    },
    writable: true,
    configurable: true,
  });
  localStorage.clear();
});

function makeTab(overrides: Partial<TabSnapshot> = {}): TabSnapshot {
  return {
    id: 1,
    windowId: 1,
    url: 'about:blank',
    title: '新标签页',
    active: true,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    indexInWindow: 0,
    ...overrides,
  };
}

function renderApp() {
  return render(
    <ThemeProvider defaultTheme="light">
      <App />
    </ThemeProvider>,
  );
}

/**
 * 模拟 pointer 双击（真实输入的事件序列：pointerdown/up ×2）。
 * 右侧栏展开/折叠已改用自研 pointer 双击检测（lib/double-tap.ts，修复
 * DOM dblclick 被拖窗表面与 OS 4px 落点容差吃掉的「双击丢步」），不再监听
 * DOM dblclick，测试须以 pointer 事件驱动。
 */
function pointerDoubleClick(el: HTMLElement): void {
  const base = { button: 0, pointerId: 1, isPrimary: true, bubbles: true };
  fireEvent.pointerDown(el, { ...base, screenX: 30, screenY: 300, clientX: 30, clientY: 300 });
  fireEvent.pointerUp(el, { ...base, screenX: 30, screenY: 300, clientX: 30, clientY: 300 });
  // 第二击带 2px 手抖（真实双击常态，自研检测容差内）
  fireEvent.pointerDown(el, { ...base, screenX: 32, screenY: 301, clientX: 32, clientY: 301 });
  fireEvent.pointerUp(el, { ...base, screenX: 32, screenY: 301, clientX: 32, clientY: 301 });
}

/**
 * 展开右侧栏（默认折叠态）。
 * 2026-08-14：底部折叠/展开按钮已移除，改为双击右侧边栏空白处展开/折叠。
 * 测试通过双击右侧栏（aside aria-label="右侧边栏"）模拟展开。
 */
async function expandRightSidebar(): Promise<void> {
  const sidebar = await screen.findByLabelText('右侧边栏');
  pointerDoubleClick(sidebar);
}

/** 取 App 最近一次注册的 ui.statusbar.action 监听（用于模拟悬浮层转发用户动作） */
function getStatusBarActionHandler(): (payload: unknown) => void {
  const call = [...mockOn.mock.calls].reverse().find((c) => c[0] === 'ui.statusbar.action');
  const handler = call?.[1] as ((payload: unknown) => void) | undefined;
  if (!handler) throw new Error('ui.statusbar.action handler not registered');
  return handler;
}

describe('App (Browser Shell)', () => {
  it('should load tabs via tab.list on mount', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 });
    });
  });

  it('keeps the address bar on the focused pane when the other pane changes tabs', async () => {
    const left = { ...makeTab({ url: 'https://left.example/' }), paneId: 'left' };
    const right = { ...makeTab({ id: 2, url: 'https://right.example/' }), paneId: 'right' };
    mockInvoke.mockImplementation((channel: string) => {
      switch (channel) {
        case 'tab.list':
          return Promise.resolve({ tabs: [left] });
        case 'tab.create':
          return Promise.resolve({ tab: right });
        case 'bookmark.search':
          return Promise.resolve({ bookmarks: [] });
        default:
          return Promise.resolve({});
      }
    });
    const { container } = renderApp();
    const expectUrl = async (url: string) => {
      await waitFor(() => {
        const call = (mockInvoke.mock.calls as [string, unknown][])
          .filter(([channel]) => channel === 'ui.statusbar.sync')
          .at(-1);
        expect(call?.[1]).toEqual(expect.objectContaining({ url }));
      });
    };
    await expectUrl(left.url);

    fireEvent.click(screen.getByLabelText('切换为双栏布局'));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'tab.create',
        expect.objectContaining({ paneId: 'right' }),
      ),
    );
    const onTabEvent = mockOn.mock.calls.find(([channel]) => channel === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;
    if (!onTabEvent) throw new Error('tab:event handler not registered');

    act(() => onTabEvent({ type: 'created', snapshot: right }));
    await expectUrl(left.url);

    act(() => onTabEvent({ type: 'focused', snapshot: right }));
    await expectUrl(right.url);
    const rightPane = container.querySelector('[data-pane="right"]');
    expect(rightPane?.querySelector('[data-pane-focus-ring]')).toHaveClass('z-0');
    expect(rightPane).not.toHaveClass('ring-inset');

    fireEvent.click(
      within(container.querySelector<HTMLElement>('[data-pane="left"]')!).getByLabelText(
        '切换为单栏布局',
      ),
    );
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.splitLayout.set',
        expect.objectContaining({ enabled: false, focusedPane: 'right' }),
      ),
    );
    await expectUrl(right.url);
  });

  it('opens internal-page web links in the focused pane and workspace', async () => {
    const left = makeTab({
      url: 'urchin://notebook',
      workspaceId: 'left-work',
      paneId: 'left',
    });
    const right = makeTab({
      id: 2,
      url: 'urchin://mail',
      workspaceId: 'right-work',
      paneId: 'right',
      active: true,
    });
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [left, right] });
      if (channel === 'ui.sessionLayout.get') {
        return Promise.resolve({
          enabled: true,
          ratio: 0.5,
          focusedPane: 'right',
          left: { workspaceId: 'left-work', sidebar: { expanded: false, width: 48 } },
          right: { workspaceId: 'right-work', sidebar: { expanded: false, width: 48 } },
        });
      }
      if (channel === 'workspace.list') {
        return Promise.resolve({
          workspaces: [
            { id: 'left-work', name: '左工作区', color: 'blue', order: 0 },
            { id: 'right-work', name: '右工作区', color: 'red', order: 1 },
          ],
        });
      }
      if (channel === 'mail.account.list') {
        return Promise.resolve({
          accounts: [
            {
              id: 'a1',
              name: '测试账户',
              email: 'test@example.com',
              imapHost: 'imap.example.com',
              imapPort: 993,
              imapSecure: true,
              createdAt: 1,
              hasPassword: true,
            },
          ],
        });
      }
      if (channel === 'mail.folder.list') return Promise.resolve({ folders: [], fromCache: true });
      if (channel === 'mail.message.list') {
        return Promise.resolve({
          messages: [
            {
              uid: 9,
              folder: 'INBOX',
              flags: [],
              envelope: {
                subject: '工作区链接测试',
                from: 'test@example.com',
                to: [],
                date: '',
                size: 0,
              },
            },
          ],
          total: 1,
          fromCache: true,
        });
      }
      if (channel === 'mail.message.fetch') {
        return Promise.resolve({
          uid: 9,
          text: '打开 https://example.com/right-pane',
          attachments: [],
        });
      }
      if (channel === 'settings.get') return Promise.resolve({ value: null });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      return Promise.resolve({});
    });
    renderApp();

    fireEvent.click(await screen.findByRole('button', { name: /工作区链接测试/ }));
    fireEvent.click(await screen.findByRole('link', { name: 'https://example.com/right-pane' }));

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'https://example.com/right-pane',
        active: true,
        workspaceId: 'right-work',
        paneId: 'right',
      }),
    );
  });

  it('should hand local file opening to the main-process router (Ctrl+O → file.openPath)', async () => {
    // ADR-021 FA4/FA5：外部入口（Ctrl+O / 侧栏 / 拖放）统一交给主进程路由，
    // 渲染层不再自己 file.stat 判类型、也不拼 urchin:// 标签 URL。
    const tab = makeTab();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.open') return Promise.resolve({ path: 'C:\\docs\\note.md' });
      if (channel === 'file.openPath') return Promise.resolve({ ok: true });
      return Promise.resolve({ tabs: [tab] });
    });

    renderApp();
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 });
    });

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true });

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.openPath', {
        path: 'C:\\docs\\note.md',
        windowId: 1,
        origin: 'external',
      });
    });
    expect(mockInvoke).not.toHaveBeenCalledWith('file.stat', expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith('tab.create', expect.anything());
  });

  it('should render right sidebar with tabs and new tab button', async () => {
    const tab = makeTab({ id: 1, title: 'Urchin 首页', url: 'https://urchin.dev' });
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await expandRightSidebar();

    await waitFor(() => {
      expect(screen.getByText('Urchin 首页')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('新建标签')).toBeInTheDocument();
  });

  it('should sync status bar state with navigation flags (bottom bar moved to overlay)', async () => {
    const tab = makeTab({
      id: 1,
      url: 'https://urchin.dev',
      canGoBack: true,
      canGoForward: true,
    });
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    // 底部状态栏已移至独立悬浮子窗口，主窗口不再渲染后退/前进/刷新按钮；
    // App 通过 ui.statusbar.sync 将导航可用性同步给悬浮层。
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.statusbar.sync',
        expect.objectContaining({ visible: true, canGoBack: true, canGoForward: true }),
      );
    });
    expect(screen.queryByLabelText('后退')).toBeNull();
    expect(screen.queryByLabelText('前进')).toBeNull();
    expect(screen.queryByLabelText('刷新')).toBeNull();
    // 主题切换仍在主窗口标题栏
    expect(screen.getByLabelText('切换主题')).toBeInTheDocument();
  });

  it('should call tab.create when new tab button clicked', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await expandRightSidebar();

    await waitFor(() => {
      expect(screen.getByLabelText('新建标签')).toBeInTheDocument();
    });

    mockInvoke.mockClear();
    fireEvent.click(screen.getByLabelText('新建标签'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://newtab',
        active: true,
        workspaceId: 'default',
        paneId: 'left',
      });
    });
  });

  it('should call tab.create when collapsed-state top plus button clicked', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    // 2026-11-13 用户指令：折叠态顶部（工作区图标下方）新增「+」新建标签按钮，
    // 功能与展开态「+ 新建标签」完全一致（默认即为折叠态）
    const plusButton = await screen.findByLabelText('新建标签');
    expect(plusButton.tagName).toBe('BUTTON');

    mockInvoke.mockClear();
    fireEvent.click(plusButton);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://newtab',
        active: true,
        workspaceId: 'default',
        paneId: 'left',
      });
    });
  });

  it('should render workspace initial inside workspace color block (expanded bar)', async () => {
    const tab = makeTab();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'workspace.list') {
        return Promise.resolve({
          workspaces: [
            {
              id: 'default',
              name: '日常冲浪',
              color: 'blue',
              isDefault: true,
              createdAt: 0,
            },
          ],
        });
      }
      return Promise.resolve({ tabs: [tab] });
    });

    renderApp();
    await expandRightSidebar();

    // 2026-12-04 用户指令：展开态与折叠态一致，只显示当前工作区的一个图标
    // （原多图标选项卡条与「+ 新建工作区」已移除）。
    await waitFor(() => {
      expect(screen.getByText('日')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('切换工作区：日常冲浪')).toBeInTheDocument();
  });

  it('should call tab.close when close button clicked', async () => {
    const tab = makeTab({ id: 5, title: '关闭我' });
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await expandRightSidebar();

    await waitFor(() => {
      expect(screen.getByText('关闭我')).toBeInTheDocument();
    });

    mockInvoke.mockClear();
    fireEvent.click(screen.getByLabelText('关闭标签'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.close', { tabId: 5 });
    });
  });

  it('should close tab on double-click of expanded tab card', async () => {
    const tab = makeTab({ id: 5, title: '双击关闭我' });
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();
    await expandRightSidebar();
    await waitFor(() => expect(screen.getByText('双击关闭我')).toBeInTheDocument());

    mockInvoke.mockClear();
    fireEvent.doubleClick(screen.getByText('双击关闭我'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.close', { tabId: 5 });
    });
  });

  it('should close tab on double-click of collapsed tab icon', async () => {
    const tab = makeTab({ id: 7, title: '折叠图标', url: 'https://example.com/7' });
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();
    // 默认折叠态：图标按钮 aria-label="切换到标签 折叠图标"
    await waitFor(() => expect(screen.getByLabelText('切换到标签 折叠图标')).toBeInTheDocument());

    mockInvoke.mockClear();
    fireEvent.doubleClick(screen.getByLabelText('切换到标签 折叠图标'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.close', { tabId: 7 });
    });
  });

  it('should call tab.setActive when tab clicked', async () => {
    const tab1 = makeTab({ id: 1, active: true, title: 'Tab 1' });
    const tab2 = makeTab({ id: 2, active: false, title: 'Tab 2', indexInWindow: 1 });
    mockInvoke.mockResolvedValue({ tabs: [tab1, tab2] });

    renderApp();

    await expandRightSidebar();

    await waitFor(() => {
      expect(screen.getByText('Tab 2')).toBeInTheDocument();
    });

    mockInvoke.mockClear();
    fireEvent.click(screen.getByText('Tab 2'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.setActive', { tabId: 2 });
    });
  });

  describe('标签拖出窗口（出界挂起 → 主进程光标看护 → 拖回取消 / 松手提交）', () => {
    /**
     * 取 useTabDrag 注册的主进程事件监听（用于模拟主进程看护裁决回发：
     * reentered = 拖回取消 / committed = 松手提交，2026-11-13 重写）。
     */
    function getDetachDragHandler(channel: string): (payload: unknown) => void {
      const call = [...mockOn.mock.calls].reverse().find((c) => c[0] === channel);
      const handler = call?.[1] as ((payload: unknown) => void) | undefined;
      if (!handler) throw new Error(`${channel} handler not registered`);
      return handler;
    }

    /** 挂载 App（展开右栏、含一个 http 标签）并返回标签卡片元素 */
    async function setupHttpTabCard(): Promise<Element> {
      const tab = makeTab({ id: 1, url: 'https://example.com', title: '示例' });
      mockInvoke.mockResolvedValue({ tabs: [tab] });
      renderApp();
      await expandRightSidebar();
      await waitFor(() => expect(screen.getByText('示例')).toBeInTheDocument());
      const card = screen.getByText('示例').closest('[data-tab-card]');
      expect(card).not.toBeNull();
      // 内部页恒 draggable=false：拖拽走自定义指针事件，不走系统拖放
      expect(card).toHaveAttribute('draggable', 'false');
      return card!;
    }

    it('should report tab.detachDrag.start on leaving bounds instead of opening a window at once', async () => {
      const card = await setupHttpTabCard();

      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      // 指针移出窗口边界（clientX<0）→ 挂起并移交主进程看护，不再立即开窗（拖回支持）
      fireEvent.pointerMove(card, { pointerId: 1, clientX: -10, clientY: 300 });

      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('tab.detachDrag.start', {
          tabId: 1,
          url: 'https://example.com',
          workspaceId: 'default',
        });
      });
      // 开窗 + 关标签由主进程看护松手提交时完成，渲染层不再直接调用
      expect(mockInvoke).not.toHaveBeenCalledWith('window.createWithUrl', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.close', expect.anything());
    });

    it('should clear drag state on committed event (main opened window and closed tab)', async () => {
      const card = await setupHttpTabCard();

      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 1, clientX: -10, clientY: 300 });
      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('tab.detachDrag.start', expect.anything());
      });

      // 主进程窗外静止看门狗判定松手 → 提交并回发 committed
      act(() => getDetachDragHandler('tab.detachDrag.committed')({ tabId: 1 }));

      // 会话已由主进程终结：此后窗内松手不再补发 cancel（无活动拖拽）
      fireEvent.pointerUp(card, { pointerId: 1, clientX: 210, clientY: 300 });
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.detachDrag.cancel', expect.anything());
    });

    it('should resume normal drag after reentered and re-report start on next exit', async () => {
      const card = await setupHttpTabCard();

      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 1, clientX: -10, clientY: 300 });
      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('tab.detachDrag.start', expect.anything());
      });

      // 光标拖回窗内：主进程判定拖回成立
      act(() => getDetachDragHandler('tab.detachDrag.reentered')({ tabId: 1 }));

      // 拖回后窗内移动/松手无任何 detach 动作（标签保留）
      fireEvent.pointerMove(card, { pointerId: 1, clientX: 220, clientY: 300 });
      fireEvent.pointerUp(card, { pointerId: 1, clientX: 220, clientY: 300 });
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.detachDrag.cancel', expect.anything());

      // 再次出界 → 重新上报 start（支持反复拖出拖回）
      fireEvent.pointerDown(card, { pointerId: 2, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 2, clientX: 200, clientY: -5 });
      await waitFor(() => {
        // 按通道过滤计数：避免其它通道的调用数参与断言（高负载并行下更稳）
        const startCalls = mockInvoke.mock.calls.filter(([c]) => c === 'tab.detachDrag.start');
        expect(startCalls).toHaveLength(2);
        expect(startCalls[1]?.[1]).toEqual({
          tabId: 1,
          url: 'https://example.com',
          workspaceId: 'default',
        });
      });
    });

    it('should invoke tab.detachDrag.cancel when released inside window before supervision decides', async () => {
      const card = await setupHttpTabCard();

      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 1, clientX: -10, clientY: 300 });
      await waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledWith('tab.detachDrag.start', expect.anything());
      });

      // 拖回窗内并在主进程 reentered 判定前松手（竞态兜底）：明确取消看护
      fireEvent.pointerUp(card, { pointerId: 1, clientX: 210, clientY: 300 });
      expect(mockInvoke).toHaveBeenCalledWith('tab.detachDrag.cancel', {});
    });

    it('should not open new window when pointer stays inside window', async () => {
      const card = await setupHttpTabCard();

      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 1, clientX: 210, clientY: 300 });
      fireEvent.pointerUp(card, { pointerId: 1, clientX: 210, clientY: 300 });

      expect(mockInvoke).not.toHaveBeenCalledWith('tab.detachDrag.start', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.detachDrag.cancel', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('window.createWithUrl', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.close', expect.anything());
    });

    it('should not drag internal pages out of window', async () => {
      const tab = makeTab({ id: 1, url: 'urchin://newtab', title: '新标签页' });
      mockInvoke.mockResolvedValue({ tabs: [tab] });

      renderApp();
      await expandRightSidebar();
      await waitFor(() => expect(screen.getByText('新标签页')).toBeInTheDocument());

      const card = screen.getByText('新标签页').closest('[data-tab-card]')!;
      mockInvoke.mockClear();
      fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 300 });
      fireEvent.pointerMove(card, { pointerId: 1, clientX: -10, clientY: 300 });
      fireEvent.pointerUp(card, { pointerId: 1, clientX: -10, clientY: 300 });

      expect(mockInvoke).not.toHaveBeenCalledWith('tab.detachDrag.start', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('window.createWithUrl', expect.anything());
      expect(mockInvoke).not.toHaveBeenCalledWith('tab.close', expect.anything());
    });
  });

  it('should subscribe to tab:event channel', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await waitFor(() => {
      // TP7：App 还订阅 workspace:changed，这里断言 tab:event 一定在订阅列表中
      expect(mockOn.mock.calls.some(([c]) => c === 'tab:event')).toBe(true);
    });
  });

  it('should subscribe to workspace:changed channel (TP7)', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await waitFor(() => {
      expect(mockOn.mock.calls.some(([c]) => c === 'workspace:changed')).toBe(true);
    });
  });

  it('should toggle theme when theme button clicked', async () => {
    const tab = makeTab();
    mockInvoke.mockResolvedValue({ tabs: [tab] });

    renderApp();

    await waitFor(() => {
      expect(screen.getByLabelText('切换主题')).toBeInTheDocument();
    });

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    fireEvent.click(screen.getByLabelText('切换主题'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    fireEvent.click(screen.getByLabelText('切换主题'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('should disable back/forward/reload when no active tab', async () => {
    mockInvoke.mockResolvedValue({ tabs: [] });

    renderApp();

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 });
    });

    // 无活跃标签时，同步给悬浮层的导航可用性应为 false
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.statusbar.sync',
        expect.objectContaining({ canGoBack: false, canGoForward: false, reloadDisabled: true }),
      );
    });
  });

  it('should handle tab.list failure gracefully', async () => {
    mockInvoke.mockRejectedValue(new Error('IPC error'));

    renderApp();

    // 即使 tab.list 失败，UI 仍应渲染（无崩溃），右侧边栏仍可交互（双击展开/折叠）
    await waitFor(() => {
      expect(screen.getByLabelText('右侧边栏')).toBeInTheDocument();
    });
  });

  // ── pi 入口：确保服务运行并打开 pi 聊天页（http 标签） ──

  it('should open pi tab directly when service running via left sidebar pi button', async () => {
    const piUrl = 'http://127.0.0.1:64096/?token=test-token-123';
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'window.getCurrent') return Promise.resolve({ windowId: 1 });
      if (channel === 'pihost.status') return Promise.resolve({ state: 'running', url: piUrl });
      if (channel === 'tab.create') {
        return Promise.resolve({ tab: makeTab({ id: 2, url: piUrl, title: 'pi' }) });
      }
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    fireEvent.click(screen.getByLabelText('pi'));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: piUrl,
        active: true,
        workspaceId: 'default',
      }),
    );
  });

  // ── 设置入口：创建 urchin://settings 标签页 ──

  it('should create settings tab when none exists', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'window.getCurrent') return Promise.resolve({ windowId: 1 });
      if (channel === 'tab.create') {
        return Promise.resolve({
          tab: makeTab({ id: 2, url: 'urchin://settings', title: '设置' }),
        });
      }
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    fireEvent.click(screen.getByLabelText('设置'));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://settings',
        active: true,
        workspaceId: 'default',
      }),
    );
  });

  // ── GenOffice 文档入口：创建 urchin://genoffice-home 标签页（阶段 4.5） ──

  it('should create GenOffice home tab via left sidebar entry', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'window.getCurrent') return Promise.resolve({ windowId: 1 });
      if (channel === 'tab.create') {
        return Promise.resolve({
          tab: makeTab({ id: 2, url: 'urchin://genoffice-home', title: 'GenOffice 文档' }),
        });
      }
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    fireEvent.click(screen.getByLabelText('GenOffice 文档'));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://genoffice-home',
        active: true,
        workspaceId: 'default',
      }),
    );
  });

  // ── 笔记 / 便利贴入口：创建 urchin://notebook 标签页（M27） ──

  it('should create notebook tab via left sidebar entry', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'window.getCurrent') return Promise.resolve({ windowId: 1 });
      if (channel === 'tab.create') {
        return Promise.resolve({
          tab: makeTab({ id: 2, url: 'urchin://notebook', title: '笔记' }),
        });
      }
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    fireEvent.click(screen.getByLabelText('速记'));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://notebook',
        active: true,
        workspaceId: 'default',
      }),
    );
  });

  // ── 书签 toggle：创建 + 删除 ──

  it('should create bookmark via star toggle', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ url: 'https://example.com', title: 'Example' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'bookmark.create') return Promise.resolve({ ok: true });
      if (channel === 'ui.panel.saveBookmarkPicker') return Promise.resolve({ ok: true });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 悬浮层点击书签按钮 → ui.statusbar.action bookmark-toggle
    // dev.120：未收藏时不再直接 bookmark.create，改为弹出收藏夹面板 picker 模式选文件夹保存
    act(() => getStatusBarActionHandler()({ type: 'bookmark-toggle' }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('ui.panel.saveBookmarkPicker', {}));
    // 不应直接 create（保存由面板内完成）
    expect(mockInvoke).not.toHaveBeenCalledWith(
      'bookmark.create',
      expect.objectContaining({ url: 'https://example.com' }),
    );
  });

  it('should delete bookmark when already saved', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ url: 'https://example.com', title: 'Example' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') {
        // 当前 URL 已收藏
        return Promise.resolve({
          bookmarks: [{ id: 'b1', title: 'Example', url: 'https://example.com' }],
        });
      }
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      if (channel === 'bookmark.delete') return Promise.resolve({ ok: true });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    // 等收藏状态刷新完成（bookmark.search 返回已收藏 → sync.bookmarkSaved=true）
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.statusbar.sync',
        expect.objectContaining({ bookmarkSaved: true }),
      ),
    );

    act(() => getStatusBarActionHandler()({ type: 'bookmark-toggle' }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('bookmark.delete', { id: 'b1' }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.statusbar.sync',
        expect.objectContaining({
          toast: expect.objectContaining({ text: '已从书签移除' }) as object,
        }),
      ),
    );
  });

  // ── 下一个测试 ──

  // ── tab:event 推送分支：created / updated / removed / crashed ──

  it('should add new tab on created event', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    await expandRightSidebar();

    // 触发 tab:event created
    const tabEventHandler = mockOn.mock.calls.find((c) => c[0] === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;
    expect(tabEventHandler).toBeDefined();
    act(() => {
      tabEventHandler!({
        type: 'created',
        snapshot: makeTab({ id: 2, url: 'https://new.example', title: 'New', active: true }),
      });
    });

    // 新标签出现在右侧栏
    await waitFor(() => expect(screen.getByText('New')).toBeTruthy());
  });

  it('should prepend new tab on created event (newest on top, LIFO sidebar)', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: 'Old', active: true })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    await expandRightSidebar();

    const tabEventHandler = mockOn.mock.calls.find((c) => c[0] === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;
    act(() => {
      tabEventHandler!({
        type: 'created',
        snapshot: makeTab({ id: 2, url: 'https://new.example', title: 'New', active: true }),
      });
    });

    // 新建标签（id 2）应排在旧标签（id 1）上方：New 在 DOM 中先于 Old
    await waitFor(() => expect(screen.getByText('New')).toBeTruthy());
    const newEl = screen.getByText('New');
    const oldEl = screen.getByText('Old');
    expect(newEl.compareDocumentPosition(oldEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('should update and remove tabs on updated/removed events', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({ tabs: [makeTab({ id: 1, title: 'Old' })] });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    await expandRightSidebar();

    const tabEventHandler = mockOn.mock.calls.find((c) => c[0] === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;

    // updated：标题变化
    act(() => {
      tabEventHandler!({
        type: 'updated',
        snapshot: makeTab({ id: 1, title: 'Renamed', loading: false }),
      });
    });
    await waitFor(() => expect(screen.getByText('Renamed')).toBeTruthy());

    // removed：标签移除
    act(() => {
      tabEventHandler!({ type: 'removed', snapshot: makeTab({ id: 1, title: 'Renamed' }) });
    });
    await waitFor(() => expect(screen.getByText('暂无标签页')).toBeTruthy());
  });

  it('should fall back to homepage and navigate by creating tab when last active tab removed', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: 'One', url: 'https://example.com' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const tabEventHandler = mockOn.mock.calls.find((c) => c[0] === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;

    // 关闭最后一个激活标签 → activeTabId 清空，ContentArea 回落主页
    act(() => {
      tabEventHandler!({ type: 'removed', snapshot: makeTab({ id: 1, active: true }) });
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Urchin Browser' })).toBeInTheDocument(),
    );

    // 无激活标签时导航（主页按钮）→ 新建标签，而非对已删除 tab 调 loadUrl
    act(() => getStatusBarActionHandler()({ type: 'go-home' }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://newtab',
        active: true,
      }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith('tab.loadUrl', expect.anything());
  });

  // ── 跨站跳转开新标签：站内导航当前标签，跨站新建 ──

  it('should open homepage in a NEW tab via home button (never overwrite website tab)', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: 'News', url: 'https://news.baidu.com/' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 当前标签是网站（news.baidu.com）→ 点主页按钮 → 新建主页标签（不原地跳转）
    act(() => getStatusBarActionHandler()({ type: 'go-home' }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.create', {
        windowId: 1,
        url: 'urchin://newtab',
        active: true,
      }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith('tab.loadUrl', expect.anything());
  });

  it('should not create duplicate homepage when current tab is already homepage', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: '主页', url: 'urchin://newtab' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: [] });
      if (channel === 'history.list') {
        return Promise.resolve({ entries: [] });
      }
      return Promise.resolve({});
    });
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    act(() => getStatusBarActionHandler()({ type: 'go-home' }));
    // 已在主页：不重复创建主页标签
    expect(mockInvoke).not.toHaveBeenCalledWith(
      'tab.create',
      expect.objectContaining({ url: 'urchin://newtab' }),
    );
  });

  it('should convert homepage placeholder to website tab when clicking homepage card', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: '主页', url: 'urchin://newtab' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: [] });
      if (channel === 'history.list') {
        return Promise.resolve({
          entries: [{ url: 'https://github.com', title: 'GitHub 页面', visitedAt: 100 }],
        });
      }
      return Promise.resolve({});
    });
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 最近浏览先展开网页列表，再在当前主页标签打开具体页面
    await waitFor(() => expect(screen.getByText('GitHub')).toBeInTheDocument());
    fireEvent.click(screen.getByText('GitHub'));
    fireEvent.click(await screen.findByText('GitHub 页面'));

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.loadUrl', {
        tabId: 1,
        url: 'https://github.com',
      }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith('tab.create', expect.anything());
  });

  it('should navigate in current tab from address bar (no new tab for every input)', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({
          tabs: [makeTab({ id: 1, title: 'A', url: 'https://a.com/' })],
        });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 悬浮层地址栏导航 → ui.statusbar.action navigate（当前标签导航，不新建标签）
    act(() => getStatusBarActionHandler()({ type: 'navigate', url: 'https://b.com' }));

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.loadUrl', {
        tabId: 1,
        url: 'https://b.com',
      }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith('tab.create', {
      windowId: 1,
      url: 'https://b.com',
      active: true,
    });
  });

  it('should mark crashed tab with error icon', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({ tabs: [makeTab({ id: 1, title: 'Crashy' })] });
      }
      if (channel === 'bookmark.list') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') return Promise.resolve({ value: 300 });
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    await expandRightSidebar();

    const tabEventHandler = mockOn.mock.calls.find((c) => c[0] === 'tab:event')?.[1] as
      ((payload: unknown) => void) | undefined;

    act(() => {
      tabEventHandler!({
        type: 'crashed',
        snapshot: makeTab({ id: 1, title: 'Crashy', crashed: true }),
      });
    });
    // crashed 状态更新不崩溃，标签仍渲染
    expect(screen.getByText('Crashy')).toBeTruthy();
  });

  // ── 右侧边栏宽度拖拽调节 + 持久化 ──

  it('should resize right sidebar via drag handle and persist width', async () => {
    // jsdom 无 PointerEvent capture，stub 掉
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: () => undefined,
    });

    mockInvoke.mockImplementation((channel: string, req: unknown) => {
      const reqOf = <T,>(): T => req as T;
      if (channel === 'tab.list') return Promise.resolve({ tabs: [makeTab()] });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') {
        const req = reqOf<{ key?: string }>();
        if (req?.key === 'ui.rightSidebarWidth') return Promise.resolve({ value: null }); // 无持久化宽度 → 默认 120
        return Promise.resolve({ value: 300 });
      }
      if (channel === 'settings.set') return Promise.resolve({ ok: true });
      if (channel === 'ui.layout.setState') return Promise.resolve({});
      return Promise.resolve({});
    });

    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    await expandRightSidebar();

    // 找到宽度调节手柄（展开态渲染）
    const handle = screen.getByLabelText('调节右侧栏宽度');
    expect(handle).toBeTruthy();

    // 模拟拖拽：起点 x=500，向左拖 80px → 栏变宽 80
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 420 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 420 });

    // 释放时持久化宽度（默认 120 + 拖拽量）
    const setCalls = mockInvoke.mock.calls.filter((c) => c[0] === 'settings.set');
    expect(setCalls.length).toBeGreaterThan(0);
    const persisted = setCalls[setCalls.length - 1]?.[1] as { key: string; value: number };
    expect(persisted.key).toBe('ui.rightSidebarWidth');
    expect(persisted.value).toBe(200); // 默认 120 + 向左拖 80
    // 拖拽过程通知主进程布局
    const layoutCalls = mockInvoke.mock.calls.filter((c) => c[0] === 'ui.layout.setState');
    expect(layoutCalls.some((c) => (c[1] as { rightWidth?: number }).rightWidth === 200)).toBe(
      true,
    );

    // 回归（2026-08-14）：折叠后再次展开，布局宽度必须用拖拽后的实际宽度（200）
    // 而非固定 RIGHT_EXPANDED（120）——否则主进程 BrowserView 布局与栏显示不一致，
    // 网页滚动条与分割线间出现空白。
    mockInvoke.mockClear();
    pointerDoubleClick(screen.getByLabelText('右侧边栏')); // 折叠
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.layout.setState',
        expect.objectContaining({ rightWidth: 44 }),
      ),
    );
    mockInvoke.mockClear();
    pointerDoubleClick(screen.getByLabelText('右侧边栏')); // 再展开
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.layout.setState',
        expect.objectContaining({ rightWidth: 200 }),
      ),
    );
  });
});

describe('App right sidebar auto-expand + collapsed icons', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: () => undefined,
    });
  });

  function setup(tabs: TabSnapshot[], autoExpand: boolean | null = null) {
    // settings.get 按 key 区分：自动展开开关用参数、宽度无持久化、hoverDelay 300
    mockInvoke.mockImplementation((channel: string, req: { key?: string }) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') {
        if (req?.key === 'ui.rightSidebarAutoExpand') {
          return Promise.resolve({ value: autoExpand });
        }
        if (req?.key === 'ui.rightSidebarWidth') return Promise.resolve({ value: null });
        return Promise.resolve({ value: 300 });
      }
      return Promise.resolve({});
    });
  }

  it('should show collapsed tab icons without title when sidebar collapsed', async () => {
    setup([
      {
        id: 1,
        windowId: 1,
        url: 'https://a.com',
        title: 'Alpha',
        active: true,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        crashed: false,
        indexInWindow: 0,
      },
      {
        id: 2,
        windowId: 1,
        url: 'https://b.com',
        title: 'Beta',
        active: false,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        crashed: false,
        indexInWindow: 1,
      },
    ]);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 折叠态：显示图标按钮（aria-label 含切换到标签），不显示标题文本
    await waitFor(() => expect(screen.getByLabelText('切换到标签 Alpha')).toBeInTheDocument());
    expect(screen.getByLabelText('切换到标签 Beta')).toBeInTheDocument();
    expect(screen.queryByText('Alpha')).toBeNull(); // 折叠不显示名称
  });

  it('should not auto-expand on hover when setting disabled', async () => {
    setup([makeTab({ id: 1, title: 'One' })], false);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    // 模拟鼠标悬停折叠栏（应不触发展开）
    const sidebar = screen.getByLabelText('切换到标签 One').closest('aside')!;
    fireEvent.mouseEnter(sidebar);
    await new Promise((r) => setTimeout(r, 400)); // 超过默认 300ms 延迟
    // 自动展开被禁用 → 仍处于折叠（无折叠按钮、标题未显示）
    expect(screen.queryByLabelText('折叠右侧栏')).toBeNull();
    expect(screen.queryByText('One')).toBeNull();
  });

  it('should auto-expand on hover when setting enabled (default)', async () => {
    setup([makeTab({ id: 1, title: 'One' })], true);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const sidebar = screen.getByLabelText('切换到标签 One').closest('aside')!;
    fireEvent.mouseEnter(sidebar);
    await new Promise((r) => setTimeout(r, 400));
    // 自动展开 → 标题可见
    await waitFor(() => expect(screen.getByText('One')).toBeInTheDocument());
  });
});

describe('App split right pane sidebar and bookmarks', () => {
  function setupSplitTabs(autoExpand = false, hoverDelay = 80) {
    const left = makeTab({
      id: 1,
      url: 'https://left.example/',
      title: 'Left',
      active: true,
      paneId: 'left',
      workspaceId: 'default',
    });
    const right = makeTab({
      id: 2,
      url: 'https://right.example/',
      title: 'Right',
      active: false,
      paneId: 'right',
      workspaceId: 'default',
    });
    mockInvoke.mockImplementation((channel: string, req: { key?: string }) => {
      if (channel === 'tab.list') return Promise.resolve({ tabs: [left, right] });
      if (channel === 'tab.setActive') return Promise.resolve({ tab: right });
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'bookmark.list') {
        return Promise.resolve({
          bookmarks: [
            {
              id: 'bookmark-1',
              parentId: null,
              type: 'bookmark',
              title: '示例书签',
              url: 'https://bookmark.example/',
              position: 0,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        });
      }
      if (channel === 'settings.get') {
        if (req?.key === 'ui.rightSidebarAutoExpand') {
          return Promise.resolve({ value: autoExpand });
        }
        if (req?.key === 'debug.sidebarHoverDelay') {
          return Promise.resolve({ value: hoverDelay });
        }
        if (req?.key === 'ui.titlebarBookmarksToggle') return Promise.resolve({ value: true });
        return Promise.resolve({ value: null });
      }
      return Promise.resolve({});
    });
    return { left, right };
  }

  async function openSplit(container: HTMLElement) {
    fireEvent.click(screen.getByLabelText('切换为双栏布局'));
    await waitFor(() => expect(container.querySelector('[data-pane="right"]')).not.toBeNull());
    return container.querySelector<HTMLElement>('[data-pane="right"]')!;
  }

  it('keeps the right pane sidebar collapsed when auto-expand is disabled', async () => {
    setupSplitTabs(false);
    const { container } = renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const rightPane = await openSplit(container);
    const sidebar = within(rightPane).getByLabelText('右侧边栏');

    fireEvent.mouseEnter(sidebar);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(sidebar).toHaveStyle({ width: '44px' });

    pointerDoubleClick(sidebar);
    await waitFor(() => expect(sidebar).toHaveStyle({ width: '120px' }));
  });

  it('honors the configured hover delay in the right pane', async () => {
    setupSplitTabs(true, 80);
    const { container } = renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const rightPane = await openSplit(container);
    const sidebar = within(rightPane).getByLabelText('右侧边栏');

    fireEvent.mouseEnter(sidebar);
    expect(sidebar).toHaveStyle({ width: '44px' });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: '120px' }));
    fireEvent.mouseLeave(sidebar);
    await waitFor(() => expect(sidebar).toHaveStyle({ width: '44px' }));
  });

  it('renders bookmarks in both panes and navigates the pane that was clicked', async () => {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    });
    const { right } = setupSplitTabs(false);
    const { container } = renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    fireEvent.click(screen.getByLabelText('展开收藏栏'));
    await screen.findByRole('navigation', { name: '收藏栏' });
    const rightPane = await openSplit(container);

    await waitFor(() =>
      expect(screen.getAllByRole('navigation', { name: '收藏栏' })).toHaveLength(2),
    );
    expect(screen.getByLabelText('折叠收藏栏')).toHaveAttribute(
      'aria-controls',
      'bookmarks-bar-left bookmarks-bar-right',
    );
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.layout.setState',
        expect.objectContaining({ paneId: 'right', bookmarksBarHeight: 36 }),
      ),
    );

    fireEvent.click(within(rightPane).getByRole('button', { name: '示例书签' }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith('tab.loadUrl', {
        tabId: right.id,
        url: 'https://bookmark.example/',
      }),
    );
  });

  it('hides native views while a right pane tab context menu is open', async () => {
    const { right } = setupSplitTabs(false);
    const { container } = renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const rightPane = await openSplit(container);
    mockInvoke.mockClear();

    fireEvent.contextMenu(rightPane.querySelector(`[data-tab-id="${right.id}"]`)!, {
      clientX: 320,
      clientY: 180,
    });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.layout.setState',
        expect.objectContaining({ browserViewHidden: true }),
      ),
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'ui.layout.setState',
        expect.objectContaining({ browserViewHidden: false }),
      ),
    );
  });
});

describe('App right sidebar double-click toggle (替代底部按钮)', () => {
  function setupTabs() {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({ tabs: [makeTab({ id: 1, title: 'One' })] });
      }
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      return Promise.resolve({});
    });
  }

  it('should expand sidebar on double-click', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const sidebar = screen.getByLabelText('右侧边栏');
    pointerDoubleClick(sidebar);
    // 展开 → 标签标题可见
    await waitFor(() => expect(screen.getByText('One')).toBeInTheDocument());
  });

  it('should collapse sidebar on double-click when expanded', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const sidebar = screen.getByLabelText('右侧边栏');
    pointerDoubleClick(sidebar); // 展开
    await waitFor(() => expect(screen.getByText('One')).toBeInTheDocument());
    pointerDoubleClick(sidebar); // 折叠
    await waitFor(() => expect(screen.queryByText('One')).toBeNull());
  });

  it('should not render bottom toggle button', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    // 底部折叠/展开按钮已移除
    expect(screen.queryByLabelText('折叠右侧栏')).toBeNull();
    expect(screen.queryByLabelText('展开右侧栏')).toBeNull();
  });
});

describe('App left sidebar double-click / hover expand', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: () => undefined,
    });
  });

  function setup(leftAutoExpand: boolean) {
    mockInvoke.mockImplementation((channel: string, req: { key?: string }) => {
      if (channel === 'tab.list') {
        return Promise.resolve({ tabs: [makeTab({ id: 1, title: 'One' })] });
      }
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      if (channel === 'settings.get') {
        if (req?.key === 'ui.leftSidebarAutoExpand')
          return Promise.resolve({ value: leftAutoExpand });
        if (req?.key === 'ui.rightSidebarAutoExpand') return Promise.resolve({ value: false });
        if (req?.key === 'ui.rightSidebarWidth') return Promise.resolve({ value: null });
        if (req?.key === 'debug.sidebarHoverDelay') return Promise.resolve({ value: 0 });
        return Promise.resolve({ value: null });
      }
      return Promise.resolve({});
    });
  }

  it('should expose the phone transfer entry in the former homepage slot', async () => {
    setup(false);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const sidebar = within(screen.getByLabelText('左侧边栏'));
    expect(sidebar.queryByRole('button', { name: '主页' })).toBeNull();
    const phone = sidebar.getByRole('button', { name: '手机互传' });
    expect(phone).not.toBeDisabled();
    fireEvent.click(phone);
    // 2026-12-11：互传页改为标签页打开（不再是弹窗）。
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        'tab.create',
        expect.objectContaining({ url: 'urchin://phone-link' }),
      ),
    );
  });

  it('should expand left sidebar on double-click blank area', async () => {
    setup(false);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const sidebar = screen.getByLabelText('左侧边栏');
    // 左侧栏与右侧栏同用自研 pointer 双击检测（lib/double-tap.ts），DOM dblclick 不再触发
    pointerDoubleClick(sidebar);
    await waitFor(() => expect(screen.getByLabelText('折叠左侧栏')).toBeInTheDocument());
  });

  it('should auto-expand on hover when setting enabled', async () => {
    setup(true);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const sidebar = screen.getByLabelText('左侧边栏');
    fireEvent.mouseEnter(sidebar);
    // 展开态标题为「中转区」（不带计数），折叠态只有迷你图标无此文本
    await waitFor(() => expect(screen.getByText(/^中转区$/)).toBeInTheDocument());

    fireEvent.mouseLeave(sidebar);
    await waitFor(() => expect(screen.queryByText(/^中转区$/)).toBeNull());
  });

  it('should not auto-expand on hover when setting disabled', async () => {
    setup(false);
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));

    const sidebar = screen.getByLabelText('左侧边栏');
    fireEvent.mouseEnter(sidebar);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText('折叠左侧栏')).toBeNull();
  });
});

describe('App window drag via sidebars', () => {
  function setupTabs() {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'tab.list') {
        return Promise.resolve({ tabs: [makeTab({ id: 1, title: 'One' })] });
      }
      if (channel === 'bookmark.search') return Promise.resolve({ bookmarks: [] });
      return Promise.resolve({});
    });
  }

  it('should send ui.window.dragBy when dragging sidebar blank area beyond threshold', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const sidebar = screen.getByLabelText('右侧边栏');

    // 按下（起点 screenX/Y）+ 移动超过 3px 阈值 → 发 dragBy
    fireEvent.pointerDown(sidebar, { pointerId: 1, screenX: 100, screenY: 100, bubbles: true });
    fireEvent.pointerMove(sidebar, { pointerId: 1, screenX: 140, screenY: 130, bubbles: true });
    fireEvent.pointerUp(sidebar, { pointerId: 1, bubbles: true });

    expect(mockInvoke).toHaveBeenCalledWith('ui.window.dragBy', { dx: 40, dy: 30 });
  });

  it('should not drag window on small movement below threshold (click/double-click preserved)', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const sidebar = screen.getByLabelText('右侧边栏');

    fireEvent.pointerDown(sidebar, { pointerId: 1, screenX: 100, screenY: 100, bubbles: true });
    fireEvent.pointerMove(sidebar, { pointerId: 1, screenX: 101, screenY: 101, bubbles: true });
    fireEvent.pointerUp(sidebar, { pointerId: 1, bubbles: true });

    expect(mockInvoke).not.toHaveBeenCalledWith('ui.window.dragBy', expect.anything());
  });

  it('should not drag window when starting on an interactive element', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    // 左侧栏顶部展开按钮（交互元素）
    const toggleBtn = screen.getByLabelText('展开左侧栏');
    fireEvent.pointerDown(toggleBtn, { pointerId: 1, screenX: 0, screenY: 0, bubbles: true });
    fireEvent.pointerMove(toggleBtn, { pointerId: 1, screenX: 100, screenY: 100, bubbles: true });
    fireEvent.pointerUp(toggleBtn, { pointerId: 1, bubbles: true });

    expect(mockInvoke).not.toHaveBeenCalledWith('ui.window.dragBy', expect.anything());
  });

  it('should clear stuck drag state when pointerup missed the sidebar (window-level backup)', async () => {
    setupTabs();
    renderApp();
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('tab.list', { windowId: 1 }));
    const sidebar = screen.getByLabelText('右侧边栏');

    // 拖窗过程中指针移出窗口：pointerup 未派发给侧边栏元素，而是落在 window 上
    fireEvent.pointerDown(sidebar, { pointerId: 1, screenX: 100, screenY: 100, bubbles: true });
    fireEvent.pointerMove(sidebar, { pointerId: 1, screenX: 160, screenY: 140, bubbles: true });
    expect(mockInvoke).toHaveBeenCalledWith('ui.window.dragBy', { dx: 60, dy: 40 });
    fireEvent.pointerUp(window, { pointerId: 1, bubbles: true });

    // 拖拽状态已清理：不再继续发 dragBy，且后续新拖拽正常工作
    fireEvent.pointerMove(sidebar, { pointerId: 1, screenX: 170, screenY: 150, bubbles: true });
    const dragByCalls = mockInvoke.mock.calls.filter((c) => c[0] === 'ui.window.dragBy').length;
    expect(dragByCalls).toBe(1);

    fireEvent.pointerDown(sidebar, { pointerId: 1, screenX: 200, screenY: 200, bubbles: true });
    fireEvent.pointerMove(sidebar, { pointerId: 1, screenX: 250, screenY: 220, bubbles: true });
    fireEvent.pointerUp(sidebar, { pointerId: 1, bubbles: true });
    expect(mockInvoke).toHaveBeenCalledWith('ui.window.dragBy', { dx: 50, dy: 20 });
  });
});

describe('DSH sidebar service light', () => {
  it.each(['stopped', 'starting', 'running', 'error'] as const)(
    'shows %s from the service status',
    async (state) => {
      mockInvoke.mockImplementation((channel: string) => {
        if (channel === 'dsh.status') return Promise.resolve({ state });
        if (channel === 'tab.list') return Promise.resolve({ tabs: [] });
        return Promise.resolve({});
      });
      renderApp();
      await waitFor(() =>
        expect(
          screen
            .getByLabelText('DeepSeek Harness')
            .querySelector('[data-service-state]')
            ?.getAttribute('data-service-state'),
        ).toBe(state),
      );
    },
  );
});
