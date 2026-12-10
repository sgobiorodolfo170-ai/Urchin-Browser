import type { CalendarEventInput } from '@urchin/ipc-contract';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
type Approval = NonNullable<EryaPreviewData['tasks'][number]['approval']>;
const textStyle = {
  whiteSpace: 'pre-wrap' as const,
  overflowWrap: 'anywhere' as const,
  maxHeight: 180,
  overflow: 'auto',
};
function DraftFields({ draft }: { draft: NonNullable<Approval['mailDetails']>['after'] }) {
  return (
    <>
      <dl>
        <dt>收件人 To</dt>
        <dd>{draft.to.join('；')}</dd>
        <dt>抄送 CC</dt>
        <dd>{draft.cc.join('；') || '无'}</dd>
        <dt>密送 BCC</dt>
        <dd>{draft.bcc.join('；') || '无'}</dd>
        <dt>主题</dt>
        <dd>{draft.subject || '（无主题）'}</dd>
      </dl>
      <p>完整正文：</p>
      <pre style={textStyle}>{draft.text}</pre>
    </>
  );
}
export function MailApprovalPreview({
  approval,
  onReadSource,
  busy = false,
}: {
  approval: Approval;
  onReadSource: (id: string) => void;
  busy?: boolean;
}) {
  const details = approval.mailDetails;
  if (!approval.valid || !details) return null;
  return (
    <section aria-label="邮件审批详情" style={{ overflowWrap: 'anywhere' }}>
      <p>发件人：{details.sender}</p>
      {details.before && (
        <details>
          <summary>查看原草稿</summary>
          <DraftFields draft={details.before} />
        </details>
      )}
      <h4>{approval.kind === 'mail-send' ? '待发送的完整草稿' : '拟保存的本地草稿'}</h4>
      <DraftFields draft={details.after} />
      <p>
        无附件。
        {approval.kind === 'mail-send'
          ? '服务器接受不代表送达；不会自动重发。'
          : '保存草稿不会发送；发送须另行确认。'}
      </p>
      {details.sourceId && (
        <button type="button" disabled={busy} onClick={() => onReadSource(details.sourceId!)}>
          读取回复来源（不外发）
        </button>
      )}
    </section>
  );
}
const status = { confirmed: '已确认', tentative: '暂定', cancelled: '已取消' };
const relationNames = {
  note: '笔记',
  task: '任务',
  email: '邮件',
  project: '项目',
  file: '文件',
  contact: '联系人',
};
function EventFields({ event }: { event: CalendarEventInput }) {
  const recurrence = event.recurrence;
  return (
    <>
      <dl>
        <dt>标题</dt>
        <dd>{event.title}</dd>
        <dt>{event.allDay ? '全天日期' : '开始与结束'}</dt>
        <dd>
          {event.allDay
            ? `${event.startDate} 至 ${event.endDateExclusive}（结束日不含）`
            : `${event.startAt} → ${event.endAt}`}
        </dd>
        <dt>时区</dt>
        <dd>{event.timeZone}</dd>
        <dt>地点</dt>
        <dd>{event.location ?? '无'}</dd>
        <dt>会议链接</dt>
        <dd>{event.meetingUrl ?? '无'}</dd>
        <dt>状态 / 可见性</dt>
        <dd>
          {status[event.status]} / {event.visibility === 'private' ? '仅自己' : '默认可见性'}
        </dd>
        <dt>重复规则</dt>
        <dd>
          {recurrence
            ? `每${recurrence.interval}${{ daily: '天', weekly: '周', monthly: '月', yearly: '年' }[recurrence.frequency]}；起始${recurrence.startDate}；时区${recurrence.timeZone}；星期${recurrence.byWeekday.join('、') || '不限'}；${recurrence.count ? `${recurrence.count}次` : '无次数限制'}；${recurrence.endDate ? `至${recurrence.endDate}` : '无结束日期'}`
            : '不重复'}
        </dd>
        <dt>提醒</dt>
        <dd>
          {event.reminders
            .map(
              (r) =>
                `提前${r.minutesBefore}分钟 / ${r.method === 'notification' ? '系统通知' : '应用内'}`,
            )
            .join('；') || '无'}
        </dd>
        <dt>参与者（不发送邀请）</dt>
        <dd>
          {event.attendees
            .map(
              (a) =>
                `${a.displayName} [${a.contactId}] / ${a.role === 'required' ? '必需' : '可选'} / ${{ needs_action: '未响应', accepted: '已接受', declined: '已拒绝', tentative: '暂定' }[a.responseStatus]}`,
            )
            .join('；') || '无'}
        </dd>
        <dt>关联</dt>
        <dd>
          {event.relations.map((r) => `${relationNames[r.type]} [${r.id}]`).join('；') || '无'}
        </dd>
      </dl>
      <p>完整描述：</p>
      <pre style={textStyle}>{event.description || '（空）'}</pre>
    </>
  );
}
const webActionNames: Record<string, string> = {
  click: '点击网页元素',
  fill: '填写网页字段',
  select: '选择网页选项',
  'handle-dialog': '处理网页弹窗',
  upload: '选择并附加文件',
  'expect-download': '触发网页下载',
  submit: '提交网页表单',
  cdp: '执行通用 CDP 命令',
};
const webRiskReasonNames: Record<string, string> = {
  'submit-form': '可能提交表单',
  'form-write': '可能修改表单字段',
  navigate: '可能导航到其他页面',
  'open-tab': '可能打开新标签',
  'cross-origin': '可能前往其他站点',
  download: '可能触发下载',
  upload: '可能向站点上传文件',
  dialog: '可能处理网页弹窗',
  'sensitive-field': '表单含敏感字段',
  'high-impact': '目标可能是支付/删除/发送等高影响操作',
  'unknown-effect': '页面效果无法完全预判',
  'cdp-command': '将执行 CDP 命令',
};
export function WebApprovalPreview({ approval }: { approval: Approval }) {
  const details = approval.webDetails;
  if (!details) return null;
  return (
    <section aria-label="网页操作审批详情" style={{ overflowWrap: 'anywhere' }}>
      <dl>
        <dt>操作</dt>
        <dd>{webActionNames[details.action] ?? details.action}</dd>
        <dt>风险</dt>
        <dd>{details.risk.level === 'H' ? '高风险，需逐次确认' : '常规写操作'}</dd>
        <dt>风险原因</dt>
        <dd>
          {details.risk.reasons.map((reason) => webRiskReasonNames[reason] ?? reason).join('；')}
        </dd>
        <dt>页面</dt>
        <dd>{details.origin}</dd>
        <dt>页面标题（页面自称，仅供参考）</dt>
        <dd>{details.pageTitle || '（无）'}</dd>
        {details.target && (
          <>
            <dt>目标</dt>
            <dd>
              {details.target.role} · {details.target.name || '（无名称）'}
              {details.target.controlType ? ` · ${details.target.controlType}` : ''}
            </dd>
          </>
        )}
        {details.destination && (
          <>
            <dt>目标地址</dt>
            <dd>
              {details.destination.origin}
              {details.destination.path}
            </dd>
          </>
        )}
        {details.fillTextPreview && (
          <>
            <dt>拟填写文本（仅本次确认）</dt>
            <dd>
              <q>{details.fillTextPreview}</q>
            </dd>
          </>
        )}
        {details.form && (
          <>
            <dt>表单</dt>
            <dd>
              {details.form.method ? `${details.form.method.toUpperCase()} ` : ''}
              {details.form.origin}
              {details.form.path ?? ''} · {details.form.fieldCount} 个字段
            </dd>
            <dt>字段</dt>
            <dd>{details.form.fieldNames.join('；') || '（无命名字段）'}</dd>
            {details.form.sensitive && <p>表单含敏感字段，执行时会交给用户处理。</p>}
          </>
        )}
        {details.dialog && (
          <>
            <dt>弹窗类型</dt>
            <dd>{details.dialog.type}</dd>
            <dt>弹窗内容（页面自称）</dt>
            <dd>
              <q>{details.dialog.messagePreview || '（空）'}</q>
            </dd>
            <dt>拟处理</dt>
            <dd>{details.dialog.decision === 'dismiss' ? '关闭弹窗' : '接受弹窗'}</dd>
          </>
        )}
        {details.upload && (
          <>
            <dt>文件控件</dt>
            <dd>
              {details.upload.multiple ? '允许多文件' : '单文件'}
              {details.upload.accept ? `；接受：${details.upload.accept}` : ''}
            </dd>
          </>
        )}
        {details.download && (
          <>
            <dt>下载目标</dt>
            <dd>
              {details.download.filenamePreview?.trim()
                ? details.download.filenamePreview
                : '（未命名）'}
            </dd>
          </>
        )}
        {details.cdp && (
          <>
            <dt>CDP 方法</dt>
            <dd>{details.cdp.method}</dd>
            <dt>参数预览（已脱敏，仅本次确认）</dt>
            <dd>
              <q>{details.cdp.paramsPreview || '（空）'}</q>
            </dd>
          </>
        )}
      </dl>
      {!approval.valid && <p role="alert">页面或授权已变化，请重新观察并审批。</p>}
      <p>本次操作不会自动重试；结果未知时查回执。</p>
      {approval.contextDigestShort && <p>指纹：{approval.contextDigestShort}（仅供核对）</p>}
    </section>
  );
}
export function CalendarApprovalPreview({ approval }: { approval: Approval }) {
  const details = approval.calendarDetails;
  if (!approval.valid || !details) return null;
  return (
    <section aria-label="日历审批详情" style={{ overflowWrap: 'anywhere' }}>
      <p>
        作用范围：
        {details.scope
          ? { single: '仅这一次', future: '本次及以后', series: '整个重复系列' }[details.scope]
          : '单个日程'}
        。不会发送邀请；应用完全退出时不保证提醒。
      </p>
      {details.before && (
        <details open>
          <summary>修改前 / 待删除日程（当前版本 {details.before.version}）</summary>
          <EventFields event={details.before} />
        </details>
      )}
      {details.event ? (
        <>
          <h4>拟提交的完整日程</h4>
          <EventFields event={details.event} />
          <h4>本次所选日历的冲突</h4>
          {details.conflicts.length ? (
            <ul>
              {details.conflicts.map((e) => (
                <li key={e.eventId}>
                  {e.title} ·{' '}
                  {e.allDay
                    ? `${e.startDate} 至 ${e.endDateExclusive}（结束日不含）`
                    : `${e.startAt} → ${e.endAt}`}{' '}
                  · {e.timeZone}
                </li>
              ))}
            </ul>
          ) : (
            <p>未发现冲突；不代表其他日历或他人无冲突。</p>
          )}
        </>
      ) : (
        <p>将软删除上述日程，可在原生日历中手动恢复。</p>
      )}
    </section>
  );
}
