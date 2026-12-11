/**
 * 本地文件查看器 / 文件夹浏览器（FileViewer）组件测试
 *
 * 覆盖：
 * 纯函数：
 * 1. extractViewerPath / getViewerParams：URL path/dir 参数提取
 * 2. fileResourceUrl：file-resource URL 构造（编码）
 * 3. dirname / parentDir：路径目录/上一级（含盘符根边界）
 * 4. formatBytes / formatJsonContent
 * 组件（文件查看 ?path=）：
 * 5. txt / md / json 文本渲染（回归）
 * 6. image → <img>（src = file-resource 编码 URL）；video → <video>；pdf → <iframe>
 * 7. 同类型序列：上/下一个仅在同 kind 间切换 + n/total + 方向键导航
 * 8. 文件过大 / stat 失败分支
 * 组件（目录浏览 ?dir=）：
 * 9. 资源管理器式列表：面包屑、列头排序、单击选择 / 双击打开、空目录、加载失败
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import {
  clampImagePan,
  clampImageZoom,
  extractViewerPath,
  fileResourceUrl,
  FileViewer,
  formatBytes,
  formatJsonContent,
  getViewerParams,
  parentDir,
  pathTrail,
  dirname,
} from '../../src/renderer/files/FileViewer';
import { HEAD_PREVIEW_BYTES, planTextRender } from '../../src/renderer/files/read-plan';
import { setEditGuardSession } from '../../src/renderer/lib/edit-guard';
import { AudioPlayerProvider } from '../../src/renderer/player/audio-player';

// 编辑器组件以桩替换（Tiptap 已退役 GF4；PlainTextEditor 桩覆盖所有文本编辑）。
vi.mock('../../src/renderer/files/editor/PlainTextEditor', () => ({
  PlainTextEditor: (props: { initialContent: string; onChange: (v: string) => void }) => (
    <textarea
      data-testid="plain-editor-stub"
      defaultValue={props.initialContent}
      onChange={(e) => props.onChange(e.target.value)}
    />
  ),
}));

const mockInvoke = vi.fn();
beforeEach(() => {
  mockInvoke.mockReset();
  Object.defineProperty(window, 'urchin', {
    value: { invoke: mockInvoke, platform: 'win32', versions: { electron: '32.0.0' } },
    writable: true,
    configurable: true,
  });
});

// ── 测试辅助：解析图片 transform 内联样式（p → p*scale + translate） ──

/** 解析缩放倍率。 */
function scaleOf(el: HTMLElement): number {
  return parseFloat(/scale\(([^)]+)\)/.exec(el.style.transform)?.[1] ?? '0');
}

/** 解析平移量（px）。 */
function translateOf(el: HTMLElement): { x: number; y: number } {
  const m = /translate\(([^,]+), ([^)]+)\)/.exec(el.style.transform);
  return { x: parseFloat(m?.[1] ?? '0'), y: parseFloat(m?.[2] ?? '0') };
}

// ── 纯函数测试 ──

describe('extractViewerPath / getViewerParams', () => {
  it('should extract path from viewer URL', () => {
    expect(extractViewerPath('urchin://file-viewer/?path=C%3A%5Cdocs%5Cnotes.txt')).toBe(
      'C:\\docs\\notes.txt',
    );
  });

  it('should extract dir from viewer URL', () => {
    expect(getViewerParams('urchin://file-viewer/?dir=C%3A%5CPictures')).toEqual({
      path: null,
      dir: 'C:\\Pictures',
    });
  });

  it('should return null for non-viewer URL', () => {
    expect(extractViewerPath('urchin://settings')).toBeNull();
    expect(getViewerParams('not a url at all')).toEqual({ path: null, dir: null });
  });
});

describe('fileResourceUrl', () => {
  it('should build encoded file-resource URL with access token', () => {
    expect(fileResourceUrl('C:\\壁纸\\a.mp4', 'tok en')).toBe(
      'urchin://file-resource/C%3A%5C%E5%A3%81%E7%BA%B8%5Ca.mp4?token=tok%20en',
    );
  });
});

