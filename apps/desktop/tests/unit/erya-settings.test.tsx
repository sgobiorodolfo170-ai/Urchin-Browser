import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiSection } from '../../src/renderer/settings/sections/AiSection';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';

afterEach(cleanup);
const data: EryaPreviewData = {
  workspaceId: 'default',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: null,
  folders: [],
  tasks: [],
  recoverable: [],
  model: null,
  outbound: null,
};
function install(invoke: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
}
describe('二丫设置', () => {
  it('loads all settings groups and saves credentials through the existing model API', async () => {
    const saved = {
      ...data,
      model: {
        revision: 'saved',
        settings: {
          endpoint: 'https://example.invalid/v1/',
          model: 'custom',
          allowLoopbackHttp: false,
          maxOutputTokens: 1024,
          timeoutMs: 15000,
        },
      },
    };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data })
      .mockResolvedValue({ ok: true, data: saved });
    install(invoke);
    const view = render(<AiSection />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载二丫设置');
    await screen.findByRole('heading', { name: '模型提供商' });
    expect(screen.getByRole('heading', { name: '记忆管理' })).toBeVisible();
    expect(screen.getByRole('heading', { name: '协作来源' })).toBeVisible();
    expect(screen.getByText('记忆快照与恢复')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('二丫模型API地址'), {
      target: { value: 'https://example.invalid/v1/' },
    });
    fireEvent.change(screen.getByLabelText('二丫模型ID'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('二丫模型密钥'), { target: { value: 'synthetic-key' } });
    fireEvent.click(screen.getByRole('button', { name: '保存二丫模型配置' }));
    await waitFor(() => expect(screen.getByLabelText('二丫模型密钥')).toHaveValue(''));
    expect(invoke).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'model.save',
        workspaceId: 'default',
        expectedRevision: null,
        credential: 'synthetic-key',
      }),
    );
    view.unmount();
    render(<AiSection />);
    expect(await screen.findByLabelText('二丫模型ID')).toHaveValue('custom');
    expect(screen.getByLabelText('二丫模型密钥')).toHaveValue('');
  });
  it('shows a recoverable error and retries loading', async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(Error('PERMISSION_DENIED'))
      .mockResolvedValue({ ok: true, data });
    install(invoke);
    render(<AiSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent('二丫设置加载失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByLabelText('二丫模型ID')).toBeVisible();
  });
});
