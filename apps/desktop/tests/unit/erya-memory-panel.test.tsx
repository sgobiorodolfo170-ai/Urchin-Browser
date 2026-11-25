import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EryaMemoryPanel } from '../../src/renderer/erya/memory-panel';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
afterEach(cleanup);
it('requires fresh confirmation for corrections and cannot select expired memories', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true, data });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    content: '旧内容',
    confirmedAt: 1,
    source: 'user-confirmed' as const,
    expiresAt: 1,
    expired: true,
  };
  render(
    <EryaMemoryPanel
      data={{ ...data, memory: { revision: 4, items: [item] } }}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText(/本地确认记忆/));
  expect(screen.getByLabelText('本次使用记忆：旧内容')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '纠正记忆' }));
  expect(screen.getByLabelText('记忆内容')).toHaveValue('旧内容');
  expect(screen.getByRole('button', { name: '确认纠正记忆' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('记忆内容'), { target: { value: '纠正内容' } });
  fireEvent.change(screen.getByLabelText('记忆有效期'), { target: { value: 'never' } });
  fireEvent.click(screen.getByLabelText('确认将上述内容保存为本地记忆'));
  fireEvent.click(screen.getByRole('button', { name: '确认纠正记忆' }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith({
      action: 'memory.correct',
      workspaceId: 'a',
      expectedRevision: 4,
      memoryId: item.id,
      content: '纠正内容',
      expiresAt: null,
      confirmed: true,
    }),
  );
});
it('starts with no memory selected, explicitly authorizes next use, and resets on revision changes', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true, data });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    content: '偏好',
    confirmedAt: 1,
    source: 'user-confirmed' as const,
  };
  const initial = { ...data, memory: { revision: 1, items: [item] } };
  const { rerender } = render(<EryaMemoryPanel data={initial} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText(/本地确认记忆/));
  const checkbox = screen.getByLabelText('本次使用记忆：偏好');
  expect(checkbox).not.toBeChecked();
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole('button', { name: '确认下一次使用所选1条记忆' }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith({
      action: 'memory.select',
      workspaceId: 'a',
      selection: { revision: 1, ids: [item.id] },
      confirmed: true,
    }),
  );
  rerender(
    <EryaMemoryPanel
      data={{ ...initial, memory: { revision: 2, items: [item] } }}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByLabelText('本次使用记忆：偏好')).not.toBeChecked();
});
it('requires a second delete decision and preserves contents on failed deletion', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: false, code: 'REVISION_CONFLICT' });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  const item = {
    id: '00000000-0000-4000-8000-000000000001',
    content: '保留偏好',
    confirmedAt: 1,
    source: 'user-confirmed' as const,
  };
  render(
    <EryaMemoryPanel
      data={{ ...data, memory: { revision: 2, items: [item] } }}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText(/本地确认记忆/));
  fireEvent.click(screen.getByRole('button', { name: '删除记忆' }));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保留' }));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '删除记忆' }));
  fireEvent.click(screen.getByRole('button', { name: '确认删除记忆' }));
  await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  expect(screen.getByText('保留偏好')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith({
    action: 'memory.delete',
    workspaceId: 'a',
    expectedRevision: 2,
    memoryId: item.id,
    confirmed: true,
  });
});
const data: EryaPreviewData = {
  workspaceId: 'a',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: null,
  folders: [],
  tasks: [],
  recoverable: [],
  memory: { revision: 0, items: [] },
};
it('requires confirmation for the exact edited text and clears it after saving', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true, data });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  render(<EryaMemoryPanel data={data} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText(/本地确认记忆/));
  const input = screen.getByLabelText('记忆内容');
  fireEvent.change(input, { target: { value: '偏好' } });
  expect(screen.getByRole('button', { name: '保存确认记忆' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(input, { target: { value: '新偏好' } });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: '保存确认记忆' }));
  await waitFor(() => expect(input).toHaveValue(''));
  expect(invoke).toHaveBeenCalledWith({
    action: 'memory.save',
    workspaceId: 'a',
    expectedRevision: 0,
    content: '新偏好',
    confirmed: true,
  });
});
