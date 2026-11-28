import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Omnibox } from '../../src/renderer/omnibox/omnibox';
const props = {
  currentUrl: 'https://example.invalid/',
  loading: false,
  securityState: 'secure' as const,
  suggestions: [],
  onNavigate: vi.fn(),
  onSuggestionQuery: vi.fn(),
};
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
});
