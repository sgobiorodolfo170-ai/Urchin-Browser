import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkspaceManagerDialog } from '../../src/renderer/workspaces/WorkspaceManagerDialog';
import type { Workspace } from '../../src/renderer/workspaces/types';
import { ERROR_MAX_CHARS } from '../../src/renderer/lib/error-text';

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

function renderDialog(
  otherWindowOpenTabs: number,
  target: Workspace = workspace,
  onSave = vi.fn(() => Promise.resolve()),
) {
  const rendered = render(
    <WorkspaceManagerDialog
      workspace={target}
      otherWindowOpenTabs={otherWindowOpenTabs}
      onClose={vi.fn()}
      onSave={onSave}
      onClearData={vi.fn(() => Promise.resolve())}
      onRemove={vi.fn(() => Promise.resolve())}
    />,
  );
  return { ...rendered, onSave };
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

  it('keeps the name editable for custom workspaces', () => {
    const { container } = renderDialog(0);
    expect(container.querySelector('input')).not.toBeDisabled();
  });

  it.each([
    { id: 'default', name: '默认工作区', color: 'amber' as const, isDefault: true, createdAt: 0 },
    {
      id: 'incognito',
      name: '无痕工作区',
      color: 'violet' as const,
      isDefault: false,
      createdAt: 0,
    },
  ])('allows replacing the icon for $name', async (target) => {
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    Object.defineProperty(window, 'urchin', {
      configurable: true,
      value: {
        invoke: vi.fn((channel: string) =>
          Promise.resolve(
            channel === 'workspace.icon.select'
              ? { icon }
              : {
                  trust: 'valid',
                  canQuarantine: true,
                  candidates: [],
                  skipped: [],
                  quarantined: [],
                },
          ),
        ),
      },
    });
    const { container, onSave } = renderDialog(0, target);
    const nameInput = container.querySelector('input')!;
    expect(nameInput).toBeDisabled();
    expect(nameInput).toHaveValue(target.name);
    const picker = screen.getByRole('button', { name: '选择工作区图标' });
    fireEvent.click(picker);
    await waitFor(() => expect(picker.querySelector('img')).toHaveAttribute('src', icon));
    expect(container.querySelector('[data-workspace-avatar-image]')).toHaveAttribute('src', icon);

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(target.id, {
        color: target.color,
        icon,
      }),
    );
  });

  it('hides deletion for the incognito workspace and explains its privacy boundary', () => {
    renderDialog(0, { ...workspace, id: 'incognito', name: '无痕工作区' });

    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.getByText(/无痕会话不记录历史/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清空数据' })).not.toBeDisabled();
  });

  it('folds and clamps long partition errors instead of stretching the dialog', async () => {
    const repeated = Array.from(
      { length: 20 },
      (_, i) =>
        `EPERM: operation not permitted, unlink 'C:\\Users\\x\\AppData\\Local\\Temp\\session-${i}.tmp'`,
    ).join('\n');
    Object.defineProperty(window, 'urchin', {
      configurable: true,
      value: { invoke: vi.fn(() => Promise.reject(new Error(`[INTERNAL] ${repeated}`))) },
    });

    renderDialog(0);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('×20');
    expect(alert.textContent.length).toBeLessThanOrEqual(ERROR_MAX_CHARS + 1);
  });
});
