/**
 * 手机互传 · 局域网 HTTP + WebSocket 服务（2026-12-10 用户指令）。
 *
 * 职责：电脑端起一个临时局域网服务，手机扫码打开互传页后：
 * - 手机 → 电脑：二进制分片上传，主进程流式落盘到 <数据目录>/phone-transfer/；
 * - 电脑 → 手机：用户在弹窗里选择的文件按请求流式下发。
 *
 * 设计边界（最小闭环）：
 * - 只在「手机互传弹窗打开期间」运行（由 IPC 生命周期控制），关闭即停；
 * - 配对凭据是 32 字节随机令牌，只出现在二维码 URL 中，WebSocket 握手时
 *   以恒定时间比较校验；另只接受回环 / 私有网段来源（令牌之外的纵深防御）；
 * - 所有文件操作收在本文件：文件名只取 basename 并清洗非法字符，落盘目录固定，
 *   下载只允许命中 offered 白名单（id → 路径），不接受手机端传任意路径；
 * - 单文件上限与条目上限见常量，超限整单拒绝。
 *
 * 为什么用 ws 而不是 Node 内置：Node 只有 WebSocket 客户端，没有服务端；
 * ws 是本仓库既有依赖（pi-web-host 已用），无需新协议实现。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isIPv4 } from 'node:net';
import { networkInterfaces, hostname } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  type ReadStream,
  type WriteStream,
} from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { createLogger } from '@urchin/logger';
import type { PhoneLinkFile, PhoneLinkSession } from '@urchin/ipc-contract';
import { PHONE_LINK_MOBILE_PAGE } from './mobile-page';

const log = createLogger('phone-link');

/** 单文件上限（2GB）：再大在手机浏览器里也不现实，且避免磁盘被一次写满。 */
export const PHONE_LINK_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
/** 收发列表条目上限（两侧各自独立）：与契约数组上限一致。 */
export const PHONE_LINK_MAX_FILES = 500;
/** WebSocket 单条消息上限：手机端分片 256KB，留足余量。 */
const WS_MAX_PAYLOAD = 2 * 1024 * 1024;
/** 下载分片（读文件的高水位）。 */
const DOWNLOAD_CHUNK = 256 * 1024;
/** 并发手机连接上限。 */
const MAX_CLIENTS = 4;
/** 心跳间隔：清理已失联的连接，避免僵尸 socket 长期占用名额。 */
const HEARTBEAT_INTERVAL_MS = 30_000;
/** 落盘临时文件后缀：启动扫描时忽略。 */
const PART_SUFFIX = '.part';

export interface PhoneLinkServerOptions {
  /** 手机上传文件的落盘目录。 */
  readonly receivedDir: string;
  /** 二维码 URL 使用的主机（缺省自动探测私有 IPv4；测试注入 127.0.0.1）。 */
  readonly host?: string;
  /** 监听端口（缺省 0 = 随机；测试可指定）。 */
  readonly port?: number;
  /** 配对令牌（测试可注入；缺省 32 字节随机 base64url）。 */
  readonly token?: string;
  /** 会话变化回调（连接 / 文件列表变化）。 */
  readonly onChanged?: (session: PhoneLinkSession) => void;
}

interface UploadState {
  readonly name: string;
  readonly size: number;
  readonly tempPath: string;
  readonly stream: WriteStream;
  receivedBytes: number;
  finalizing: boolean;
}

interface ConnectionState {
  upload: UploadState | null;
  downloadActive: boolean;
}

/** 把 ws 的 RawData 统一成 Buffer（默认已是 Buffer，兼容测试的 ArrayBuffer / Buffer[]）。 */
function toBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

/** 远程地址是否属于本机 / 私有网段（只允许局域网手机访问）。 */
export function isPrivateRemoteAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (normalized === '::1' || normalized === '127.0.0.1') return true;
  if (!isIPv4(normalized)) return false;
  const [a, b] = normalized.split('.').map(Number) as [number, number];
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254)
  );
}

/** 探测本机私有 IPv4（手机能访问的那个），没有则回环。 */
export function detectLanAddress(): string {
  const addresses = Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal && entry.family === 'IPv4')
    .map((entry) => entry.address)
    .filter((address) => isPrivateRemoteAddress(address));
  return addresses[0] ?? '127.0.0.1';
}

