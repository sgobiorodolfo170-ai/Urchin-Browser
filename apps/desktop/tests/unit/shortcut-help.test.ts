import { describe, expect, it } from 'vitest';
import shortcutHelp from '../../src/shared/shortcut-help.json';
import { classifyBrowserShortcut } from '../../src/shared/browser-shortcuts';
import {
  cycleShortcutWorkspace,
  shortcutWorkspaceTargets,
} from '../../src/renderer/workspaces/shortcut-workspaces';
import {
  DEFAULT_WORKSPACE_ID,
  INCOGNITO_WORKSPACE_ID,
  type Workspace,
} from '../../src/renderer/workspaces/types';

const workspaces: readonly Workspace[] = [
  { id: DEFAULT_WORKSPACE_ID, name: '默认', color: 'blue', isDefault: true, createdAt: 1 },
  { id: INCOGNITO_WORKSPACE_ID, name: '无痕', color: 'violet', isDefault: false, createdAt: 2 },
  { id: 'custom-a', name: 'A', color: 'green', isDefault: false, createdAt: 3 },
  { id: 'custom-b', name: 'B', color: 'rose', isDefault: false, createdAt: 4 },
];

describe('shortcut help registry', () => {
  it('keeps every browser action classified exactly as documented', () => {
    const browserItems = shortcutHelp.filter((item) => item.browserAction);
    expect(browserItems.map((item) => item.browserAction).sort()).toEqual(
      [
        'new-tab',
        'close-tab',
        'next-tab',
        'previous-tab',
        'select-tab',
        'find',
        'next-workspace',
        'previous-workspace',
        'select-workspace',
      ].sort(),
    );
    for (const item of browserItems) {
      if (!item.input) throw new Error(`${item.id} missing shortcut input`);
      expect(classifyBrowserShortcut(item.input), item.id).toEqual(item.expected);
    }
  });

  it('uses unique ids and non-empty user-facing text', () => {
    expect(new Set(shortcutHelp.map((item) => item.id)).size).toBe(shortcutHelp.length);
    for (const item of shortcutHelp) {
      expect(item.keys.trim(), item.id).not.toBe('');
      expect(item.desc.trim(), item.id).not.toBe('');
      expect(item.sources.length, item.id).toBeGreaterThan(0);
    }
  });
});

describe('workspace keyboard shortcuts', () => {
  it('skips incognito while preserving default as the first numeric target', () => {
    expect(shortcutWorkspaceTargets(workspaces).map((workspace) => workspace.id)).toEqual([
      DEFAULT_WORKSPACE_ID,
      'custom-a',
      'custom-b',
    ]);
  });

  it('cycles only through visible shortcut targets without wrapping', () => {
    expect(cycleShortcutWorkspace(workspaces, DEFAULT_WORKSPACE_ID, 1)?.id).toBe('custom-a');
    expect(cycleShortcutWorkspace(workspaces, 'custom-a', -1)?.id).toBe(DEFAULT_WORKSPACE_ID);
    expect(cycleShortcutWorkspace(workspaces, DEFAULT_WORKSPACE_ID, -1)).toBeUndefined();
    expect(cycleShortcutWorkspace(workspaces, 'custom-b', 1)).toBeUndefined();
    expect(cycleShortcutWorkspace(workspaces, INCOGNITO_WORKSPACE_ID, 1)?.id).toBe(
      DEFAULT_WORKSPACE_ID,
    );
  });
});
