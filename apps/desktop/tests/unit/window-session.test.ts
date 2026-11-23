import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/main/bootstrap/app-context';
import { restoreWindowSession, saveWindowSession } from '../../src/main/lifecycle/window-session';

const sidebar = { expanded: true, width: 180 };
const defaultPane = { workspaceId: 'default', sidebar };
const saved = (url: string, paneId: 'left' | 'right' = 'left') => ({
  url,
  paneId,
  workspaceId: 'default',
  active: true,
  title: '',
});

function context(record: unknown, legacy: unknown[] = [], restoreDefault = true) {
  const create = vi.fn(() => ({ id: 1 }));
  const set = vi.fn();
  const pending = new Map();
  const ctx = {
    settingsManager: {
      get: (key: string) =>
        ({
          'session.window': record,
          'session.lastTabs': legacy,
          'startup.restoreTabs': restoreDefault,
        })[key],
      set,
    },
    workspaceRegistry: { has: (id: string) => id === 'default' },
    tabManager: { create, query: vi.fn(() => []), setActive: vi.fn(), remove: vi.fn() },
    pendingWorkspaceTabs: pending,
  } as unknown as AppContext;
  return { ctx, create, set, pending };
}

describe('window session recovery', () => {
  it('restores a legacy session without changing the legacy setting', () => {
    const { ctx, create, set } = context(null, [saved('https://legacy.example/')]);
    restoreWindowSession(ctx, 701);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://legacy.example/' }),
    );
    saveWindowSession(ctx);
    expect(set).toHaveBeenCalledWith('session.window', {
      version: 1,
      layout: null,
      tabs: [],
    });
  });

  it('retains the non-focused selection when both panes share one workspace', () => {
    const layout = {
      enabled: true,
      ratio: 0.6,
      focusedPane: 'right',
      left: defaultPane,
      right: defaultPane,
    };
    const left = saved('https://left.example/', 'left');
    const right = saved('https://right.example/', 'right');
    const { ctx, create, set, pending } = context({ version: 1, tabs: [left, right], layout });
    restoreWindowSession(ctx, 702);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ url: right.url, paneId: 'right' }),
    );
    expect(pending.get('default')).toEqual([expect.objectContaining({ url: left.url })]);
    saveWindowSession(ctx);
    expect(set).toHaveBeenCalledWith('session.window', { version: 1, layout, tabs: [left] });
  });

  it('recovers readable tabs from an invalid layout and retains the original record', () => {
    const record = {
      version: 1,
      layout: { enabled: true },
      tabs: [saved('https://recover.example/')],
    };
    const { ctx, create, set } = context(record);
    restoreWindowSession(ctx, 703);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://recover.example/',
        paneId: 'left',
      }),
    );
    expect(ctx.sessionLayout).toBeUndefined();
    saveWindowSession(ctx);
    expect(set).toHaveBeenNthCalledWith(1, 'session.windowRecovery', record);
  });

  it('keeps pending tabs and the original record when the session write fails', () => {
    const record = { version: 1, layout: { enabled: true }, tabs: [] };
    const { ctx, set } = context(record);
    const tab = saved('https://deferred.example/', 'right');
    ctx.pendingWorkspaceTabs.set('default', [tab]);
    ctx.sessionRecoveryBackup = record;
    set.mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });

    expect(() => saveWindowSession(ctx)).toThrow('storage unavailable');
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith('session.windowRecovery', record);
    expect(ctx.pendingWorkspaceTabs.get('default')).toEqual([tab]);
  });

  it('respects the default-workspace restore setting and ignores a deleted workspace', () => {
    const layout = {
      enabled: true,
      ratio: 0.5,
      focusedPane: 'right',
      left: defaultPane,
      right: { ...defaultPane, workspaceId: 'removed' },
    };
    const { ctx, create, pending } = context(
      {
        version: 1,
        tabs: [saved('https://default.example/')],
        layout,
      },
      [],
      false,
    );
    restoreWindowSession(ctx, 704);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'urchin://newtab',
        workspaceId: 'default',
        paneId: 'right',
      }),
    );
    expect(pending.size).toBe(0);
  });
});
