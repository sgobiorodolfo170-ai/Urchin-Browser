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
            <p>按回复文本长度自动估算阅读时间，读完后隐藏；鼠标悬停时暂停，移开后重新计时。</p>
            <p>气泡按内容自动调整大小，可拖到主窗口外；完整记录可在输入框的会话按钮中查看。</p>
          </section>
          {data.capabilities && data.capabilities.length > 0 && (
            <section className="rounded-md border border-border p-5" aria-label="工具能力">
              <h2 className="mb-3 text-base font-medium">工具能力</h2>
              <p className="mb-3 text-sm text-text-secondary">
                以下工具已登记到动作清单；只有运行验收通过的工具标记为可用，其余一律不可调用。
              </p>
              <ul className="space-y-2 text-sm">
                {data.capabilities.map((tool) => (
                  <li key={tool.toolId} className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-medium">{tool.toolId}</div>
                      <div className="text-text-secondary">{tool.actionIds.join(' · ')}</div>
                    </div>
                    <div className="shrink-0 text-right text-text-secondary">
                      <div>{tool.available ? '可用' : `不可用：${tool.unavailableReason}`}</div>
                      <div className="text-xs">
                        {tool.verificationStatus === 'verified'
                          ? '运行验收通过'
                          : tool.schemaReady
                            ? tool.verificationStatus === 'schema-verified'
                              ? 'schema 已登记 · 待运行验收'
                              : 'schema 已登记'
                            : 'schema 待登记'}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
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
