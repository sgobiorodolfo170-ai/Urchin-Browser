import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PhoneLinkSession } from '@urchin/ipc-contract';
import { PhoneLinkDialog } from '../../src/renderer/phone-link/PhoneLinkDialog';

const session: PhoneLinkSession = {
  running: true,
  url: 'http://192.168.1.8:45678/?t=token',
  qrDataUrl: 'data:image/png;base64,cXI=',
  connected: false,
  received: [{ id: 'r1', name: '照片.jpg', size: 2048, receivedAt: 1 }],
  offered: [{ id: 'o1', name: '报告.pdf', size: 1024 }],
};

function installUrchin(invoke: ReturnType<typeof vi.fn>): {
  emit: (channel: string, payload: unknown) => void;
} {
  let listener: ((payload: unknown) => void) | null = null;
  Object.defineProperty(window, 'urchin', {
    configurable: true,
    value: {
      invoke,
      on: (channel: string, callback: (payload: unknown) => void) => {
        if (channel === 'phone-link:changed') listener = callback;
        return () => undefined;
      },
    },
  });
  return {
    emit: (channel, payload) => {
      if (channel === 'phone-link:changed') listener?.(payload);
    },
  };
}

describe('PhoneLinkDialog', () => {
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invoke = vi.fn((channel: string) => {
      if (channel === 'phone-link.start') return Promise.resolve(session);
      if (channel === 'phone-link.stop') return Promise.resolve({ ok: true });
      if (channel === 'phone-link.pickFiles')
        return Promise.resolve({ offered: [...session.offered] });
      if (channel === 'phone-link.fileAction') return Promise.resolve(session);
      return Promise.resolve({});
    });
  });

  it('starts the LAN service and renders the QR code with both file lists', async () => {
    installUrchin(invoke);
    render(<PhoneLinkDialog open onClose={vi.fn()} />);

    expect(await screen.findByAltText('手机互传二维码')).toHaveAttribute('src', session.qrDataUrl);
    expect(screen.getByText(session.url!)).toBeInTheDocument();
    expect(screen.getByText('报告.pdf')).toBeInTheDocument();
    expect(screen.getByText('照片.jpg')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('phone-link.start', {});
  });

  it('reflects connection changes pushed from the main process', async () => {
    const events = installUrchin(invoke);
    render(<PhoneLinkDialog open onClose={vi.fn()} />);
    await screen.findByAltText('手机互传二维码');
    expect(screen.getByText('等待连接')).toBeInTheDocument();

    events.emit('phone-link:changed', {
      ...session,
      connected: true,
      deviceName: 'Android',
    });

    expect(await screen.findByText(/已连接 · Android/)).toBeInTheDocument();
  });

  it('picks files to send and removes them through the main process', async () => {
    installUrchin(invoke);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<PhoneLinkDialog open onClose={vi.fn()} />);
    await screen.findByAltText('手机互传二维码');

    fireEvent.click(screen.getByRole('button', { name: '选择文件' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('phone-link.pickFiles', {}));

    fireEvent.click(screen.getByLabelText('移除 报告.pdf'));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('phone-link.fileAction', {
        direction: 'offered',
        id: 'o1',
        action: 'remove',
      }),
    );
  });

  it('stops the service when the dialog closes', async () => {
    installUrchin(invoke);
    const onClose = vi.fn();
    const { rerender } = render(<PhoneLinkDialog open onClose={onClose} />);
    await screen.findByAltText('手机互传二维码');

    rerender(<PhoneLinkDialog open={false} onClose={onClose} />);

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('phone-link.stop', {}));
  });

  it('shows a readable message when the service fails to start', async () => {
    invoke.mockImplementation((channel: string) =>
      channel === 'phone-link.start'
        ? Promise.reject(new Error('[INTERNAL] 分区维护服务未初始化'))
        : Promise.resolve({}),
    );
    installUrchin(invoke);
    render(<PhoneLinkDialog open onClose={vi.fn()} />);

    expect(await screen.findByText('分区维护服务未初始化')).toBeInTheDocument();
  });
});
