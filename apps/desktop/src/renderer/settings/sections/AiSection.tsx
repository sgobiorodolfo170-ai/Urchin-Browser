import { useEffect, useState } from 'react';
import type { EryaPreviewData } from '../../../shared/erya-preview-contract';
import { EryaProviderSettings } from '../../erya/provider-settings';
import { EryaMemoryPanel } from '../../erya/memory-panel';
import { EryaMemoryRecoveryPanel } from '../../erya/memory-recovery-panel';
import { EryaMailSourcePanel } from '../../erya/mail-source-panel';
import { preview, previewError } from '../../erya/preview-client';
import './ai-section.css';

/** 二丫设置统一入口；复用宿主配置与确认控件，密钥不进入通用设置。 */
export function AiSection() {
  const [data, setData] = useState<EryaPreviewData | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setError('');
    void preview({ action: 'context' }).then(
      (next) => {
        if (alive) setData(next);
      },
      (reason: unknown) => {
        if (alive) setError(previewError(reason));
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt]);
  return (
    <section className="erya-settings">
      <h1 className="mb-2 text-2xl font-semibold">二丫</h1>
      <p className="mb-6 text-sm text-text-secondary">
        管理二丫的模型提供商、记忆与协作来源。模型提供商自动保存；记忆和协作操作仍需单独确认。
      </p>
      {error ? (
        <div role="alert">
          <p>二丫设置加载失败：{error}</p>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : !data ? (
        <p role="status">正在加载二丫设置…</p>
      ) : (
        <div key={data.workspaceId} className="space-y-6">
          <p className="text-sm text-text-secondary">
            记忆与协作来源范围：{data.workspaceId === 'default' ? '默认工作区' : '当前工作区'}
            。切换工作区后请重新进入此页。
          </p>
          <section aria-label="回复气泡">
            <h2 className="mb-3 text-base font-medium">回复气泡</h2>
            <label>
              自动消失时间（秒）
              <select
                aria-label="气泡自动消失时间"
                value={data.bubbleDurationSeconds ?? 15}
                onChange={(e) => {
                  void preview({
                    action: 'bubble.settings',
                    workspaceId: data.workspaceId,
                    durationSeconds: Number(e.target.value),
                  })
                    .then(setData)
                    .catch((reason) => setError(previewError(reason)));
                }}
              >
                {[3, 5, 10, 15, 30, 60, 120, 300].map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} 秒
                  </option>
                ))}
              </select>
            </label>
            <p>鼠标停留在回复气泡上时暂停计时，移开后重新计时。</p>
          </section>
          <section aria-label="模型提供商">
            <h2 className="mb-3 text-base font-medium">模型提供商</h2>
            <EryaProviderSettings data={data} onChange={setData} />
          </section>
          <section className="rounded-md border border-border p-5" aria-label="记忆管理">
            <h2 className="mb-3 text-base font-medium">记忆管理</h2>
            <EryaMemoryPanel data={data} onChange={setData} />
            <EryaMemoryRecoveryPanel data={data} onChange={setData} />
          </section>
          <section className="rounded-md border border-border p-5" aria-label="协作来源">
            <h2 className="mb-3 text-base font-medium">协作来源</h2>
            <EryaMailSourcePanel data={data} onChange={setData} />
          </section>
        </div>
      )}
    </section>
  );
}
