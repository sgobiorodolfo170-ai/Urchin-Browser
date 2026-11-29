import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { WorkspaceManagerDialog } from '../../src/renderer/workspaces/WorkspaceManagerDialog';
import type { Workspace } from '../../src/renderer/workspaces/types';

const workspace: Workspace = {
  id: 'w1',
  name: '工作',
  color: 'blue',
  isDefault: false,
  createdAt: 1,
};

beforeEach(() => {
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: {
      invoke: vi.fn((channel: string) =>
        Promise.resolve(
          channel === 'workspace.partitions.inspect'
            ? {
                trust: 'valid',
                canQuarantine: true,
                candidates: [],
                skipped: [],
                quarantined: [],
              }
            : {},
        ),
      ),
    },
  });
});

function renderDialog(otherWindowOpenTabs: number, target: Workspace = workspace) {
  return render(
    <WorkspaceManagerDialog
      workspace={target}
      otherWindowOpenTabs={otherWindowOpenTabs}
      onClose={vi.fn()}
      onSave={vi.fn(() => Promise.resolve())}
      onClearData={vi.fn(() => Promise.resolve())}
      onRemove={vi.fn(() => Promise.resolve())}
    />,
  );
}

describe('WorkspaceManagerDialog cross-window guard', () => {
  it('shows other-window usage and disables destructive actions', async () => {
    renderDialog(2);

    expect(screen.getByText(/其他窗口仍有 2 个标签打开/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '清空数据' })).toBeDisabled();
    await waitFor(() =>
      expect(window.urchin.invoke).toHaveBeenCalledWith('workspace.partitions.inspect', {}),
    );
  });

  it('allows destructive actions when no window has open tabs', () => {
    renderDialog(0);

    expect(screen.getByRole('button', { name: '删除' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '清空数据' })).not.toBeDisabled();
  });

  it('hides deletion for the incognito workspace and explains its privacy boundary', () => {
    renderDialog(0, { ...workspace, id: 'incognito', name: '无痕工作区' });

    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.getByText(/无痕会话不记录历史/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清空数据' })).not.toBeDisabled();
  });
});
