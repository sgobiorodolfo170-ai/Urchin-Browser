import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StatusBarRoot } from '../../src/renderer/status-bar/status-bar-app';
import type { EryaPreviewData, EryaPreviewRequest } from '../../src/shared/erya-preview-contract';
import { modelSettingsSchema } from '../../src/shared/erya-model-settings';
const h = vi.hoisted(() => ({
  preview: vi.fn<(request: EryaPreviewRequest) => Promise<EryaPreviewData>>(),
}));
vi.mock('../../src/renderer/erya/preview-client', () => ({
  preview: h.preview,
  previewError: String,
}));
vi.mock('../../src/renderer/status-bar/status-bar', () => ({
  StatusBar: ({
    erya,
  }: {
    erya: {
      active: boolean;
      controls?: ReactNode;
      error?: string;
      onToggle(): void;
      canSend: boolean;
      onSend(goal: string, key: string): Promise<void>;
    };
  }) => (
    <>
      {erya.active && erya.controls}
      {erya.error && <p aria-label="send-error">{erya.error}</p>}
      <button onClick={erya.onToggle}>toggle</button>
      <button
        disabled={!erya.canSend}
        onClick={() => void erya.onSend('one explicit task', 'send-key').catch(() => undefined)}
      >
        send task
      </button>
    </>
  ),
}));
describe('Erya task-list target control', () => {
  it.each([
    'tasks',
    'task-item',
    'canvas',
    'sticky',
    'canvas-summary',
    'canvas-layout',
    'notebook-create',
    'notebook-rename',
  ] as const)(
    'requires model and distinct read consent for the selected target: existing=%s',
    async (kind) => {
      const summary = kind === 'canvas-summary' || kind === 'canvas-layout';
      const existing = kind === 'task-item' || kind === 'sticky',
        sticky = kind === 'sticky';
      const readLabel = summary
        ? '允许本次读取所选便签组'
        : sticky
          ? '允许本次读取所选便签'
          : '允许本次读取所选任务';
      const data: EryaPreviewData = {
        workspaceId: 'default',
        mode: 'local-bookmark-preview',
        theme: 'light',
        page: { title: 'page', url: 'https://example.invalid/', revision: 'page-r1' },
        folders: [],
        notes: [],
        notebookCollectionRevision: 'a'.repeat(64),
        notebooks: [{ id: 'nb', title: 'work', revision: 'a'.repeat(64) }],
        stickies: [
          ...['a', 'b', 'c', 'd', 'e'].map((id, index) => ({
            id: 'source-' + id,
            notebookId: 'nb',
            notebookTitle: 'work',
            label: 'source ' + id,
            media: false,
            revision: String(index + 1).repeat(64),
            snapshotRevision: 'a'.repeat(64),
          })),
          {
            id: 'chosen',
            notebookId: 'nb',
            notebookTitle: 'work',
            label: 'selected sticky',
            media: false,
            revision: 'b'.repeat(64),
            snapshotRevision: 'a'.repeat(64),
          },
          {
            id: 'media',
            notebookId: 'nb',
            notebookTitle: 'work',
            label: 'SECRET IMAGE',
            media: true,
            revision: 'c'.repeat(64),
            snapshotRevision: 'a'.repeat(64),
          },
        ],
        taskItems: [
          {
            id: 'chosen',
            notebookId: 'nb',
            notebookTitle: 'work',
            label: 'selected task',
            done: false,
            revision: 'b'.repeat(64),
            snapshotRevision: 'a'.repeat(64),
          },
        ],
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
      };
      h.preview.mockReset().mockResolvedValue(data);
      Object.defineProperty(window, 'urchin', {
        configurable: true,
        value: {
          invoke: vi.fn().mockResolvedValue(undefined),
          on: vi.fn().mockReturnValue(() => undefined),
        },
      });
      const view = render(<StatusBarRoot />);
      fireEvent.click(screen.getByText('toggle'));
      await screen.findByRole('option', { name: '任务清单[nb]：work' });
      fireEvent.change(screen.getByLabelText('二丫写入目标'), {
        target: {
          value:
            kind === 'notebook-create'
              ? 'newbook:notebooks'
              : kind === 'notebook-rename'
                ? 'rename:nb'
                : summary
                  ? kind === 'canvas-layout'
                    ? 'layout:nb'
                    : 'summary:nb'
                  : sticky
                    ? 'sticky:chosen'
                    : kind === 'canvas'
                      ? 'canvas:nb'
                      : existing
                        ? 'task:chosen'
                        : 'tasks:nb',
        },
      });
      // 当前发送按钮允许点击并给出缺失权限提示，安全边界在发送处理器校验。
      const assertBlocked = async () => {
        const count = h.preview.mock.calls.filter(([req]) => req.action === 'send').length;
        await act(async () => {
          fireEvent.click(screen.getByText('send task'));
          await Promise.resolve();
        });
        expect(screen.getByLabelText('send-error')).toHaveTextContent(/.+/);
        expect(h.preview.mock.calls.filter(([req]) => req.action === 'send')).toHaveLength(count);
      };
      fireEvent.click(screen.getByLabelText('本次使用二丫模型'));
      await assertBlocked();
      fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
      await assertBlocked();
      fireEvent.click(screen.getByLabelText('本次使用二丫模型'));
      expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
      await assertBlocked();
      fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
      if (summary) {
        expect(screen.getByLabelText(readLabel)).toBeDisabled();
        fireEvent.click(screen.getByLabelText('选择来源便签[source-a]'));
        expect(screen.getByLabelText(readLabel)).toBeDisabled();
        fireEvent.click(screen.getByLabelText('选择来源便签[source-b]'));
        expect(screen.getByLabelText(readLabel)).not.toBeDisabled();
        expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
        fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
        await waitFor(() =>
          expect(window.urchin.invoke).toHaveBeenCalledWith('ui.statusbar.setExpanded', {
            panelHeight: 480,
            pagePanel: false,
          }),
        );
      }
      if (existing || summary) {
        await assertBlocked();
        fireEvent.click(screen.getByLabelText(readLabel));
      }
      await waitFor(() => expect(screen.getByText('send task')).not.toBeDisabled());
      fireEvent.click(screen.getByText('send task'));
      await waitFor(() =>
        expect(h.preview).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'send',
            targetKind: kind,
            folderId: kind === 'notebook-create' ? 'notebooks' : existing ? 'chosen' : 'nb',
            folderRevision: (existing ? 'b' : 'a').repeat(64),
            ...(existing
              ? {
                  notebookId: 'nb',
                  noteSnapshotRevision: 'a'.repeat(64),
                  [sticky ? 'stickyConsent' : 'taskConsent']: true,
                }
              : {}),
            ...(summary
              ? {
                  stickyConsent: true,
                  stickySelection: [
                    {
                      resourceType: 'sticky',
                      scope: 'profile',
                      resourceId: 'source-a',
                      resourceRevision: '1'.repeat(64),
                    },
                    {
                      resourceType: 'sticky',
                      scope: 'profile',
                      resourceId: 'source-b',
                      resourceRevision: '2'.repeat(64),
                    },
                  ],
                }
              : {}),
            modelRevision: data.model!.revision,
            consent: true,
            pageRevision: 'page-r1',
          }),
        ),
      );
      if (existing || summary)
        await waitFor(() => expect(screen.getByLabelText(readLabel)).not.toBeChecked());
      if (summary) {
        fireEvent.click(screen.getByLabelText(readLabel));
        fireEvent.click(screen.getByLabelText('选择来源便签[source-c]'));
        expect(screen.getByLabelText(readLabel)).not.toBeChecked();
        await assertBlocked();
        fireEvent.click(screen.getByLabelText('选择来源便签[source-d]'));
        expect(screen.getByLabelText('选择来源便签[source-e]')).toBeDisabled();
      }
      expect(screen.queryByLabelText('允许本次读取所选笔记')).toBeNull();
      expect(screen.queryByText('SECRET IMAGE')).toBeNull();
      fireEvent.change(screen.getByLabelText('二丫写入目标'), { target: { value: 'notebook:nb' } });
      await assertBlocked();
      expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
      view.unmount();
    },
  );
});
