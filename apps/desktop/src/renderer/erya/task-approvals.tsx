import {
  MailApprovalPreview,
  CalendarApprovalPreview,
  WebApprovalPreview,
} from './collaboration-preview';
import { useState } from 'react';
import type { EryaPreviewData, EryaPreviewRequest } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
import { NoteChangePreview } from './note-diff';
import { CanvasChangePreview } from './canvas-preview';
import { CanvasLayoutPreview } from './canvas-layout-preview';
const approvalAction = (kind?: string) =>
  (
    ({
      'canvas-layout': '批量移动以下所选文字便签',
      'sticky-create': '新增以下文字便签',
      'sticky-summary': '创建以下总结便签',
      'sticky-update': '修改以下文字便签',
      'sticky-move': '移动以下文字便签',
      'task-update': '修改以下任务文本',
      'task-complete': '切换以下任务完成状态',
      task: '创建以下任务',
      'note-update': '修改以下笔记',
      note: '创建以下笔记',
      'notebook-create': '创建以下笔记本',
      'notebook-rename': '修改以下笔记本名称',
      calendar: '提交以下日程改动',
      'mail-draft': '保存以下本地邮件草稿',
      'mail-send': '发送以下已保存草稿',
      web: '执行以下网页操作',
    }) as Record<string, string>
  )[kind ?? ''] ?? '创建以下书签';
