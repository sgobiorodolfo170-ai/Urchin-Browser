import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkspaceAvatar } from '../../src/renderer/workspaces/WorkspaceAvatar';

describe('WorkspaceAvatar', () => {
  it('renders a custom icon when present', () => {
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    const { container } = render(
      <WorkspaceAvatar workspace={{ name: '工作', color: 'blue', icon }} />,
    );

    expect(container.querySelector('img')).toHaveAttribute('src', icon);
  });

  it('falls back to the workspace initial for legacy metadata', () => {
    render(<WorkspaceAvatar workspace={{ name: '工作', color: 'blue' }} />);

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('工')).toBeInTheDocument();
  });
});
