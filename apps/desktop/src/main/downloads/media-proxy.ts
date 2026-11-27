import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { networkUrl, rewriteManifest } from './media-manifest';

export interface MediaProxy {
  url: string;
  close(): Promise<void>;
  error(): string | undefined;
}
/** Loopback gateway keeps browser cookies/proxy handling out of the FFmpeg command line. */
export async function createMediaProxy(input: string, fetcher: typeof fetch): Promise<MediaProxy> {
  networkUrl(input);
  const secret = randomBytes(24).toString('hex');
  let origin = '';
  let failure: string | undefined;
  const controllers = new Set<AbortController>();
  const wrap = (url: string): string => {
    // Keep DASH placeholders visible so FFmpeg substitutes Number/Time/RepresentationID.
    const encoded = encodeURIComponent(url).replace(
      /%24(.*?)%24/g,
      (_all: string, value: string) => `$${decodeURIComponent(value)}$`,
    );
    return `${origin}/${secret}/asset${/\.(m3u8|mpd|ts|m4s|mp4|aac)(?:$|[?#])/i.exec(url)?.[0]?.split(/[?#]/)[0] ?? '.bin'}?url=${encoded}`;
  };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const request = new URL(req.url ?? '/', origin);
      if (
        !request.pathname.startsWith(`/${secret}/asset`) ||
        !['GET', 'HEAD'].includes(req.method ?? '')
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      const target = networkUrl(request.searchParams.get('url') ?? '');
      const controller = new AbortController();
      controllers.add(controller);
      const timer = setTimeout(() => controller.abort(), 60000);
      res.on('close', () => controller.abort());
      try {
        const headers: Record<string, string> = {};
        if (req.headers.range) headers.Range = req.headers.range;
        const response = await fetcher(target, {
          headers,
          signal: controller.signal,
          method: req.method,
        });
        if (!response.ok) {
          res.writeHead(response.status);
          res.end();
          return;
        }
        const mime = response.headers.get('content-type') ?? '';
        const manifest = /\.(m3u8|mpd)(?:$|[?#])/i.test(target) || /mpegurl|dash\+xml/i.test(mime);
        if (manifest) {
          if (Number(response.headers.get('content-length')) > 2 * 1024 * 1024)
            throw new Error('媒体清单过大');
          const reader = response.body?.getReader();
          let text = '';
          const decoder = new TextDecoder();
          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              text += decoder.decode(value, { stream: true });
              if (text.length > 2 * 1024 * 1024) {
                await reader.cancel();
                throw new Error('媒体清单过大');
              }
            }
          }
          text += decoder.decode();
          const output = rewriteManifest(text, response.url || target, wrap);
          res.writeHead(200, {
            'Content-Type': mime || 'application/octet-stream',
            'Content-Length': Buffer.byteLength(output),
            Connection: 'close',
          });
          res.end(output);
        } else {
          const headersOut: Record<string, string> = {};
          for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const value = response.headers.get(key);
            if (value) headersOut[key] = value;
          }
          res.writeHead(response.status, headersOut);
          if (response.body && req.method !== 'HEAD')
            await pipeline(
              Readable.fromWeb(
                response.body as import('node:stream/web').ReadableStream<Uint8Array>,
              ),
              res,
            );
          else res.end();
        }
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
      }
    })().catch((error: unknown) => {
      failure =
        error instanceof Error && /DRM|点播|清单|资源地址/.test(error.message)
          ? error.message
          : '媒体资源请求失败';
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法启动媒体下载');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: wrap(input),
    error: () => failure,
    close: async () => {
      for (const controller of controllers) controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
