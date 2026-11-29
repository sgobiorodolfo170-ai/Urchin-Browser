/**
 * IPC schema 单元测试。
 * 验证 zod schema 对正常输入/边界输入/非法输入的判定。
 */
import { describe, it, expect } from 'vitest';
import {
  ipcSchema,
  tabIdSchema,
  urlSchema,
  tabCreateReqSchema,
  tabSnapshotSchema,
  workspaceMetricsResSchema,
  workspaceCreateReqSchema,
  workspaceUpdateReqSchema,
} from '../src/index';

describe('tabIdSchema', () => {
  it('should accept positive integer', () => {
    expect(tabIdSchema.parse(1)).toBe(1);
    expect(tabIdSchema.parse(42)).toBe(42);
  });

  it('should reject zero or negative', () => {
    expect(() => tabIdSchema.parse(0)).toThrow();
    expect(() => tabIdSchema.parse(-1)).toThrow();
  });

  it('should reject non-integer', () => {
    expect(() => tabIdSchema.parse(1.5)).toThrow();
  });

  it('should reject non-number', () => {
    expect(() => tabIdSchema.parse('1')).toThrow();
    expect(() => tabIdSchema.parse(null)).toThrow();
    expect(() => tabIdSchema.parse(undefined)).toThrow();
  });
});

describe('urlSchema', () => {
  it('should accept non-empty string within length limit', () => {
    expect(urlSchema.parse('https://example.com')).toBe('https://example.com');
    expect(urlSchema.parse('about:blank')).toBe('about:blank');
  });

  it('should reject empty string', () => {
    expect(() => urlSchema.parse('')).toThrow();
  });

  it('should reject string exceeding 8192 chars', () => {
    const long = 'a'.repeat(8193);
    expect(() => urlSchema.parse(long)).toThrow();
  });
});

describe('tabCreateReqSchema', () => {
  it('should apply defaults for optional fields', () => {
    const result = tabCreateReqSchema.parse({ windowId: 1 });
    expect(result.url).toBe('about:blank');
    expect(result.active).toBe(true);
  });

  it('should accept full input', () => {
    const result = tabCreateReqSchema.parse({
      windowId: 1,
      url: 'https://example.com',
      active: false,
      index: 2,
    });
    expect(result.url).toBe('https://example.com');
    expect(result.active).toBe(false);
    expect(result.index).toBe(2);
  });

  it('should reject missing windowId', () => {
    expect(() => tabCreateReqSchema.parse({})).toThrow();
  });
});

describe('tabSnapshotSchema', () => {
  it('should apply defaults for optional fields', () => {
    const result = tabSnapshotSchema.parse({
      id: 1,
      windowId: 1,
      url: 'https://example.com',
    });
    expect(result.title).toBe('');
    expect(result.active).toBe(false);
    expect(result.loading).toBe(false);
    expect(result.canGoBack).toBe(false);
    expect(result.canGoForward).toBe(false);
    expect(result.crashed).toBe(false);
    expect(result.indexInWindow).toBe(0);
  });

  it('should accept full snapshot', () => {
    const result = tabSnapshotSchema.parse({
      id: 1,
      windowId: 1,
      url: 'https://example.com',
      title: 'Example',
      favicon: 'https://example.com/favicon.ico',
      active: true,
      loading: false,
      canGoBack: true,
      canGoForward: false,
      crashed: false,
      indexInWindow: 3,
    });
    expect(result.title).toBe('Example');
    expect(result.favicon).toBe('https://example.com/favicon.ico');
  });
});

describe('workspaceMetricsResSchema', () => {
  it('should accept measured and unavailable resource values', () => {
    expect(
      workspaceMetricsResSchema.parse({
        sampledAt: 1,
        metrics: {
          default: { memoryBytes: 1024, downloadBytesPerSecond: 2048, uploadBytesPerSecond: 0 },
          empty: { memoryBytes: 0, downloadBytesPerSecond: 0, uploadBytesPerSecond: 0 },
          starting: { memoryBytes: null, downloadBytesPerSecond: null, uploadBytesPerSecond: null },
        },
      }),
    ).toEqual({
      sampledAt: 1,
      metrics: {
        default: { memoryBytes: 1024, downloadBytesPerSecond: 2048, uploadBytesPerSecond: 0 },
        empty: { memoryBytes: 0, downloadBytesPerSecond: 0, uploadBytesPerSecond: 0 },
        starting: { memoryBytes: null, downloadBytesPerSecond: null, uploadBytesPerSecond: null },
      },
    });
  });

  it('should reject negative, fractional memory, and non-finite rates', () => {
    const base = { sampledAt: 1, metrics: {} };
    expect(() =>
      workspaceMetricsResSchema.parse({
        ...base,
        metrics: {
          default: { memoryBytes: -1, downloadBytesPerSecond: 0, uploadBytesPerSecond: 0 },
        },
      }),
    ).toThrow();
    expect(() =>
      workspaceMetricsResSchema.parse({
        ...base,
        metrics: {
          default: { memoryBytes: 1.5, downloadBytesPerSecond: 0, uploadBytesPerSecond: 0 },
        },
      }),
    ).toThrow();
    expect(() =>
      workspaceMetricsResSchema.parse({
        ...base,
        metrics: {
          default: {
            memoryBytes: 1,
            downloadBytesPerSecond: Number.POSITIVE_INFINITY,
            uploadBytesPerSecond: 0,
          },
        },
      }),
    ).toThrow();
  });
});

