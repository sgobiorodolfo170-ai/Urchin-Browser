import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiSection } from '../../src/renderer/settings/sections/AiSection';
import { EryaProviderSettings } from '../../src/renderer/erya/provider-settings';
import type { EryaPreviewData, EryaPreviewRequest } from '../../src/shared/erya-preview-contract';

afterEach(cleanup);
const data: EryaPreviewData = {
  workspaceId: 'default',
  mode: 'local-bookmark-preview',
  theme: 'light',
  page: null,
  folders: [],
  tasks: [],
  recoverable: [],
  model: null,
  outbound: null,
  providers: { revision: null, config: { providers: [], selection: null } },
};
function install(invoke: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'urchin', { value: { erya: invoke }, configurable: true });
}
function fixture() {
  let persisted = data;
  const requests: Extract<EryaPreviewRequest, { action: 'providers.save' }>[] = [];
  const invoke = vi.fn((req: EryaPreviewRequest) => {
    if (req.action === 'providers.save') {
      requests.push(req);
      const config = JSON.parse(JSON.stringify(req.config)) as typeof req.config;
      for (const p of config.providers)
        for (const key of p.keys)
          if (req.credentials.some((c) => c.keyId === key.id)) key.hasCredential = true;
      persisted = { ...data, providers: { revision: crypto.randomUUID(), config } };
    }
    return Promise.resolve({ ok: true, data: persisted });
  });
  install(invoke);
  return { invoke, requests, persisted: () => persisted };
}
function fill() {
  fireEvent.click(screen.getByRole('button', { name: '新增提供商' }));
  fireEvent.change(screen.getByLabelText('提供商名称 1'), { target: { value: 'My provider' } });
  fireEvent.change(screen.getByLabelText('API 基础地址 1'), {
    target: { value: 'https://example.invalid/v1' },
  });
  fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
  fireEvent.change(screen.getByLabelText('模型 ID 1'), { target: { value: 'custom' } });
  fireEvent.click(screen.getByRole('tab', { name: /密钥/ }));
  fireEvent.change(screen.getByLabelText('API 密钥 1'), { target: { value: 'synthetic-key' } });
}
describe('二丫设置', () => {
  it('autosaves the selected context length for each model', async () => {
    const f = fixture();
    render(<EryaProviderSettings data={data} onChange={vi.fn()} />);
    fill();
    await screen.findByText('已自动保存');
    fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
    fireEvent.change(screen.getByLabelText('上下文长度 1'), { target: { value: '131072' } });
    await screen.findByText('已自动保存');
    expect(f.requests.at(-1)!.config.providers[0]!.models[0]!.contextLength).toBe(131072);
  });
  it('autosaves the selected provider protocol for Responses compatible services', async () => {
    const f = fixture();
    render(<EryaProviderSettings data={data} onChange={vi.fn()} />);
    fill();
    await screen.findByText('已自动保存');
    expect(f.requests[0]!.config.providers[0]!.protocol).toBe('chat-completions');
    fireEvent.change(screen.getByLabelText('接口协议 1'), { target: { value: 'responses' } });
    await screen.findByText('已自动保存');
    expect(f.requests.at(-1)!.config.providers[0]!.protocol).toBe('responses');
    expect(screen.getByLabelText('接口协议 1')).toHaveValue('responses');
  });
  it('autosaves provider input without a save button, clears secrets and reads persisted metadata after re-entry', async () => {
    const f = fixture();
    const view = render(<AiSection />);
    await screen.findByRole('heading', { name: '模型提供商' });
    expect(screen.getByRole('heading', { name: '记忆管理' })).toBeVisible();
    expect(screen.getByRole('heading', { name: '协作来源' })).toBeVisible();
    expect(screen.queryByText('保存二丫模型配置')).not.toBeInTheDocument();
    fill();
    await screen.findByText('已自动保存');
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]!.config.providers[0]!.endpoint).toBe('https://example.invalid/v1');
    expect(f.requests[0]!.credentials[0]!.credential).toBe('synthetic-key');
    expect(screen.getByLabelText('API 密钥 1')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('提供商名称 1'), { target: { value: 'Edited' } });
    await screen.findByText('已自动保存');
    expect(f.requests[1]!.credentials).toEqual([]);
    expect(f.requests[1]!.expectedRevision).not.toBeNull();
    view.unmount();
    render(<AiSection />);
    await screen.findByLabelText('API 密钥 1');
    expect(screen.getByLabelText('API 密钥 1')).toHaveValue('');
    fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
    expect(screen.getByLabelText('模型 ID 1')).toHaveValue('custom');
    expect(screen.getByLabelText('提供商名称 1')).toHaveValue('Edited');
  });
  it('adds and deletes independent provider/key/model rows and updates selected combinations', async () => {
    fixture();
    render(<AiSection />);
    await screen.findByRole('heading', { name: '模型提供商' });
    fill();
    fireEvent.click(screen.getByRole('button', { name: '新增 Key' }));
    fireEvent.change(screen.getByLabelText('API 密钥 2'), { target: { value: 'second-key' } });
    fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
    fireEvent.click(screen.getByRole('button', { name: '新增模型' }));
    fireEvent.change(screen.getByLabelText('模型 ID 2'), { target: { value: 'second-model' } });
    fireEvent.change(screen.getByLabelText('当前 Key'), {
      target: { value: screen.getByLabelText('当前 Key').querySelectorAll('option')[1]!.value },
    });
    fireEvent.change(screen.getByLabelText('当前模型'), {
      target: { value: screen.getByLabelText('当前模型').querySelectorAll('option')[1]!.value },
    });
    await screen.findByText('已自动保存');
    fireEvent.click(screen.getByRole('tab', { name: /密钥/ }));
    fireEvent.click(screen.getAllByRole('button', { name: '删除 Key' })[0]!);
    fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
    fireEvent.click(screen.getAllByRole('button', { name: '删除模型' })[0]!);
    expect(screen.getByLabelText('模型 ID 1')).toHaveValue('second-model');
    fireEvent.click(screen.getByRole('button', { name: '新增提供商' }));
    expect(
      screen.getByRole('navigation', { name: '提供商列表' }).querySelectorAll('button'),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '删除提供商' }));
    fireEvent.click(screen.getByRole('button', { name: '删除提供商' }));
    expect(screen.getByText('尚未添加提供商。')).toBeVisible();
  });
  it('keeps newer edits made during an in-flight autosave and serializes the next revision', async () => {
    const f = fixture();
    let resolve!: (value: { ok: boolean; data: EryaPreviewData }) => void;
    f.invoke.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(<EryaProviderSettings data={data} onChange={vi.fn()} />);
    fill();
    await screen.findByText('正在自动保存…');
    fireEvent.click(screen.getByRole('tab', { name: /模型/ }));
    fireEvent.change(screen.getByLabelText('模型 ID 1'), { target: { value: 'newer' } });
    const request = f.invoke.mock.calls[0]![0];
    if (request.action !== 'providers.save') throw Error('wrong request');
    resolve({
      ok: true,
      data: {
        ...data,
        providers: { revision: '00000000-0000-4000-8000-000000000001', config: request.config },
      },
    });
    await waitFor(() => expect(f.requests).toHaveLength(1), { timeout: 2500 });
    expect(screen.getByLabelText('模型 ID 1')).toHaveValue('newer');
    expect(f.requests[0]!.expectedRevision).toBe('00000000-0000-4000-8000-000000000001');
    expect(f.requests[0]!.config.providers[0]!.models[0]!.model).toBe('newer');
  });
  it('reports a failed autosave and retries without discarding input or keys', async () => {
    const f = fixture();
    f.invoke.mockRejectedValueOnce(Error('CREDENTIAL_STORAGE_UNAVAILABLE'));
    render(<EryaProviderSettings data={data} onChange={vi.fn()} />);
    fill();
    expect(await screen.findByRole('alert')).toHaveTextContent('密钥加密存储不可用');
    expect(screen.getByLabelText('API 密钥 1')).toHaveValue('synthetic-key');
    fireEvent.click(screen.getByRole('button', { name: '重试自动保存' }));
    await screen.findByText('已自动保存');
    expect(f.requests[0]!.credentials[0]!.credential).toBe('synthetic-key');
  });
  it('shows a recoverable loading error', async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(Error('PERMISSION_DENIED'))
      .mockResolvedValue({ ok: true, data });
    install(invoke);
    render(<AiSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent('二丫设置加载失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('button', { name: '新增提供商' })).toBeVisible();
  });
  it('flushes pending edits when leaving the settings page before the debounce expires', async () => {
    const f = fixture();
    const view = render(<EryaProviderSettings data={data} onChange={vi.fn()} />);
    fill();
    expect(f.requests).toHaveLength(0);
    view.unmount();
    await waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]!.credentials[0]!.credential).toBe('synthetic-key');
  });
  it('renders verified tools as available and pending ones as unavailable', async () => {
    const capabilities: NonNullable<EryaPreviewData['capabilities']> = [
      {
        toolId: 'page.read',
        toolVersion: 1,
        capabilityStatus: 'preview',
        available: true,
        unavailableReason: null,
        actionIds: ['N-page.extract'],
        permissionPolicy: 'W',
        schemaVersion: 1,
        supportedPlatforms: ['win32'],
        receiptLookup: false,
        cancelMode: 'none',
        adapterVersion: 1,
        schemas: {
          input: 'erya.tool.page.read.args.v1',
          output: 'erya.tool.page.read.result.v1',
          resourceResolver: 'erya.resource.tab.v1',
          receiptQuery: null,
        },
        schemaReady: true,
        verificationStatus: 'verified',
        riskReview: 'none',
      },
      {
        toolId: 'sticky.create',
        toolVersion: 1,
        capabilityStatus: 'preview',
        available: false,
        unavailableReason: 'not-verified',
        actionIds: ['NF-CANVAS/createSticky'],
        permissionPolicy: 'W',
        schemaVersion: 1,
        supportedPlatforms: ['win32'],
        receiptLookup: true,
        cancelMode: 'cooperative',
        adapterVersion: 1,
        schemas: {
          input: 'erya.tool.sticky.create.args.v1',
          output: 'erya.tool.sticky.create.result.v1',
          resourceResolver: 'erya.resource.profile.v1',
          receiptQuery: 'erya.tool.sticky.create.receipt.v1',
        },
        schemaReady: false,
        verificationStatus: 'pending',
        riskReview: 'routine',
      },
    ];
    install(vi.fn(() => Promise.resolve({ ok: true, data: { ...data, capabilities } })));
    render(<AiSection />);
    expect(await screen.findByRole('heading', { name: '工具能力' })).toBeVisible();
    expect(screen.getByText('page.read')).toBeVisible();
    expect(screen.getByText('N-page.extract')).toBeVisible();
    expect(screen.getByText('可用')).toBeVisible();
    expect(screen.getByText('运行验收通过')).toBeVisible();
    expect(screen.getByText('sticky.create')).toBeVisible();
    expect(screen.getByText('不可用：not-verified')).toBeVisible();
  });
});
