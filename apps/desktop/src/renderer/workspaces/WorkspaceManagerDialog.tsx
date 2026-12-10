/**
 * 工作区管理对话框（TP7）：重命名 / 更换颜色 / 清空数据 / 删除。
 * 由右键工作区选项卡触发；删除默认工作区被禁用。
 */
import { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, Check, FolderArchive, Trash2, Eraser } from 'lucide-react';
import type { WorkspacePartitionsInspectRes } from '@urchin/ipc-contract';
import { cn } from '../lib/utils';
import { CompactErrorText } from '../lib/error-text';
import type { Workspace, WorkspaceColor } from './types';
import { WORKSPACE_COLORS, WORKSPACE_COLOR_KEYS } from './workspace-colors';
import { WorkspaceAvatar } from './WorkspaceAvatar';
import { WorkspaceIconPicker } from './WorkspaceIconPicker';
import { extractIpcMessage, INCOGNITO_WORKSPACE_ID } from './types';

/** 分区条目的悬停卡片：Cookie 域名（站点名 + 网址）与条数，不读取页面正文。 */
function PartitionHoverCard({
  sites,
  cookieCount,
}: {
  readonly sites: readonly string[];
  readonly cookieCount: number;
}): React.JSX.Element {
  return (
    <div className="pointer-events-none invisible absolute left-0 top-full z-10 mt-1 w-60 rounded-md border border-border bg-surface p-2 text-xs text-text shadow-modal group-hover:visible">
      <div className="font-medium">站点（来自 Cookie）</div>
      {sites.length > 0 ? (
        <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto">
          {sites.map((site) => {
            const host = site.replace(/^\./, '');
            return (
              <li key={site} className="truncate" title={`https://${host}`}>
                {host} · https://{host}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1 text-text-secondary">未读取到 Cookie 站点</p>
      )}
      <p className="mt-1 text-text-secondary">共 {cookieCount} 条 Cookie</p>
    </div>
  );
}

export interface WorkspaceManagerDialogProps {
  readonly workspace: Workspace;
  readonly hasOpenTabs?: boolean;
  readonly otherWindowOpenTabs?: number;
  readonly onClose: () => void;
  readonly onSave: (
    id: string,
    patch: { name?: string; color?: WorkspaceColor; icon?: string },
  ) => Promise<void>;
  readonly onClearData: (id: string) => Promise<void>;
  readonly onRemove: (id: string) => Promise<void>;
}

export function WorkspaceManagerDialog({
  workspace,
  hasOpenTabs = false,
  otherWindowOpenTabs = 0,
  onClose,
  onSave,
  onClearData,
  onRemove,
}: WorkspaceManagerDialogProps): React.JSX.Element {
  const [name, setName] = useState(workspace.name);
  const [color, setColor] = useState<WorkspaceColor>(workspace.color);
  const [icon, setIcon] = useState<string | null>(workspace.icon ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [partitionInspection, setPartitionInspection] =
    useState<WorkspacePartitionsInspectRes | null>(null);
  const [partitionBusy, setPartitionBusy] = useState(false);

  const refreshPartitionInspection = useCallback(async (): Promise<void> => {
    const result = (await window.urchin.invoke(
      'workspace.partitions.inspect',
      {},
    )) as WorkspacePartitionsInspectRes;
    setPartitionInspection(result);
  }, []);

  useEffect(() => {
    void refreshPartitionInspection().catch((err: unknown) => {
      setError(extractIpcMessage(err));
    });
  }, [refreshPartitionInspection]);

  const handleQuarantine = async (workspaceId: string): Promise<void> => {
    if (
      !window.confirm(
        `将工作区 ${workspaceId} 的遗留分区移动到同盘隔离区？\n不会永久删除，可随时恢复。`,
      )
    ) {
      return;
    }
    setPartitionBusy(true);
    try {
      await window.urchin.invoke('workspace.partitions.quarantine', {
        workspaceIds: [workspaceId],
      });
      await refreshPartitionInspection();
    } catch (err) {
      setError(extractIpcMessage(err));
    } finally {
      setPartitionBusy(false);
    }
  };

  const handleRestore = async (workspaceId: string): Promise<void> => {
    setPartitionBusy(true);
    try {
      await window.urchin.invoke('workspace.partitions.restore', { workspaceId });
      await refreshPartitionInspection();
    } catch (err) {
      setError(extractIpcMessage(err));
    } finally {
      setPartitionBusy(false);
    }
  };

  /** 永久删除（不可恢复）：候选与已隔离分区共用，二次确认后才发 IPC。 */
  const handleDelete = async (
    workspaceId: string,
    scope: 'candidate' | 'quarantined',
    label: string,
  ): Promise<void> => {
    if (
      !window.confirm(
        `永久删除「${label}」？\n将清除该分区的全部 Cookie 与站点数据，操作不可恢复。`,
      )
    ) {
      return;
    }
    setPartitionBusy(true);
    try {
      await window.urchin.invoke('workspace.partitions.delete', { workspaceId, scope });
      await refreshPartitionInspection();
    } catch (err) {
      setError(extractIpcMessage(err));
    } finally {
      setPartitionBusy(false);
    }
  };

  const isIncognito = workspace.id === INCOGNITO_WORKSPACE_ID;
  const isFixed = workspace.isDefault || isIncognito;
  const dirty =
    (!isFixed && name.trim() !== workspace.name) ||
    color !== workspace.color ||
    icon !== (workspace.icon ?? null);
  const hasAnyOpenTabs = hasOpenTabs || otherWindowOpenTabs > 0;

  const handleSave = async (): Promise<void> => {
    if (!isFixed && !name.trim()) {
      setError('工作区名称不能为空');
      return;
    }
    setSaving(true);
    try {
      await onSave(workspace.id, {
        ...(isFixed ? {} : { name }),
        color,
        ...(icon ? { icon } : {}),
      });
      onClose();
    } catch (err) {
      setError(extractIpcMessage(err));
      setSaving(false);
    }
  };

  const handleClear = async (): Promise<void> => {
    if (
      !window.confirm(
        `确定清空「${workspace.name}」的 Cookie / 本地存储 / 缓存？\n该工作区需先无打开的标签，操作不可撤销。`,
      )
    ) {
      return;
    }
    try {
      await onClearData(workspace.id);
      onClose();
    } catch (err) {
      setError(extractIpcMessage(err));
    }
  };

  const handleRemove = async (): Promise<void> => {
    if (
      !window.confirm(
        `确定删除工作区「${workspace.name}」？\n将清除其 Cookie / 本地存储，且不可撤销。`,
      )
    ) {
      return;
    }
    try {
      await onRemove(workspace.id);
      onClose();
    } catch (err) {
      setError(extractIpcMessage(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-80 rounded-lg border border-border bg-surface p-4 shadow-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`管理工作区 ${workspace.name}`}
      >
        <div className="mb-3 flex items-center gap-2">
          <WorkspaceAvatar
            workspace={{ ...workspace, icon: icon ?? undefined }}
            className="h-7 w-7 text-sm"
          />
          <span className="text-sm font-medium text-text">管理工作区</span>
        </div>

        <label className="mb-1 block text-xs text-text-secondary">
          {isFixed ? '名称（固定，不可修改）' : '名称'}
        </label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={32}
          disabled={isFixed}
          title={isFixed ? '内置工作区名称不可修改' : undefined}
          className="w-full rounded-md border border-border bg-surface-secondary px-2 py-1.5 text-sm text-text outline-none focus:border-primary/50 disabled:cursor-not-allowed disabled:opacity-60"
        />

        <label className="mb-1 mt-3 block text-xs text-text-secondary">颜色</label>
        <div className="flex flex-wrap items-center gap-1.5">
          {WORKSPACE_COLOR_KEYS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`颜色 ${c}`}
              onClick={() => setColor(c)}
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-md transition-transform',
                WORKSPACE_COLORS[c].avatar,
                color === c ? 'scale-110 ring-2 ring-primary/60' : 'opacity-80 hover:opacity-100',
              )}
            >
              {color === c && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
            </button>
          ))}
          <WorkspaceIconPicker value={icon} onChange={setIcon} />
        </div>

        {isIncognito && (
          <p className="mt-2 text-xs text-text-secondary">
            无痕会话不记录历史、下载元数据或标签恢复；退出浏览器后清除 Cookie 与本地存储。
          </p>
        )}

        {hasOpenTabs && (
          <p className="mt-2 text-xs text-text-secondary">请先关闭当前窗口中的相关标签。</p>
        )}
        {otherWindowOpenTabs > 0 && (
          <p className="mt-2 text-xs text-warning">
            其他窗口仍有 {otherWindowOpenTabs} 个标签打开，请全部关闭后再删除或清空。
          </p>
        )}

        {partitionInspection &&
          (partitionInspection.candidates.length > 0 ||
            partitionInspection.quarantined.length > 0 ||
            !partitionInspection.canQuarantine) && (
            <div className="mt-3 rounded-md border border-border bg-surface-secondary p-2">
              <div className="mb-1 flex items-center gap-1 text-xs font-medium text-text">
                <FolderArchive className="h-3.5 w-3.5" />
                遗留分区维护
              </div>
              {!partitionInspection.canQuarantine && (
                <p className="text-xs text-text-secondary">
                  注册表不可信或尚未初始化，已跳过分区隔离与删除。
                </p>
              )}
              {partitionInspection.candidates.map((candidate) => (
                <div
                  key={candidate.workspaceId}
                  className="flex items-center justify-between gap-2 py-1 text-xs"
                >
                  <div className="group relative min-w-0 flex-1">
                    <span
                      className="block truncate text-text-secondary"
                      title={`${candidate.displayName}\n站点：${candidate.sites.join('、') || '无'}\n共 ${candidate.cookieCount} 条 Cookie`}
                    >
                      {candidate.displayName}
                    </span>
                    <PartitionHoverCard
                      sites={candidate.sites}
                      cookieCount={candidate.cookieCount}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={!partitionInspection.canQuarantine || partitionBusy}
                      onClick={() =>
                        void handleDelete(candidate.workspaceId, 'candidate', candidate.displayName)
                      }
                      className="rounded px-2 py-1 text-error hover:bg-error/10 disabled:opacity-40"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      disabled={!partitionInspection.canQuarantine || partitionBusy}
                      onClick={() => void handleQuarantine(candidate.workspaceId)}
                      className="rounded px-2 py-1 text-warning hover:bg-warning/10 disabled:opacity-40"
                    >
                      隔离
                    </button>
                  </div>
                </div>
              ))}
              {partitionInspection.quarantined.map((item) => (
                <div
                  key={item.workspaceId}
                  className="flex items-center justify-between gap-2 py-1 text-xs"
                >
                  <div className="group relative min-w-0 flex-1">
                    <span
                      className="block truncate text-text-secondary"
                      title={`${item.displayName}\n站点：${item.sites.join('、') || '无'}\n共 ${item.cookieCount} 条 Cookie`}
                    >
                      {item.displayName}
                      {item.conflict ? '（原路径已有数据）' : '（已隔离）'}
                    </span>
                    <PartitionHoverCard sites={item.sites} cookieCount={item.cookieCount} />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={!partitionInspection.canQuarantine || partitionBusy}
                      onClick={() =>
                        void handleDelete(item.workspaceId, 'quarantined', item.displayName)
                      }
                      className="rounded px-2 py-1 text-error hover:bg-error/10 disabled:opacity-40"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      disabled={item.conflict || partitionBusy}
                      onClick={() => void handleRestore(item.workspaceId)}
                      className="flex items-center gap-1 rounded px-2 py-1 text-primary hover:bg-primary/10 disabled:opacity-40"
                    >
                      <ArchiveRestore className="h-3 w-3" />
                      恢复
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        {error && <CompactErrorText message={error} className="mt-2" />}

        <div className="mt-4 flex items-center justify-between">
          <div className="flex gap-1">
            {!workspace.isDefault && !isIncognito && (
              <button
                type="button"
                disabled={hasAnyOpenTabs}
                onClick={() => void handleRemove()}
                className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-error hover:bg-error/10 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除
              </button>
            )}
            <button
              type="button"
              disabled={hasAnyOpenTabs}
              onClick={() => void handleClear()}
              className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-warning hover:bg-warning/10 disabled:opacity-40"
            >
              <Eraser className="h-3.5 w-3.5" />
              清空数据
            </button>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-secondary"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!dirty || saving}
              className="rounded-md bg-primary px-3 py-1.5 text-sm text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
