/**
 * 图片编辑器组件测试
 *
 * canvas 2D / createImageBitmap 在 jsdom 下不可用，故把 render 模块整体 mock，
 * 只验证组件的**状态与 IPC 行为**：载入、撤销重做、旋转、覆盖保存二次确认、
 * 另存为调用参数、超限拒绝、未保存退出确认。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

// render 模块整体 mock（jsdom 无 canvas 2D）
vi.mock('../../src/renderer/files/image-editor/render', () => ({
  bitmapToBuffer: (bitmap: { width: number; height: number }) => ({
    width: bitmap.width,
    height: bitmap.height,
    data: new Uint8ClampedArray(bitmap.width * bitmap.height * 4),
  }),
  renderEdit: vi.fn(),
  renderOriginal: vi.fn(),
  canvasToBase64: vi.fn(() => Promise.resolve('RURJVA==')),
}));

import { ImageEditor } from '../../src/renderer/files/image-editor/ImageEditor';
import { renderEdit } from '../../src/renderer/files/image-editor/render';

const mockInvoke = vi.fn();

/** createImageBitmap 桩：返回指定尺寸。 */
function stubBitmap(width: number, height: number): void {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width, height, close: () => undefined })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  mockInvoke.mockReset();
  Object.defineProperty(window, 'urchin', {
    value: { invoke: mockInvoke, platform: 'win32', versions: { electron: '32.0.0' } },
    writable: true,
    configurable: true,
  });
  stubBitmap(200, 100);
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === 'file.image.read') {
      return Promise.resolve({ base64: 'AQID', mimeType: 'image/png', size: 3 });
    }
    if (channel === 'file.image.saveAs') return Promise.resolve({ path: 'C:\\pics\\a-edited.png' });
    if (channel === 'file.image.write') return Promise.resolve({ bytesWritten: 3 });
    return Promise.reject(new Error(`unexpected channel ${channel}`));
  });
});

describe('ImageEditor · 载入', () => {
  it('should read image bytes through the IPC channel', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.image.read', { path: 'C:\\pics\\a.png' });
    });
    await screen.findByLabelText('向右旋转');
  });

  it('should refuse to edit oversized images', async () => {
    stubBitmap(20_000, 20_000);
    render(
      <ImageEditor path={'C:\\pics\\huge.png'} fileName="huge.png" onExit={() => undefined} />,
    );

    expect(await screen.findByText(/图片尺寸过大/)).toBeDefined();
  });

  it('should surface read failures and offer a way back', async () => {
    mockInvoke.mockImplementation(() => Promise.reject(new Error('boom')));
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);

    expect(await screen.findByText(/无法编辑此图片/)).toBeDefined();
    expect(screen.getByText('返回查看')).toBeDefined();
  });
});

describe('ImageEditor · 撤销重做', () => {
  it('should enable undo after an edit and restore state on undo', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    const undoButton = screen.getByLabelText('撤销');
    expect(undoButton).toBeDisabled();

    fireEvent.click(screen.getByLabelText('向右旋转'));
    expect(undoButton).not.toBeDisabled();

    fireEvent.click(undoButton);
    expect(screen.getByLabelText('重做')).not.toBeDisabled();
  });
});

describe('ImageEditor · 保存', () => {
  it('should keep overwrite disabled until something changed', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    expect(screen.getByLabelText('保存')).toBeDisabled();
  });

  it('should require confirmation before overwriting the original file', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    fireEvent.click(screen.getByLabelText('向右旋转'));
    fireEvent.click(screen.getByLabelText('保存'));

    expect(await screen.findByText('覆盖原图')).toBeDefined();
    expect(mockInvoke).not.toHaveBeenCalledWith('file.image.write', expect.anything());

    fireEvent.click(screen.getByText('覆盖保存'));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.image.write', {
        path: 'C:\\pics\\a.png',
        base64: 'RURJVA==',
      });
    });
  });

  it('should save-as with an edited default name in the original directory', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    fireEvent.click(screen.getByLabelText('另存为'));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.image.saveAs', {
        base64: 'RURJVA==',
        defaultName: 'a-edited.png',
        defaultDir: 'C:\\pics',
        format: 'png',
      });
    });
  });
});

describe('ImageEditor · 裁剪与缩放', () => {
  it('should arm a fixed crop ratio when its preset is clicked', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    const square = screen.getByLabelText('比例 1:1');
    expect(square).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(square);
    expect(screen.getByLabelText('比例 1:1')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('比例 自由')).toHaveAttribute('aria-pressed', 'false');
  });

  it('should scale by explicit width and height, then restore', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');
    expect(screen.getByText('当前输出：200×100')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('目标宽度'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('目标高度'), { target: { value: '50' } });
    fireEvent.click(screen.getByText('应用'));
    expect(await screen.findByText('当前输出：100×50')).toBeInTheDocument();

    fireEvent.click(screen.getByText('还原原始尺寸'));
    expect(await screen.findByText('当前输出：200×100')).toBeInTheDocument();
  });

  it('should scale by percentage slider', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');

    fireEvent.change(screen.getByLabelText('缩放比例'), { target: { value: '50' } });
    expect(await screen.findByText('当前输出：100×50')).toBeInTheDocument();
  });

  it('should draw the crop draft as a selection frame', async () => {
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={() => undefined} />);
    await screen.findByLabelText('向右旋转');
    fireEvent.click(screen.getByLabelText('比例 自由'));

    const canvas = document.querySelector('canvas')!;
    // jsdom 无布局：给画布确定尺寸，归一化坐标才有意义
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 10 });
    fireEvent.pointerMove(canvas, { clientX: 120, clientY: 60 });

    // 裁剪草稿以选区语义渲染（压暗框外 + 内缩描边），而非普通标注矩形
    expect(vi.mocked(renderEdit)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.arrayContaining([expect.objectContaining({ kind: 'rect', selection: true })]),
    );
  });
});

describe('ImageEditor · 退出', () => {
  it('should exit directly when nothing changed', async () => {
    const onExit = vi.fn();
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={onExit} />);
    await screen.findByLabelText('完成');

    fireEvent.click(screen.getByLabelText('完成'));
    expect(onExit).toHaveBeenCalled();
  });

  it('should confirm before discarding unsaved edits', async () => {
    const onExit = vi.fn();
    render(<ImageEditor path={'C:\\pics\\a.png'} fileName="a.png" onExit={onExit} />);
    await screen.findByLabelText('向右旋转');

    fireEvent.click(screen.getByLabelText('向右旋转'));
    fireEvent.click(screen.getByLabelText('完成'));

    expect(await screen.findByText('放弃未保存的修改')).toBeDefined();
    expect(onExit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('放弃修改并退出'));
    expect(onExit).toHaveBeenCalled();
  });
});
