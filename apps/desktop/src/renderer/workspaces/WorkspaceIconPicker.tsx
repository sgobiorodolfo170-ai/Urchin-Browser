import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { WorkspaceIconSelectRes } from '@urchin/ipc-contract';
import { cn } from '../lib/utils';
import { CompactErrorText } from '../lib/error-text';
import { extractIpcMessage } from './types';

export function WorkspaceIconPicker({
  value,
  onChange,
}: {
  readonly value: string | null;
  readonly onChange: (icon: string) => void;
}): React.JSX.Element {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const pick = async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const result = (await window.urchin.invoke(
        'workspace.icon.select',
        {},
      )) as WorkspaceIconSelectRes;
      if (result.icon) onChange(result.icon);
    } catch (error) {
      setError(extractIpcMessage(error));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label="选择工作区图标"
        title={value ? '更换工作区图标' : '自定义工作区图标'}
        disabled={loading}
        onClick={() => void pick()}
        className={cn(
          'ui-interactive relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-secondary text-text-secondary hover:border-primary/50 hover:text-text disabled:opacity-40',
          value && 'border-primary/60',
        )}
      >
        {value ? (
          <img src={value} alt="" className="h-full w-full object-cover" draggable={false} />
        ) : (
          <Plus className="h-3.5 w-3.5" />
        )}
      </button>
      {error && <CompactErrorText message={error} className="max-w-full" />}
    </>
  );
}