/** 文件名清洗：只取 basename，去掉控制字符与 Windows 非法字符。 */
export function sanitizeFileName(raw: string): string {
  const base = basename(String(raw).replace(/\\/g, '/'))
    .replace(/[\p{Cc}<>:"|?*]/gu, '_')
    .trim();
  return (base || 'file').slice(0, 200);
}

/** 同目录内去重：`a.txt` 已存在时依次尝试 `a (1).txt`、`a (2).txt`。 */
function uniquePath(directory: string, name: string): string {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  let candidate = join(directory, name);
  for (let i = 1; existsSync(candidate); i += 1) {
    candidate = join(directory, `${stem} (${i})${extension}`);
  }
  return candidate;
}

/** 从手机端消息里取字符串字段（非字符串一律视为空，避免 [object Object]）。 */
function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 恒定时间比较配对令牌（长度不同直接拒绝）。 */
function tokenEquals(expected: string, actual: string | null): boolean {
  if (!actual) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 从 UA 推断手机名称（只做展示，不可作为安全依据）。 */
function deviceLabel(userAgent: string | undefined): string | undefined {
  if (!userAgent) return undefined;
  const match = /(iPhone|iPad|Android|HarmonyOS|Windows Phone)/i.exec(userAgent);
  return match ? match[1] : userAgent.slice(0, 120);
}

export class PhoneLinkServer {
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private port = 0;
  private readonly host: string;
  private readonly token: string;
  private readonly receivedDir: string;
  private readonly received: PhoneLinkFile[] = [];
  private readonly receivedPaths = new Map<string, string>();
  private readonly offered = new Map<string, { file: PhoneLinkFile; path: string }>();
  private readonly clients = new Set<WebSocket>();
  private readonly clientStates = new Map<WebSocket, ConnectionState>();
  private readonly alive = new Map<WebSocket, boolean>();
  private deviceName: string | undefined;

  constructor(private readonly options: PhoneLinkServerOptions) {
    this.receivedDir = options.receivedDir;
    this.host = options.host ?? detectLanAddress();
    this.token = options.token ?? randomBytes(32).toString('base64url');
  }

  /** 手机访问地址（含配对令牌）。 */
  get url(): string {
    return `http://${this.host}:${this.port}/?t=${this.token}`;
  }

  get running(): boolean {
    return this.server !== null;
  }

  async start(): Promise<void> {
    if (this.server) return;
    mkdirSync(this.receivedDir, { recursive: true });
    this.scanReceived();

    const server = createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_PAYLOAD,
      perMessageDeflate: false,
    });
    this.wss.on('connection', (socket: WebSocket, req: IncomingMessage) =>
      this.handleConnection(socket, req),
    );
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      server.once('error', onError);
      server.listen(this.options.port ?? 0, '0.0.0.0', () => {
        server.off('error', onError);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as AddressInfo).port;

    this.heartbeat = setInterval(() => this.pingClients(), HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref?.();
    log.info('phone link server started', { port: this.port, receivedDir: this.receivedDir });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const client of this.clients) {
      this.cleanupUpload(this.clientStates.get(client));
      try {
        client.terminate();
      } catch {
        // 已断开
      }
    }
    this.clients.clear();
    this.clientStates.clear();
    this.alive.clear();
    this.wss?.close();
    this.wss = null;
    const server = this.server;
    this.server = null;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    log.info('phone link server stopped');
  }

  /** 当前会话快照（不含二维码；二维码由 IPC 层在 start 时附加）。 */
  session(): PhoneLinkSession {
    const running = this.server !== null;
    return {
      running,
      ...(running ? { url: this.url } : {}),
      connected: this.clients.size > 0,
      ...(this.clients.size > 0 && this.deviceName ? { deviceName: this.deviceName } : {}),
      received: this.received.map((file) => ({ ...file })),
      offered: [...this.offered.values()].map((entry) => ({ ...entry.file })),
    };
  }

  /** 登记待发送给手机的文件（路径只留在主进程）。 */
  offerFiles(paths: readonly string[]): PhoneLinkFile[] {
    for (const path of paths) {
      if (this.offered.size >= PHONE_LINK_MAX_FILES) break;
      if ([...this.offered.values()].some((entry) => entry.path === path)) continue;
      let size: number;
      try {
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        size = stat.size;
      } catch {
        continue;
      }
      const file: PhoneLinkFile = {
        id: randomUUID(),
        name: basename(path).slice(0, 255),
        size,
      };
      this.offered.set(file.id, { file, path });
    }
    this.broadcastFiles();
    this.notify();
    return this.session().offered;
  }

  removeOffered(id: string): void {
    if (!this.offered.delete(id)) return;
    this.broadcastFiles();
    this.notify();
  }

  /** 移除电脑端收到的文件：列表与磁盘副本同时删除（UI 已二次确认）。 */
  removeReceived(id: string): void {
    const path = this.receivedPaths.get(id);
    if (!path) return;
    this.receivedPaths.delete(id);
    const index = this.received.findIndex((file) => file.id === id);
    if (index >= 0) this.received.splice(index, 1);
    try {
      unlinkSync(path);
    } catch {
      // 用户可能已手动移动 / 删除：列表移除仍然有效
    }
    this.notify();
  }

  /** 按方向解析条目对应的磁盘路径（打开 / 定位用）。 */
  resolvePath(direction: 'received' | 'offered', id: string): string | undefined {
    return direction === 'received' ? this.receivedPaths.get(id) : this.offered.get(id)?.path;
  }

  // ── HTTP ────────────────────────────────────────────────────────────────

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    if (!isPrivateRemoteAddress(req.socket.remoteAddress)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path !== '/' && path !== '/index.html') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // 页面为固定内容的静态页，不含用户数据；内联脚本/样式是单文件设计的一部分。
      'content-security-policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ws: http:; img-src data:; base-uri 'none'; form-action 'none'",
    });
    if (req.method === 'HEAD') res.end();
    else res.end(PHONE_LINK_MOBILE_PAGE);
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (req.url === undefined || new URL(req.url, 'http://localhost').pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isPrivateRemoteAddress(req.socket.remoteAddress)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = new URL(req.url, 'http://localhost').searchParams.get('t');
    if (!tokenEquals(this.token, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (this.clients.size >= MAX_CLIENTS) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss?.handleUpgrade(req, socket, head, (ws) => {
      this.wss?.emit('connection', ws, req);
    });
  }

  // ── WebSocket ──────────────────────────────────────────────────────────

  private handleConnection(socket: WebSocket, req: IncomingMessage): void {
    this.clients.add(socket);
    this.alive.set(socket, true);
    this.clientStates.set(socket, { upload: null, downloadActive: false });
    this.deviceName = deviceLabel(req.headers['user-agent']);

    socket.on('pong', () => this.alive.set(socket, true));
    socket.on('message', (data: RawData, isBinary: boolean) => {
      this.handleMessage(socket, data, isBinary);
    });
    socket.on('close', () => {
      this.cleanupUpload(this.clientStates.get(socket));
      this.clientStates.delete(socket);
      this.clients.delete(socket);
      this.alive.delete(socket);
      if (this.clients.size === 0) this.deviceName = undefined;
      this.notify();
    });
    socket.on('error', (error) => {
      log.warn('phone link socket error', { error: String(error) });
    });

    this.send(socket, {
      type: 'ready',
      deviceName: `${hostname()} · 顽童浏览器`,
      files: this.session().offered,
    });
    this.notify();
  }

  private handleMessage(socket: WebSocket, data: RawData, isBinary: boolean): void {
    const state = this.clientStates.get(socket);
    if (!state) return;
    if (isBinary) {
      this.handleUploadChunk(socket, state, toBuffer(data));
      return;
    }
    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(toBuffer(data).toString('utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    switch (message.type) {
      case 'upload-start':
        this.handleUploadStart(socket, state, message);
        break;
      case 'upload-end':
        void this.handleUploadEnd(socket, state);
        break;
      case 'download-request':
        this.handleDownloadRequest(socket, state, message);
        break;
      default:
        break;
    }
  }

  private handleUploadStart(
    socket: WebSocket,
    state: ConnectionState,
    message: Record<string, unknown>,
  ): void {
    if (state.upload) {
      this.send(socket, { type: 'error', message: '上一个文件尚未完成' });
      return;
    }
    const name = sanitizeFileName(stringField(message.name));
    const size = typeof message.size === 'number' ? message.size : Number.NaN;
    if (!Number.isSafeInteger(size) || size < 0 || size > PHONE_LINK_MAX_FILE_BYTES) {
      this.send(socket, { type: 'error', message: '文件大小不合法或超过 2GB 上限' });
      return;
    }
    if (this.received.length >= PHONE_LINK_MAX_FILES) {
      this.send(socket, { type: 'error', message: '电脑端接收列表已满，请先清理' });
      return;
    }
    const tempPath = join(this.receivedDir, `.${randomUUID()}${PART_SUFFIX}`);
    const stream = createWriteStream(tempPath, { flags: 'wx' });
    state.upload = { name, size, tempPath, stream, receivedBytes: 0, finalizing: false };
    stream.on('error', (error) => {
      log.warn('phone link upload stream error', { error: String(error) });
      this.cleanupUpload(state);
      this.send(socket, { type: 'error', message: '电脑端写入失败' });
    });
    this.send(socket, { type: 'upload-accepted' });
  }

  private handleUploadChunk(socket: WebSocket, state: ConnectionState, chunk: Buffer): void {
    const upload = state.upload;
    if (!upload || upload.finalizing) {
      this.send(socket, { type: 'error', message: '没有正在接收的文件' });
      return;
    }
    upload.receivedBytes += chunk.length;
    if (upload.receivedBytes > upload.size) {
      this.cleanupUpload(state);
      this.send(socket, { type: 'error', message: '文件超过声明大小，已中止' });
      return;
    }
    if (!upload.stream.write(chunk)) {
      socket.pause();
      upload.stream.once('drain', () => socket.resume());
    }
  }

  private async handleUploadEnd(socket: WebSocket, state: ConnectionState): Promise<void> {
    const upload = state.upload;
    if (!upload || upload.finalizing) {
      this.send(socket, { type: 'error', message: '没有正在接收的文件' });
      return;
    }
    upload.finalizing = true;
    try {
      await new Promise<void>((resolve, reject) => {
        upload.stream.once('error', reject);
        upload.stream.end(() => resolve());
      });
      const target = uniquePath(this.receivedDir, upload.name);
      renameSync(upload.tempPath, target);
      const file: PhoneLinkFile = {
        id: randomUUID(),
        name: basename(target).slice(0, 255),
        size: upload.receivedBytes,
        receivedAt: Date.now(),
      };
      this.received.unshift(file);
      this.receivedPaths.set(file.id, target);
      state.upload = null;
      this.send(socket, { type: 'upload-saved', file });
      this.notify();
    } catch (error) {
      log.warn('phone link upload finalize failed', { error: String(error) });
      this.cleanupUpload(state);
      this.send(socket, { type: 'error', message: '电脑端保存失败' });
    }
  }

  private handleDownloadRequest(
    socket: WebSocket,
    state: ConnectionState,
    message: Record<string, unknown>,
  ): void {
    if (state.downloadActive) {
      this.send(socket, { type: 'error', message: '一次只能下载一个文件' });
      return;
    }
    const id = stringField(message.id);
    const entry = this.offered.get(id);
    if (!entry) {
      this.send(socket, { type: 'error', message: '文件已不在发送列表' });
      return;
    }
    let size: number;
    try {
      size = statSync(entry.path).size;
    } catch {
      this.offered.delete(id);
      this.broadcastFiles();
      this.notify();
      this.send(socket, { type: 'error', message: '文件已不存在' });
      return;
    }
    state.downloadActive = true;
    this.send(socket, { type: 'download-start', id, name: entry.file.name, size });
    const stream: ReadStream = createReadStream(entry.path, { highWaterMark: DOWNLOAD_CHUNK });
    const finish = (): void => {
      state.downloadActive = false;
    };
    stream.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      if (socket.readyState !== WebSocket.OPEN) {
        stream.destroy();
        finish();
        return;
      }
      stream.pause();
      socket.send(buffer, (error) => {
        if (error) {
          stream.destroy();
          finish();
          return;
        }
        stream.resume();
      });
    });
    stream.on('end', () => {
      finish();
      this.send(socket, { type: 'download-end', id });
    });
    stream.on('error', (error) => {
      finish();
      log.warn('phone link download stream error', { error: String(error) });
      this.send(socket, { type: 'error', message: '读取文件失败' });
    });
  }

  // ── 工具 ───────────────────────────────────────────────────────────────

  private send(socket: WebSocket, payload: unknown): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // 连接已断开
    }
  }

  private broadcastFiles(): void {
    const files = this.session().offered;
    for (const client of this.clients) this.send(client, { type: 'files', files });
  }

  private notify(): void {
    this.options.onChanged?.(this.session());
  }

  private pingClients(): void {
    for (const client of this.clients) {
      if (this.alive.get(client) === false) {
        client.terminate();
        continue;
      }
      this.alive.set(client, false);
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }

  /** 中止并清理进行中的上传（断开 / 超限 / 失败），不留半截临时文件。 */
  private cleanupUpload(state: ConnectionState | undefined): void {
    const upload = state?.upload;
    if (!upload) return;
    state.upload = null;
    upload.stream.destroy();
    try {
      unlinkSync(upload.tempPath);
    } catch {
      // 已 rename 或已删除
    }
  }

  /** 启动时从落盘目录重建接收列表（关闭弹窗再打开后仍可见）。 */
  private scanReceived(): void {
    this.received.length = 0;
    this.receivedPaths.clear();
    let entries: { name: string; mtimeMs: number }[] = [];
    try {
      entries = readdirSync(this.receivedDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.endsWith(PART_SUFFIX))
        .map((entry) => {
          const path = join(this.receivedDir, entry.name);
          return { name: entry.name, mtimeMs: statSync(path).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, PHONE_LINK_MAX_FILES);
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(this.receivedDir, entry.name);
      try {
        const size = statSync(path).size;
        const file: PhoneLinkFile = {
          id: randomUUID(),
          name: entry.name.slice(0, 255),
          size,
          receivedAt: Math.round(entry.mtimeMs),
        };
        this.received.push(file);
        this.receivedPaths.set(file.id, path);
      } catch {
        // 扫描期间被移动 / 删除：跳过
      }
    }
  }
}
