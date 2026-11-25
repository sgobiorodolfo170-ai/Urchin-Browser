/** 文件仅导入用户草稿，不代表读取网页、外发或长期记忆授权。 */
export async function importEryaText(file: File, draft: string): Promise<string> {
  if (!/\.(txt|md)$/i.test(file.name) || file.size > 16384)
    throw Error('请选择16KiB以内的TXT或Markdown文本。');
  const text = new TextDecoder('utf-8', { fatal: true })
    .decode(await file.arrayBuffer())
    .replace(/^\uFEFF/, '');
  if ([...text].some((char) => char.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(char)))
    throw Error('文件包含非文本控制字符。');
  const next = draft ? draft + '\n\n' + text : text;
  if (!text.trim() || next.length > 4096)
    throw Error('导入后草稿须为1至4096字符，请缩短文本后重试。');
  return next;
}
