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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const memory = data.memory;
  if (!memory) return null;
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
            : {
                action: 'memory.save',
                workspaceId: data.workspaceId,
                expectedRevision: memory.revision,
                content,
                confirmed: true,
              },
        ),
      );
      setContent('');
      setConfirmed(false);
      setDeleting('');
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
        仅保存你主动确认的内容，限当前工作区。当前不会用于模型请求或自动提取。请勿保存密钥；本地数据库未整库加密。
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
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        确认将上述内容保存为本地记忆
      </label>
      <button
        disabled={busy || !confirmed || !content.trim() || memory.items.length >= 50}
        onClick={() => void change()}
      >
        保存确认记忆
      </button>
      {memory.items.map((item) => (
        <article className="erya-message" key={item.id}>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</p>
          <small>用户确认 · {new Date(item.confirmedAt).toLocaleString()}</small>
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
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
