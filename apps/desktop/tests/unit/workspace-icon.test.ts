import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  createFromBuffer: vi.fn(),
  stat: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock('electron', () => ({
  dialog: { showOpenDialog: mocks.showOpenDialog },
  nativeImage: { createFromBuffer: mocks.createFromBuffer },
}));

import {
  selectWorkspaceIcon,
  type WorkspaceIconDeps,
} from '../../src/main/workspaces/workspace-icon';

const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function image(width = 256, height = 128) {
  const normalized = { toPNG: vi.fn(() => Buffer.from('normalized-png')) };
  return {
    normalized,
    value: {
      isEmpty: vi.fn(() => false),
      getSize: vi.fn(() => ({ width, height })),
      resize: vi.fn(() => normalized),
      toPNG: vi.fn(() => Buffer.from('normalized-png')),
    },
  };
}

function select(overrides: Partial<WorkspaceIconDeps> = {}) {
  return selectWorkspaceIcon(null, {
    showOpenDialog: mocks.showOpenDialog,
    stat: mocks.stat,
    readFile: mocks.readFile,
    createFromBuffer: mocks.createFromBuffer,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/tmp/icon.png'] });
  mocks.stat.mockResolvedValue({ isFile: () => true, size: pngHeader.length });
  mocks.readFile.mockResolvedValue(pngHeader);
  mocks.createFromBuffer.mockReturnValue(image().value);
});

describe('selectWorkspaceIcon', () => {
  it('returns null when the file dialog is cancelled', async () => {
    mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });

    await expect(select()).resolves.toBeNull();
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('normalizes the selected image to a 128px PNG data URL', async () => {
    const fixture = image();
    mocks.createFromBuffer.mockReturnValue(fixture.value);

    const result = await select();
    expect(result).toBe('data:image/png;base64,bm9ybWFsaXplZC1wbmc=');
    expect(fixture.value.resize).toHaveBeenCalledWith({ width: 128, height: 64 });
    expect(mocks.showOpenDialog).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ properties: ['openFile'] }),
    );
  });

  it('rejects files larger than 2MB before reading them', async () => {
    mocks.stat.mockResolvedValue({ isFile: () => true, size: 2 * 1024 * 1024 + 1 });

    await expect(select()).rejects.toThrow('图片不能超过 2MB');
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('rejects unsupported or disguised image content', async () => {
    mocks.readFile.mockResolvedValue(Buffer.from('<svg></svg>'));

    await expect(select()).rejects.toThrow('仅支持 PNG');
    expect(mocks.createFromBuffer).not.toHaveBeenCalled();
  });

  it('rejects invalid or excessive image dimensions', async () => {
    mocks.createFromBuffer.mockReturnValue(image(5000, 100).value);

    await expect(select()).rejects.toThrow('图片尺寸无效');
  });
});