describe('dirname / parentDir / pathTrail', () => {
  it('should return containing directory', () => {
    expect(dirname('C:\\docs\\notes.txt')).toBe('C:\\docs');
    expect(dirname('C:/docs/a.pdf')).toBe('C:/docs');
  });

  it('should return path unchanged when no separator', () => {
    expect(dirname('notes.txt')).toBe('notes.txt');
  });

  it('should return null for drive root parent', () => {
    expect(parentDir('C:\\Users')).toBeNull();
    expect(parentDir('C:\\')).toBeNull();
  });

  it('should return parent directory', () => {
    expect(parentDir('C:\\Users\\a')).toBe('C:\\Users');
  });

  it('should build breadcrumb segments from drive root', () => {
    expect(pathTrail('C:\\Users\\a')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'a', path: 'C:\\Users\\a' },
    ]);
  });

  it('should handle drive root, mixed separators and trailing separator', () => {
    expect(pathTrail('C:\\')).toEqual([{ label: 'C:', path: 'C:\\' }]);
    expect(pathTrail('C:/Pictures/')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Pictures', path: 'C:\\Pictures' },
    ]);
    expect(pathTrail('')).toEqual([]);
  });
});

describe('formatBytes', () => {
  it('should format bytes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.00 KB');
  });
});

describe('formatJsonContent', () => {
  it('should pretty-print valid JSON, keep invalid', () => {
    expect(formatJsonContent('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(formatJsonContent('nope')).toBe('nope');
  });
});

describe('clampImageZoom', () => {
  it('should clamp zoom into the allowed range', () => {
    expect(clampImageZoom(1)).toBe(1);
    expect(clampImageZoom(0.01)).toBe(0.25);
    expect(clampImageZoom(100)).toBe(8);
    expect(clampImageZoom(Number.NaN)).toBe(1);
  });
});

describe('clampImagePan', () => {
  it('should keep image centered when not zoomed in', () => {
    expect(clampImagePan({ x: 100, y: -100 }, 1, 800, 600)).toEqual({ x: 0, y: 0 });
    expect(clampImagePan({ x: 100, y: -100 }, 0.5, 800, 600)).toEqual({ x: 0, y: 0 });
  });

  it('should clamp pan to the scaled overflow bounds', () => {
    // 2x：横向溢出 800、纵向溢出 600 → 最大平移 ±400 / ±300
    expect(clampImagePan({ x: 1000, y: -1000 }, 2, 800, 600)).toEqual({ x: 400, y: -300 });
    // 范围内保持原值
    expect(clampImagePan({ x: 50, y: -50 }, 2, 800, 600)).toEqual({ x: 50, y: -50 });
  });
});

describe('planTextRender', () => {
  const MB = 1024 * 1024;

  it('should keep native render within per-kind full threshold', () => {
    expect(planTextRender('text', 5 * MB)).toEqual({ maxBytes: 5 * MB, renderAs: 'text' });
    expect(planTextRender('json', 5 * MB)).toEqual({ maxBytes: 5 * MB, renderAs: 'json' });
    expect(planTextRender('markdown', 2 * MB)).toEqual({ maxBytes: 2 * MB, renderAs: 'markdown' });
  });

  it('should degrade to head plain-text beyond threshold (constant cost)', () => {
    expect(planTextRender('text', 5 * MB + 1)).toEqual({
      maxBytes: HEAD_PREVIEW_BYTES,
      renderAs: 'text',
    });
    expect(planTextRender('json', 6 * MB)).toEqual({
      maxBytes: HEAD_PREVIEW_BYTES,
      renderAs: 'text',
    });
    // markdown 阈值更严（2MB）：2MB+1 即降级
    expect(planTextRender('markdown', 2 * MB + 1)).toEqual({
      maxBytes: HEAD_PREVIEW_BYTES,
      renderAs: 'text',
    });
    // 500MB 日志同样只读头部
    expect(planTextRender('text', 500 * MB).maxBytes).toBe(HEAD_PREVIEW_BYTES);
  });
});

// ── 组件测试 · 文件查看模式 ──

/** 基础文件查看 mock：stat + 可选的 dir（序列）。 */
function mockFileViewLoad(overrides: {
  stat?: Partial<{ name: string; size: number; kind: string }>;
  dirEntries?: unknown[];
  readContent?: string;
}): void {
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === 'file.resourceToken') {
      return Promise.resolve({ token: 'test-token' });
    }
    if (channel === 'file.stat') {
      return Promise.resolve({
        name: 'a.png',
        size: 1000,
        ext: 'png',
        kind: 'image',
        ...(overrides.stat ?? {}),
      });
    }
    if (channel === 'file.dir') {
      return Promise.resolve({ entries: overrides.dirEntries ?? [] });
    }
    if (channel === 'file.read') {
      const content = overrides.readContent ?? 'content';
      return Promise.resolve({
        content,
        truncated: false,
        totalSize: content.length,
        readBytes: content.length,
      });
    }
    return Promise.reject(new Error(`unexpected channel ${channel}`));
  });
}

