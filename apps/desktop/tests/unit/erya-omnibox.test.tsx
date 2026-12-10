import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { Omnibox } from '../../src/renderer/omnibox/omnibox';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
const props = {
  currentUrl: 'https://example.invalid/',
  loading: false,
  securityState: 'secure' as const,
  suggestions: [],
  onNavigate: vi.fn(),
  onSuggestionQuery: vi.fn(),
};
// 40 轮已完成对话快照：覆盖会话区双方消息、提示词定位条与跳转。
function chatSnapshot(): EryaPreviewData {
  const sessionId = crypto.randomUUID();
  return {
    workspaceId: 'default',
    mode: 'local-bookmark-preview',
    theme: 'light',
    page: null,
    folders: [],
    tasks: [],
    recoverable: [],
    activeChatSessionId: sessionId,
    chatSessions: [
      {
        id: sessionId,
        title: '测试会话',
        createdAt: 1,
        updatedAt: 2,
        messageCount: 40,
        revision: 2,
      },
      {
        id: crypto.randomUUID(),
        title: '另一个会话',
        createdAt: 1,
        updatedAt: 1,
        messageCount: 0,
        revision: 1,
      },
    ],
    chats: Array.from({ length: 40 }, (_, i) => ({
      id: crypto.randomUUID(),
      prompt: '问题' + i,
      response: '回复' + i,
      state: 'completed' as const,
    })),
  };
}
afterEach(() => {
  // 展开状态写 localStorage，清掉避免影响同文件后续用例的默认折叠前提。
  localStorage.removeItem('erya.sessionExpanded');
  localStorage.removeItem('erya.sessionListWidth');
});
describe('Erya separate address-bar drafts', () => {
  it('closes the add menu on outside focus and window blur, and removes the close button', () => {
    render(
      <Omnibox
        {...props}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: vi.fn() }}
      />,
    );
    expect(screen.queryByLabelText('关闭二丫对话框')).not.toBeInTheDocument();
    expect(screen.getByLabelText('查看完整会话')).toHaveTextContent('会话');
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.focusIn(screen.getByLabelText('给二丫下达指令'));
    expect(screen.queryByLabelText('添加内容')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent(window, new Event('blur'));
    expect(screen.queryByLabelText('添加内容')).not.toBeInTheDocument();
  });
  it('shows permission requests above the composer input', () => {
    render(
      <Omnibox
        {...props}
        erya={{
          active: true,
          scope: 'one',
          canSend: true,
          onToggle: vi.fn(),
          onSend: vi.fn(),
          permissions: <button>同意本次外发</button>,
        }}
      />,
    );
    const panel = screen.getByRole('region', { name: '二丫权限请求' });
    const input = screen.getByLabelText('给二丫下达指令');
    expect(panel.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel).toContainElement(screen.getByRole('button', { name: '同意本次外发' }));
  });
  it('opens an independent composer, keeps the address editable and restores the draft after closing', () => {
    const toggle = vi.fn();
    const erya = { active: false, scope: 'one', canSend: true, onToggle: toggle, onSend: vi.fn() };
    const { rerender } = render(<Omnibox {...props} erya={erya} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('切换二丫模式'));
    expect(toggle).toHaveBeenCalledOnce();
    rerender(<Omnibox {...props} erya={{ ...erya, active: true }} />);
    expect(screen.getByRole('dialog', { name: '二丫对话输入框' })).toBeInTheDocument();
    expect(screen.getByLabelText('地址栏')).toHaveValue(props.currentUrl);
    const composer = screen.getByLabelText('给二丫下达指令');
    expect(composer).toHaveAttribute('contenteditable', 'true');
    expect(composer).toHaveFocus();
    composer.textContent = '保留草稿\n第二行';
    fireEvent.input(composer);
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true });
    expect(erya.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.getByLabelText('地址栏')).toHaveFocus();
    rerender(<Omnibox {...props} erya={erya} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<Omnibox {...props} erya={{ ...erya, active: true }} />);
    expect(screen.getByLabelText('给二丫下达指令')).toHaveTextContent('保留草稿');
  });
  it('provides screenshot and attachment actions under plus and leaves knowledge/agents as placeholders', () => {
    const screenshot = vi.fn();
    const invoke = vi.fn().mockResolvedValue({ started: true, dataUri: '' });
    Object.defineProperty(window, 'urchin', { configurable: true, value: { invoke } });
    render(
      <Omnibox
        {...props}
        onScreenshot={screenshot}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: vi.fn() }}
      />,
    );
    expect(screen.getByRole('button', { name: '知识库' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Agent 集群' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.click(screen.getByRole('button', { name: /^截图$/ }));
    expect(screenshot).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('screenshot.capture', { attachment: true });
    expect(screen.getByLabelText('截图和添加附件')).toHaveAttribute('aria-expanded', 'false');
    const choose = vi.spyOn(screen.getByLabelText('二丫附件'), 'click');
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.click(screen.getByLabelText('添加附件到草稿'));
    expect(choose).toHaveBeenCalledOnce();
  });
  it('imports selected text without sending and rejects a late import after scope switching', async () => {
    const send = vi.fn(),
      erya = { active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: send };
    const { rerender } = render(<Omnibox {...props} erya={erya} />);
    const bytes = new TextEncoder().encode('selected text');
    fireEvent.change(screen.getByLabelText('二丫附件'), {
      target: {
        files: [
          {
            name: 'note.txt',
            size: bytes.byteLength,
            arrayBuffer: () => Promise.resolve(bytes.buffer),
          },
        ],
      },
    });
    await waitFor(() => expect(screen.getByLabelText('移除附件 note.txt')).toBeInTheDocument());
    expect(
      screen
        .getByLabelText('待发送附件')
        .compareDocumentPosition(screen.getByLabelText('给二丫下达指令')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    let finish!: (value: ArrayBuffer) => void;
    fireEvent.change(screen.getByLabelText('二丫附件'), {
      target: {
        files: [
          {
            name: 'late.md',
            size: bytes.byteLength,
            arrayBuffer: () =>
              new Promise<ArrayBuffer>((resolve) => {
                finish = resolve;
              }),
          },
        ],
      },
    });
    fireEvent.keyDown(screen.getByLabelText('给二丫下达指令'), { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText('发送给二丫')).toBeDisabled();
    rerender(<Omnibox {...props} erya={{ ...erya, scope: 'two' }} />);
    finish(bytes.buffer);
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByLabelText('给二丫下达指令')).toBeEmptyDOMElement();
    rerender(<Omnibox {...props} erya={erya} />);
    expect(screen.getByLabelText('移除附件 note.txt')).toBeInTheDocument();
  });
  it('does not navigate or search for assistant input, respects IME and preserves scope drafts', async () => {
    const send = vi.fn().mockResolvedValue(undefined),
      toggle = vi.fn(),
      nav = vi.fn(),
      suggest = vi.fn();
    const erya = { active: true, scope: 'one', canSend: true, onToggle: toggle, onSend: send };
    const { rerender } = render(
      <Omnibox {...props} onNavigate={nav} onSuggestionQuery={suggest} erya={erya} />,
    );
    const input = screen.getByLabelText('给二丫下达指令');
    input.textContent = '收藏当前页';
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(send).not.toHaveBeenCalled();
    rerender(<Omnibox {...props} erya={{ ...erya, scope: 'two' }} />);
    expect(input).toBeEmptyDOMElement();
    rerender(<Omnibox {...props} onNavigate={nav} onSuggestionQuery={suggest} erya={erya} />);
    expect(input).toHaveTextContent('收藏当前页');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toBeEmptyDOMElement());
    expect(send).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
    expect(suggest).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(toggle).toHaveBeenCalled();
  });
  it('retains failed drafts and retry keys, and gives a new accepted message a new key', async () => {
    const send = vi.fn().mockRejectedValueOnce(Error('failed')).mockResolvedValue(undefined);
    render(
      <Omnibox
        {...props}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: send }}
      />,
    );
    const input = screen.getByLabelText('给二丫下达指令');
    input.textContent = '收藏当前页';
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByLabelText('发送给二丫')).not.toBeDisabled());
    expect(input).toHaveTextContent('收藏当前页');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toBeEmptyDOMElement());
    expect(send.mock.calls[0]![1]).toBe(send.mock.calls[1]![1]);
    input.textContent = '收藏当前页';
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]![1]).not.toBe(send.mock.calls[1]![1]);
  });
  it('keeps retry keys isolated when switching between conversations', async () => {
    const send = vi
      .fn<(prompt: string, key: string) => Promise<void>>()
      .mockRejectedValueOnce(Error('failed'))
      .mockResolvedValue(undefined);
    const erya = { active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: send };
    const { rerender } = render(<Omnibox {...props} erya={erya} />);
    const input = screen.getByLabelText('给二丫下达指令');
    input.textContent = '第一会话草稿';
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByLabelText('发送给二丫')).not.toBeDisabled());
    const firstKey = send.mock.calls[0]![1];

    rerender(<Omnibox {...props} erya={{ ...erya, scope: 'two' }} />);
    expect(input).toBeEmptyDOMElement();
    input.textContent = '第二会话草稿';
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toBeEmptyDOMElement());
    const secondKey = send.mock.calls[1]![1];
    expect(secondKey).not.toBe(firstKey);

    rerender(<Omnibox {...props} erya={erya} />);
    expect(input).toHaveTextContent('第一会话草稿');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toBeEmptyDOMElement());
    expect(send.mock.calls[2]![1]).toBe(firstKey);
  });
  it('collapses on outside pointerdown and window blur, but not inside the composer, popups or the toggle button', () => {
    const toggle = vi.fn();
    render(
      <Omnibox
        {...props}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: toggle, onSend: vi.fn() }}
      />,
    );
    fireEvent.pointerDown(screen.getByLabelText('发送给二丫'));
    fireEvent.pointerDown(screen.getByLabelText('切换二丫模式'));
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(toggle).toHaveBeenCalledTimes(1);
    // 折叠后同帧连发的 blur 不再二次 toggle（避免先折叠又被开关按钮重新展开）
    fireEvent(window, new Event('blur'));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it('keeps the composer open while the screenshot overlay holds focus and collapses after it returns', async () => {
    const toggle = vi.fn(),
      invoke = vi.fn().mockResolvedValue({ dataUri: '' });
    Object.defineProperty(window, 'urchin', { configurable: true, value: { invoke } });
    render(
      <Omnibox
        {...props}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: toggle, onSend: vi.fn() }}
      />,
    );
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.click(screen.getByRole('button', { name: /^截图$/ }));
    fireEvent(window, new Event('blur'));
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve(); // 截图调用结算，解除抑制
    });
    fireEvent(window, new Event('blur'));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it('keeps the composer open while the native file dialog holds focus and collapses after it closes', () => {
    const toggle = vi.fn();
    render(
      <Omnibox
        {...props}
        erya={{ active: true, scope: 'one', canSend: true, onToggle: toggle, onSend: vi.fn() }}
      />,
    );
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.click(screen.getByLabelText('添加附件到草稿'));
    fireEvent(window, new Event('blur'));
    expect(toggle).not.toHaveBeenCalled();
    fireEvent(window, new Event('focus')); // 对话框关闭，焦点回到悬浮层，解除抑制
    fireEvent(window, new Event('blur'));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it('merges the session area into the composer popup, toggles it and persists expansion', () => {
    const data = chatSnapshot();
    const erya = {
      active: true,
      scope: 'one',
      canSend: true,
      onToggle: vi.fn(),
      onSend: vi.fn(),
      data,
    };
    const { rerender, unmount } = render(<Omnibox {...props} erya={erya} />);
    // 默认折叠：弹窗内没有会话区
    expect(screen.queryByRole('region', { name: '完整会话' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    // 展开后会话区渲染在对话输入弹窗内部（同一弹窗），40 轮双方消息齐全
    const composer = screen.getByRole('dialog', { name: '二丫对话输入框' });
    const session = screen.getByRole('region', { name: '完整会话' });
    expect(composer).toContainElement(session);
    const inputArea = composer.querySelector('.erya-composer-input');
    expect(inputArea).toContainElement(screen.getByLabelText('给二丫下达指令'));
    expect(inputArea).toContainElement(screen.getByLabelText('发送给二丫'));
    expect(screen.getByRole('heading', { name: '测试会话', level: 1 })).toBeVisible();
    expect(document.querySelector('.erya-history-content')).toContainElement(
      screen.getByRole('heading', { name: '测试会话', level: 1 }),
    );
    expect(document.querySelector('.erya-history-tasks')).toBeNull();
    expect(screen.getByText('问题0')).toBeVisible();
    expect(screen.getByText('回复39')).toBeVisible();
    expect(document.querySelectorAll('.erya-history-message small')).toHaveLength(0);
    expect(screen.getByLabelText('收起完整会话')).toHaveAttribute('aria-expanded', 'true');
    expect(localStorage.getItem('erya.sessionExpanded')).toBe('1');
    // 工作区切换重挂载工具条，但会话区归 Omnibox 管，展开状态保持
    rerender(<Omnibox {...props} erya={{ ...erya, scope: 'two' }} />);
    expect(screen.getByRole('region', { name: '完整会话' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('收起完整会话'));
    expect(screen.queryByRole('region', { name: '完整会话' })).not.toBeInTheDocument();
    expect(localStorage.getItem('erya.sessionExpanded')).toBe('0');
    // 关闭再重开对话框：按持久化状态保持折叠
    rerender(<Omnibox {...props} erya={{ ...erya, active: false }} />);
    rerender(<Omnibox {...props} erya={{ ...erya, active: true }} />);
    expect(screen.queryByRole('region', { name: '完整会话' })).not.toBeInTheDocument();
    unmount();
    // 重启模拟：重新挂载读取持久化状态，上次展开则默认展开
    localStorage.setItem('erya.sessionExpanded', '1');
    render(<Omnibox {...props} erya={{ ...erya, active: true }} />);
    expect(screen.getByRole('region', { name: '完整会话' })).toBeInTheDocument();
  });
  it('exposes per-message edit/retry/copy/delete actions in the conversation area', async () => {
    const data = chatSnapshot();
    const onRetry = vi.fn();
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);
    render(
      <Omnibox
        {...props}
        erya={{
          active: true,
          scope: 'one',
          canSend: true,
          onToggle: vi.fn(),
          onSend: vi.fn(),
          data,
          onRetry,
          onDeleteMessage,
        }}
      />,
    );
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    expect(screen.getAllByLabelText('删除第 1 轮对话')).toHaveLength(2);
    expect(screen.getByLabelText('编辑第 1 轮提示词')).toBeInTheDocument();
    expect(screen.getByLabelText('重试第 1 轮回复')).toBeInTheDocument();
    expect(screen.getByLabelText('复制第 1 轮提示词')).toBeInTheDocument();
    expect(screen.getByLabelText('复制第 1 轮回复')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('编辑第 1 轮提示词'));
    expect(screen.getByLabelText('给二丫下达指令')).toHaveTextContent('问题0');
    fireEvent.click(screen.getByLabelText('重试第 1 轮回复'));
    expect(onRetry).toHaveBeenCalledWith('问题0');
    fireEvent.click(screen.getAllByLabelText('删除第 1 轮对话')[0]!);
    await waitFor(() => expect(onDeleteMessage).toHaveBeenCalledWith(data.chats![0]!.id));
  });
  it('opens the session more menu and wires pin and delete actions', async () => {
    const data = chatSnapshot();
    const sessionId = data.chatSessions![0]!.id;
    const onSessionDelete = vi.fn().mockResolvedValue(undefined);
    const onSessionPin = vi.fn().mockResolvedValue(undefined);
    render(
      <Omnibox
        {...props}
        erya={{
          active: true,
          scope: 'one',
          canSend: true,
          onToggle: vi.fn(),
          onSend: vi.fn(),
          data,
          onSessionDelete,
          onSessionPin,
        }}
      />,
    );
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    fireEvent.click(screen.getByLabelText('会话操作：测试会话'));
    const menu = screen.getByRole('menu', { name: '会话操作' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['删除', '置顶']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '置顶' }));
    await waitFor(() => expect(onSessionPin).toHaveBeenCalledWith(sessionId, true));

    fireEvent.click(screen.getByLabelText('会话操作：测试会话'));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }));
    await waitFor(() => expect(onSessionDelete).toHaveBeenCalledWith(sessionId));
  });
  it('shows the session list left of the body and creates or switches conversations', async () => {
    const data = chatSnapshot(),
      secondId = data.chatSessions![1]!.id;
    let resolveSwitch!: () => void;
    const onSessionChange = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>((resolve) => (resolveSwitch = resolve)));
    const erya = {
      active: true,
      scope: 'one',
      canSend: true,
      onToggle: vi.fn(),
      onSend: vi.fn(),
      data,
      onSessionChange,
    };
    const { rerender } = render(<Omnibox {...props} erya={erya} />);
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    const list = screen.getByRole('complementary', { name: '会话列表' });
    const body = document.querySelector('.erya-history-content')!;
    expect(list.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: '切换到会话：测试会话' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '新建会话' }));
    await waitFor(() => expect(onSessionChange).toHaveBeenCalledWith(undefined));
    const second = screen.getByRole('button', { name: '切换到会话：另一个会话' });
    fireEvent.click(second);
    // 切换请求未返回时即乐观高亮，列表项不再变灰禁用，避免闪灰与抖动。
    expect(second).toHaveAttribute('aria-current', 'true');
    expect(second).not.toBeDisabled();
    expect(list).toHaveAttribute('aria-busy', 'true');
    expect(onSessionChange).toHaveBeenCalledWith(secondId);
    await act(async () => {
      resolveSwitch();
      await Promise.resolve();
    });
    expect(list).toHaveAttribute('aria-busy', 'false');
    rerender(
      <Omnibox {...props} erya={{ ...erya, data: { ...data, activeChatSessionId: secondId } }} />,
    );
    expect(second).toHaveAttribute('aria-current', 'true');
  });
  it('drags and keyboard-adjusts the session divider and persists its width', () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: vi.fn(),
    });
    render(
      <Omnibox
        {...props}
        erya={{
          active: true,
          scope: 'one',
          canSend: true,
          onToggle: vi.fn(),
          onSend: vi.fn(),
          data: chatSnapshot(),
          onSessionChange: vi.fn(),
        }}
      />,
    );
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    const splitter = screen.getByRole('separator', { name: '调整会话列表宽度' });
    fireEvent.pointerDown(splitter, { pointerId: 1, clientX: 200 });
    fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 260 });
    fireEvent.pointerUp(splitter, { pointerId: 1, clientX: 260 });
    expect(localStorage.getItem('erya.sessionListWidth')).toBe('248');
    fireEvent.keyDown(splitter, { key: 'ArrowRight' });
    expect(localStorage.getItem('erya.sessionListWidth')).toBe('264');
    expect(splitter).toHaveAttribute('aria-valuenow', '264');
  });
  it('previews nearby prompt bars and jumps to the exact turn inside the merged session area', () => {
    render(
      <Omnibox
        {...props}
        erya={{
          active: true,
          scope: 'one',
          canSend: true,
          onToggle: vi.fn(),
          onSend: vi.fn(),
          data: chatSnapshot(),
        }}
      />,
    );
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    const turn = screen.getByRole('article', { name: '第 21 轮会话' });
    const scroll = vi.fn();
    turn.scrollIntoView = scroll;
    fireEvent.focus(screen.getByRole('button', { name: '定位第 20 条提示词' }));
    expect(screen.getByLabelText('放大提示词定位').querySelectorAll('button')).toHaveLength(5);
    expect(screen.getByRole('tooltip', { name: '提示词预览' })).toHaveTextContent('问题19');
    fireEvent.mouseEnter(screen.getByRole('button', { name: '跳转第 21 条提示词' }));
    expect(screen.getByRole('tooltip', { name: '提示词预览' })).toHaveTextContent('问题20');
    fireEvent.click(screen.getByRole('button', { name: '跳转第 21 条提示词' }));
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(screen.getByRole('button', { name: '定位第 21 条提示词' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    expect(turn.querySelector('.erya-history-user')).toHaveTextContent('问题20');
    expect(turn.querySelector('.erya-history-assistant')).toHaveTextContent('回复20');
  });
});
