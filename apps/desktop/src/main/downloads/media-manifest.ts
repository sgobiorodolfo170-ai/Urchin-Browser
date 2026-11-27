import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

export function networkUrl(value: string, base?: string): string {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('媒体清单包含不支持的资源地址');
  return url.href;
}
/** All remote media remains HTTP(S); file/concat/data protocols cannot escape through manifests. */
export function rewriteManifest(
  text: string,
  base: string,
  proxy: (url: string) => string,
): string {
  if (text.length > 2 * 1024 * 1024) throw new Error('媒体清单过大');
  if (text.trimStart().startsWith('#EXTM3U')) {
    if (!text.includes('#EXT-X-STREAM-INF') && !text.includes('#EXT-X-ENDLIST'))
      throw new Error('本期支持点播，暂不支持直播录制');
    if (
      /#EXT-X-(?:SESSION-)?KEY:[^\r\n]*(?:METHOD=(?!NONE(?:,|$)|AES-128(?:,|$))|KEYFORMAT="(?!identity")|KEYFORMAT=(?!"?identity))/.test(
        text,
      )
    )
      throw new Error('该媒体使用 DRM 或不支持的加密方式');
    return text
      .split(/\r?\n/)
      .map((line) => {
        if (!line.trim()) return line;
        if (!line.startsWith('#')) return proxy(networkUrl(line.trim(), base));
        return line.replace(
          /URI="([^"]+)"/g,
          (_all: string, uri: string) => `URI="${proxy(networkUrl(uri, base))}"`,
        );
      })
      .join('\n');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('不支持带实体声明的媒体清单');
  const document = new DOMParser({
    onError: () => {
      throw new Error('DASH 清单格式无效');
    },
  }).parseFromString(text, 'application/xml');
  const root = document.documentElement;
  if (root?.localName !== 'MPD') throw new Error('不是有效的 HLS/DASH 清单');
  if (root.getAttribute('type') === 'dynamic') throw new Error('本期支持点播，暂不支持直播录制');
  if (document.getElementsByTagNameNS('*', 'ContentProtection').length)
    throw new Error('该媒体使用 DRM，暂不支持下载');
  const walk = (element: typeof root, inherited: string): void => {
    if (element.getAttribute('xlink:href')) throw new Error('暂不支持外部引用的 DASH 清单');
    const bases = Array.from(element.childNodes).filter(
      (node) => node.nodeType === 1 && (node as typeof root).localName === 'BaseURL',
    ) as (typeof root)[];
    const effective = bases[0]?.textContent?.trim()
      ? networkUrl(bases[0].textContent.trim(), inherited)
      : inherited;
    for (const node of bases)
      node.textContent = proxy(networkUrl(node.textContent?.trim() ?? '', inherited));
    for (const attr of ['media', 'initialization', 'sourceURL', 'href']) {
      const value = element.getAttribute(attr);
      if (value) element.setAttribute(attr, proxy(networkUrl(value, effective)));
    }
    for (const node of Array.from(element.childNodes))
      if (node.nodeType === 1 && (node as typeof root).localName !== 'BaseURL')
        walk(node as typeof root, effective);
  };
  walk(root, base);
  return new XMLSerializer().serializeToString(document);
}
