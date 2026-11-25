import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StatusBarRoot } from '../../src/renderer/status-bar/status-bar-app';
import type { EryaPreviewData } from '../../src/shared/erya-preview-contract';
import { modelSettingsSchema } from '../../src/shared/erya-model-settings';
const h = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock('../../src/renderer/erya/preview-client', () => ({
  preview: h.preview,
  previewError: String,
}));
vi.mock('../../src/renderer/status-bar/status-bar', () => ({
  StatusBar: ({
    erya,
  }: {
    erya: { onToggle(): void; canSend: boolean; onSend(goal: string, key: string): Promise<void> };
  }) => (
    <>
      <button onClick={erya.onToggle}>toggle</button>
      <button
        disabled={!erya.canSend}
        onClick={() => void erya.onSend('one explicit task', 'send-key')}
      >
        send task
      </button>
    </>
  ),
}));
describe('Erya task-list target control', () => {
  it.each(['tasks', 'task-item', 'canvas', 'sticky'] as const)(
    'requires model and distinct read consent for the selected target: existing=%s',
    async (kind) => {
      const existing = kind === 'task-item' || kind === 'sticky',
        sticky = kind === 'sticky';
      const readLabel = sticky ? '允许本次读取所选便签' : '允许本次读取所选任务';
      const data: EryaPreviewData = {
        workspaceId: 'default',
        mode: 'local-bookmark-preview',
        theme: 'light',
        page: { title: 'page', url: 'https://example.invalid/', revision: 'page-r1' },
        folders: [],
        notes: [],
        notebooks: [{ id: 'nb', title: 'work', revision: 'a'.repeat(64) }],
        stickies: [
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
          value: sticky
            ? 'sticky:chosen'
            : kind === 'canvas'
              ? 'canvas:nb'
              : existing
                ? 'task:chosen'
                : 'tasks:nb',
        },
      });
      expect(screen.getByText('send task')).toBeDisabled();
      fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
      expect(screen.getByText('send task')).toBeDisabled();
      fireEvent.click(screen.getByLabelText('本次使用二丫模型'));
      expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
      expect(screen.getByText('send task')).toBeDisabled();
      fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
      if (existing) {
        expect(screen.getByText('send task')).toBeDisabled();
        fireEvent.click(screen.getByLabelText(readLabel));
      }
      await waitFor(() => expect(screen.getByText('send task')).not.toBeDisabled());
      fireEvent.click(screen.getByText('send task'));
      await waitFor(() =>
        expect(h.preview).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'send',
            targetKind: kind,
            folderId: existing ? 'chosen' : 'nb',
            folderRevision: (existing ? 'b' : 'a').repeat(64),
            ...(existing
              ? {
                  notebookId: 'nb',
                  noteSnapshotRevision: 'a'.repeat(64),
                  [sticky ? 'stickyConsent' : 'taskConsent']: true,
                }
              : {}),
            modelRevision: data.model!.revision,
            consent: true,
            pageRevision: 'page-r1',
          }),
        ),
      );
      if (existing) await waitFor(() => expect(screen.getByLabelText(readLabel)).not.toBeChecked());
      expect(screen.queryByLabelText('允许本次读取所选笔记')).toBeNull();
      expect(screen.queryByText('SECRET IMAGE')).toBeNull();
      fireEvent.change(screen.getByLabelText('二丫写入目标'), { target: { value: 'notebook:nb' } });
      await waitFor(() => expect(screen.getByText('send task')).toBeDisabled());
      expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
      view.unmount();
    },
  );
});
