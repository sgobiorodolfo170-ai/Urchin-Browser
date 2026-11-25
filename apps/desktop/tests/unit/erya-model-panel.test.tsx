import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { EryaModelPanel } from '../../src/renderer/erya/model-panel';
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
  outbound: {
    revision: '00000000-0000-4000-8000-000000000099',
    bytes: 20,
    ticketId: '00000000-0000-4000-8000-000000000001',
    endpoint: 'https://example.invalid/v1/chat/completions',
    model: 'model',
    payloadHash: 'a'.repeat(64),
    body: '{"goal":"synthetic"}',
    expiresAt: 9999999999999,
  },
};
describe('Erya model product controls', () => {
  it('requires a fresh explicit checkbox before approving the exact outbound ticket', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: { ...data, outbound: null } });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<EryaModelPanel data={data} onChange={vi.fn()} />);
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '同意本次外发' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('确认本次外发内容'));
    fireEvent.click(screen.getByRole('button', { name: '同意本次外发' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith({
        action: 'outbound.decide',
        workspaceId: 'default',
        ticketId: data.outbound!.ticketId,
        payloadHash: data.outbound!.payloadHash,
        approve: true,
      }),
    );
  });
  it('never carries checkbox consent to a different outbound ticket', () => {
    const { rerender } = render(<EryaModelPanel data={data} onChange={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('确认本次外发内容'));
    rerender(
      <EryaModelPanel
        data={{ ...data, outbound: { ...data.outbound!, ticketId: 'another' } }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('确认本次外发内容')).not.toBeChecked();
    expect(screen.getByRole('button', { name: '同意本次外发' })).toBeDisabled();
  });
  it('saves separate credentials without network confirmation and clears the password after success', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, data });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<EryaModelPanel data={{ ...data, outbound: null }} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('二丫模型API地址'), {
      target: { value: 'https://example.invalid/v1/' },
    });
    fireEvent.change(screen.getByLabelText('二丫模型ID'), { target: { value: 'selected' } });
    fireEvent.change(screen.getByLabelText('二丫模型密钥'), { target: { value: 'synthetic-key' } });
    fireEvent.click(screen.getByRole('button', { name: '保存二丫模型配置' }));
    await waitFor(() => expect(screen.getByLabelText('二丫模型密钥')).toHaveValue(''));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'model.save',
        expectedRevision: null,
        credential: 'synthetic-key',
      }),
    );
  });
});
