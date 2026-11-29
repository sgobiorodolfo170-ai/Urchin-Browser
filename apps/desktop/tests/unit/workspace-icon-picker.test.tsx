import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceIconPicker } from '../../src/renderer/workspaces/WorkspaceIconPicker';

const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
let invoke: ReturnType<typeof vi.fn>;

beforeEach(() => {
  invoke = vi.fn();
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: { invoke },
  });
});

describe('WorkspaceIconPicker', () => {
  it('opens the picker and returns the selected icon', async () => {
    invoke.mockResolvedValue({ icon });
    const onChange = vi.fn();
    render(<WorkspaceIconPicker value={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: '选择工作区图标' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(icon));
    expect(invoke).toHaveBeenCalledWith('workspace.icon.select', {});
  });

  it('keeps the current icon when selection is cancelled', async () => {
    invoke.mockResolvedValue({ icon: null });
    const onChange = vi.fn();
    const { container } = render(<WorkspaceIconPicker value={icon} onChange={onChange} />);

    expect(container.querySelector('img')).toHaveAttribute('src', icon);
    fireEvent.click(screen.getByRole('button', { name: '选择工作区图标' }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows a visible error when image selection fails', async () => {
    invoke.mockRejectedValue(new Error('[VALIDATION] 图片不能超过 2MB'));
    render(<WorkspaceIconPicker value={null} onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '选择工作区图标' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('图片不能超过 2MB');
  });
});