describe('workspaceCreateReqSchema', () => {
  it('accepts an optional normalized image data URL', () => {
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    expect(workspaceCreateReqSchema.parse({ name: '图标', color: 'cyan', icon })).toEqual({
      name: '图标',
      color: 'cyan',
      icon,
    });
    expect(workspaceCreateReqSchema.parse({ name: '普通', color: 'blue' })).toEqual({
      name: '普通',
      color: 'blue',
    });
  });

  it('rejects non-image and oversized icon payloads', () => {
    expect(() =>
      workspaceCreateReqSchema.parse({
        name: '图标',
        color: 'cyan',
        icon: 'javascript:alert(1)',
      }),
    ).toThrow();
    expect(() =>
      workspaceCreateReqSchema.parse({
        name: '图标',
        color: 'cyan',
        icon: `data:image/png;base64,${'A'.repeat(200_001)}`,
      }),
    ).toThrow();
  });
});

describe('workspaceUpdateReqSchema', () => {
  it('accepts an icon-only update for fixed workspaces', () => {
    const icon = 'data:image/png;base64,bm9ybWFsaXplZC1wbmc=';
    expect(workspaceUpdateReqSchema.parse({ id: 'default', icon })).toEqual({
      id: 'default',
      icon,
    });
    expect(workspaceUpdateReqSchema.parse({ id: 'incognito', icon })).toEqual({
      id: 'incognito',
      icon,
    });
  });

  it('rejects invalid icon payloads', () => {
    expect(() =>
      workspaceUpdateReqSchema.parse({ id: 'default', icon: 'javascript:alert(1)' }),
    ).toThrow();
  });
});

describe('ipcSchema', () => {
  it('should contain all expected channels', () => {
    const channels = Object.keys(ipcSchema);
    expect(channels).toContain('tab.create');
    expect(channels).toContain('tab.close');
    expect(channels).toContain('tab.list');
    expect(channels).toContain('tab.setActive');
    expect(channels).toContain('tab.reload');
    expect(channels).toContain('tab.goBack');
    expect(channels).toContain('tab.goForward');
    expect(channels).toContain('tab.loadUrl');
    expect(channels).toContain('tab.stop');
    expect(channels).toContain('tab.captureThumbnail');
    expect(channels).toContain('window.create');
    expect(channels).toContain('window.close');
    expect(channels).toContain('window.minimize');
    expect(channels).toContain('window.toggleMaximize');
    expect(channels).toContain('window.getState');
    expect(channels).toContain('window.createWithUrl');
    expect(channels).toContain('window.getCurrent');
    expect(channels).toContain('window.captureUi');
    expect(channels).toContain('workspace.metrics');
    expect(channels).toContain('workspace.icon.select');
    // CUT-01：旧通用AI表面不再进入RPC契约，Pi使用独立pihost。
    expect(channels.some((channel) => channel.startsWith('ai.'))).toBe(false);
    expect(channels).not.toContain('provider.list');
    expect(channels).not.toContain('provider.rescan');
    expect(channels).toContain('pihost.launch');
  });

  it('should have req and res schema for each channel', () => {
    for (const [, schema] of Object.entries(ipcSchema)) {
      expect(schema.req).toBeDefined();
      expect(schema.res).toBeDefined();
      expect(typeof schema.req.parse).toBe('function');
      expect(typeof schema.res.parse).toBe('function');
    }
  });

  it('does not expose the retired collector RPC', () => {
    expect(Object.keys(ipcSchema).filter((channel) => channel.startsWith('devtools.'))).toEqual([]);
  });

  it('should contain runtime.portableNode channel', () => {
    const channels = Object.keys(ipcSchema);
    expect(channels).toContain('runtime.portableNode');
  });
});
