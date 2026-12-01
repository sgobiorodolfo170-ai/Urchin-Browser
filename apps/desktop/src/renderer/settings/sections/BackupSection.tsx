/**
 * 「备份与恢复」区块（设置-数据页，H-存储层 ST7）
 *
 * 组成：
 * 1. 备份数据：另存对话框 → 在线快照（书签/历史/设置 + AI 对话）+ 文档树 +
 *    站点图标缓存（favicons）打包 zip；
 * 2. 从备份恢复：选择备份文件 → 校验 + 暂存 + 写恢复标记（重启生效），
 *    可立即重启；恢复语义为「以备份内容覆盖当前同类型数据」。
 *
 * 安全边界（FR-SEC-04/05）：登录凭据与 API 密钥永不进入备份，恢复也不会带回。
 */
import { useCallback, useState } from 'react';
import { Button } from '../../components/ui/button';

export interface BackupSectionProps {
  readonly onToast: (msg: string) => void;
}

/** backup.restoreFromFile 返回的 manifest 摘要（与 ipc-contract BackupRestoreInfo 对齐）。 */
interface RestoreInfo {
  readonly appVersion: string;
  readonly createdAt: string;
  readonly includesAiConversations: boolean;
  readonly aiRestoreScheduled: boolean;
  readonly aiRestoreNote?: string;
}

/** 恢复前的覆盖确认文案（window.confirm，与 use-settings 重置确认同款交互）。 */
function buildRestoreConfirm(): string {
  return (
    '将从备份文件恢复浏览器数据。\n\n' +
    '恢复内容在重启浏览器后生效，并覆盖当前的书签、历史、设置、笔记、剪藏、站点图标等数据。\n' +
    '登录凭据与 API 密钥不在备份内，不受影响也不会被恢复。\n\n继续选择备份文件？'
  );
}

/** 恢复安排成功后的结果说明（AI 部分单独说明跳过原因）。 */
function buildRestoreResult(info: RestoreInfo): string {
  let msg = '已安排数据恢复，重启浏览器后生效';
  if (info.includesAiConversations) {
    msg += info.aiRestoreScheduled
      ? '（含 AI 对话）'
      : `（AI 对话未纳入：${info.aiRestoreNote ?? '原因未知'}）`;
  } else {
    msg += '（不含 AI 对话）';
  }
  return msg;
}

export function BackupSection({ onToast }: BackupSectionProps) {
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  /** 已安排恢复、等待重启 */
  const [pendingRestart, setPendingRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const handleBackup = useCallback(async () => {
    setCreating(true);
    try {
      const res = (await window.urchin.invoke('backup.create', {})) as {
        canceled: boolean;
        path: string | null;
      };
      if (res.canceled || !res.path) {
        onToast('已取消');
        return;
      }
      onToast('备份已保存：' + res.path);
    } catch (e) {
      onToast('备份失败：' + String(e));
    } finally {
      setCreating(false);
    }
  }, [onToast]);

  const handleRestore = useCallback(async () => {
    if (!window.confirm(buildRestoreConfirm())) return;
    setRestoring(true);
    try {
      const res = (await window.urchin.invoke('backup.restoreFromFile', {})) as {
        canceled: boolean;
        info: RestoreInfo | null;
      };
      if (res.canceled || !res.info) {
        onToast('已取消');
        return;
      }
      onToast(buildRestoreResult(res.info));
      setPendingRestart(true);
    } catch (e) {
      onToast('恢复备份失败：' + String(e));
    } finally {
      setRestoring(false);
    }
  }, [onToast]);

  const handleRestart = useCallback(async () => {
    setRestarting(true);
    try {
      await window.urchin.invoke('backup.restart', {});
      // 主进程 relaunch + quit；正常情况下无需走到下面的状态复位
    } catch (e) {
      onToast('重启失败：' + String(e));
      setRestarting(false);
    }
  }, [onToast]);

  return (
    <section className="mt-8">
      <h2 className="mb-2 text-lg font-semibold">备份与恢复</h2>
      <p className="mb-4 text-sm text-text-secondary">
        把书签、历史、设置、笔记与速记、剪藏文档、保存的页面、已获取的站点图标以及 AI 对话打包为 zip
        备份文件；从备份恢复时以备份内容覆盖当前数据，重启后生效。 登录凭据与 API
        密钥不包含在备份中；下载文件、Cookie 与其余缓存不备份。
      </p>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={creating}
          onClick={() => void handleBackup()}
        >
          {creating ? '备份中…' : '备份数据…'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={restoring}
          onClick={() => void handleRestore()}
        >
          {restoring ? '导入中…' : '导入备份…'}
        </Button>
        {pendingRestart && (
          <Button
            variant="primary"
            size="sm"
            disabled={restarting}
            onClick={() => void handleRestart()}
          >
            {restarting ? '重启中…' : '立即重启'}
          </Button>
        )}
      </div>
      {pendingRestart && (
        <p className="mt-2 text-xs text-text-secondary">
          恢复已安排：重启浏览器后生效。再次导入备份会替换本次安排。
        </p>
      )}
    </section>
  );
}
