import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectionCardRoot } from '../../src/renderer/translate/selection-card-app';

type ResultListener = (payload: unknown) => void;

let listener: ResultListener | undefined;
let invoke: ReturnType<typeof vi.fn>;

function emit(payload: Record<string, unknown>): void {
  act(() => listener?.(payload));
}

beforeEach(() => {
  listener = undefined;
  invoke = vi.fn((channel: string) =>
    channel === 'translate.cardResize'
      ? Promise.resolve({})
      : Promise.resolve({ result: '重试成功' }),
  );
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: {
      invoke,
      on: vi.fn((_channel: string, callback: ResultListener) => {
        listener = callback;
        return () => {
          listener = undefined;
        };
      }),
    },
  });
});

describe('SelectionCardRoot', () => {
  it('should render a light-gray rounded failure panel with a retry button', () => {
    render(<SelectionCardRoot />);
    emit({
      tabId: 1,
      source: 'Hello',
      error: '翻译失败，请检查网络后重试',
      theme: 'light',
      seq: 1,
    });

    expect(screen.getByRole('alert')).toHaveTextContent('翻译失败，请检查网络后重试');
    expect(screen.getByRole('button', { name: '重试' })).toBeEnabled();
    const panel = screen.getByRole('alert').parentElement;
    expect(panel).toHaveClass('rounded-[20px]');
    expect(panel?.style.backgroundColor).toContain('var(--color-surface-secondary)');
  });

  it('should center translated text and render it larger and bold', () => {
    render(<SelectionCardRoot />);
    emit({ tabId: 1, source: 'Hello', result: '你好', theme: 'light', seq: 1 });

    const status = screen.getByRole('status');
    expect(status).toHaveClass('flex-1');
    expect(status).not.toHaveClass('overflow-y-auto');
    expect(status.firstElementChild).toHaveClass(
      'min-h-full',
      'items-center',
      'justify-center',
      'text-center',
    );
    expect(within(status).getByText('你好')).toHaveClass('text-[16px]', 'font-bold');
  });

  it('should retry the original selection and replace the error with the result', async () => {
    let resolveRequest: ((value: unknown) => void) | undefined;
    invoke.mockImplementation((channel: string) => {
      if (channel === 'translate.cardResize') return Promise.resolve({});
      return new Promise((resolve) => {
        resolveRequest = resolve;
      });
    });
    render(<SelectionCardRoot />);
    emit({
      tabId: 7,
      source: 'Hello world',
      error: '翻译失败，请检查网络后重试',
      theme: 'light',
      seq: 3,
    });

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(invoke).toHaveBeenCalledWith('translate.translateSelection', {
      tabId: 7,
      text: 'Hello world',
    });
    expect(screen.getByRole('button', { name: '重试中…' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('正在翻译…');

    await act(async () => {
      resolveRequest?.({ result: '你好世界' });
      await Promise.resolve();
    });

    expect(screen.getByRole('status')).toHaveTextContent('你好世界');
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('should keep the retry button available when another attempt fails', async () => {
    invoke.mockImplementation((channel: string) =>
      channel === 'translate.cardResize'
        ? Promise.resolve({})
        : Promise.reject(new Error('network down')),
    );
    render(<SelectionCardRoot />);
    emit({
      tabId: 1,
      source: 'Hello',
      error: '翻译失败，请检查网络后重试',
      theme: 'light',
      seq: 1,
    });

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '重试' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('翻译失败，请检查网络后重试');
  });

  it('should ignore a stale retry response after a newer result arrives', async () => {
    let resolveRequest: ((value: unknown) => void) | undefined;
    invoke.mockImplementation((channel: string) => {
      if (channel === 'translate.cardResize') return Promise.resolve({});
      return new Promise((resolve) => {
        resolveRequest = resolve;
      });
    });
    render(<SelectionCardRoot />);
    emit({
      tabId: 1,
      source: 'old',
      error: '翻译失败，请检查网络后重试',
      theme: 'light',
      seq: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    emit({ tabId: 1, source: 'new', result: '新结果', theme: 'light', seq: 2 });
    await act(async () => {
      resolveRequest?.({ result: '旧重试结果' });
      await Promise.resolve();
    });

    expect(screen.getByRole('status')).toHaveTextContent('新结果');
  });
});
