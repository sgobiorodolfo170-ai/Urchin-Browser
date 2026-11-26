import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
/** 老缓存不猜测身份；用户明确选择账户/文件夹后才在线核验可选邮件元数据。 */
export function EryaMailSourcePanel({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [accountId, setAccountId] = useState(''),
    [folder, setFolder] = useState('INBOX'),
    [consent, setConsent] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const account = data.mailTargets?.accounts.find((a) => a.id === accountId),
    binding = JSON.stringify([data.workspaceId, account?.revision, accountId, folder]);
  const refresh = async () => {
    if (!account || consent !== binding) return;
    setBusy(true);
    setConsent('');
    setMessage('');
    try {
      onChange(
        await preview({
          action: 'mail.refreshSources',
          workspaceId: data.workspaceId,
          accountId,
          folder,
          confirmed: true,
        }),
      );
      setMessage('可选邮件元数据已更新；正文仍需本次读取许可。');
    } catch (e) {
      setMessage(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="erya-mail-sources">
      <summary>准备可选邮件来源</summary>
      <p>
        旧缓存不推测邮件身份。明确选择账户和文件夹后，核验最近50封邮件的元数据；不读取正文、不标已读、不发送给模型。
      </p>
      <label>
        来源账户
        <select
          aria-label="邮件来源账户"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">请选择</option>
          {data.mailTargets?.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        来源文件夹
        <input
          aria-label="邮件来源文件夹"
          maxLength={255}
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          aria-label="允许本次在线核验邮件元数据"
          checked={consent === binding}
          onChange={(e) => setConsent(e.target.checked ? binding : '')}
        />
        允许本次在线核验该账户文件夹的最近50封邮件元数据
      </label>
      <button
        type="button"
        disabled={busy || !account || !folder.trim() || consent !== binding}
        onClick={() => void refresh()}
      >
        核验可选邮件
      </button>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
