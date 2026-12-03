import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  WorkspaceOverviewPage,
  type WorkspaceOverviewItem,
} from '../../src/renderer/workspaces/WorkspaceOverviewPage';

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderCard(
  metrics?: WorkspaceOverviewItem['metrics'],
  handlers: {
    onEditWorkspace?: (workspace: WorkspaceOverviewItem['workspace']) => void;
    onFreezeWorkspace?: (workspace: WorkspaceOverviewItem['workspace']) => void;
  } = {},
): HTMLElement {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const items: WorkspaceOverviewItem[] = [
    {
      workspace: { id: 'default', name: '默认', color: 'blue', isDefault: true, createdAt: 0 },
      metrics,
    },
  ];
  render(
    <WorkspaceOverviewPage
      items={items}
      currentWorkspaceId="default"
      onSwitch={() => undefined}
      onCreate={() => Promise.resolve()}
      onReorder={() => undefined}
      onEditWorkspace={handlers.onEditWorkspace ?? (() => undefined)}
      onFreezeWorkspace={handlers.onFreezeWorkspace ?? (() => undefined)}
    />,
  );
  return screen.getByRole('button', { name: /默认/ });
}

it('shows memory and network rates in the top-right without intercepting card pointers', () => {
  const card = renderCard({
    memoryBytes: 128 * 1024 * 1024,
    downloadBytesPerSecond: 1536,
    uploadBytesPerSecond: 1024,
  });
  const metrics = card.querySelector('[data-workspace-card-metrics]');
  expect(metrics).not.toBeNull();
  expect(metrics).toHaveClass('right-3', 'top-3', 'pointer-events-none');
  // 展示框扩大一倍（2026-12-04 用户指令）：字号 10px → 13px
  expect(metrics).toHaveClass('text-[13px]');
  expect(within(metrics as HTMLElement).getByText('内存')).toBeVisible();
  expect(within(metrics as HTMLElement).getByText('128 MB')).toBeVisible();
  expect(within(metrics as HTMLElement).getByText('1.50 KB/s')).toBeVisible();
  expect(within(metrics as HTMLElement).getByText('1.00 KB/s')).toBeVisible();
});

it('renders unavailable values until the sampler has a baseline', () => {
  const card = renderCard({
    memoryBytes: null,
    downloadBytesPerSecond: null,
    uploadBytesPerSecond: null,
  });
  const metrics = card.querySelector<HTMLElement>('[data-workspace-card-metrics]')!;
  expect(within(metrics).getAllByText('—')).toHaveLength(3);
});

it('increases the bottom-left workspace name from 11px to 13px', () => {
  const card = renderCard();
  expect(card.querySelector('[data-workspace-card-name]')).toHaveClass('text-[13px]');
});

it('opens the card menu on right click and freezes the workspace', () => {
  const onFreezeWorkspace = vi.fn();
  const onEditWorkspace = vi.fn();
  const card = renderCard(undefined, { onEditWorkspace, onFreezeWorkspace });

  fireEvent.contextMenu(card);

  const menu = screen.getByRole('menu', { name: '工作区 默认 菜单' });
  expect(menu).toBeVisible();
  expect(within(menu).getByRole('menuitem', { name: '编辑工作区' })).toBeVisible();
  fireEvent.click(within(menu).getByRole('menuitem', { name: '冷冻工作区' }));

  expect(onFreezeWorkspace).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'default', name: '默认' }),
  );
  expect(onEditWorkspace).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('opens the workspace manager from the card menu', () => {
  const onEditWorkspace = vi.fn();
  const card = renderCard(undefined, { onEditWorkspace });

  fireEvent.contextMenu(card);
  fireEvent.click(screen.getByRole('menuitem', { name: '编辑工作区' }));

  expect(onEditWorkspace).toHaveBeenCalledWith(expect.objectContaining({ id: 'default' }));
  expect(screen.queryByRole('menu')).toBeNull();
});
