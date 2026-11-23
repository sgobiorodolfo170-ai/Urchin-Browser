import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureWindowSnapshot,
  type CaptureWindowSnapshotOptions,
} from '../../src/renderer/workspaces/window-snapshot';

class DecodedImage {
  naturalWidth = 1920;
  naturalHeight = 1080;
  onload: (() => void) | null = null;

  set src(_value: string) {
    this.onload?.();
  }
}

const RIGHT_PANE: CaptureWindowSnapshotOptions = {
  windowId: 1,
  activeTabId: 3,
  contentRect: { x: 500, y: 50, width: 400, height: 450 },
  obscuredRect: { x: 48, y: 50, width: 400, height: 450 },
  viewportWidth: 960,
};

function mockCapture() {
  const invoke = vi.fn().mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,test' });
  vi.stubGlobal('urchin', { invoke });
  vi.stubGlobal('Image', DecodedImage);
  const context = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('masked-image');
  return { invoke, context, encode };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('focused workspace snapshot', () => {
  it('masks the left pane and scales the right page from CSS pixels to JPEG pixels', async () => {
    const { invoke, context } = mockCapture();

    await expect(captureWindowSnapshot({ ...RIGHT_PANE, viewportWidth: 1200 })).resolves.toBe(
      'masked-image',
    );
    expect(invoke).toHaveBeenCalledWith('tab.captureThumbnail', { tabId: 3 });
    expect(context.fillRect).toHaveBeenCalledWith(38, 40, 321, 360);
    expect(context.drawImage).toHaveBeenNthCalledWith(
      2,
      expect.any(DecodedImage),
      400,
      40,
      320,
      360,
    );
  });

  it('keeps the focused internal page in the shell capture with the other pane covered', async () => {
    const { invoke, context } = mockCapture();

    await expect(captureWindowSnapshot({ ...RIGHT_PANE, activeTabId: null })).resolves.toBe(
      'masked-image',
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('window.captureUi', { windowId: 1 });
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    expect(context.fillRect).toHaveBeenCalledWith(48, 50, 400, 450);
  });

  it('returns no image when the web page capture fails', async () => {
    const { invoke, encode } = mockCapture();
    invoke.mockResolvedValueOnce({ dataUrl: 'data:image/jpeg;base64,test' });
    invoke.mockResolvedValueOnce({ dataUrl: null });

    await expect(captureWindowSnapshot(RIGHT_PANE)).resolves.toBeNull();
    expect(encode).not.toHaveBeenCalled();
  });
});
