import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EryaMemoryRecoveryPanel } from '../../src/renderer/erya/memory-recovery-panel';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
afterEach(cleanup);
const data: EryaPreviewData = {
  workspaceId: 'a',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: null,
  folders: [],
  tasks: [],
  recoverable: [],
  memory: { revision: 1, items: [] },
};
const backup = {
  version: 1,
  profileId: '00000000-0000-4000-8000-000000000001',
  workspaceId: 'a',
  generation: '00000000-0000-4000-8000-000000000002',
  createdAt: 1,
  snapshot: { revision: 1, items: [] },
};
it('exports text, requires explicit restore confirmation and invalidates consent when the active revision changes', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true, data: { ...data, memoryBackup: backup } });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  const { rerender } = render(<EryaMemoryRecoveryPanel data={data} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText('记忆快照与恢复'));
  fireEvent.click(screen.getByRole('button', { name: '导出记忆快照到文本' }));
  await waitFor(() =>
    expect(screen.getByLabelText('记忆快照文本')).toHaveValue(JSON.stringify(backup, null, 2)),
  );
  expect(screen.getByRole('button', { name: '确认恢复记忆快照' })).toBeDisabled();
  fireEvent.click(screen.getByLabelText('我已核对快照，确认替换当前记忆列表'));
  rerender(
    <EryaMemoryRecoveryPanel
      data={{ ...data, memory: { revision: 2, items: [] } }}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: '确认恢复记忆快照' })).toBeDisabled();
  fireEvent.click(screen.getByLabelText('我已核对快照，确认替换当前记忆列表'));
  fireEvent.click(screen.getByRole('button', { name: '确认恢复记忆快照' }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith({
      action: 'memory.restore',
      workspaceId: 'a',
      expectedRevision: 2,
      backup,
      confirmed: true,
    }),
  );
});
it('blocks restoration when quarantined and requires acknowledgement before discarding old memory', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: false, code: 'STATE' });
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
  render(
    <EryaMemoryRecoveryPanel
      data={{ ...data, memory: undefined, memoryGuardBlocked: true }}
      onChange={vi.fn()}
    />,
  );
  expect(screen.queryByRole('button', { name: '确认恢复记忆快照' })).not.toBeInTheDocument();
  const reset = screen.getByRole('button', { name: '舍弃隔离记忆并重新开始' });
  expect(reset).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(reset);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith({
      action: 'memory.startFresh',
      workspaceId: 'a',
      confirmed: true,
    }),
  );
});