describe('FileViewer · 文件查看', () => {
  it('should render txt content as plain text', async () => {
    mockFileViewLoad({
      stat: { name: 'notes.txt', size: 100, kind: 'text' },
      readContent: 'hello urchin',
    });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cnotes.txt" />);

    await waitFor(() => {
      expect(screen.getByText('notes.txt')).toBeDefined();
      expect(screen.getByText('hello urchin')).toBeDefined();
    });
  });

  it('should strip raw HTML from markdown output', async () => {
    mockFileViewLoad({
      stat: { name: 'readme.md', size: 200, kind: 'markdown' },
      readContent: '# Title\n<script>alert(1)</script>\nplain',
    });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Creadme.md" />);

    await waitFor(() => {
      const heading = document.querySelector('.prose-viewer h1');
      expect(heading?.textContent).toBe('Title');
    });
    expect(document.querySelector('.prose-viewer script')).toBeNull();
    expect(document.querySelector('.prose-viewer')?.textContent).toContain('plain');
  });

  it('should render image with file-resource src', async () => {
    mockFileViewLoad({ stat: { name: 'a.png', kind: 'image' } });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5C%E5%A3%81%E7%BA%B8%5Ca.png" />);

    await waitFor(() => {
      const img = document.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toBe(
        'urchin://file-resource/C%3A%5C%E5%A3%81%E7%BA%B8%5Ca.png?token=test-token',
      );
    });
    // 图片不读内容
    expect(mockInvoke).not.toHaveBeenCalledWith('file.read', expect.anything());
  });

  it('should show image dimensions after file size in the title bar', async () => {
    mockFileViewLoad({ stat: { name: 'a.png', kind: 'image' } });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Ca.png" />);
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());

    // jsdom 不做图片解码：手动注入 naturalWidth/Height 后触发 load
    const img = document.querySelector('img')!;
    Object.defineProperty(img, 'naturalWidth', { value: 1920, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 1080, configurable: true });
    fireEvent.load(img);

    expect(await screen.findByText('1920 × 1080')).toBeDefined();
  });

  it('should render video with controls', async () => {
    mockFileViewLoad({ stat: { name: 'a.mp4', kind: 'video' } });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Ca.mp4" />);

    await waitFor(() => {
      const video = document.querySelector('video');
      expect(video).not.toBeNull();
      expect(video?.getAttribute('controls')).not.toBeNull();
      expect(video?.getAttribute('src')).toContain('urchin://file-resource/');
    });
  });

  it('should render the audio page bound to the global player', async () => {
    mockFileViewLoad({ stat: { name: 'a.mp3', kind: 'audio' } });

    render(
      <AudioPlayerProvider>
        <FileViewer url="urchin://file-viewer/?path=C%3A%5Cmusic%5Ca.mp3" />
      </AudioPlayerProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('播放')).toBeDefined();
    });
    expect(screen.getByLabelText('音量')).toBeDefined();
    expect(screen.getByLabelText('播放进度')).toBeDefined();
  });

  it('should render pdf in iframe', async () => {
    mockFileViewLoad({ stat: { name: 'a.pdf', kind: 'pdf' } });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Ca.pdf" />);

    await waitFor(() => {
      const iframe = document.querySelector('iframe');
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute('src')).toContain('urchin://file-resource/');
    });
  });

  it('should navigate across all previewable files in the directory (any type)', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'b.png', kind: 'image' },
      dirEntries: [
        { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
        { name: 'movie.mp4', path: 'C:\\pics\\movie.mp4', kind: 'video', isDir: false, size: 2 },
        { name: 'b.png', path: 'C:\\pics\\b.png', kind: 'image', isDir: false, size: 3 },
        { name: 'notes.txt', path: 'C:\\pics\\notes.txt', kind: 'text', isDir: false, size: 4 },
        { name: 'setup.exe', path: 'C:\\pics\\setup.exe', kind: 'binary', isDir: false, size: 5 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Cb.png" onNavigate={onNavigate} />,
    );

    await waitFor(() => {
      // 同目录全部可预览文件（视频/图片/文本，exe 不支持预览除外），当前 b.png 是第 3 个
      expect(screen.getByText('3/4')).toBeDefined();
    });

    // 下一个 → notes.txt（跨类型自由切换，跳过 exe 二进制）
    fireEvent.click(screen.getByLabelText('下一个'));
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\notes.txt'),
    );

    // 上一个 → movie.mp4
    fireEvent.click(screen.getByLabelText('上一个'));
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\movie.mp4'),
    );
  });

  it('should zoom image via wheel instead of navigating', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'b.png', kind: 'image' },
      dirEntries: [
        { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
        { name: 'b.png', path: 'C:\\pics\\b.png', kind: 'image', isDir: false, size: 3 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Cb.png" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(screen.getByText('2/2')).toBeDefined();
      expect(document.querySelector('img')).not.toBeNull();
    });

    const img = document.querySelector('img')!;
    expect(scaleOf(img)).toBe(1);

    // 滚轮向上 → 放大；滚轮向下 → 缩小（不切换文件）
    fireEvent.wheel(window, { deltaY: -100 });
    const zoomedIn = scaleOf(img);
    expect(zoomedIn).toBeGreaterThan(1);
    fireEvent.wheel(window, { deltaY: 100 });
    expect(scaleOf(img)).toBeCloseTo(1, 5);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('should anchor wheel zoom at cursor and drag-pan the zoomed image', async () => {
    mockFileViewLoad({ stat: { name: 'a.png', kind: 'image' } });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Ca.png" />);
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());

    const img = document.querySelector('img')!;
    const canvas = img.parentElement!;
    // jsdom 无布局：给画布一个确定尺寸用于锚点/边界计算
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // 在中心右侧滚轮放大 → 图片向左平移，光标下的图像点保持不动
    fireEvent.wheel(window, { deltaY: -100, clientX: 500, clientY: 300 });
    expect(scaleOf(img)).toBeGreaterThan(1);
    const panAfterZoom = translateOf(img);
    expect(panAfterZoom.x).toBeLessThan(0);

    // 放大后光标为手型；按住左键拖动 → 抓取态并平移图片
    expect(canvas.className).toContain('cursor-grab');
    fireEvent.mouseDown(canvas, { button: 0, clientX: 100, clientY: 100 });
    expect(canvas.className).toContain('cursor-grabbing');
    fireEvent.mouseMove(window, { clientX: 150, clientY: 120 });
    expect(translateOf(img).x).toBeCloseTo(panAfterZoom.x + 50, 3);
    expect(translateOf(img).y).toBeCloseTo(panAfterZoom.y + 20, 3);
    fireEvent.mouseUp(window, { button: 0 });
    expect(canvas.className).toContain('cursor-grab');
  });

  it('should navigate via mouse back/forward buttons on image', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'b.png', kind: 'image' },
      dirEntries: [
        { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
        { name: 'b.png', path: 'C:\\pics\\b.png', kind: 'image', isDir: false, size: 3 },
        { name: 'c.png', path: 'C:\\pics\\c.png', kind: 'image', isDir: false, size: 4 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Cb.png" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(screen.getByText('2/3')).toBeDefined();
    });

    // 鼠标后退键（button 3）→ 上一个
    fireEvent.mouseUp(window, { button: 3 });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\a.png'),
    );

    // 鼠标前进键（button 4）→ 下一个
    fireEvent.mouseUp(window, { button: 4 });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\c.png'),
    );
  });

  it('should render image title bar above the image with centered nav and edit at right', async () => {
    mockFileViewLoad({
      stat: { name: 'b.png', kind: 'image' },
      dirEntries: [
        { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
        { name: 'b.png', path: 'C:\\pics\\b.png', kind: 'image', isDir: false, size: 3 },
      ],
    });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Cb.png" />);
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());

    const editBtn = screen.getByRole('button', { name: '编辑图片' });
    const prevBtn = screen.getByLabelText('上一个');
    const nextBtn = screen.getByLabelText('下一个');
    // 编辑按钮 → 右单元格 → 标题栏（上/下一个与计数同处这条标题栏）
    const toolbar = editBtn.parentElement?.parentElement;
    expect(toolbar).not.toBeNull();
    expect(toolbar?.contains(prevBtn)).toBe(true);
    expect(toolbar?.contains(nextBtn)).toBe(true);
    expect(toolbar?.contains(screen.getByText('2/2'))).toBe(true);
    // 标题栏在图片上方（文档顺序先于 <img>），且不再重复渲染底部工具栏
    const img = document.querySelector('img')!;
    expect(toolbar!.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('b.png')).toHaveLength(1);
  });

  it('should keep wheel navigation for non-image non-scrollable content (video)', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'a.mp4', kind: 'video' },
      dirEntries: [
        { name: 'a.mp4', path: 'C:\\vids\\a.mp4', kind: 'video', isDir: false, size: 1 },
        { name: 'b.mp4', path: 'C:\\vids\\b.mp4', kind: 'video', isDir: false, size: 2 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cvids%5Ca.mp4" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(screen.getByText('1/2')).toBeDefined();
      expect(document.querySelector('video')).not.toBeNull();
    });

    // 非图片的不可滚动内容保留滚轮切换：向下 → 下一个
    fireEvent.wheel(window, { deltaY: 100 });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\vids\\b.mp4'),
    );
  });

  it('should NOT navigate via wheel for scrollable text content', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'a.md', kind: 'markdown' },
      readContent: '# Title',
      dirEntries: [
        { name: 'a.md', path: 'C:\\docs\\a.md', kind: 'markdown', isDir: false, size: 1 },
        { name: 'b.md', path: 'C:\\docs\\b.md', kind: 'markdown', isDir: false, size: 2 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cdocs%5Ca.md" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(document.querySelector('.prose-viewer h1')?.textContent).toBe('Title');
    });

    // 长文档保留滚轮滚动内容，不触发切换
    fireEvent.wheel(window, { deltaY: 100 });
    fireEvent.wheel(window, { deltaY: -100 });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('should seek video with left/right and adjust volume with up/down arrows', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'a.mp4', kind: 'video' },
      dirEntries: [
        { name: 'a.mp4', path: 'C:\\vids\\a.mp4', kind: 'video', isDir: false, size: 1 },
        { name: 'b.mp4', path: 'C:\\vids\\b.mp4', kind: 'video', isDir: false, size: 2 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cvids%5Ca.mp4" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(document.querySelector('video')).not.toBeNull();
    });

    const video = document.querySelector('video')!;
    video.currentTime = 30;
    video.volume = 0.5;

    // → 前进 10 秒；← 后退 10 秒（视频模式不触发文件切换）
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(video.currentTime).toBe(40);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(video.currentTime).toBe(30);
    expect(onNavigate).not.toHaveBeenCalled();

    // ↑ 音量 +0.02；↓ 音量 -0.02（每按键 2%）
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(video.volume).toBeCloseTo(0.52);
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(video.volume).toBeCloseTo(0.5);
    // 精简音量浮层同步展示（百分比文字）
    expect(document.body.textContent).toContain('50%');
  });

  it('should navigate via arrow keys', async () => {
    const onNavigate = vi.fn();
    mockFileViewLoad({
      stat: { name: 'b.png', kind: 'image' },
      dirEntries: [
        { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
        { name: 'b.png', path: 'C:\\pics\\b.png', kind: 'image', isDir: false, size: 3 },
      ],
    });

    render(
      <FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Cb.png" onNavigate={onNavigate} />,
    );
    await waitFor(() => {
      expect(screen.getByText('2/2')).toBeDefined();
    });

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\a.png'),
    );
  });

  it('should show truncation banner with plain-text head for oversized file', async () => {
    const TOTAL = 50 * 1024 * 1024;
    mockInvoke.mockImplementation((channel: string, req?: { maxBytes?: number }) => {
      if (channel === 'file.stat') {
        return Promise.resolve({ name: 'big.log', size: TOTAL, ext: 'log', kind: 'text' });
      }
      if (channel === 'file.read') {
        // 读取上限应为截断头部大小（而非全量阈值）——内存与渲染耗时均恒定
        expect(req?.maxBytes).toBe(HEAD_PREVIEW_BYTES);
        return Promise.resolve({
          content: 'head of the log',
          truncated: true,
          totalSize: TOTAL,
          readBytes: HEAD_PREVIEW_BYTES,
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cbig.log" />);

    await waitFor(() => {
      expect(screen.getByText(/文件较大（共 50\.0 MB）.*已显示前 2\.00 MB/)).toBeDefined();
      expect(screen.getByText('head of the log')).toBeDefined();
    });
  });

  it('should show truncation banner and plain-text head for above-threshold md', async () => {
    const TOTAL = 3 * 1024 * 1024;
    mockInvoke.mockImplementation((channel: string, req?: { maxBytes?: number }) => {
      if (channel === 'file.stat') {
        return Promise.resolve({ name: 'big.md', size: TOTAL, ext: 'md', kind: 'markdown' });
      }
      if (channel === 'file.read') {
        // md 超 2MB 阈值：只读头部且降级纯文本（marked 解析实测 ≈1.8s/MB，必须跳过）
        expect(req?.maxBytes).toBe(HEAD_PREVIEW_BYTES);
        return Promise.resolve({
          content: '# Title\nhead of md',
          truncated: true,
          totalSize: TOTAL,
          readBytes: HEAD_PREVIEW_BYTES,
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cbig.md" />);

    await waitFor(() => {
      expect(screen.getByText(/文件较大（共 3\.00 MB）.*已显示前 2\.00 MB/)).toBeDefined();
      expect(screen.getByText(/# Title/)).toBeDefined();
    });
    expect(document.querySelector('.prose-viewer')).toBeNull();
  });

  it('should show error when stat fails', async () => {
    mockInvoke.mockRejectedValue({ code: 'NOT_FOUND', message: 'File not found' });

    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cmissing.txt" />);

    await waitFor(() => {
      expect(screen.getByText(/无法打开文件/)).toBeDefined();
    });
  });
});

// ── 组件测试 · 兜底出口（解码失败 / 不支持预览 → 用系统程序打开） ──

describe('FileViewer · 兜底出口', () => {
  /** 只处理 stat/dir/openExternal 的最小 mock。 */
  function mockMinimal(kind: string, name: string, openExternalResult: unknown): void {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.resourceToken') {
        return Promise.resolve({ token: 'test-token' });
      }
      if (channel === 'file.stat') {
        return Promise.resolve({
          name,
          size: 10,
          ext: name.split('.').pop() ?? '',
          kind,
          isDir: false,
        });
      }
      if (channel === 'file.dir') return Promise.resolve({ entries: [] });
      if (channel === 'file.openExternal') return Promise.resolve(openExternalResult);
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });
  }

  it('should show fallback and open externally when video fails to decode', async () => {
    mockMinimal('video', 'a.mkv', { ok: true });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cvids%5Ca.mkv" />);

    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.error(document.querySelector('video')!);

    await waitFor(() => {
      expect(screen.getByText(/改用系统默认程序打开/)).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: '用系统程序打开' }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.openExternal', { path: 'C:\\vids\\a.mkv' });
    });
  });

  it('should show fallback when image fails to load', async () => {
    mockMinimal('image', 'a.png', { ok: true });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cpics%5Ca.png" />);

    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
    fireEvent.error(document.querySelector('img')!);

    await waitFor(() => {
      expect(document.querySelector('img')).toBeNull();
      expect(screen.getByText(/无法在浏览器内显示此图片/)).toBeDefined();
    });
  });

  it('should offer external open for binary files instead of a dead end', async () => {
    mockMinimal('binary', 'setup.exe', { ok: true });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Csetup.exe" />);

    await waitFor(() => {
      expect(screen.getByText('此文件类型不支持在浏览器内预览')).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: '用系统程序打开' }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('file.openExternal', { path: 'C:\\setup.exe' });
    });
  });

  it('should toast the OS error when external open fails', async () => {
    mockMinimal('binary', 'setup.exe', { ok: false, error: '没有关联的应用' });
    const onToast = vi.fn();
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Csetup.exe" onToast={onToast} />);

    await waitFor(() => expect(screen.getByText('此文件类型不支持在浏览器内预览')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: '用系统程序打开' }));

    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith('无法用系统程序打开：没有关联的应用');
    });
  });
});

// ── 组件测试 · 编辑模式 ──

/** 可编辑文件 mock：md 全量加载 + file.write/草稿清理通道。 */
function mockEditableLoad(dirEntries?: unknown[]) {
  mockInvoke.mockImplementation((channel: string, req?: { path?: string; maxBytes?: number }) => {
    void req;
    if (channel === 'file.stat') {
      return Promise.resolve({ name: 'a.md', size: 100, ext: 'md', kind: 'markdown' });
    }
    if (channel === 'file.dir') {
      return Promise.resolve({ entries: dirEntries ?? [] });
    }
    if (channel === 'file.read') {
      return Promise.resolve({ content: '# raw', truncated: false, totalSize: 5, readBytes: 5 });
    }
    if (channel === 'file.write') return Promise.resolve({ bytesWritten: 5 });
    if (channel === 'editor.saveDraft') return Promise.resolve({ draftPath: 'C:\\d\\k' });
    if (channel === 'editor.cleanupDraft') return Promise.resolve({ removed: true });
    return Promise.reject(new Error(`unexpected channel ${channel}`));
  });
}

describe('FileViewer · 编辑模式', () => {
  beforeEach(() => {
    setEditGuardSession(null);
  });

  it('should show enabled edit button for full-loaded markdown and enter edit on click', async () => {
    mockEditableLoad();
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cdocs%5Ca.md" tabId={1} />);

    const btn = await screen.findByRole('button', { name: /编辑/ });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);

    await waitFor(() => {
      expect(screen.getByTestId('plain-editor-stub')).toBeDefined();
      expect(screen.getByRole('button', { name: /完成/ })).toBeDefined();
    });
    // 进入编辑重读原文（maxBytes = markdown 全量阈值）
    expect(mockInvoke).toHaveBeenCalledWith('file.read', {
      path: 'C:\\docs\\a.md',
      maxBytes: 2 * 1024 * 1024,
    });
  });

  it('should disable edit button for truncated file', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.stat') {
        return Promise.resolve({
          name: 'big.log',
          size: 50 * 1024 * 1024,
          ext: 'log',
          kind: 'text',
        });
      }
      if (channel === 'file.dir') return Promise.resolve({ entries: [] });
      if (channel === 'file.read') {
        return Promise.resolve({
          content: 'head',
          truncated: true,
          totalSize: 50 * 1024 * 1024,
          readBytes: HEAD_PREVIEW_BYTES,
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cbig.log" />);

    const btn = await screen.findByRole('button', { name: /编辑/ });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('should offer image editing instead of text editing for image kind', async () => {
    mockFileViewLoad({ stat: { name: 'a.png', kind: 'image' } });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Ca.png" />);
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
    // 图片走内置编辑器入口；纯文本「编辑」按钮不出现（避免误入文本编辑分支）
    expect(screen.getByRole('button', { name: '编辑图片' })).toBeDefined();
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
  });

  it('should enter the image editor and offer a way back on load failure', async () => {
    mockFileViewLoad({ stat: { name: 'a.png', kind: 'image' } });
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Ca.png" />);
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '编辑图片' }));
    // 测试环境无 createImageBitmap / file.image.read 桩 → 编辑器进入错误态
    expect(await screen.findByText(/无法编辑此图片/)).toBeDefined();
    fireEvent.click(screen.getByText('返回查看'));
    await waitFor(() => expect(document.querySelector('img')).not.toBeNull());
  });

  it('should guard in-viewer navigation when dirty (不保存 → onNavigate)', async () => {
    mockEditableLoad([
      { name: 'a.md', path: 'C:\\docs\\a.md', kind: 'markdown', isDir: false, size: 5 },
      { name: 'b.md', path: 'C:\\docs\\b.md', kind: 'markdown', isDir: false, size: 6 },
    ]);
    const onNavigate = vi.fn();
    render(
      <FileViewer
        url="urchin://file-viewer/?path=C%3A%5Cdocs%5Ca.md"
        onNavigate={onNavigate}
        tabId={1}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /编辑/ }));
    await waitFor(() => expect(screen.getByTestId('plain-editor-stub')).toBeDefined());
    fireEvent.change(screen.getByTestId('plain-editor-stub'), { target: { value: '# dirty' } });

    // 下一个 → 弹离开守卫
    fireEvent.click(screen.getByLabelText('下一个'));
    await waitFor(() => expect(screen.getByText('未保存的更改')).toBeDefined());
    expect(onNavigate).not.toHaveBeenCalled();

    // 不保存 → 放弃更改并继续导航
    fireEvent.click(screen.getByRole('button', { name: '不保存' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1));
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\docs\\b.md'),
    );
    expect(mockInvoke.mock.calls.some((c) => c[0] === 'editor.cleanupDraft')).toBe(true);
  });

  it('finish edit with save: writes file and returns to read mode', async () => {
    mockEditableLoad();
    render(<FileViewer url="urchin://file-viewer/?path=C%3A%5Cdocs%5Ca.md" tabId={1} />);
    fireEvent.click(await screen.findByRole('button', { name: /编辑/ }));
    await waitFor(() => expect(screen.getByTestId('plain-editor-stub')).toBeDefined());
    fireEvent.change(screen.getByTestId('plain-editor-stub'), { target: { value: '# saved' } });

    fireEvent.click(screen.getByRole('button', { name: /完成/ }));
    await waitFor(() => expect(screen.getByText('未保存的更改')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));

    await waitFor(() => {
      expect(screen.queryByTestId('plain-editor-stub')).toBeNull();
      expect(mockInvoke).toHaveBeenCalledWith('file.write', {
        path: 'C:\\docs\\a.md',
        content: '# saved',
      });
    });
  });
});

