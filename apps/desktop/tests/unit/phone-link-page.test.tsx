import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PhoneLinkSession } from '@urchin/ipc-contract';
import { PhoneLinkPage, collectDroppedPaths } from '../../src/renderer/phone-link/PhoneLinkPage';
import { TRANSIT_DRAG_MIME } from '../../src/renderer/transit/types';

const session: PhoneLinkSession = {
  running: true,
  url: 'http://192.168.1.8:45678/?t=token',
  qrDataUrl: 'data:image/png;base64,cXI=',
  connected: false,
  received: [{ id: 'r1', name: '照片.jpg', size: 2048, receivedAt: 1 }],
  offered: [{ id: 'o1', name: '报告.pdf', size: 1024 }],
};

function fakeDataTransfer(input: { files?: File[]; data?: Record<string, string> }): DataTransfer {
  const data = input.data ?? {};
  return {
    files: input.files ?? [],
    types: Object.keys(data),
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer;
}

function installUrchin(invoke: ReturnType<typeof vi.fn>): {
  emit: (payload: unknown) => void;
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
      pathForFile: (file: File) => `/tmp/${file.name}`,
    },
  });
  return { emit: (payload) => listener?.(payload) };
}

describe('collectDroppedPaths', () => {
  it('collects OS files and transit file items, ignoring text-only transit items', () => {
    installUrchin(vi.fn());
    const dt = fakeDataTransfer({
      files: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')],
      data: {
        [TRANSIT_DRAG_MIME]: JSON.stringify({
          id: 't1',
          kind: 'file',
          title: 'c.txt',
          addedAt: 1,
          filePath: 'C:\\tmp\\c.txt',
        }),
      },
    });
    expect(collectDroppedPaths(dt).sort()).toEqual(['/tmp/a.txt', '/tmp/b.txt', 'C:\\tmp\\c.txt']);

    const textOnly = fakeDataTransfer({
      data: {
        [TRANSIT_DRAG_MIME]: JSON.stringify({
          id: 't2',
          kind: 'text',
          title: '一段文字',
          addedAt: 1,
          text: 'hello',
        }),
      },
    });
    expect(collectDroppedPaths(textOnly)).toEqual([]);
  });
});

describe('PhoneLinkPage', () => {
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
    render(<PhoneLinkPage />);

    expect(await screen.findByAltText('手机互传二维码')).toHaveAttribute('src', session.qrDataUrl);
    expect(screen.getByText(session.url!)).toBeInTheDocument();
    expect(screen.getByText('报告.pdf')).toBeInTheDocument();
    expect(screen.getByText('照片.jpg')).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith('phone-link.start', {});
  });

  it('reflects connection changes pushed from the main process', async () => {
    const events = installUrchin(invoke);
    render(<PhoneLinkPage />);
    await screen.findByAltText('手机互传二维码');
    expect(screen.getByText('等待连接')).toBeInTheDocument();

    events.emit({ ...session, connected: true, deviceName: 'Android' });

    expect(await screen.findByText(/已连接 · Android/)).toBeInTheDocument();
  });

  it('sends chosen and dropped files through the main process', async () => {
    installUrchin(invoke);
    render(<PhoneLinkPage />);
    await screen.findByAltText('手机互传二维码');

    fireEvent.click(screen.getByRole('button', { name: '选择文件' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('phone-link.pickFiles', {}));

    const dropzone = document.querySelector('[data-phone-dropzone]')!;
    fireEvent.drop(dropzone, {
      dataTransfer: fakeDataTransfer({
        data: {
          [TRANSIT_DRAG_MIME]: JSON.stringify({
            id: 't1',
            kind: 'file',
            title: 'd.txt',
            addedAt: 1,
            filePath: 'C:\\tmp\\d.txt',
          }),
        },
      }),
    });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('phone-link.pickFiles', {
        paths: ['C:\\tmp\\d.txt'],
      }),
    );
  });

  it('removes offered files after confirmation', async () => {
    installUrchin(invoke);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<PhoneLinkPage />);
    await screen.findByAltText('手机互传二维码');

    fireEvent.click(screen.getByLabelText('移除 报告.pdf'));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('phone-link.fileAction', {
        direction: 'offered',
        id: 'o1',
        action: 'remove',
      }),
    );
  });

  it('can disconnect the service without leaving the page', async () => {
    installUrchin(invoke);
    render(<PhoneLinkPage />);
    await screen.findByAltText('手机互传二维码');

    fireEvent.click(screen.getByRole('button', { name: '断开' }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('phone-link.stop', {}));
  });

  it('shows a readable message when the service fails to start', async () => {
    invoke.mockImplementation((channel: string) =>
      channel === 'phone-link.start'
        ? Promise.reject(new Error('[INTERNAL] 端口被占用'))
        : Promise.resolve({}),
    );
    installUrchin(invoke);
    render(<PhoneLinkPage />);

    expect(await screen.findByText('端口被占用')).toBeInTheDocument();
  });
});
