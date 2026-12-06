import { EryaMarkdown, summarizeEryaReply } from './markdown';
import { bubbleReadingMs } from '../../shared/erya-bubble';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EryaPreviewData, EryaPreviewRequest } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
import './erya.css';
import './raised-surface.css';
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
  useEffect(() => {
    document.title = '二丫 · 回复';
  }, []);
  const bubbleRef = useRef<HTMLElement>(null);
  const [replyText, setReplyText] = useState('');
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
  const [hovered, setHovered] = useState(false);
  const latestChat = data?.latestInteraction === 'task' ? undefined : data?.chats?.at(-1);
  const latestTask = latestChat ? undefined : data?.tasks.at(-1);
  const replyKey = latestChat
    ? latestChat.id + ':' + latestChat.state
    : latestTask
      ? latestTask.id + ':' + latestTask.revision
      : '';
  const terminal = latestChat
    ? ['completed', 'failed', 'cancelled'].includes(latestChat.state)
    : latestTask
      ? ['completed', 'failed', 'cancelled', 'paused', 'awaiting_approval'].includes(
          latestTask.state,
        )
      : false;
  const workspaceId = data?.workspaceId;
  const durationMs = bubbleReadingMs(replyText);
  const maxWidth = data?.bubbleSizeLimit?.width ?? 560;
  const maxHeight = data?.bubbleSizeLimit?.height ?? 900;
  const response = latestChat?.response;
  useLayoutEffect(() => {
    const node = bubbleRef.current;
    if (!node || !workspaceId) return;
    let lastSize = '';
    const measure = () => {
      setReplyText(node.textContent ?? '');
      const bounds = node.getBoundingClientRect();
      const width = Math.max(80, Math.min(640, Math.ceil(bounds.width)));
      const height = Math.max(40, Math.min(1200, Math.ceil(bounds.height)));
      const size = width + ':' + height;
      if (size === lastSize) return;
      lastSize = size;
      void preview({ action: 'bubble.resize', workspaceId, width, height }).catch((e) =>
        setError(previewError(e)),
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [workspaceId, replyKey, response, maxWidth, maxHeight]);
  useEffect(() => {
    if (!workspaceId || !replyKey || !terminal || hovered) return;
    const timer = setTimeout(() => {
      void preview({ action: 'hide', workspaceId, role: 'assistant' }).catch((e) =>
        setError(previewError(e)),
      );
    }, durationMs);
    return () => clearTimeout(timer);
  }, [workspaceId, durationMs, replyKey, terminal, hovered]);
  return (
    <main
      ref={bubbleRef}
      className="erya-bubble"
      style={{ maxWidth, maxHeight }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="erya-scroll" style={{ maxHeight: maxHeight - 28 }}>
        {(data?.latestInteraction === 'task' ? [] : data?.chats?.slice(-1))?.map((message) => (
          <article className="erya-message" key={message.id} aria-label="普通对话回复">
            <>
              <small>
                {message.state === 'awaiting_approval'
                  ? '等待本次外发确认'
                  : message.state === 'running'
                    ? '正在回复…'
                    : message.state === 'completed'
                      ? ''
                      : message.state === 'cancelled'
                        ? '已取消'
                        : '请求未完成'}
              </small>
              {message.response && (
                <section aria-label="回复要点">
                  <EryaMarkdown source={summarizeEryaReply(message.response)} />
                  <small>完整内容见“会话”</small>
                </section>
              )}
              {message.error && <p role="alert">{message.error}</p>}
            </>
          </article>
        ))}
        {error && (
          <p role="alert" className="erya-error">
            {error}
          </p>
        )}
        {!data?.tasks.length && !data?.chats?.length && (
          <p className="erya-muted">发送后将在这里显示回复和任务状态。</p>
        )}
        {(data?.latestInteraction === 'chat' || (!data?.latestInteraction && data?.chats?.length)
          ? []
          : data?.tasks.slice(-1)
        )?.map((task) => (
          <article className="erya-message" key={task.id}>
            <>
              <strong role="status">
                {task.reasonCode === 'handoff_required'
                  ? '需要你接管网页'
                  : task.state === 'completed' && task.layoutResult
                    ? '已批量布局并核验'
                    : task.state === 'awaiting_approval' && task.approval?.kind === 'web'
                      ? '请核对网页操作'
                      : task.state === 'awaiting_approval' &&
                          task.approval?.kind === 'canvas-layout'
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
              {task.readResult &&
                (task.readResult.valid ? (
                  <section aria-label="日历读取结果">
                    <p>本次授权范围的日历读取结果（空闲仅代表所选本地日历）：</p>
                    <EryaMarkdown source={summarizeEryaReply(task.readResult.content ?? '')} />
                  </section>
                ) : (
                  <p role="alert">日历读取版本或授权已失效，请重新读取。</p>
                ))}
              {task.collaborationResult && (
                <p role="status">
                  {task.collaborationResult.type === 'mail-send'
                    ? 'SMTP服务器已接受（不代表送达）'
                    : '已提交并核验'}
                  ：{task.collaborationResult.resourceId}
                  {task.collaborationResult.type === 'mail-draft'
                    ? '。可在地址栏选择该已存草稿，另行准备修改或发送。'
                    : ''}
                </p>
              )}
              {task.mailSourceId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act({
                      action: 'source.open',
                      workspaceId: data!.workspaceId,
                      sourceId: task.mailSourceId!,
                      confirmed: true,
                    })
                  }
                >
                  读取此产物的邮件来源（不外发）
                </button>
              )}
              {task.layoutResult && (
                <p>
                  已逐项核验 {task.layoutResult.stickyIds.length} 张便签：
                  {task.layoutResult.stickyIds.join('、')}
                  。重新打开速记可查看；已有未保存编辑请先保留。
                </p>
              )}
              {task.unknown && (
                <>
                  <p>上次提交结果未知。先核查原操作回执，不会重复创建。</p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act({
                        action: 'reconcile',
                        workspaceId: data!.workspaceId,
                        taskId: task.id,
                        expectedRevision: task.revision,
                      })
                    }
                  >
                    核查原回执
                  </button>
                </>
              )}
              {task.reasonCode === 'handoff_required' && (
                <p role="status">
                  {task.handoff?.message ?? '需要你接管网页'}
                  {task.handoff ? `（${task.handoff.completedStepCount} 步已完成）` : ''}
                  。请在状态栏接管卡中完成网页操作后重新检查。
                </p>
              )}
              {task.state === 'paused' &&
                !task.unknown &&
                task.reasonCode !== 'handoff_required' && (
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
                          workspaceId: data!.workspaceId,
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
                      workspaceId: data!.workspaceId,
                      taskId: task.id,
                      expectedRevision: task.revision,
                    })
                  }
                >
                  停止任务
                </button>
              )}
            </>
          </article>
        ))}
      </div>
    </main>
  );
}