// ── 组件测试 · 目录浏览模式 ──

describe('FileViewer · 目录浏览', () => {
  it('should render folder grid with folders first and viewable files', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({
          entries: [
            { name: 'sub', path: 'C:\\pics\\sub', kind: 'binary', isDir: true, size: 0 },
            { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 2048 },
            { name: 'b.mp4', path: 'C:\\pics\\b.mp4', kind: 'video', isDir: false, size: 1048576 },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" />);

    await waitFor(() => {
      // 面包屑逐级显示（C: › pics）
      expect(screen.getByText('C:')).toBeDefined();
      expect(screen.getByText('pics')).toBeDefined();
      expect(screen.getByText('sub')).toBeDefined();
      expect(screen.getByText('a.png')).toBeDefined();
      expect(screen.getByText('b.mp4')).toBeDefined();
    });
    // 类型列与文件大小格式化显示；状态栏项目数
    expect(screen.getByText('2.00 KB')).toBeDefined();
    expect(screen.getByText('文件夹')).toBeDefined();
    expect(screen.getByText('3 个项目')).toBeDefined();
  });

  it('should navigate into subfolder on folder double click', async () => {
    const onNavigate = vi.fn();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({
          entries: [{ name: 'sub', path: 'C:\\pics\\sub', kind: 'binary', isDir: true, size: 0 }],
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" onNavigate={onNavigate} />);
    await waitFor(() => {
      fireEvent.doubleClick(screen.getByText('sub'));
    });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?dir=' + encodeURIComponent('C:\\pics\\sub'),
    );
  });

  it('should preview file on file double click', async () => {
    const onNavigate = vi.fn();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({
          entries: [
            { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" onNavigate={onNavigate} />);
    await waitFor(() => {
      fireEvent.doubleClick(screen.getByText('a.png'));
    });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\a.png'),
    );
  });

  it('should select a row on click and open it with Enter', async () => {
    const onNavigate = vi.fn();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({
          entries: [
            { name: 'a.png', path: 'C:\\pics\\a.png', kind: 'image', isDir: false, size: 1 },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" onNavigate={onNavigate} />);
    fireEvent.click(await screen.findByText('a.png'));

    // 单击只选择（状态栏回显），不打开
    expect(screen.getByText('已选择：a.png')).toBeDefined();
    expect(onNavigate).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?path=' + encodeURIComponent('C:\\pics\\a.png'),
    );
  });

  it('should sort rows by size header with folders always first', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({
          entries: [
            { name: 'big.mp4', path: 'C:\\pics\\big.mp4', kind: 'video', isDir: false, size: 900 },
            { name: 'sub', path: 'C:\\pics\\sub', kind: 'binary', isDir: true, size: 0 },
            {
              name: 'small.png',
              path: 'C:\\pics\\small.png',
              kind: 'image',
              isDir: false,
              size: 10,
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" />);
    await screen.findByText('small.png');

    // 升序：文件夹在前，文件按大小从小到大
    fireEvent.click(screen.getByRole('button', { name: /大小/ }));
    let rows = screen.getAllByRole('option');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('sub'),
      expect.stringContaining('small.png'),
      expect.stringContaining('big.mp4'),
    ]);

    // 再点一次倒序：文件夹仍在最前
    fireEvent.click(screen.getByRole('button', { name: /大小/ }));
    rows = screen.getAllByRole('option');
    expect(rows[0]?.textContent).toContain('sub');
    expect(rows[1]?.textContent).toContain('big.mp4');
  });

  it('should navigate to a breadcrumb segment', async () => {
    const onNavigate = vi.fn();
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') return Promise.resolve({ entries: [] });
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cpics" onNavigate={onNavigate} />);
    await waitFor(() => expect(screen.getByText('C:')).toBeDefined());
    fireEvent.click(screen.getByText('C:'));
    expect(onNavigate).toHaveBeenCalledWith(
      'urchin://file-viewer/?dir=' + encodeURIComponent('C:\\'),
    );
  });

  it('should show empty hint and hide up button at drive root', async () => {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === 'file.dir') {
        return Promise.resolve({ entries: [] });
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5C" />);

    await waitFor(() => {
      expect(screen.getByText('此文件夹为空')).toBeDefined();
    });
    // 盘符根无上一级，返回按钮禁用
    expect(screen.getByLabelText('返回上一级')).toHaveProperty('disabled', true);
  });

  it('should show error when directory load fails', async () => {
    mockInvoke.mockRejectedValue({ code: 'NOT_FOUND', message: 'nope' });

    render(<FileViewer url="urchin://file-viewer/?dir=C%3A%5Cmissing" />);

    await waitFor(() => {
      expect(screen.getByText(/无法打开文件夹/)).toBeDefined();
    });
  });
});
