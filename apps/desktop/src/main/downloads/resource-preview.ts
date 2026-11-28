import { nativeImage, type WebContents } from 'electron';
import type { PageResource } from '@urchin/ipc-contract';
const MAX_BYTES = 8 * 1024 * 1024;
/** Preview only snapshot-listed resources, using their page session and bounded image decoding. */
export async function previewResource(
  contents: WebContents,
  resource: PageResource,
): Promise<string | undefined> {
  let bytes: Buffer | undefined;
  if (resource.url.startsWith('blob:')) {
    const script = `(async () => {
      try {
        const response = await fetch(${JSON.stringify(resource.url)}, {signal: AbortSignal.timeout(3000)});
        const blob = await response.blob();
        if (!response.ok || blob.size > ${MAX_BYTES}) return null;
        return await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => resolve(null); reader.readAsDataURL(blob); });
      } catch { return null; }
    })()`;
    const origin = new URL(resource.url.slice(5)).origin;
    const deadline = Date.now() + 4000;
    for (const frame of contents.mainFrame.framesInSubtree
      .filter((frame) => {
        try {
          return new URL(frame.url).origin === origin;
        } catch {
          return false;
        }
      })
      .slice(0, 10)) {
      if (Date.now() >= deadline) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result: unknown = await Promise.race([
        frame.executeJavaScript(script).catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), deadline - Date.now());
        }),
      ]).finally(() => clearTimeout(timer));
      if (
        typeof result === 'string' &&
        result.length <= MAX_BYTES * 1.4 &&
        /^data:[^,]*;base64,/.test(result)
      ) {
        bytes = Buffer.from(result.slice(result.indexOf(',') + 1), 'base64');
        break;
      }
    }
  } else {
    const response = await contents.session.fetch(resource.url, {
      headers: { Referer: contents.getURL() },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_BYTES) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body?.getReader();
    if (!reader) return;
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > MAX_BYTES) return;
        chunks.push(Buffer.from(part.value));
      }
    } finally {
      await reader.cancel();
    }
    bytes = Buffer.concat(chunks);
  }
  if (!bytes?.length || bytes.length > MAX_BYTES) return;
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return;
  const { width, height } = image.getSize();
  const ratio = Math.min(1, 960 / Math.max(width, height));
  const data = image
    .resize({
      width: Math.max(1, Math.round(width * ratio)),
      height: Math.max(1, Math.round(height * ratio)),
    })
    .toJPEG(70);
  if (data.length > 380000) return;
  return 'data:image/jpeg;base64,' + data.toString('base64');
}
