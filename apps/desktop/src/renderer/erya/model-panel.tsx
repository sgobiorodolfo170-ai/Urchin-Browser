import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
export function EryaModelPanel({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmedTicket, setConfirmedTicket] = useState('');
  const decide = async (approve: boolean) => {
    const ticket = data.outbound;
    if (!ticket) return;
    setBusy(true);
    setError('');
    try {
      onChange(
        await preview({
          action: 'outbound.decide',
          workspaceId: data.workspaceId,
          ticketId: ticket.ticketId,
          payloadHash: ticket.payloadHash,
          approve,
        }),
      );
      setConfirmedTicket('');
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="erya-model" aria-label="二丫模型与外发">
      {data.model && (
        <p>
          已回报用量：{data.reportedTokens ?? 0}{' '}
          tokens。失败或取消也可能收费，此数不是账单或金额上限。
        </p>
      )}
      {data.outbound && (
        <article className="erya-message" aria-label="本次外发确认">
          <strong>允许本次发送给模型？</strong>
          <p className="erya-url">{data.outbound.endpoint}</p>
          <p>模型：{data.outbound.model}</p>
          <p>
            {data.outbound.purpose === 'ask'
              ? '将发送你在网页上选中的文字及本窗口最近几次「问二丫」的问答，不读取网页其他内容、笔记或普通对话。请展开核对完整内容，服务商可能收费，拒绝后不会请求。'
              : data.outbound.purpose === 'chat'
                ? '将发送本次提示词及本窗口最近的普通对话，不读取网页、笔记或其他资料。请展开核对完整内容，服务商可能收费，拒绝后不会请求。'
                : '将发送本次指令、当前页标题/地址、资源引用及你为本次选择的记忆（如有）。若你另行允许读取所选笔记，其完整正文也会发送；其他笔记、网页正文和历史对话不会发送。请展开核对完整内容，服务商可能收费，拒绝后不会请求。'}
          </p>
          <details>
            <summary>查看完整待发内容</summary>
            <pre>{data.outbound.body}</pre>
          </details>
          <label>
            <input
              type="checkbox"
              aria-label="确认本次外发内容"
              checked={confirmedTicket === data.outbound.ticketId}
              onChange={(e) => setConfirmedTicket(e.target.checked ? data.outbound!.ticketId : '')}
            />
            我已核对目的端和本次内容
          </label>
          <div className="erya-actions">
            <button
              disabled={busy || confirmedTicket !== data.outbound.ticketId}
              onClick={() => void decide(true)}
            >
              同意本次外发
            </button>
            <button disabled={busy} onClick={() => void decide(false)}>
              拒绝本次外发
            </button>
          </div>
        </article>
      )}
      {error && (
        <p role="alert" className="erya-error">
          {error}
        </p>
      )}
    </section>
  );
}
