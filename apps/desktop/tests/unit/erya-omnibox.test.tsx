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
