import { readFile, stat } from 'node:fs/promises';
import { dialog, nativeImage, type BrowserWindow } from 'electron';
import { IpcError, IpcErrorCode, WORKSPACE_ICON_MAX_LENGTH } from '@urchin/ipc-contract';
import { sniffImageMime } from '../favicons/favicon-service';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const ICON_SIZE = 128;

interface WorkspaceImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(size: { width: number; height: number }): WorkspaceImage;
  toPNG(): Buffer;
}

export interface WorkspaceIconDeps {
  readonly showOpenDialog: (
    parentWindow: BrowserWindow | null,
    options: Electron.OpenDialogOptions,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>;
  readonly stat: (path: string) => Promise<{ isFile(): boolean; size: number }>;
  readonly readFile: (path: string) => Promise<Buffer>;
  readonly createFromBuffer: (buffer: Buffer) => WorkspaceImage;
}

const defaultDeps: WorkspaceIconDeps = {
  showOpenDialog: (parentWindow, options) =>
    parentWindow ? dialog.showOpenDialog(parentWindow, options) : dialog.showOpenDialog(options),
  stat,
  readFile,
  createFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
};

function invalidIcon(message: string): never {
  throw new IpcError(IpcErrorCode.VALIDATION, message, { channel: 'workspace.icon.select' });
}

export async function selectWorkspaceIcon(
  parentWindow: BrowserWindow | null,
  deps: WorkspaceIconDeps = defaultDeps,
): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: '选择工作区图标',
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico'] }],
    properties: ['openFile'],
  };
  const result = await deps.showOpenDialog(parentWindow, options);
  if (result.canceled || result.filePaths.length === 0) return null;

  const filePath = result.filePaths[0]!;
  let buffer: Buffer;
  try {
    const info = await deps.stat(filePath);
    if (!info.isFile()) invalidIcon('请选择图片文件');
    if (info.size > MAX_FILE_BYTES) invalidIcon('图片不能超过 2MB');
    buffer = await deps.readFile(filePath);
  } catch (error) {
    if (error instanceof IpcError) throw error;
    invalidIcon('无法读取所选图片');
  }
  if (buffer.length > MAX_FILE_BYTES) invalidIcon('图片不能超过 2MB');
  if (!sniffImageMime(new Uint8Array(buffer))) {
    invalidIcon('仅支持 PNG、JPEG、WebP、GIF 或 ICO 图片');
  }

  const image = deps.createFromBuffer(buffer);
  if (image.isEmpty()) invalidIcon('图片内容无效');
  const { width, height } = image.getSize();
  if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    invalidIcon('图片尺寸无效或超过 4096×4096');
  }

  const scale = Math.min(1, ICON_SIZE / Math.max(width, height));
  const resized =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        })
      : image;
  const icon = `data:image/png;base64,${resized.toPNG().toString('base64')}`;
  if (icon.length > WORKSPACE_ICON_MAX_LENGTH) invalidIcon('图片处理后仍然过大');
  return icon;
}