const handoffReasonLabel: Record<string, string> = {
  'login-required': '需要登录',
  'otp-required': '需要一次性验证码',
  'captcha-required': '需要人机验证',
  'payment-required': '需要本人支付',
  'system-permission': '需要系统权限',
  'session-expired': '登录已过期',
  unknown: '需要接管网页',
};
export function EryaTaskApprovals({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (request: EryaPreviewRequest) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      onChange(await preview(request));
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {data.sourceView && (
        <section aria-label="邮件来源回读">
          {data.sourceView.valid ? (
            <>
              <h3>{data.sourceView.subject}</h3>
              <p>{data.sourceView.from}（本次在线核验，不外发）</p>
              <pre>{data.sourceView.text}</pre>
            </>
          ) : (
            <p role="alert">邮件来源已失效或无法在线核验。</p>
          )}
          <button
            disabled={busy}
            onClick={() => void act({ action: 'source.close', workspaceId: data.workspaceId })}
          >
            收起邮件来源
          </button>
        </section>
      )}
      {data.tasks
        .filter((task) => task.reasonCode === 'handoff_required' && task.handoff)
        .map((task) => (
          <section key={`handoff-${task.id}`} aria-label="网页接管">
            <div className="erya-approval">
              <p>需要你接管网页：{handoffReasonLabel[task.handoff!.reason]}</p>
              <p className="erya-url">{task.handoff!.origin}</p>
              <p>{task.handoff!.message}</p>
              <p>
                已完成 {task.handoff!.completedStepCount} 步，已完成部分不会重放；
                请在网页中手动完成后再重新检查。
              </p>
              <div className="erya-actions">
                {!task.handoffResumeTicket ? (
                  <button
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
                <button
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
                  取消任务
                </button>
              </div>
            </div>
          </section>
        ))}
      {data.tasks
        .filter((task) => task.state === 'awaiting_approval' && task.approval)
        .map((task) => (
          <section key={task.id} aria-label="协作操作确认">
            {task.approval && (
              <div className="erya-approval">
                <p>
                  将在「{task.approval.folder}」{approvalAction(task.approval.kind)}：
                </p>
                {task.approval.kind === 'notebook-rename' && (
                  <p>
                    原名称：{task.approval.beforeTitle} → 新名称：{task.approval.title}
                  </p>
                )}
                {task.approval.kind === 'calendar' && (
                  <CalendarApprovalPreview approval={task.approval} />
                )}
                {task.approval.kind === 'web' && <WebApprovalPreview approval={task.approval} />}
                {['mail-send', 'mail-draft'].includes(task.approval.kind ?? '') && (
                  <MailApprovalPreview
                    approval={task.approval}
                    busy={busy}
                    onReadSource={(sourceId) =>
                      void act({
                        action: 'source.open',
                        workspaceId: data.workspaceId,
                        sourceId,
                        confirmed: true,
                      })
                    }
                  />
                )}
                {task.approval.kind === 'note-update' && <p>修改后标题：</p>}
                <b>{task.approval.title}</b>
                <p className="erya-url">{task.approval.url}</p>
                {task.approval.kind === 'canvas-layout' && (
                  <CanvasLayoutPreview approval={task.approval} />
                )}
                {task.approval.kind?.startsWith('sticky-') && (
                  <CanvasChangePreview approval={task.approval} />
                )}
                {(task.approval.kind === 'task-update' ||
                  task.approval.kind === 'task-complete') && (
                  <>
                    {task.approval.valid ? (
                      <>
                        <p>原任务文本：</p>
                        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {task.approval.beforeContent}
                        </pre>
                        <p>
                          完成状态：{task.approval.beforeDone ? '已完成' : '未完成'} →{' '}
                          {task.approval.afterDone ? '已完成' : '未完成'}
                        </p>
                        {task.approval.kind === 'task-update' && (
                          <NoteChangePreview
                            before={task.approval.beforeContent!}
                            after={task.approval.content!}
                          />
                        )}
                      </>
                    ) : (
                      <p role="alert">原任务版本或读取授权已失效。请停止并重新发起。</p>
                    )}
                    <p>审批后的任务文本：</p>
                  </>
                )}
                {['mail-send', 'mail-draft'].includes(task.approval.kind ?? '') &&
                  task.approval.valid === false && (
                    <p role="alert">
                      目标版本或授权已失效，或草稿已有发送尝试。请核查原任务与发送记录，不能重新提交。
                    </p>
                  )}
                {task.approval.kind === 'calendar' && task.approval.valid === false && (
                  <p role="alert">日历版本、范围或授权已变化，不能批准；请重新读取并核对。</p>
                )}
                {['notebook-create', 'notebook-rename'].includes(task.approval.kind ?? '') &&
                  task.approval.valid === false && (
                    <p role="alert">笔记本版本或授权已变化，不能批准；请重新发起。</p>
                  )}
                {task.approval.kind === 'task' && task.approval.valid === false && (
                  <p role="alert">目标笔记本版本已变化，不能继续批准。请停止并重新发起。</p>
                )}
                {task.approval.kind === 'note-update' && (
                  <>
                    {task.approval.valid && (
                      <NoteChangePreview
                        before={task.approval.beforeContent!}
                        after={task.approval.content!}
                      />
                    )}
                    {task.approval.valid === false ? (
                      <p role="alert">原版本或读取授权已失效，不能继续批准。请停止并重新发起。</p>
                    ) : (
                      <details open>
                        <summary>原标题与原文</summary>
                        <b>{task.approval.beforeTitle}</b>
                        <pre
                          style={{
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            maxHeight: 180,
                            overflow: 'auto',
                          }}
                        >
                          {task.approval.beforeContent}
                        </pre>
                      </details>
                    )}
                    <p>修改后的完整正文：</p>
                  </>
                )}
                {task.approval.kind &&
                  !['canvas-layout', 'calendar', 'mail-draft', 'mail-send', 'web'].includes(
                    task.approval.kind,
                  ) && (
                    <pre
                      style={{
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                        maxHeight: 240,
                        overflow: 'auto',
                      }}
                    >
                      {task.approval.content}
                    </pre>
                  )}
                <div className="erya-actions">
                  <button
                    disabled={busy || task.approval.valid === false}
                    onClick={() =>
                      void act({
                        action: 'approve',
                        workspaceId: data.workspaceId,
                        taskId: task.id,
                        expectedRevision: task.revision,
                        approvalId: task.approval!.id,
                        approvalRevision: task.approval!.revision,
                        idempotencyKey: crypto.randomUUID(),
                      })
                    }
                  >
                    {task.approval.kind === 'web'
                      ? '确认执行此网页操作'
                      : task.approval.kind === 'mail-send'
                        ? '确认发送此完整草稿'
                        : task.approval.kind === 'mail-draft'
                          ? '确认保存本地草稿'
                          : task.approval.kind === 'calendar'
                            ? '确认日程改动'
                            : task.approval.kind === 'notebook-create'
                              ? '确认创建笔记本'
                              : task.approval.kind === 'notebook-rename'
                                ? '确认改名笔记本'
                                : task.approval.kind === 'canvas-layout'
                                  ? '确认批量移动所选便签'
                                  : task.approval.kind === 'sticky-summary'
                                    ? '确认创建总结便签'
                                    : task.approval.kind?.startsWith('sticky-')
                                      ? '确认提交便签改动'
                                      : task.approval.kind === 'task-update'
                                        ? '确认修改任务文本'
                                        : task.approval.kind === 'task-complete'
                                          ? '确认切换完成状态'
                                          : task.approval.kind === 'task'
                                            ? '确认创建任务'
                                            : task.approval.kind === 'note-update'
                                              ? '确认修改笔记'
                                              : task.approval.kind === 'note'
                                                ? '确认创建笔记'
                                                : '确认创建书签'}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act({
                        action: 'reject',
                        workspaceId: data.workspaceId,
                        taskId: task.id,
                        expectedRevision: task.revision,
                        approvalId: task.approval!.id,
                        approvalRevision: task.approval!.revision,
                        idempotencyKey: crypto.randomUUID(),
                      })
                    }
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}
          </section>
        ))}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
