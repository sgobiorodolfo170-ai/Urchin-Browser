import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { projectCovers, samePolicyResource } from '../../shared/erya-policy';
import { preview, previewError } from './preview-client';
export function EryaDialogueCard({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [target, setTarget] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const pending = data.inputRequest;
  if (pending?.kind !== 'bookmark') return null;
  const projects = data.policy?.config.projects ?? [];
  const entries =
    data.policyCatalog?.filter(
      (c) =>
        c.resource.resourceType === 'bookmark-folder' &&
        ((data.policy?.config.resources.some((r) => samePolicyResource(r, c.resource)) ?? false) ||
          projectCovers(projects, c.resource)),
    ) ?? [];
  const act = async (cancel: boolean) => {
    setBusy(true);
    setError('');
    try {
      onChange(
        await preview(
          cancel
            ? { action: 'dialogue.cancel', workspaceId: data.workspaceId, requestId: pending.id }
            : {
                action: 'dialogue.submit',
                workspaceId: data.workspaceId,
                requestId: pending.id,
                input: { targetId: target },
              },
        ),
      );
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="erya-dialogue-card" aria-label="选择书签位置">
      <strong>选择书签位置</strong>
      <p>{pending.goal}</p>
      <label>
        书签目标文件夹
        <select
          aria-label="书签目标文件夹"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="">请选择目标</option>
          {entries.map((c) => (
            <option key={c.resource.resourceId} value={c.resource.resourceId}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="erya-actions">
        <button disabled={busy || !target} onClick={() => void act(false)}>
          按所选内容继续
        </button>
        <button disabled={busy} onClick={() => void act(true)}>
          取消本次选择
        </button>
      </div>
    </section>
  );
}
