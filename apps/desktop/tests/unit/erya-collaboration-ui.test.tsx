import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  MailApprovalPreview,
  CalendarApprovalPreview,
} from '../../src/renderer/erya/collaboration-preview';
import { calendarEventInputSchema } from '@urchin/ipc-contract';
import { EryaWorkflowComposer } from '../../src/renderer/erya/workflow-composer';
import { EryaMailSourcePanel } from '../../src/renderer/erya/mail-source-panel';
import { EmailSourceReference } from '../../src/renderer/mail/EmailSourceReference';
import { modelSettingsSchema } from '../../src/shared/erya-model-settings';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
const h = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock('../../src/renderer/erya/preview-client', () => ({
  preview: h.preview,
  previewError: String,
}));
const data = (): EryaPreviewData => ({
  workspaceId: 'default',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: { title: 'page', url: 'https://example.invalid/', revision: 'page' },
  folders: [],
  notebooks: [{ id: 'nb', title: 'Notebook', revision: 'a'.repeat(64) }],
  calendars: [{ id: 'cal', title: 'Calendar', revision: 'b'.repeat(64) }],
  mailTargets: {
    accounts: [{ id: 'account', title: 'Sender', revision: 'c'.repeat(64) }],
    messages: [
      { id: 'd'.repeat(64), title: 'Selected meeting', revision: 'e'.repeat(64), cachedAt: 1 },
    ],
    drafts: [],
  },
  tasks: [],
  recoverable: [],
  model: {
    revision: '00000000-0000-4000-8000-000000000001',
    settings: modelSettingsSchema.parse({
      endpoint: 'https://example.invalid/v1/',
      model: 'fixture',
      maxOutputTokens: 128,
      timeoutMs: 1000,
      allowLoopbackHttp: false,
    }),
  },
});
describe('controlled collaboration UI', () => {
  it('shows sender and all recipients in a readable exact mail approval, including BCC', () => {
    const read = vi.fn();
    const approval = {
      id: 'approval',
      revision: 1,
      title: 'Send',
      folder: 'mail',
      url: '',
      kind: 'mail-send' as const,
      valid: true,
      content: 'INTERNAL_JSON_DO_NOT_RENDER',
      mailDetails: {
        sender: 'sender@example.invalid',
        after: {
          to: ['to@example.invalid'],
          cc: ['copy@example.invalid'],
          bcc: ['hidden@example.invalid'],
          subject: 'Exact subject',
          text: 'Full approved body',
        },
        sourceId: 'd'.repeat(64),
      },
    };
    const view = render(<MailApprovalPreview approval={approval} onReadSource={read} />);
    expect(screen.getByText('hidden@example.invalid')).toBeVisible();
    expect(screen.getByText('Exact subject')).toBeVisible();
    expect(screen.getByText('Full approved body')).toBeVisible();
    expect(screen.queryByText('INTERNAL_JSON_DO_NOT_RENDER')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('读取回复来源（不外发）'));
    expect(read).toHaveBeenCalledWith('d'.repeat(64));
    view.rerender(
      <MailApprovalPreview approval={{ ...approval, valid: false }} onReadSource={read} />,
    );
    expect(screen.queryByText('Full approved body')).not.toBeInTheDocument();
  });
  it('shows all-day exclusive dates, recurrence limits, scope and conflicts without raw request fields', () => {
    const event = calendarEventInputSchema.parse({
      title: 'All-day meeting',
      calendarId: 'cal',
      allDay: true,
      startDate: '2026-11-26',
      endDateExclusive: '2026-11-27',
      timeZone: 'Asia/Shanghai',
      description: 'Full description',
      recurrence: {
        frequency: 'weekly',
        interval: 2,
        byWeekday: [4],
        startDate: '2026-11-26',
        endDate: '2027-01-01',
        count: 3,
        timeZone: 'Asia/Shanghai',
      },
    });
    render(
      <CalendarApprovalPreview
        approval={{
          id: 'approval',
          revision: 1,
          title: 'Calendar',
          folder: 'cal',
          url: '',
          kind: 'calendar',
          valid: true,
          content: 'INTERNAL_JSON_DO_NOT_RENDER',
          calendarDetails: { before: null, event, scope: 'future', conflicts: [] },
        }}
      />,
    );
    expect(screen.getByText('2026-11-26 至 2026-11-27（结束日不含）')).toBeVisible();
    expect(screen.getByText(/本次及以后/)).toBeVisible();
    expect(screen.getByText(/3次；至2027-01-01/)).toBeVisible();
    expect(screen.getByText('Full description')).toBeVisible();
    expect(screen.queryByText('INTERNAL_JSON_DO_NOT_RENDER')).not.toBeInTheDocument();
  });

  beforeEach(() => {
    h.preview.mockReset();
  });
  function fill() {
    fireEvent.change(screen.getByLabelText('联动邮件来源'), { target: { value: 'd'.repeat(64) } });
    fireEvent.change(screen.getByLabelText('联动目标笔记本'), { target: { value: 'nb' } });
    fireEvent.change(screen.getByLabelText('联动目标日历'), { target: { value: 'cal' } });
    fireEvent.change(screen.getByLabelText('联动日历起始日期'), {
      target: { value: '2026-11-26' },
    });
    fireEvent.change(screen.getByLabelText('联动日历结束日期（不含当天）'), {
      target: { value: '2026-11-27' },
    });
    fireEvent.change(screen.getByLabelText('邮件联动需求'), {
      target: { value: 'Save facts and prepare explicit meeting' },
    });
  }
  it('requires explicit source/destinations and consumes the single-use workflow consent', async () => {
    const current = data(),
      changed = vi.fn();
    h.preview.mockResolvedValue(current);
    render(<EryaWorkflowComposer data={current} enabled onResult={changed} />);
    expect(h.preview).not.toHaveBeenCalled();
    expect(screen.getByText('开始逐项准备')).toBeDisabled();
    fill();
    expect(screen.getByText('开始逐项准备')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('允许本次邮件联动读取'));
    fireEvent.click(screen.getByText('开始逐项准备'));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(current));
    expect(h.preview.mock.calls[0]?.[0]).toMatchObject({
      action: 'workflow.start',
      consent: true,
      input: {
        source: {
          resourceType: 'mail-message',
          scope: 'profile',
          resourceId: 'd'.repeat(64),
          resourceRevision: 'e'.repeat(64),
        },
        notebookId: 'nb',
        calendarId: 'cal',
      },
    });
    expect(screen.getByLabelText('允许本次邮件联动读取')).not.toBeChecked();
  });
  it('immediately invalidates consent when source revision or global authorization changes', () => {
    const current = data(),
      changed = vi.fn();
    const view = render(<EryaWorkflowComposer data={current} enabled onResult={changed} />);
    fill();
    fireEvent.click(screen.getByLabelText('允许本次邮件联动读取'));
    view.rerender(
      <EryaWorkflowComposer
        data={{
          ...current,
          mailTargets: {
            ...current.mailTargets!,
            messages: [{ ...current.mailTargets!.messages[0]!, revision: 'f'.repeat(64) }],
          },
        }}
        enabled
        onResult={changed}
      />,
    );
    expect(screen.getByLabelText('允许本次邮件联动读取')).not.toBeChecked();
    expect(screen.getByText('开始逐项准备')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('允许本次邮件联动读取'));
    view.rerender(<EryaWorkflowComposer data={current} enabled={false} onResult={changed} />);
    expect(screen.getByText('开始逐项准备')).toBeDisabled();
    expect(h.preview).not.toHaveBeenCalled();
  });
  it('refreshes only the explicitly approved account/folder metadata without model submission', async () => {
    const current = data(),
      changed = vi.fn();
    h.preview.mockResolvedValue(current);
    render(<EryaMailSourcePanel data={current} onChange={changed} />);
    expect(h.preview).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('邮件来源账户'), { target: { value: 'account' } });
    fireEvent.click(screen.getByLabelText('允许本次在线核验邮件元数据'));
    fireEvent.change(screen.getByLabelText('邮件来源文件夹'), { target: { value: 'Meetings' } });
    expect(screen.getByLabelText('允许本次在线核验邮件元数据')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('允许本次在线核验邮件元数据'));
    fireEvent.click(screen.getByText('核验可选邮件'));
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith({
        action: 'mail.refreshSources',
        workspaceId: 'default',
        accountId: 'account',
        folder: 'Meetings',
        confirmed: true,
      }),
    );
    expect(screen.getByLabelText('允许本次在线核验邮件元数据')).not.toBeChecked();
  });
  it('reads a native source only on click and displays a failed identity check explicitly', async () => {
    const invoke = vi.fn().mockResolvedValue({ sourceId: 'd'.repeat(64), valid: false });
    Object.defineProperty(window, 'urchin', { configurable: true, value: { invoke } });
    render(<EmailSourceReference sourceId={'d'.repeat(64)} />);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('读取关联邮件（不外发）'));
    await screen.findByRole('alert');
    expect(invoke).toHaveBeenCalledWith('mail.source.read', {
      sourceId: 'd'.repeat(64),
      confirmed: true,
    });
    expect(screen.getByRole('alert')).toHaveTextContent('未打开其他邮件');
    expect(h.preview).not.toHaveBeenCalled();
  });
  it('does not display a late source body after selection changes', async () => {
    let done!: (value: unknown) => void;
    const invoke = vi.fn(() => new Promise((resolve) => (done = resolve)));
    Object.defineProperty(window, 'urchin', { configurable: true, value: { invoke } });
    const view = render(<EmailSourceReference sourceId={'d'.repeat(64)} />);
    fireEvent.click(screen.getByText('读取关联邮件（不外发）'));
    view.rerender(<EmailSourceReference sourceId={'e'.repeat(64)} />);
    done({ sourceId: 'd'.repeat(64), valid: true, text: 'OLD_PRIVATE_BODY' });
    await waitFor(() => expect(screen.getByText('读取关联邮件（不外发）')).not.toBeDisabled());
    expect(screen.queryByText('OLD_PRIVATE_BODY')).not.toBeInTheDocument();
  });
});
