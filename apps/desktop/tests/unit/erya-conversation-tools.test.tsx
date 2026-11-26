import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { EryaConversationTools, contextParts } from '../../src/renderer/erya/conversation-tools';
import { EryaBubble } from '../../src/renderer/erya/bubble-app';
import { AiSection } from '../../src/renderer/settings/sections/AiSection';
import type { EryaPreviewData, EryaPreviewRequest } from '../../src/shared/erya-preview-contract';
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function snapshot(): EryaPreviewData {
  const providerId = crypto.randomUUID(),
    keyId = crypto.randomUUID(),
    modelId = crypto.randomUUID();
  return {
    workspaceId: 'default',
    mode: 'local-bookmark-preview',
    theme: 'light',
    page: null,
    folders: [],
    tasks: [],
    recoverable: [],
    bubbleDurationSeconds: 3,
    chats: Array.from({ length: 40 }, (_, i) => ({
      id: crypto.randomUUID(),
      prompt: '问题' + i,
      response: '回复' + i,
      state: 'completed' as const,
    })),
    providers: {
      revision: crypto.randomUUID(),
      config: {
        providers: [
          {
            id: providerId,
            name: '提供商甲',
            endpoint: 'https://example.invalid/v1/',
            allowLoopbackHttp: false,
            keys: [{ id: keyId, name: 'Key', hasCredential: true }],
            models: [{ id: modelId, model: '模型甲', maxOutputTokens: 1024, timeoutMs: 15000 }],
          },
        ],
        selection: { providerId, keyId, modelId },
      },
    },
  };
}
function install(data: EryaPreviewData) {
  const api = vi
    .fn<(request: EryaPreviewRequest) => Promise<{ ok: true; data: EryaPreviewData }>>()
    .mockResolvedValue({ ok: true, data });
  Object.defineProperty(window, 'urchin', { value: { erya: api }, configurable: true });
  return api;
}
describe('二丫会话工具', () => {
  it('opens the provider submenu and selects its configured model without exposing credentials', async () => {
    const data = snapshot(),
      api = install(data),
      onChange = vi.fn();
    render(<EryaConversationTools data={data} draft="草稿" onChange={onChange} />);
    fireEvent.click(screen.getByLabelText('选择二丫模型'));
    fireEvent.click(screen.getByRole('menuitem', { name: '提供商甲' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '模型甲' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(data));
    expect(api).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'model.select',
        expectedRevision: data.providers!.revision,
        providerId: data.providers!.config.selection!.providerId,
      }),
    );
  });
  it('shows both sides of all 40 turns in the conversation popup and context details on hover', () => {
    const data = snapshot();
    render(<EryaConversationTools data={data} draft="当前输入" />);
    fireEvent.click(screen.getByLabelText('查看完整会话'));
    expect(screen.getByText('问题0')).toBeVisible();
    expect(screen.getByText('回复39')).toBeVisible();
    fireEvent.mouseEnter(screen.getByLabelText('上下文使用情况').parentElement!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('最近 4 轮已完成对话');
    expect(contextParts(data, '当前输入').at(-1)?.chars).toBe(4);
  });
  it('shows only the current reply, pauses expiry on hover and hides after leaving', async () => {
    vi.useFakeTimers();
    const data = snapshot(),
      api = install(data);
    const view = render(<EryaBubble />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('回复39')).toBeVisible();
    expect(screen.queryByText('回复0')).toBeNull();
    expect(screen.queryByText('二丫')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.mouseEnter(view.container.querySelector('main')!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.mock.calls.some(([r]) => r.action === 'hide')).toBe(false);
    fireEvent.mouseLeave(view.container.querySelector('main')!);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(api).toHaveBeenCalledWith({ action: 'hide', workspaceId: 'default', role: 'assistant' });
  });
  it('saves bubble duration from the 二丫 settings page', async () => {
    const data = snapshot(),
      api = install(data);
    render(<AiSection />);
    fireEvent.change(await screen.findByLabelText('气泡自动消失时间'), { target: { value: '30' } });
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith({
        action: 'bubble.settings',
        workspaceId: 'default',
        durationSeconds: 30,
      }),
    );
  });
});
