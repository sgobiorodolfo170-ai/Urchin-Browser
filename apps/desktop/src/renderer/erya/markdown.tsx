import { useMemo } from 'react';
import { Marked } from 'marked';
import { safeNoteUrl } from '../notebook/note-markdown';
import './markdown.css';
const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const parser = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens),
        url = safeNoteUrl(href);
      return url
        ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : label;
    },
  },
});
export const renderEryaMarkdown = (source: string) => parser.parse(source, { async: false });
export function EryaMarkdown({ source }: { source: string }) {
  const html = useMemo(() => renderEryaMarkdown(source), [source]);
  return <div className="erya-markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
/** Extractive summary: keep original assertions, prioritizing explicit conclusions over setup. */
export function summarizeEryaReply(source: string): string {
  const withoutCode = source.replace(/```[\s\S]*?```/g, '\n').replace(/~~~[\s\S]*?~~~/g, '\n');
  const blocks = withoutCode
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const preferred = blocks.filter((s) =>
    /^(?:#{1,6}\s*)?(?:\*\*)?(?:结论|总结|主要|关键|结果|建议|注意|风险|下一步)/.test(s),
  );
  const remaining = blocks.filter(
    (s) => !preferred.includes(s) && !/^(好的|当然|以下是|下面是)/.test(s),
  );
  const picked = [...preferred, ...remaining].slice(0, 3).join('\n\n');
  if (!picked) return '回复包含代码或详细内容，请在“会话”中查看。';
  const lines = picked.split('\n').slice(0, 6).join('\n');
  const result = lines.length > 260 ? lines.slice(0, 259) + '…' : lines;
  return result;
}
