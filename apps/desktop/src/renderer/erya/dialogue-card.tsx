import { useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import { samePolicyRef } from '../../shared/erya-policy';
import { preview, previewError } from './preview-client';
const labels = {
  bookmark: '选择书签位置',
  'calendar-read': '选择日历读取范围',
  'calendar-write': '选择日历操作范围',
  'canvas-layout': '选择布局便签',
  'canvas-summary': '选择总结来源',
  'mail-workflow': '邮件生成笔记、任务与日程',
};
export function EryaDialogueCard({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const pending = data.inputRequest;
  const [targetId, setTargetId] = useState(pending?.targetId ?? ''),
    [notebookId, setNotebookId] = useState(''),
    [calendarId, setCalendarId] = useState(''),
    [sourceId, setSourceId] = useState('');
  const [sourceIds, setSourceIds] = useState<string[]>([]),
    [start, setStart] = useState(''),
    [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!pending) return null;
  const authorized = (type: string) =>
    (data.policyCatalog ?? []).filter(
      (c) =>
        c.resource.resourceType === type &&
        data.policy?.config.resources.some((r) => samePolicyRef(r, c.resource)),
    );
  const calendar = pending.kind.startsWith('calendar') || pending.kind === 'mail-workflow';
  const canvas = pending.kind.startsWith('canvas');
  const type = canvas ? 'canvas' : calendar ? 'calendar' : 'bookmark-folder';
  const candidates = authorized(type).filter(
    (c) => !pending.targetId || c.resource.resourceId === pending.targetId,
  );
  const chosen = targetId || (candidates.length === 1 ? candidates[0]!.resource.resourceId : '');
  const select = (
    label: string,
    value: string,
    change: (value: string) => void,
    entries: ReturnType<typeof authorized>,
  ) => (
    <label>
      {label}
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        <option value="">请选择已授权对象</option>
        {entries.map((c) => (
          <option key={c.resource.resourceId} value={c.resource.resourceId}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
  const submit = async () => {
    setError('');
    if (
      calendar &&
      (!start || !end || end <= start || Date.parse(end) - Date.parse(start) > 366 * 86400000)
    ) {
      setError('请选择有效日期范围，最多366天；结束日期不含当天。');
      return;
    }
    if (canvas && (sourceIds.length < 2 || sourceIds.length > 4)) {
      setError('请选择同一画布内2–4张已授权文字便签。');
      return;
    }
    if (pending.kind === 'mail-workflow' ? !sourceId || !notebookId || !calendarId : !chosen) {
      setError('请选择所需的已授权来源和目标。');
      return;
    }
    setBusy(true);
    try {
      onChange(
        await preview({
          action: 'dialogue.submit',
          workspaceId: data.workspaceId,
          requestId: pending.id,
          input: {
            ...(pending.kind === 'mail-workflow'
              ? { sourceId, notebookId, calendarId }
              : { targetId: chosen }),
            ...(calendar
              ? {
                  calendarRange: {
                    startAt: new Date(start + 'T00:00:00').toISOString(),
                    endAt: new Date(end + 'T00:00:00').toISOString(),
                  },
                }
              : {}),
            ...(canvas ? { sourceIds } : {}),
          },
        }),
      );
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="erya-dialogue-card" aria-label={labels[pending.kind]}>
      <strong>{labels[pending.kind]}</strong>
      <p>{pending.goal}</p>
      {pending.kind === 'mail-workflow' ? (
        <>
          {select('联动邮件来源', sourceId, setSourceId, authorized('mail-message'))}
          {select(
            '联动目标笔记本',
            notebookId,
            setNotebookId,
            authorized('notebook').filter((n) =>
              authorized('task-list').some((t) => t.resource.resourceId === n.resource.resourceId),
            ),
          )}
          {select('联动目标日历', calendarId, setCalendarId, authorized('calendar'))}
        </>
      ) : (
        select(
          canvas ? '协作画布' : calendar ? '协作日历' : '书签目标文件夹',
          chosen,
          (value) => {
            setTargetId(value);
            setSourceIds([]);
          },
          candidates,
        )
      )}
      {calendar && (
        <div className="erya-dialogue-dates">
          <label>
            起始日期
            <input
              aria-label="协作起始日期"
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            结束日期（不含）
            <input
              aria-label="协作结束日期"
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
      )}
      {canvas && (
        <fieldset>
          <legend>选择2–4张文字便签</legend>
          {authorized('sticky')
            .filter((c) =>
              data.stickies?.some(
                (n) => n.id === c.resource.resourceId && n.notebookId === chosen && !n.media,
              ),
            )
            .map((c) => (
              <label key={c.resource.resourceId}>
                <input
                  type="checkbox"
                  aria-label={'协作来源：' + c.label}
                  checked={sourceIds.includes(c.resource.resourceId)}
                  disabled={!sourceIds.includes(c.resource.resourceId) && sourceIds.length >= 4}
                  onChange={(e) =>
                    setSourceIds((ids) =>
                      e.target.checked
                        ? [...ids, c.resource.resourceId]
                        : ids.filter((id) => id !== c.resource.resourceId),
                    )
                  }
                />
                {c.label}
              </label>
            ))}
        </fieldset>
      )}
      <p>只列出当前授权对象。缺少来源或目标时，请先在“项目授权”中勾选，再重新发起。</p>
      {error && <p role="alert">{error}</p>}
      <div className="erya-actions">
        <button type="button" disabled={busy || data.chatBusy} onClick={() => void submit()}>
          按所选内容继续
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void preview({
              action: 'dialogue.cancel',
              workspaceId: data.workspaceId,
              requestId: pending.id,
            })
              .then(onChange)
              .catch((e: unknown) => setError(previewError(e)));
          }}
        >
          取消本次选择
        </button>
      </div>
    </section>
  );
}
