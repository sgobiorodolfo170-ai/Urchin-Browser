/**
 * file-viewer 标签图标分类测试
 *
 * 覆盖：图片 / 音乐 / 视频按扩展名分类；文档显示格式名徽标（含长扩展名收短）；
 * 无扩展名与目录浏览的回退；非 file-viewer URL 返回 null。
 */
import { describe, it, expect } from 'vitest';
import { documentLabel, fileTabIcon } from '../../src/renderer/tabs/file-tab-icon';

const viewerUrl = (filePath: string): string =>
  'urchin://file-viewer/?path=' + encodeURIComponent(filePath);

describe('fileTabIcon', () => {
  it('should return image icon for image extensions', () => {
    expect(fileTabIcon(viewerUrl('C:\\pics\\a.png'))).toEqual({ type: 'image' });
    expect(fileTabIcon(viewerUrl('C:\\pics\\b.JPEG'))).toEqual({ type: 'image' });
    expect(fileTabIcon(viewerUrl('C:\\pics\\c.svg'))).toEqual({ type: 'image' });
  });

  it('should return audio icon for music extensions', () => {
    expect(fileTabIcon(viewerUrl('C:\\music\\a.mp3'))).toEqual({ type: 'audio' });
    expect(fileTabIcon(viewerUrl('C:\\music\\b.flac'))).toEqual({ type: 'audio' });
  });

  it('should return video icon for video extensions', () => {
    expect(fileTabIcon(viewerUrl('C:\\vids\\a.mp4'))).toEqual({ type: 'video' });
    expect(fileTabIcon(viewerUrl('C:\\vids\\b.mkv'))).toEqual({ type: 'video' });
  });

  it('should return document badge with uppercase extension for other files', () => {
    expect(fileTabIcon(viewerUrl('C:\\docs\\readme.md'))).toEqual({
      type: 'document',
      label: 'MD',
    });
    expect(fileTabIcon(viewerUrl('C:\\docs\\data.json'))).toEqual({
      type: 'document',
      label: 'JSON',
    });
    expect(fileTabIcon(viewerUrl('C:\\docs\\a.pdf'))).toEqual({
      type: 'document',
      label: 'PDF',
    });
  });

  it('should fall back to FILE for files without extension', () => {
    expect(fileTabIcon(viewerUrl('C:\\docs\\README'))).toEqual({
      type: 'document',
      label: 'FILE',
    });
  });

  it('should return folder icon for directory browsing', () => {
    expect(fileTabIcon('urchin://file-viewer/?dir=' + encodeURIComponent('C:\\pics'))).toEqual({
      type: 'folder',
    });
  });

  it('should return null for non file-viewer or invalid URLs', () => {
    expect(fileTabIcon('urchin://settings/')).toBeNull();
    expect(fileTabIcon('not a url at all')).toBeNull();
    expect(fileTabIcon('https://example.com/a.png')).toBeNull();
  });
});

describe('documentLabel', () => {
  it('should uppercase and shorten long extensions', () => {
    expect(documentLabel('md')).toBe('MD');
    expect(documentLabel('markdown')).toBe('MD');
    expect(documentLabel('mhtml')).toBe('MHT');
    expect(documentLabel('')).toBe('FILE');
    // 超过 5 个字符的未知扩展名截断
    expect(documentLabel('verylongext')).toBe('VERYL');
  });
});
