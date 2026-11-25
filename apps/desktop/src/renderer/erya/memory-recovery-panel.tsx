import { useMemo, useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { memoryBackupSchema } from '../../shared/erya-memory';
import { preview, previewError } from './preview-client';
export function EryaMemoryRecoveryPanel({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [text, setText] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [consent, setConsent] = useState<{ text: string; revision: number } | null>(null);
  const [reset, setReset] = useState(false);
  const candidate = useMemo(() => {
    try {
      return memoryBackupSchema.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }, [text]);
  const run = async (action: 'export' | 'restore' | 'startFresh') => {
    setBusy(true);
    setError('');
    try {
      const next = await preview(
        action === 'export'
          ? { action: 'memory.export', workspaceId: data.workspaceId }
          : action === 'startFresh'
            ? { action: 'memory.startFresh', workspaceId: data.workspaceId, confirmed: true }
            : {
                action: 'memory.restore',
                workspaceId: data.workspaceId,
                expectedRevision: consent!.revision,
                backup: candidate!,
                confirmed: true,
              },
      );
      if (next.memoryBackup) setText(JSON.stringify(next.memoryBackup, null, 2));
      onChange(next);
      setConsent(null);
      setReset(false);
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="erya-model" open={data.memoryGuardBlocked}>
      <summary>记忆快照与恢复</summary>
      {data.memoryGuardBlocked ? (
        <>
          <p role="alert">
            记忆已隔离：独立删除台账缺失、损坏或与当前数据不匹配。当前不会使用旧记忆，也不会直接恢复旧快照。
          </p>
          <label>
            <input
              type="checkbox"
              checked={reset}
              disabled={busy}
              onChange={(e) => setReset(e.target.checked)}
            />
            我确认舍弃当前活动记忆并重新开始，已有快照将不能恢复；旧台账仅隔离保留。
          </label>
          <button disabled={busy || !reset} onClick={() => void run('startFresh')}>
            舍弃隔离记忆并重新开始
          </button>
        </>
      ) : (
        <>
          <p>
            快照仅含当前工作区记忆，不含密钥、任务和删除台账。请将导出的文本另行保存；其中含明文记忆。恢复会替换当前列表，并以本机最新台账过滤已删除或已纠正的旧条目。
          </p>
          <button
            disabled={busy || !data.memory || data.memory.revision === 0}
            onClick={() => void run('export')}
          >
            导出记忆快照到文本
          </button>
          <label>
            记忆快照文本
            <textarea
              aria-label="记忆快照文本"
              value={text}
              maxLength={1048576}
              disabled={busy}
              onChange={(e) => {
                setText(e.target.value);
                setConsent(null);
              }}
            />
          </label>
          {candidate && (
            <p>
              待恢复：{candidate.snapshot.items.length}条，工作区 {candidate.workspaceId}
              。当前条目将被替换，最终数量以删除台账过滤结果为准。
            </p>
          )}
          <label>
            <input
              type="checkbox"
              checked={
                !!consent && consent.text === text && consent.revision === data.memory?.revision
              }
              disabled={busy || !candidate}
              onChange={(e) =>
                setConsent(e.target.checked ? { text, revision: data.memory!.revision } : null)
              }
            />
            我已核对快照，确认替换当前记忆列表
          </label>
          <button
            disabled={
              busy ||
              !candidate ||
              consent?.text !== text ||
              consent?.revision !== data.memory?.revision
            }
            onClick={() => void run('restore')}
          >
            确认恢复记忆快照
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
