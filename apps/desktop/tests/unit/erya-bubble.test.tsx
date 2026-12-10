import { useEffect, useState } from 'react';
import { EryaTaskApprovals } from '../../src/renderer/erya/task-approvals';
import { preview } from '../../src/renderer/erya/preview-client';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { EryaBubble } from '../../src/renderer/erya/bubble-app';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
afterEach(() => {
  cleanup();
  history.replaceState({}, '', '/');
});
function ApprovalSurface() {
  const [snapshot, setSnapshot] = useState<EryaPreviewData | null>(null);
  useEffect(() => {
    void preview({ action: 'context' }).then(setSnapshot);
  }, []);
  return (
    <>
      <EryaBubble />
      {snapshot && <EryaTaskApprovals data={snapshot} onChange={setSnapshot} />}
    </>
  );
}
function data(): EryaPreviewData {
  return {
    workspaceId: 'default',
    mode: 'local-bookmark-preview',
    theme: 'light',
    page: null,
    folders: [],
    recoverable: [],
    tasks: [
      {
        id: 'task',
        goal: '收藏当前页',
        state: 'awaiting_approval',
        revision: 4,
        unknown: false,
        approval: {
          id: 'approval',
          revision: 1,
          title: 'Synthetic bookmark',
          url: 'https://example.invalid/',
          folder: 'Selected folder',
        },
      },
    ],
  };
}
describe('Erya distinct role bubbles', () => {
  it('renders concise Markdown key points instead of the full chat response', async () => {
    const snapshot = data();
    snapshot.tasks = [];
    snapshot.latestInteraction = 'chat';
    snapshot.chats = [
      {
        id: crypto.randomUUID(),
        prompt: '检查结果',
        state: 'completed',
        response:
          '背景'.repeat(200) +
          '\n\n## 结论\n**完成检查**，可以验收。\n\n```js\nlongImplementation()\n```',
      },
    ];
    Object.defineProperty(window, 'urchin', {
      configurable: true,
      value: { erya: vi.fn().mockResolvedValue({ ok: true, data: snapshot }) },
    });
    render(<EryaBubble />);
    expect(await screen.findByRole('heading', { name: '结论' })).toBeInTheDocument();
    expect(screen.getByText('完成检查').tagName).toBe('STRONG');
    expect(screen.queryByText(/longImplementation/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('回复要点').textContent.length).toBeLessThan(280);
  });
  it('renders web approval summary and keeps page text inert', () => {
    const snapshot = data();
    snapshot.tasks[0]!.approval = {
      ...snapshot.tasks[0]!.approval!,
      kind: 'web',
      title: '确认点击网页元素',
      folder: '网页',
      url: 'https://example.invalid',
      content: '',
      valid: true,
      contextDigestShort: 'abcdef12',
      webDetails: {
        version: 1,
        toolId: 'web.click',
        action: 'click',
        risk: { level: 'W', reasons: ['navigate', 'sensitive-field'] },
        tabId: 'tab-1',
        origin: 'https://example.invalid',
        documentRevision: 'rev-1',
        pageTitle: '<script>alert(1)</script> 页面',
        target: { role: 'button', name: '提交 <img src=x>', tag: 'button', controlType: 'submit' },
        destination: { origin: 'https://example.invalid', path: '/next' },
        form: {
          origin: 'https://example.invalid',
          path: '/next',
          method: 'post',
          fieldCount: 1,
          fieldNames: ['q'],
          sensitive: true,
        },
      },
    };
    render(<EryaTaskApprovals data={snapshot} onChange={() => undefined} />);
    expect(screen.getByLabelText('网页操作审批详情')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(1)</script> 页面')).toBeInTheDocument();
    expect(screen.getByText('提交 <img src=x>', { exact: false })).toBeInTheDocument();
    expect(screen.getByText(/本次操作不会自动重试/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认执行此网页操作' })).toBeEnabled();
  });

  it('renders generic CDP approval with method and redacted params', () => {
    const snapshot = data();
    snapshot.tasks[0]!.approval = {
      ...snapshot.tasks[0]!.approval!,
      kind: 'web',
      title: '确认执行通用 CDP 命令',
      folder: '网页',
      url: 'https://example.invalid',
      content: '',
      valid: true,
      contextDigestShort: 'abcdef12',
      webDetails: {
        version: 1,
        toolId: 'web.cdp',
        action: 'cdp',
        risk: { level: 'H', reasons: ['cdp-command', 'unknown-effect'] },
        tabId: 'tab-1',
        origin: 'https://example.invalid',
        documentRevision: 'rev-1',
        pageTitle: 'CDP 测试页',
        cdp: { method: 'DOM.getDocument', paramsPreview: '{"depth":1,"token":"[redacted]"}' },
      },
    };
    render(<EryaTaskApprovals data={snapshot} onChange={() => undefined} />);
    expect(screen.getByLabelText('网页操作审批详情')).toBeInTheDocument();
    expect(screen.getByText('执行通用 CDP 命令')).toBeInTheDocument();
    expect(screen.getByText(/将执行 CDP 命令/)).toBeInTheDocument();
    expect(screen.getByText('DOM.getDocument')).toBeInTheDocument();
    expect(screen.getByText(/depth.*\[redacted\]/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认执行此网页操作' })).toBeEnabled();
  });

  it('renders handoff card with recheck/ticket resume and no approval buttons', async () => {
    const snapshot = data();
    const handoffRef = crypto.randomUUID();
    snapshot.tasks = [
      {
        id: 'task-handoff',
        goal: '登录后继续',
        state: 'paused',
        revision: 9,
        unknown: false,
        approval: null,
        reasonCode: 'handoff_required',
        handoff: {
          version: 1,
          handoffRef,
          reason: 'login-required',
          origin: 'https://example.invalid',
          tabId: 'tab-1',
          documentRevision: 'rev-2',
          message: '需要你登录后继续',
          createdAt: 1,
          expiresAt: 2,
          completedStepCount: 0,
          resumeAllowed: true,
        },
      },
    ];
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<EryaTaskApprovals data={snapshot} onChange={() => undefined} />);
    expect(screen.getByLabelText('网页接管')).toBeInTheDocument();
    expect(screen.getByText('需要你接管网页：需要登录')).toBeInTheDocument();
    expect(screen.getByText('需要你登录后继续')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认执行此网页操作' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '我已完成，重新检查' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'handoff.recheck', handoffRef }),
      ),
    );
    cleanup();
    const ticketId = crypto.randomUUID();
    render(
      <EryaTaskApprovals
        data={{
          ...snapshot,
          tasks: [{ ...snapshot.tasks[0]!, handoffResumeTicket: { ticketId, expiresAt: 3 } }],
        }}
        onChange={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '解除接管并重新准备' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'handoff.resume', ticketId }),
      ),
    );
  });

  it.each([true, false])(
    'requires independent batch layout approval and disables stale cards: %s',
    async (valid) => {
      history.replaceState({}, '', '/?view=erya-assistant');
      const snapshot = data();
      const refs = ['a', 'b'].map((id) => ({
        resourceType: 'sticky' as const,
        scope: 'profile' as const,
        resourceId: id,
        resourceRevision: 'a'.repeat(64),
      }));
      snapshot.tasks[0]!.approval = {
        ...snapshot.tasks[0]!.approval!,
        kind: 'canvas-layout',
        content: '',
        valid,
        placements: refs.map((resource, index) => ({ resource, x: 400 + index * 300, y: 80 })),
        ...(valid
          ? {
              sources: refs.map((resource) => ({
                resource,
                notebookId: 'nb',
                snapshotRevision: 'b'.repeat(64),
                text: 'original ' + resource.resourceId,
                geometry: { x: 10, y: 20, width: 240, height: 180, color: 'amber' as const },
              })),
            }
          : {}),
      };
      const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
      render(<ApprovalSurface />);
      const approve = await screen.findByRole('button', { name: '确认批量移动所选便签' });
      expect(screen.getByText('请核对所选便签布局')).toBeInTheDocument();
      if (!valid) {
        expect(approve).toBeDisabled();
        expect(screen.queryByRole('table')).toBeNull();
      } else {
        expect(screen.getByRole('table')).toBeInTheDocument();
        fireEvent.click(approve);
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'approve', approvalId: 'approval' }),
          ),
        );
      }
    },
  );
  it('requires explicit summary creation approval while showing the bound source group', async () => {
    history.replaceState({}, '', '/?view=erya-assistant');
    const snapshot = data();
    const geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' as const };
    snapshot.tasks[0]!.approval = {
      ...snapshot.tasks[0]!.approval!,
      kind: 'sticky-summary',
      valid: true,
      content: 'summary text',
      afterGeometry: geometry,
      sources: ['first', 'second'].map((id) => ({
        resource: {
          resourceType: 'sticky',
          scope: 'profile',
          resourceId: id,
          resourceRevision: 'a'.repeat(64),
        },
        notebookId: 'nb',
        snapshotRevision: 'b'.repeat(64),
        text: 'source ' + id,
        geometry,
      })),
    };
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<ApprovalSurface />);
    const approve = await screen.findByRole('button', { name: '确认创建总结便签' });
    expect(screen.getByText('请核对来源并创建总结便签')).toBeInTheDocument();
    expect(screen.getByText('source first')).toBeInTheDocument();
    expect(screen.getByText('summary text')).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'approve' }));
    fireEvent.click(approve);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'approve', approvalId: 'approval' }),
      ),
    );
  });
  it.each(['sticky-create', 'sticky-update', 'sticky-move'] as const)(
    'requires independent approval for %s',
    async (kind) => {
      history.replaceState({}, '', '/?view=erya-assistant');
      const snapshot = data(),
        geometry = { x: 10, y: 20, width: 240, height: 180, color: 'amber' as const };
      snapshot.tasks[0]!.approval = {
        ...snapshot.tasks[0]!.approval!,
        kind,
        valid: true,
        beforeContent: 'old sticky',
        content: kind === 'sticky-move' ? 'old sticky' : 'new sticky',
        beforeGeometry: geometry,
        afterGeometry: kind === 'sticky-update' ? geometry : { ...geometry, x: -50, y: 80 },
      };
      const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
      render(<ApprovalSurface />);
      const approve = await screen.findByRole('button', { name: '确认提交便签改动' });
      expect(screen.getByText('请核对文字便签改动')).toBeInTheDocument();
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '确认创建书签' })).toBeNull();
      fireEvent.click(approve);
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'approve', approvalId: 'approval' }),
        ),
      );
    },
  );
  it.each(['task-update', 'task-complete'] as const)(
    'shows exact before/after text and completion state for %s',
    async (kind) => {
      history.replaceState({}, '', '/?view=erya-assistant');
      const snapshot = data();
      snapshot.tasks[0]!.approval = {
        ...snapshot.tasks[0]!.approval!,
        kind,
        beforeTitle: '原任务',
        beforeContent: 'original task',
        beforeDone: false,
        afterDone: kind === 'task-complete',
        title: 'task change',
        content: kind === 'task-update' ? 'revised task' : 'original task',
        valid: true,
      };
      const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
      render(<ApprovalSurface />);
      const approve = await screen.findByRole('button', {
        name: kind === 'task-update' ? '确认修改任务文本' : '确认切换完成状态',
      });
      expect(
        screen.getByText(
          kind === 'task-update' ? '完成状态：未完成 → 未完成' : '完成状态：未完成 → 已完成',
        ),
      ).toBeInTheDocument();
      fireEvent.click(approve);
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'approve', approvalId: 'approval' }),
        ),
      );
    },
  );
  it.each([true, false])(
    'requires a separate task approval and blocks invalid previews: %s',
    async (valid) => {
      history.replaceState({}, '', '/?view=erya-assistant');
      const snapshot = data();
      snapshot.tasks[0]!.approval = {
        ...snapshot.tasks[0]!.approval!,
        kind: 'task',
        title: '新增任务（未完成）',
        content: 'Full proposed task text',
        url: '',
        folder: 'Selected notebook',
        valid,
      };
      const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
      render(<ApprovalSurface />);
      const approve = await screen.findByRole('button', { name: '确认创建任务' });
      expect(screen.getByText('Full proposed task text')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '确认创建书签' })).toBeNull();
      if (!valid) expect(approve).toBeDisabled();
      else {
        fireEvent.click(approve);
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'approve', approvalId: 'approval' }),
          ),
        );
      }
    },
  );
  it.each([true, false])(
    'shows before/after note content and permits modification only for a valid source: %s',
    async (valid) => {
      history.replaceState({}, '', '/?view=erya-assistant');
      const snapshot = data();
      snapshot.tasks[0]!.approval = {
        ...snapshot.tasks[0]!.approval!,
        kind: 'note-update',
        beforeTitle: valid ? 'Original title' : '',
        beforeContent: valid ? 'header\nold\nfooter' : '',
        title: 'Revised title',
        content: 'header\nnew\nfooter',
        url: '',
        valid,
      };
      const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
      render(<ApprovalSurface />);
      const approve = await screen.findByRole('button', { name: '确认修改笔记' });
      if (valid) {
        expect(screen.getByText('Original title')).toBeInTheDocument();
        expect(
          screen.getByText('header\nold\nfooter', { exact: true, normalizer: (value) => value }),
        ).toBeInTheDocument();
        fireEvent.click(approve);
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'approve', taskId: 'task' }),
          ),
        );
      } else {
        expect(approve).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: '停止任务' }));
        await waitFor(() =>
          expect(invoke).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'cancel', taskId: 'task' }),
          ),
        );
      }
    },
  );
  it('shows the complete note proposal and sends a separate explicit write approval', async () => {
    history.replaceState({}, '', '/?view=erya-assistant');
    const snapshot = data();
    snapshot.tasks[0]!.approval = {
      ...snapshot.tasks[0]!.approval!,
      kind: 'note',
      title: 'New note',
      content: 'Full proposed body',
      url: '',
      folder: 'Chosen notebook',
    };
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<ApprovalSurface />);
    await screen.findByText('Full proposed body');
    expect(screen.getByText('请确认创建笔记')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认创建书签' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '确认创建笔记' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'approve', taskId: 'task', approvalId: 'approval' }),
      ),
    );
  });
  it('does not report a created bookmark for a completed read-only plan', async () => {
    history.replaceState({}, '', '/?view=erya-assistant');
    const snapshot = data();
    snapshot.tasks[0] = {
      ...snapshot.tasks[0]!,
      state: 'completed',
      bookmarkCreated: false,
      approval: null,
    };
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<ApprovalSurface />);
    await screen.findByText('任务已完成并核验');
    expect(screen.queryByText('已创建并核验')).toBeNull();
  });
  it('keeps permission cards out of the assistant reply bubble', async () => {
    const snapshot = data();
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<EryaBubble />);
    await screen.findByRole('status');
    expect(screen.queryByRole('button', { name: '确认创建书签' })).toBeNull();
    expect(screen.queryByText('Synthetic bookmark')).toBeNull();
  });
  it('never approves on render and submits the exact displayed task and ticket on an explicit click', async () => {
    history.replaceState({}, '', '/?view=erya-assistant');
    const snapshot = data();
    const invoke = vi
      .fn<(req: { action: string }) => Promise<unknown>>()
      .mockImplementation((req) =>
        Promise.resolve({
          ok: true,
          data:
            req.action === 'approve'
              ? {
                  ...snapshot,
                  tasks: [
                    { ...snapshot.tasks[0]!, state: 'completed', revision: 5, approval: null },
                  ],
                }
              : snapshot,
        }),
      );
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<ApprovalSurface />);
    await screen.findByText('Synthetic bookmark');
    expect(
      invoke.mock.calls.every(([req]) => ['context', 'bubble.resize'].includes(req.action)),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '确认创建书签' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认创建书签' })).toBeNull());
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'approve',
        workspaceId: 'default',
        taskId: 'task',
        expectedRevision: 4,
        approvalId: 'approval',
        approvalRevision: 1,
      }),
    );
  });
  it('presents unknown outcomes as receipt checks rather than write retries', async () => {
    history.replaceState({}, '', '/?view=erya-assistant');
    const snapshot = data();
    snapshot.tasks[0] = { ...snapshot.tasks[0]!, state: 'paused', unknown: true, approval: null };
    const invoke = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
    Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
    render(<ApprovalSurface />);
    await screen.findByRole('button', { name: '核查原回执' });
    expect(screen.queryByRole('button', { name: '重新授权并准备' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '核查原回执' }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith({
        action: 'reconcile',
        workspaceId: 'default',
        taskId: 'task',
        expectedRevision: 4,
      }),
    );
  });
});
