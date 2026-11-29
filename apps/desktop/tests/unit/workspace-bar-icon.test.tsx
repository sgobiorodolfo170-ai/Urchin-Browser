import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceBar } from '../../src/renderer/workspaces/WorkspaceBar';

const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';

beforeEach(() => {
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: { invoke: vi.fn(() => Promise.resolve({ icon })) },
  });
});

describe('WorkspaceBar custom icon creation', () => {
  it('adds a picker after the colors and passes the selected icon to create', async () => {
    const onCreate = vi.fn(() => Promise.resolve());
    const { container } = render(
      <WorkspaceBar
        workspaces={[]}
        currentWorkspaceId="default"
        onSelect={vi.fn()}
        onCycle={vi.fn()}
        onCreate={onCreate}
        onContextMenu={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '新建工作区' }));
    fireEvent.change(screen.getByPlaceholderText('工作区名称'), {
      target: { value: '图标工作区' },
    });
    const picker = screen.getByRole('button', { name: '选择工作区图标' });
    expect(container.querySelectorAll('[aria-label^="颜色 "]').length).toBe(6);
    fireEvent.click(picker);
    await waitFor(() => expect(picker.querySelector('img')).toHaveAttribute('src', icon));

    fireEvent.click(screen.getByRole('button', { name: '创建工作区' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('图标工作区', 'blue', icon));
  });
});
