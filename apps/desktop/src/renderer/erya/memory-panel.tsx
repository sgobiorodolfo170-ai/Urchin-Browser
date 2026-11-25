import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
export function EryaMemoryPanel({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [content, setContent] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [deleting, setDeleting] = useState('');
  const [editing, setEditing] = useState<{
    id: string;
    revision: number;
    expiresAt: number | null;
  } | null>(null);
  const [duration, setDuration] = useState('never');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<{ revision: number; ids: string[] }>({
    revision: -1,
    ids: [],
  });
  const memory = data.memory;
  if (!memory) return null;
  const ids = picked.revision === memory.revision ? picked.ids : [];
  const usableIds = ids.filter((id) =>
    memory.items.some((item) => item.id === id && !item.expired),
  );
  const select = async () => {
    setBusy(true);
    setError('');
    try {
      onChange(
        await preview({
          action: 'memory.select',
          workspaceId: data.workspaceId,
          selection: { revision: memory.revision, ids: usableIds },
          confirmed: true,
        }),
      );
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  const change = async (id?: string) => {
    setBusy(true);
    setError('');
    try {
      onChange(
        await preview(
          id
            ? {
                action: 'memory.delete',
                workspaceId: data.workspaceId,
                expectedRevision: memory.revision,
                memoryId: id,
                confirmed: true,
              }
            : editing
              ? {
                  action: 'memory.correct',
                  workspaceId: data.workspaceId,
                  expectedRevision: editing.revision,
                  memoryId: editing.id,
                  content,
                  expiresAt:
                    duration === 'keep'
                      ? editing.expiresAt
                      : duration === 'never'
                        ? null
                        : Date.now() + Number(duration) * 86400000,
                  confirmed: true,
                }
              : {
                  action: 'memory.save',
                  workspaceId: data.workspaceId,
                  expectedRevision: memory.revision,
                  content,
                  ...(duration !== 'never'
                    ? { expiresAt: Date.now() + Number(duration) * 86400000 }
                    : {}),
                  confirmed: true,
                },
        ),
      );
      setContent('');
      setConfirmed(false);
      setDeleting('');
      setEditing(null);
      setDuration('never');
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="erya-model">
      <summary>本地确认记忆（{memory.items.length}/50）</summary>
      <p>
        仅保存你主动确认的内容，限当前工作区。默认不用于模型；可选择最多8条供下一次模型规划使用，发送前仍须确认完整外发内容。请勿保存密钥；本地数据库未整库加密。
      </p>
      <label>
        需要记住的内容
        <textarea
          aria-label="记忆内容"
          maxLength={2000}
          value={content}
          disabled={busy}
          onChange={(e) => {
            setContent(e.target.value);
            setConfirmed(false);
          }}
        />
      </label>
      <label>
        记忆有效期
        <select
          aria-label="记忆有效期"
          value={duration}
          disabled={busy}
          onChange={(e) => {
            setDuration(e.target.value);
            setConfirmed(false);
          }}
        >
          {editing && <option value="keep">保持原有效期</option>}
          <option value="never">长期保留</option>
          <option value="7">7天</option>
          <option value="30">30天</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        确认将上述内容保存为本地记忆
      </label>
      <button
        disabled={busy || !confirmed || !content.trim() || (!editing && memory.items.length >= 50)}
        onClick={() => void change()}
      >
        {editing ? '确认纠正记忆' : '保存确认记忆'}
      </button>
      {editing && (
        <button
          disabled={busy}
          onClick={() => {
            setEditing(null);
            setContent('');
            setConfirmed(false);
            setDuration('never');
          }}
        >
          取消纠正
        </button>
      )}
      {memory.items.map((item) => (
        <article className="erya-message" key={item.id}>
          <label>
            <input
              type="checkbox"
              aria-label={'本次使用记忆：' + item.content}
              checked={usableIds.includes(item.id)}
              disabled={
                busy || (item.expired ?? false) || (!ids.includes(item.id) && usableIds.length >= 8)
              }
              onChange={(e) =>
                setPicked({
                  revision: memory.revision,
                  ids: e.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                })
              }
            />
            下一次模型规划使用
          </label>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</p>
          <small>用户确认 · {new Date(item.confirmedAt).toLocaleString()}</small>
          <p>
            {item.expired
              ? '已过期，不会用于模型'
              : item.expiresAt
                ? '有效至 ' + new Date(item.expiresAt).toLocaleString()
                : '长期保留'}
            {item.supersedesId ? ' · 已纠正' : ''}
          </p>
          <button
            disabled={busy}
            onClick={() => {
              setEditing({
                id: item.id,
                revision: memory.revision,
                expiresAt: item.expiresAt ?? null,
              });
              setContent(item.content);
              setDuration('keep');
              setConfirmed(false);
            }}
          >
            纠正记忆
          </button>
          {deleting === item.id ? (
            <div>
              <p>删除后本地列表立即移除；备份和磁盘残留不在本次清理范围。</p>
              <button disabled={busy} onClick={() => void change(item.id)}>
                确认删除记忆
              </button>
              <button disabled={busy} onClick={() => setDeleting('')}>
                保留
              </button>
            </div>
          ) : (
            <button disabled={busy} onClick={() => setDeleting(item.id)}>
              删除记忆
            </button>
          )}
        </article>
      ))}
      <p>
        已授权下一次使用：
        {data.memorySelection?.ids.filter((id) =>
          memory.items.some((item) => item.id === id && !item.expired),
        ).length ?? 0}
        条。仅当前窗口会话有效，使用一次即失效，重启不恢复。
      </p>
      <button disabled={busy} onClick={() => void select()}>
        {ids.length ? `确认下一次使用所选${ids.length}条记忆` : '撤销下一次记忆使用'}
      </button>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
