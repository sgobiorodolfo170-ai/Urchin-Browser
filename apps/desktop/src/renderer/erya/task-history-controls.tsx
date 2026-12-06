import { useState } from 'react';
import type { EryaPreviewData, EryaPreviewRequest } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
export function EryaTaskHistoryControls({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange?: (data: EryaPreviewData) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const act = async (request: EryaPreviewRequest) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      onChange?.(await preview(request));
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  const recoverable = data.recoverable;
  const tasks = data.tasks.filter(
    (task) => !['completed', 'failed', 'cancelled'].includes(task.state),
  );
  const workflows = data.workflows ?? [];
  if (!recoverable.length && !tasks.length && !workflows.length) return null;
  return (
    <section className="erya-history-tasks" aria-label="任务与恢复">
      {recoverable.map((item) => (
        <div key={item.sessionId}>
          <p>上次会话有{item.pendingCount}项未完成任务；认领后先查看状态与原回执。</p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act({
                action: 'claim',
                workspaceId: data.workspaceId,
                sessionId: item.sessionId,
                expectedRevision: item.revision,
              })
            }
          >
            认领并查看任务
          </button>
        </div>
      ))}
      {tasks.map((task) => (
        <div key={task.id}>
          <p>
            {task.goal} ·{' '}
            {task.reasonCode === 'handoff_required'
              ? '需要你接管网页'
              : task.unknown
                ? '结果未知，请先核查原回执'
                : ((
                    {
                      draft: '已接收',
                      planning: '正在准备',
                      running: '正在执行',
                      paused: '已暂停',
                      awaiting_approval: '等待确认',
                      verifying: '正在核验',
                    } as Record<string, string>
                  )[task.state] ?? task.state)}
          </p>
          {task.unknown && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act({
                  action: 'reconcile',
                  workspaceId: data.workspaceId,
                  taskId: task.id,
                  expectedRevision: task.revision,
                })
              }
            >
              核查原回执
            </button>
          )}
          {task.reasonCode === 'handoff_required' && task.handoff && (
            <>
              {!task.handoffResumeTicket ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act({
                      action: 'handoff.recheck',
                      workspaceId: data.workspaceId,
                      taskId: task.id,
                      expectedRevision: task.revision,
                      handoffRef: task.handoff!.handoffRef,
                    })
                  }
                >
                  我已完成，重新检查
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act({
                      action: 'handoff.resume',
                      workspaceId: data.workspaceId,
                      taskId: task.id,
                      expectedRevision: task.revision,
                      handoffRef: task.handoff!.handoffRef,
                      ticketId: task.handoffResumeTicket!.ticketId,
                    })
                  }
                >
                  解除接管并重新准备
                </button>
              )}
            </>
          )}
          {task.state === 'paused' && !task.unknown && task.reasonCode !== 'handoff_required' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act({
                  action: 'resume',
                  policyRevision: data.policy?.revision,
                  workspaceId: data.workspaceId,
                  taskId: task.id,
                  expectedRevision: task.revision,
                  consent: true,
                })
              }
            >
              继续未执行步骤
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act({
                action: 'cancel',
                workspaceId: data.workspaceId,
                taskId: task.id,
                expectedRevision: task.revision,
              })
            }
          >
            停止此任务
          </button>
        </div>
      ))}
      {workflows.map((flow) => (
        <div key={flow.id} role="region" aria-label="邮件跨模块流程">
          <p>{flow.input.goal}</p>
          {flow.stages.map((stage) => (
            <p key={stage.kind}>
              {{ note: '笔记', task: '任务', calendar: '日程' }[stage.kind]}：
              {
                {
                  verified: '已核验',
                  pending: '待准备',
                  active: '正在处理',
                  failed: '未完成',
                  cancelled: '已停止',
                }[stage.status]
              }
            </p>
          ))}
          <p>{flow.notice}</p>
          {flow.status === 'active' && (
            <>
              <button
                type="button"
                disabled={busy || flow.stages[flow.index]?.status === 'active'}
                onClick={() =>
                  void act({
                    action:
                      flow.stages[flow.index]?.status === 'failed' ||
                      flow.stages[flow.index]?.status === 'cancelled'
                        ? 'workflow.retry'
                        : 'workflow.next',
                    workspaceId: data.workspaceId,
                    policyRevision: data.policy?.revision,
                    workflowId: flow.id,
                    expectedRevision: flow.revision,
                  })
                }
              >
                准备下一项
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act({
                    action: 'workflow.cancel',
                    workspaceId: data.workspaceId,
                    workflowId: flow.id,
                    expectedRevision: flow.revision,
                  })
                }
              >
                停止后续产物
              </button>
            </>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
