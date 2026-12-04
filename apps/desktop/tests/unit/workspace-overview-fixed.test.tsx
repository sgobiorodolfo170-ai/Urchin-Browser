import { fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  WorkspaceOverviewPage,
  type WorkspaceOverviewItem,
} from '../../src/renderer/workspaces/WorkspaceOverviewPage';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps default and incognito cards fixed in the first two cells', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true })),
  );
  const items: WorkspaceOverviewItem[] = [
    {
      workspace: { id: 'work', name: '工作', color: 'green', isDefault: false, createdAt: 3 },
    },
    {
      workspace: { id: 'default', name: '默认', color: 'amber', isDefault: true, createdAt: 0 },
    },
    {
      workspace: {
        id: 'incognito',
        name: '无痕工作区',
        color: 'violet',
        isDefault: false,
        createdAt: 0,
      },
    },
  ];
  const onSwitch = vi.fn();
  const onReorder = vi.fn();
  const { container } = render(
    <WorkspaceOverviewPage
      items={items}
      currentWorkspaceId="default"
      onSwitch={onSwitch}
      onCreate={() => Promise.resolve()}
      onReorder={onReorder}
      onEditWorkspace={() => undefined}
      onFreezeWorkspace={() => undefined}
      onUnfreezeWorkspace={() => undefined}
    />,
  );

  const cards = [...container.querySelectorAll<HTMLElement>('[data-workspace-card-id]')];
  expect(cards.map((card) => card.dataset.workspaceCardId)).toEqual([
    'default',
    'incognito',
    'work',
  ]);
  expect(cards[0]).toHaveAttribute('data-workspace-card-fixed', 'true');
  expect(cards[1]).toHaveAttribute('data-workspace-card-fixed', 'true');
  expect(cards[2]).not.toHaveAttribute('data-workspace-card-fixed');

  const incognito = cards[1]!;
  fireEvent.pointerDown(incognito, { button: 0, pointerId: 1, clientX: 300, clientY: 100 });
  fireEvent.pointerMove(incognito, { pointerId: 1, clientX: 500, clientY: 180 });
  fireEvent.pointerUp(incognito, { pointerId: 1, clientX: 500, clientY: 180 });
  expect(onReorder).not.toHaveBeenCalled();

  fireEvent.click(incognito);
  expect(onSwitch).toHaveBeenCalledWith('incognito');
});
