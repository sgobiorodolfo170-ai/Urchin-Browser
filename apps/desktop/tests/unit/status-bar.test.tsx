import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StatusBar } from '../../src/renderer/status-bar/status-bar';
import type { StatusBarState } from '@urchin/ipc-contract';

vi.mock('../../src/renderer/omnibox/omnibox', () => ({
  Omnibox: () => <div data-testid="omnibox" />,
}));

const state: StatusBarState = {
  visible: true,
  url: 'https://example.com',
  loading: false,
  securityState: 'secure',
  canGoBack: true,
  canGoForward: false,
  reloadDisabled: false,
  bookmarkSaved: false,
  bookmarkable: true,
  screenshotDisabled: false,
  clipDisabled: false,
  translateActive: false,
  translateDisabled: false,
  searchEngine: 'duckduckgo',
  suggestions: [],
  toast: null,
  theme: 'light',
  collapsed: false,
};

describe('StatusBar navigation controls', () => {
  it('should render homepage after reload and emit the homepage action', () => {
    const onAction = vi.fn();
    render(<StatusBar state={state} focused={false} onAction={onAction} onFocusChange={vi.fn()} />);

    const reload = screen.getByRole('button', { name: '刷新' });
    const home = screen.getByRole('button', { name: '主页' });
    expect(reload.nextElementSibling).toBe(home);

    fireEvent.click(home);
    expect(onAction).toHaveBeenCalledWith({ type: 'go-home' });
  });
});
