import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StatusBarRoot } from '../../src/renderer/status-bar/status-bar-app';
import type { OmniboxProps } from '../../src/renderer/omnibox/omnibox';
import type { EryaPreviewData, EryaPreviewRequest } from '../../src/shared/erya-preview-contract';
const h = vi.hoisted(() => ({
  preview: vi.fn<(r: EryaPreviewRequest) => Promise<EryaPreviewData>>(),
}));
vi.mock('../../src/renderer/erya/preview-client', () => ({
  preview: h.preview,
  previewError: String,
}));
vi.mock('../../src/renderer/status-bar/status-bar', () => ({
  StatusBar: ({ erya }: { erya: NonNullable<OmniboxProps['erya']> }) => (
    <>
      <button onClick={erya.onToggle}>toggle</button>
      {erya.error && <p role="alert">{erya.error}</p>}
      <button
        disabled={!erya.canSend}
        onClick={() =>
          void erya
            .onSend('收藏当前页', '00000000-0000-4000-8000-000000000001')
            .catch(() => undefined)
        }
      >
        send
      </button>
      {erya.active && erya.permissions}
      <button onClick={() => erya.onLocalModeChange?.(true)}>local</button>
    </>
  ),
}));
const data = (): EryaPreviewData => ({
  workspaceId: 'default',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: null,
  folders: [],
  tasks: [],
  recoverable: [],
  model: {
    revision: '00000000-0000-4000-8000-000000000002',
    settings: {
      endpoint: 'https://example.invalid/v1/',
      model: 'fixture',
      maxOutputTokens: 1024,
      timeoutMs: 2000,
      allowLoopbackHttp: false,
    },
  },
});
beforeEach(() => {
  h.preview.mockReset();
  Object.assign(window, {
    urchin: { invoke: vi.fn().mockResolvedValue({}), on: () => () => undefined },
  });
});
describe('migrated dialogue send', () => {
  it('sends through chat with the selected model and no legacy target/consent controls', async () => {
    const current = data();
    h.preview.mockResolvedValue(current);
    render(<StatusBarRoot />);
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(screen.getByText('send')).toBeEnabled());
    fireEvent.click(screen.getByText('send'));
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'chat.send',
          modelRevision: current.model!.revision,
          localOnly: false,
        }),
      ),
    );
    expect(screen.queryByText('上下文与权限')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('二丫写入目标')).not.toBeInTheDocument();
  });
  it('uses an explicit local-only packet after selecting local mode', async () => {
    h.preview.mockResolvedValue(data());
    render(<StatusBarRoot />);
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(screen.getByText('send')).toBeEnabled());
    fireEvent.click(screen.getByText('local'));
    fireEvent.click(screen.getByText('send'));
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'chat.send', localOnly: true, modelRevision: undefined }),
      ),
    );
  });
  it('shows send errors without opening a removed settings card', async () => {
    h.preview.mockImplementation((r) =>
      r.action === 'chat.send'
        ? Promise.reject(Error('PERMISSION_DENIED'))
        : Promise.resolve(data()),
    );
    render(<StatusBarRoot />);
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(screen.getByText('send')).toBeEnabled());
    fireEvent.click(screen.getByText('send'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('PERMISSION_DENIED'));
  });
});
