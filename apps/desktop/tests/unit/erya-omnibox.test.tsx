import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
    expect(composer.tagName).toBe('TEXTAREA');
    expect(composer).toHaveFocus();
    fireEvent.change(composer, { target: { value: '保留草稿\n第二行' } });
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true });
    expect(erya.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.getByLabelText('地址栏')).toHaveFocus();
    rerender(<Omnibox {...props} erya={erya} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<Omnibox {...props} erya={{ ...erya, active: true }} />);
    expect(screen.getByLabelText('给二丫下达指令')).toHaveValue('保留草稿\n第二行');
  });
  it('provides screenshot and attachment actions under plus and leaves knowledge/agents as placeholders', () => {
    const screenshot = vi.fn();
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
    expect(screenshot).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('截图和添加附件')).toHaveAttribute('aria-expanded', 'false');
    const choose = vi.spyOn(screen.getByLabelText('二丫文本附件'), 'click');
    fireEvent.click(screen.getByLabelText('截图和添加附件'));
    fireEvent.click(screen.getByLabelText('添加文本附件到草稿'));
    expect(choose).toHaveBeenCalledOnce();
  });
  it('imports selected text without sending and rejects a late import after scope switching', async () => {
    const send = vi.fn(),
      erya = { active: true, scope: 'one', canSend: true, onToggle: vi.fn(), onSend: send };
    const { rerender } = render(<Omnibox {...props} erya={erya} />);
    const bytes = new TextEncoder().encode('selected text');
    fireEvent.change(screen.getByLabelText('二丫文本附件'), {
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
    await waitFor(() =>
      expect(screen.getByLabelText('给二丫下达指令')).toHaveValue('selected text'),
    );
    expect(send).not.toHaveBeenCalled();
    let finish!: (value: ArrayBuffer) => void;
    fireEvent.change(screen.getByLabelText('二丫文本附件'), {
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
    expect(screen.getByLabelText('给二丫下达指令')).toHaveValue('');
    rerender(<Omnibox {...props} erya={erya} />);
    expect(screen.getByLabelText('给二丫下达指令')).toHaveValue('selected text');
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
    fireEvent.change(input, { target: { value: '收藏当前页' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(send).not.toHaveBeenCalled();
    rerender(<Omnibox {...props} erya={{ ...erya, scope: 'two' }} />);
    expect(input).toHaveValue('');
    rerender(<Omnibox {...props} onNavigate={nav} onSuggestionQuery={suggest} erya={erya} />);
    expect(input).toHaveValue('收藏当前页');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toHaveValue(''));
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
    fireEvent.change(input, { target: { value: '收藏当前页' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByLabelText('发送给二丫')).not.toBeDisabled());
    expect(input).toHaveValue('收藏当前页');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(input).toHaveValue(''));
    expect(send.mock.calls[0]![1]).toBe(send.mock.calls[1]![1]);
    fireEvent.change(input, { target: { value: '收藏当前页' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]![1]).not.toBe(send.mock.calls[1]![1]);
  });
});
