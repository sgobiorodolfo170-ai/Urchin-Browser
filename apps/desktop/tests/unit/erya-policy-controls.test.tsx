import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EryaPolicyControls } from '../../src/renderer/erya/policy-controls';
import type { EryaPreviewRequest, EryaPreviewData } from '../../src/shared/erya-preview-contract';
function setup(fail = false) {
  const resource = {
    resourceType: 'bookmark-folder' as const,
    resourceId: 'folder',
    scope: 'profile' as const,
    resourceRevision: 'a'.repeat(64),
  };
  const data = {
    workspaceId: 'default',
    policy: {
      version: 1,
      revision: crypto.randomUUID(),
      config: {
        mode: 'chat',
        resources: [],
        projects: [],
        allowOutbound: false,
        preauthorizeBatch: false,
      },
      modelCalls: 0,
      toolCalls: 0,
      providerEndpoint: null,
      review: null,
    },
    policyCatalog: [{ category: 'bookmark-folder', label: '我的书签', resource }],
  } as unknown as EryaPreviewData;
  const api = vi
    .fn<(request: Extract<EryaPreviewRequest, { action: 'policy.set' }>) => Promise<unknown>>()
    .mockImplementation((request) =>
      Promise.resolve(
        fail
          ? { ok: false, code: 'REVISION_CONFLICT' }
          : {
              ok: true,
              data: {
                ...data,
                policy: { ...data.policy, revision: crypto.randomUUID(), config: request.config },
              },
            },
      ),
    );
  Object.defineProperty(window, 'urchin', { configurable: true, value: { erya: api } });
  render(<EryaPolicyControls data={data} onChange={vi.fn()} />);
  return { api, data };
}
describe('二丫精简权限菜单', () => {
  it('applies a mode directly without explanatory text or confirmation buttons', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByLabelText('二丫权限等级'));
    expect(screen.queryByText('确认授权范围')).not.toBeInTheDocument();
    expect(screen.queryByText('取消')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '自主模式' }));
    await waitFor(() => expect(api).toHaveBeenCalledOnce());
    expect(api.mock.calls[0]![0].action).toBe('policy.set');
    expect(api.mock.calls[0]![0].config.mode).toBe('autonomous');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('opens nested selection menus and saves each checkbox using the latest revision', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByRole('button', { name: '项目授权' }));
    expect(screen.queryByLabelText('授权对象：我的书签')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '页面' }));
    expect(screen.getByRole('button', { name: '网页调试' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '书签' }));
    fireEvent.click(screen.getByLabelText('授权对象：我的书签'));
    await waitFor(() => expect(screen.getByLabelText('授权对象：我的书签')).toBeChecked());
    fireEvent.click(screen.getByLabelText('允许外发'));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(api.mock.calls[1]![0].expectedRevision).not.toBe(api.mock.calls[0]![0].expectedRevision);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('grants a project category even when no object exists yet', async () => {
    const { api } = setup();
    fireEvent.click(screen.getByRole('button', { name: '项目授权' }));
    fireEvent.click(screen.getByRole('button', { name: '页面' }));
    fireEvent.click(screen.getByLabelText('授权网页调试'));
    await waitFor(() => expect(api).toHaveBeenCalledOnce());
    expect(api.mock.calls[0]![0].config.projects).toEqual(['web-debug']);
  });
  it('keeps the prior selection when immediate saving fails', async () => {
    setup(true);
    fireEvent.click(screen.getByRole('button', { name: '项目授权' }));
    fireEvent.click(screen.getByLabelText('允许外发'));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('允许外发')).not.toBeChecked();
  });
});
