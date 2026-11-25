import { useEffect, useState } from 'react';
import type { EryaPreviewData, EryaPreviewRequest } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
import './erya.css';
import { EryaModelPanel } from './model-panel';
import { EryaMemoryPanel } from './memory-panel';
import { EryaMemoryRecoveryPanel } from './memory-recovery-panel';
import { NoteChangePreview } from './note-diff';
import { CanvasChangePreview } from './canvas-preview';
import { CanvasLayoutPreview } from './canvas-layout-preview';
const labels: Record<string, string> = {
  draft: '已接收',
  planning: '正在准备',
  running: '正在执行',
  awaiting_approval: '请确认创建书签',
  verifying: '正在核验',
  paused: '已暂停',
  completed: '已创建并核验',
  cancelled: '已停止',
  failed: '任务未完成',
};
export function EryaBubble() {
  const role =
    new URLSearchParams(location.search).get('view') === 'erya-user' ? 'user' : 'assistant';
  useEffect(() => {
    document.title = role === 'user' ? '二丫 · 用户气泡' : '二丫 · 助手气泡';
  }, [role]);
  const [data, setData] = useState<EryaPreviewData | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [consent, setConsent] = useState(false);
  useEffect(() => {
    let alive = true,
      running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        const next = await preview({ action: 'context' });
        if (alive) {
          setData((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
          );
          document.documentElement.dataset.theme = next.theme;
        }
      } catch (e) {
        if (alive) setError(previewError(e));
      } finally {
        running = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 700);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    setConsent(false);
  }, [data?.workspaceId]);
  const act = async (request: EryaPreviewRequest) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setData(await preview(request));
      setConsent(false);
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="erya-bubble">
      <header className="erya-handle">
        <strong>{role === 'user' ? '你' : '二丫'}</strong>
        <span>{data?.workspaceId === 'default' ? '默认工作区' : '当前工作区'}</span>
        <button
          className="erya-no-drag"
          aria-label={role === 'user' ? '隐藏用户气泡' : '隐藏二丫气泡'}
          onClick={() => data && void act({ action: 'hide', workspaceId: data.workspaceId, role })}
        >
          隐藏
        </button>
      </header>
      <div className="erya-scroll">
        {role === 'assistant' && (
          <p className="erya-muted">
            本地模式支持“收藏当前页”。模型模式须在地址栏明确选择，并逐次确认外发内容；创建书签或笔记另行批准。
          </p>
        )}
        {role === 'assistant' && data && (
          <EryaModelPanel
            key={(data.model?.revision ?? 'none') + ':' + data.workspaceId}
            data={data}
            onChange={setData}
          />
        )}
        {role === 'assistant' && data && (
          <EryaMemoryPanel key={data.workspaceId} data={data} onChange={setData} />
        )}
        {role === 'assistant' && data && (
          <EryaMemoryRecoveryPanel key={data.workspaceId} data={data} onChange={setData} />
        )}
        {error && (
          <p role="alert" className="erya-error">
            {error}
          </p>
        )}
        {!data?.tasks.length && (
          <p className="erya-muted">
            {role === 'user' ? '从地址栏切换“二丫”模式开始。' : '发送后将在这里显示状态和确认卡。'}
          </p>
        )}
        {data?.tasks.map((task) => (
          <article className="erya-message" key={task.id}>
            {role === 'user' ? (
              <p>{task.goal}</p>
            ) : (
              <>
                <strong role="status">
                  {task.state === 'completed' && task.layoutResult
                    ? '已批量布局并核验'
                    : task.state === 'awaiting_approval' && task.approval?.kind === 'canvas-layout'
                      ? '请核对所选便签布局'
                      : task.state === 'awaiting_approval' &&
                          task.approval?.kind === 'sticky-summary'
                        ? '请核对来源并创建总结便签'
                        : task.state === 'awaiting_approval' &&
                            task.approval?.kind?.startsWith('sticky-')
                          ? '请核对文字便签改动'
                          : task.state === 'completed' && task.stickyResult
                            ? '已保存文字便签并核验'
                            : task.state === 'completed' && task.taskItemChanged
                              ? task.taskItemChanged.action === 'task.update'
                                ? '已修改任务并核验'
                                : '已更新任务完成状态并核验'
                              : task.state === 'completed' && task.taskItemResult
                                ? '已创建任务并核验'
                                : task.state === 'awaiting_approval' &&
                                    task.approval?.kind === 'task'
                                  ? '请确认创建任务'
                                  : task.state === 'completed' && task.noteUpdated
                                    ? '已修改笔记并核验'
                                    : task.state === 'completed' && task.noteCreated
                                      ? '已创建笔记并核验'
                                      : task.state === 'awaiting_approval' &&
                                          task.approval?.kind === 'note-update'
                                        ? '请核对笔记修改'
                                        : task.state === 'awaiting_approval' &&
                                            task.approval?.kind === 'note'
                                          ? '请确认创建笔记'
                                          : task.state === 'completed' &&
                                              task.bookmarkCreated === false
                                            ? '任务已完成并核验'
                                            : (labels[task.state] ?? task.state)}
                </strong>
                {task.noteResult && (
                  <p>
                    已保存笔记「{task.noteResult.title}」至「{task.noteResult.notebook}
                    」。重新打开速记可查看；已有未保存编辑请先保留。
                  </p>
                )}
                {task.taskItemResult && (
                  <p>
                    已在「{task.taskItemResult.notebook}」创建未完成任务「{task.taskItemResult.text}
                    」。重新打开速记可查看；已有未保存编辑请先保留。
                  </p>
                )}
                {task.taskItemChanged && (
                  <p>
                    任务ID：{task.taskItemChanged.taskId}
                    。重新打开速记可查看；已有未保存编辑请先保留。
                  </p>
                )}
                {task.stickyResult && (
                  <p>
                    便签ID：{task.stickyResult.stickyId}
                    。重新打开速记可查看；已有未保存编辑请先保留。
                  </p>
                )}
                {task.layoutResult && (
                  <p>
                    已逐项核验 {task.layoutResult.stickyIds.length} 张便签：
                    {task.layoutResult.stickyIds.join('、')}
                    。重新打开速记可查看；已有未保存编辑请先保留。
                  </p>
                )}
                {task.approval && (
                  <div className="erya-approval">
                    <p>
                      将在「{task.approval.folder}」
                      {task.approval.kind === 'canvas-layout'
                        ? '批量移动以下所选文字便签'
                        : task.approval.kind?.startsWith('sticky-')
                          ? '提交以下文字便签改动'
                          : task.approval.kind === 'task-update'
                            ? '修改以下任务文本'
                            : task.approval.kind === 'task-complete'
                              ? '切换以下任务完成状态'
                              : task.approval.kind === 'task'
                                ? '创建以下任务'
                                : task.approval.kind === 'note-update'
                                  ? '修改以下笔记'
                                  : task.approval.kind === 'note'
                                    ? '创建以下笔记'
                                    : '创建以下书签'}
                      ：
                    </p>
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
                          <p role="alert">
                            原版本或读取授权已失效，不能继续批准。请停止并重新发起。
                          </p>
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
                    {task.approval.kind && task.approval.kind !== 'canvas-layout' && (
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
                        {task.approval.kind === 'canvas-layout'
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
                {task.unknown && (
                  <>
                    <p>上次提交结果未知。先核查原操作回执，不会重复创建。</p>
                    <button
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
                  </>
                )}
                {task.state === 'paused' && !task.unknown && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      重新授权本任务绑定的剩余网页、所选笔记读取及操作，模型外发和写入仍需另行确认
                    </label>
                    <button
                      disabled={busy || !consent}
                      onClick={() =>
                        void act({
                          action: 'resume',
                          workspaceId: data.workspaceId,
                          taskId: task.id,
                          expectedRevision: task.revision,
                          consent: true,
                        })
                      }
                    >
                      重新授权并准备
                    </button>
                  </>
                )}
                {!['completed', 'cancelled', 'failed'].includes(task.state) && (
                  <button
                    className="erya-stop"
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
                    停止任务
                  </button>
                )}
              </>
            )}
          </article>
        ))}
        {role === 'assistant' &&
          data?.recoverable.map((candidate) => (
            <article key={candidate.sessionId} className="erya-message">
              <p>
                发现此工作区 {candidate.pendingCount} 个未完成任务。认领后暂停，旧授权和审批失效。
              </p>
              <button
                disabled={busy}
                onClick={() =>
                  void act({
                    action: 'claim',
                    workspaceId: data.workspaceId,
                    sessionId: candidate.sessionId,
                    expectedRevision: candidate.revision,
                  })
                }
              >
                认领并查看任务
              </button>
            </article>
          ))}
      </div>
    </main>
  );
}
