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
  it('requires model and page consent, then sends the exact selected notebook task-list revision', async () => {
    const data: EryaPreviewData = {
      workspaceId: 'default',
      mode: 'local-bookmark-preview',
      theme: 'light',
      page: { title: 'page', url: 'https://example.invalid/', revision: 'page-r1' },
      folders: [],
      notes: [],
      notebooks: [{ id: 'nb', title: 'work', revision: 'a'.repeat(64) }],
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
    fireEvent.change(screen.getByLabelText('二丫写入目标'), { target: { value: 'tasks:nb' } });
    expect(screen.getByText('send task')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
    expect(screen.getByText('send task')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('本次使用二丫模型'));
    expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
    expect(screen.getByText('send task')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('允许本次读取当前页'));
    await waitFor(() => expect(screen.getByText('send task')).not.toBeDisabled());
    fireEvent.click(screen.getByText('send task'));
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'send',
          targetKind: 'tasks',
          folderId: 'nb',
          folderRevision: 'a'.repeat(64),
          modelRevision: data.model!.revision,
          consent: true,
          pageRevision: 'page-r1',
        }),
      ),
    );
    expect(screen.queryByLabelText('允许本次读取所选笔记')).toBeNull();
    fireEvent.change(screen.getByLabelText('二丫写入目标'), { target: { value: 'notebook:nb' } });
    await waitFor(() => expect(screen.getByText('send task')).toBeDisabled());
    expect(screen.getByLabelText('允许本次读取当前页')).not.toBeChecked();
    view.unmount();
  });
});
