import { render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  WorkspaceOverviewPage,
  type WorkspaceOverviewItem,
} from '../../src/renderer/workspaces/WorkspaceOverviewPage';

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderCard(metrics?: WorkspaceOverviewItem['metrics']): HTMLElement {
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
  expect(metrics).toHaveClass('right-2', 'top-2', 'pointer-events-none');
  expect(within(metrics as HTMLElement).getByText('内存 128 MB')).toBeVisible();
  expect(within(metrics as HTMLElement).getByText('↓ 1.50 KB/s')).toBeVisible();
  expect(within(metrics as HTMLElement).getByText('↑ 1.00 KB/s')).toBeVisible();
});

it('renders unavailable values until the sampler has a baseline', () => {
  const card = renderCard({
    memoryBytes: null,
    downloadBytesPerSecond: null,
    uploadBytesPerSecond: null,
  });
  const metrics = card.querySelector<HTMLElement>('[data-workspace-card-metrics]')!;
  expect(within(metrics).getByText('内存 —')).toBeVisible();
  expect(within(metrics).getByText('↓ —')).toBeVisible();
  expect(within(metrics).getByText('↑ —')).toBeVisible();
});

it('increases the bottom-left workspace name from 11px to 13px', () => {
  const card = renderCard();
  expect(card.querySelector('[data-workspace-card-name]')).toHaveClass('text-[13px]');
});
