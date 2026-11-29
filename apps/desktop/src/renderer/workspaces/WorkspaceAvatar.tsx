import { cn } from '../lib/utils';
import type { Workspace } from './types';
import { WORKSPACE_COLORS, workspaceInitial } from './workspace-colors';

export function WorkspaceAvatar({
  workspace,
  className,
}: {
  readonly workspace: Pick<Workspace, 'name' | 'color' | 'icon'>;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md text-sm font-semibold text-white',
        WORKSPACE_COLORS[workspace.color]?.avatar ?? 'bg-gray-500',
        className,
      )}
    >
      {workspace.icon ? (
        <img
          data-workspace-avatar-image
          src={workspace.icon}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
        />
      ) : (
        <span className="select-none">{workspaceInitial(workspace.name)}</span>
      )}
    </span>
  );
}
