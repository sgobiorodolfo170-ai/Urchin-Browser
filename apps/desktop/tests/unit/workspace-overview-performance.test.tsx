import { Profiler } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  WorkspaceOverviewPage,
  type WorkspaceOverviewItem,
} from '../../src/renderer/workspaces/WorkspaceOverviewPage';
import type * as WorkspaceColors from '../../src/renderer/workspaces/workspace-colors';

const colorReads = vi.hoisted(() => vi.fn<(color: PropertyKey) => void>());
vi.mock('../../src/renderer/workspaces/workspace-colors', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceColors>();
  return {
    ...actual,
    WORKSPACE_COLORS: new Proxy(actual.WORKSPACE_COLORS, {
      get(target, key) {
        colorReads(key);
        return Reflect.get(target, key) as unknown;
      },
    }),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('commits an updated snapshot without rerendering other workspace cards', () => {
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
      snapshot: 'a.jpg',
    },
    {
      workspace: { id: 'work', name: '工作', color: 'green', isDefault: false, createdAt: 1 },
      snapshot: 'b.jpg',
    },
    {
      workspace: { id: 'personal', name: '个人', color: 'rose', isDefault: false, createdAt: 2 },
      snapshot: 'c.jpg',
    },
  ];
  const profiler = vi.fn();
  const onReorder = vi.fn();
  const onCreate = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const show = (cards: WorkspaceOverviewItem[]) => (
    <Profiler id="workspace-overview" onRender={profiler}>
      <WorkspaceOverviewPage
        items={cards}
        currentWorkspaceId="default"
        onSwitch={() => undefined}
        onCreate={onCreate}
        onReorder={onReorder}
        onEditWorkspace={() => undefined}
        onFreezeWorkspace={() => undefined}
        onUnfreezeWorkspace={() => undefined}
      />
    </Profiler>
  );
  const { rerender } = render(show(items));
  for (const color of ['blue', 'green', 'rose']) expect(colorReads).toHaveBeenCalledWith(color);
  colorReads.mockClear();
  profiler.mockClear();
  rerender(
    show(
      items.map((item) =>
        item.workspace.id === 'work' ? { ...item, snapshot: 'updated.jpg' } : { ...item },
      ),
    ),
  );

  const rendered = colorReads.mock.calls.map(([color]) => color);
  console.log('[workspace-card-measurement]', { commits: profiler.mock.calls.length, rendered });
  expect(profiler).toHaveBeenCalledTimes(1);
  expect(rendered.filter((color) => color === 'blue' || color === 'rose')).toEqual([]);
  expect(rendered).toContain('green');
  expect(screen.getByRole('button', { name: '工作' }).querySelector('img')).toHaveAttribute(
    'src',
    'updated.jpg',
  );
});
