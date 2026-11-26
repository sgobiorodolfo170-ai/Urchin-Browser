import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
export function EryaModelPanel({
  data,
  onChange,
  settingsOnly = false,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
  settingsOnly?: boolean;
}) {
  const [endpoint, setEndpoint] = useState(data.model?.settings.endpoint ?? 'https://'),
    [model, setModel] = useState(data.model?.settings.model ?? ''),
    [local, setLocal] = useState(data.model?.settings.allowLoopbackHttp ?? false),
    [maxOutputTokens, setMaxOutputTokens] = useState(data.model?.settings.maxOutputTokens ?? 1024),
    [timeoutMs, setTimeoutMs] = useState(data.model?.settings.timeoutMs ?? 15000),
    [credential, setCredential] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirmedTicket, setConfirmedTicket] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      onChange(
        await preview({
          action: 'model.save',
          workspaceId: data.workspaceId,
          expectedRevision: data.model?.revision ?? null,
          settings: {
            endpoint,
            model,
            allowLoopbackHttp: local,
            maxOutputTokens,
            timeoutMs,
          },
          credential,
        }),
      );
      setCredential('');
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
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
      {!settingsOnly && data.model && (
        <p>
          已回报用量：{data.reportedTokens ?? 0}{' '}
          tokens。失败或取消也可能收费，此数不是账单或金额上限。
        </p>
      )}
      {!settingsOnly && data.outbound && (
        <article className="erya-message" aria-label="本次外发确认">
          <strong>允许本次发送给模型？</strong>
          <p className="erya-url">{data.outbound.endpoint}</p>
          <p>模型：{data.outbound.model}</p>
          <p>
            将发送本次指令、当前页标题/地址、资源引用及你为本次选择的记忆（如有）。若你另行允许读取所选笔记，其完整正文也会发送；其他笔记、网页正文和历史对话不会发送。请展开核对完整内容，服务商可能收费，拒绝后不会请求。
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
      <details open={settingsOnly || undefined}>
        <summary>自定义 OpenAI 兼容提供商{data.model ? '（已配置）' : ''}</summary>
        <p>二丫独立配置，不继承 Pi。保存不会发起请求；每次外发另行确认。费用以服务商为准。</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void save();
          }}
        >
          <label>
            API 基础地址（以 /v1/ 等兼容路径结尾）
            <input
              aria-label="二丫模型API地址"
              type="url"
              required
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </label>
          <label>
            模型 ID
            <input
              aria-label="二丫模型ID"
              required
              maxLength={128}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          <label>
            API 密钥
            <input
              aria-label="二丫模型密钥"
              type="password"
              autoComplete="off"
              required
              maxLength={8192}
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
            />
          </label>
          <label>
            最大输出 tokens
            <input
              aria-label="二丫最大输出tokens"
              type="number"
              min={128}
              max={4096}
              required
              value={maxOutputTokens}
              onChange={(e) => setMaxOutputTokens(Number(e.target.value))}
            />
          </label>
          <label>
            单次请求超时（毫秒）
            <input
              aria-label="二丫请求超时"
              type="number"
              min={100}
              max={60000}
              required
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
            />
          </label>
          <label>
            <input
              aria-label="允许本机HTTP模型"
              type="checkbox"
              checked={local}
              onChange={(e) => setLocal(e.target.checked)}
            />
            允许本机 HTTP（仅回环IP）
          </label>
          <button disabled={busy || !credential || !model} type="submit">
            保存二丫模型配置
          </button>
        </form>
      </details>
      {error && (
        <p role="alert" className="erya-error">
          {error}
        </p>
      )}
    </section>
  );
}
