/**
 * 手机互传服务器单测（2026-12-10 用户指令）。
 *
 * 覆盖最小闭环的关键约束：
 * 1. 配对令牌校验（错误令牌 401 拒绝）；
 * 2. 上传落盘（文件名清洗、分片拼接、接收列表更新）；
 * 3. 下载白名单流式下发；
 * 4. 超限拒绝与断线清理临时文件。
 *
 * 用真实 http + ws 连接（127.0.0.1），只在文件系统上用临时目录。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import {
  PHONE_LINK_MAX_FILE_BYTES,
  PhoneLinkServer,
  isPrivateRemoteAddress,
  sanitizeFileName,
} from '../../src/main/phone-link/phone-link-server';

interface TestClient {
  readonly ws: WebSocket;
  next(): Promise<string | Buffer>;
  nextJson(): Promise<Record<string, unknown>>;
  close(): void;
}

function rawToBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data);
}

function connectWs(url: string): Promise<TestClient> {
  const ws = new WebSocket(url);
  const queue: (string | Buffer)[] = [];
  const waiters: ((value: string | Buffer) => void)[] = [];
  ws.on('message', (data, isBinary) => {
    const buffer = rawToBuffer(data);
    const value = isBinary ? buffer : buffer.toString();
    const waiter = waiters.shift();
    if (waiter) waiter(value);
    else queue.push(value);
  });
  const next = (): Promise<string | Buffer> =>
    queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise((done) => waiters.push(done));
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      ws.on('error', () => undefined);
      resolve({
        ws,
        next,
        nextJson: async () => JSON.parse((await next()) as string) as Record<string, unknown>,
        close: () => ws.close(),
      });
    });
    ws.once('error', reject);
  });
}

function wsUrl(server: PhoneLinkServer, token?: string): string {
  const url = new URL(server.url);
  const value = token ?? url.searchParams.get('t') ?? '';
  return `ws://127.0.0.1:${url.port}/ws?t=${encodeURIComponent(value)}`;
}

describe('PhoneLinkServer', () => {
  let dir: string;
  let server: PhoneLinkServer;
  const clients: TestClient[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'urchin-phone-link-'));
    server = new PhoneLinkServer({ receivedDir: join(dir, 'received'), host: '127.0.0.1' });
    await server.start();
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('rejects a wrong pairing token with 401', async () => {
    const client = new WebSocket(wsUrl(server, 'not-the-token'));
    client.on('error', () => undefined);
    const status = await new Promise<number>((resolve) => {
      client.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    });
    expect(status).toBe(401);
  });

  it('accepts the paired client and announces the desktop files', async () => {
    const client = await connectWs(wsUrl(server));
    clients.push(client);
    const ready = await client.nextJson();
    expect(ready).toMatchObject({ type: 'ready', files: [] });
    expect(String(ready.deviceName)).toContain('顽童浏览器');
    expect(server.session().connected).toBe(true);
  });

  it('streams an uploaded file to disk and exposes it in the session', async () => {
    const client = await connectWs(wsUrl(server));
    clients.push(client);
    await client.nextJson(); // ready

    client.ws.send(JSON.stringify({ type: 'upload-start', name: '你好.txt', size: 6 }));
    expect(await client.nextJson()).toMatchObject({ type: 'upload-accepted' });
    client.ws.send(Buffer.from('你'));
    client.ws.send(Buffer.from('好'));
    client.ws.send(JSON.stringify({ type: 'upload-end' }));
    const saved = await client.nextJson();
    expect(saved).toMatchObject({ type: 'upload-saved' });

    const received = server.session().received;
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ name: '你好.txt', size: 6 });
    expect(readFileSync(join(dir, 'received', '你好.txt'), 'utf8')).toBe('你好');
  });

  it('sanitizes path traversal in the uploaded name', async () => {
    const client = await connectWs(wsUrl(server));
    clients.push(client);
    await client.nextJson();

    client.ws.send(JSON.stringify({ type: 'upload-start', name: '../../evil.txt', size: 2 }));
    await client.nextJson(); // upload-accepted
    client.ws.send(Buffer.from('ok'));
    client.ws.send(JSON.stringify({ type: 'upload-end' }));
    await client.nextJson(); // upload-saved

    expect(readdirSync(join(dir, 'received'))).toEqual(['evil.txt']);
  });

  it('rejects an upload beyond the per-file limit', async () => {
    const client = await connectWs(wsUrl(server));
    clients.push(client);
    await client.nextJson();

    client.ws.send(
      JSON.stringify({
        type: 'upload-start',
        name: 'huge.bin',
        size: PHONE_LINK_MAX_FILE_BYTES + 1,
      }),
    );
    expect(await client.nextJson()).toMatchObject({ type: 'error' });
  });

  it('streams an offered file back to the phone', async () => {
    const filePath = join(dir, 'offer.txt');
    const content = 'x'.repeat(600 * 1024);
    writeFileSync(filePath, content);
    server.offerFiles([filePath]);
    const offered = server.session().offered[0]!;

    const client = await connectWs(wsUrl(server));
    clients.push(client);
    const ready = await client.nextJson();
    expect((ready.files as unknown[]).length).toBe(1);

    client.ws.send(JSON.stringify({ type: 'download-request', id: offered.id }));
    const start = await client.nextJson();
    expect(start).toMatchObject({ type: 'download-start', name: 'offer.txt' });
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < Buffer.byteLength(content)) {
      const message = await client.next();
      expect(Buffer.isBuffer(message)).toBe(true);
      const chunk = message as Buffer;
      chunks.push(chunk);
      total += chunk.length;
    }
    expect(Buffer.concat(chunks).toString()).toBe(content);
    expect(await client.nextJson()).toMatchObject({ type: 'download-end' });
  });

  it('removes a half-written part file when the phone disconnects mid-upload', async () => {
    const client = await connectWs(wsUrl(server));
    clients.push(client);
    await client.nextJson();

    client.ws.send(JSON.stringify({ type: 'upload-start', name: 'partial.bin', size: 10 }));
    await client.nextJson();
    client.ws.send(Buffer.from('half'));
    client.close();

    for (let i = 0; i < 40 && readdirSync(join(dir, 'received')).length > 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(readdirSync(join(dir, 'received'))).toEqual([]);
  });
});

describe('phone link helpers', () => {
  it('only treats loopback and private ranges as local', () => {
    expect(isPrivateRemoteAddress('127.0.0.1')).toBe(true);
    expect(isPrivateRemoteAddress('::1')).toBe(true);
    expect(isPrivateRemoteAddress('192.168.1.8')).toBe(true);
    expect(isPrivateRemoteAddress('10.0.0.4')).toBe(true);
    expect(isPrivateRemoteAddress('172.16.3.9')).toBe(true);
    expect(isPrivateRemoteAddress('8.8.8.8')).toBe(false);
    expect(isPrivateRemoteAddress('172.32.0.1')).toBe(false);
    expect(isPrivateRemoteAddress(undefined)).toBe(false);
  });

  it('keeps only the basename and strips illegal characters', () => {
    expect(sanitizeFileName('C:\\Users\\a\\报告<1>.pdf')).toBe('报告_1_.pdf');
    expect(sanitizeFileName('/tmp/a/b.txt')).toBe('b.txt');
    expect(sanitizeFileName('   ')).toBe('file');
  });
});
