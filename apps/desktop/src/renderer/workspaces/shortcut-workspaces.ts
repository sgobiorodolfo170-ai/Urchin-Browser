import { INCOGNITO_WORKSPACE_ID, type Workspace } from './types';

export function shortcutWorkspaceTargets(workspaces: readonly Workspace[]): readonly Workspace[] {
  return workspaces.filter((workspace) => workspace.id !== INCOGNITO_WORKSPACE_ID);
}

export function cycleShortcutWorkspace(
  workspaces: readonly Workspace[],
  currentWorkspaceId: string,
  direction: 1 | -1,
): Workspace | undefined {
  const targets = shortcutWorkspaceTargets(workspaces);
  const current = targets.findIndex((workspace) => workspace.id === currentWorkspaceId);
  const base = current < 0 ? (direction === 1 ? -1 : targets.length) : current;
  return targets[base + direction];
}
