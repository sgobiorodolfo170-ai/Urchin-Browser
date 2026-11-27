import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { preview, previewError } from './preview-client';
export function EryaWorkflowComposer({
  data,
  enabled,
  onResult,
  onExpanded,
  expanded = false,
}: {
  data: EryaPreviewData;
  enabled: boolean;
  onExpanded?: (expanded: boolean) => void;
  expanded?: boolean;
  onResult: (data: EryaPreviewData) => void;
}) {
  const [sourceId, setSourceId] = useState(''),
    [notebookId, setNotebookId] = useState(''),
    [calendarId, setCalendarId] = useState(''),
    [goal, setGoal] = useState(''),
    [consent, setConsent] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [start, setStart] = useState(() => new Date().toISOString().slice(0, 10)),
    [end, setEnd] = useState(() => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10));
  const source = data.mailTargets?.messages.find((m) => m.id === sourceId);
  const fingerprint = JSON.stringify([
    enabled,
    source?.id,
    source?.revision,
    data.notebooks?.find((n) => n.id === notebookId)?.revision,
    notebookId,
    data.calendars?.find((c) => c.id === calendarId)?.revision,
    calendarId,
    start,
    end,
    goal,
    data.model?.revision,
    data.page?.revision,
  ]);
  const ready =
    enabled &&
    !!data.page &&
    !!data.model &&
    !!source &&
    !!notebookId &&
    !!calendarId &&
    !!goal.trim() &&
    consent === fingerprint &&
    end > start &&
    Date.parse(end) - Date.parse(start) <= 366 * 86400000;
  const reset = () => setConsent('');
  const send = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const result = await preview({
        action: 'workflow.start',
        policyRevision: data.policy?.revision,
        workspaceId: data.workspaceId,
        consent: true,
        input: {
          idempotencyKey: crypto.randomUUID(),
          source: {
            resourceType: 'mail-message',
            scope: 'profile',
            resourceId: source.id,
            resourceRevision: source.revision,
          },
          notebookId,
          calendarId,
          calendarRange: {
            startAt: new Date(start + 'T00:00:00').toISOString(),
            endAt: new Date(end + 'T00:00:00').toISOString(),
          },
          goal,
          modelRevision: data.model!.revision,
          pageRevision: data.page!.revision,
        },
      });
      onResult(result);
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
      reset();
    }
  };
  return (
    <section>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => {
          onExpanded?.(!expanded);
        }}
      >
        邮件转笔记、任务与日程
      </button>
      <div hidden={!expanded}>
        <p>
          三个产物逐项准备、外发和审批；中途停止保留已完成产物。日程时间含糊时请先补充绝对日期和时区。
        </p>
        <label>
          邮件来源
          <select
            aria-label="联动邮件来源"
            value={sourceId}
            onChange={(e) => {
              setSourceId(e.target.value);
              reset();
            }}
          >
            <option value="">明确选择一封邮件</option>
            {data.mailTargets?.messages.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title} [{m.id.slice(0, 8)}]
              </option>
            ))}
          </select>
        </label>
        <label>
          目标笔记本
          <select
            aria-label="联动目标笔记本"
            value={notebookId}
            onChange={(e) => {
              setNotebookId(e.target.value);
              reset();
            }}
          >
            <option value="">请选择</option>
            {data.notebooks?.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          目标日历
          <select
            aria-label="联动目标日历"
            value={calendarId}
            onChange={(e) => {
              setCalendarId(e.target.value);
              reset();
            }}
          >
            <option value="">请选择</option>
            {data.calendars?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          联动日历起始日期
          <input
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
              reset();
            }}
          />
        </label>
        <label>
          联动日历结束日期（不含当天）
          <input
            type="date"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
              reset();
            }}
          />
        </label>
        <label>
          联动需求
          <textarea
            aria-label="邮件联动需求"
            maxLength={4096}
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
              reset();
            }}
          />
        </label>
        <label>
          <input
            aria-label="允许本次邮件联动读取"
            type="checkbox"
            checked={consent === fingerprint}
            onChange={(e) => setConsent(e.target.checked ? fingerprint : '')}
          />
          允许本次读取所选邮件和日历范围，逐项准备三个产物
        </label>
        <button type="button" disabled={!ready || busy} onClick={() => void send()}>
          开始逐项准备
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
