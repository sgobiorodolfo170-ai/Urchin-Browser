import { forwardRef, useLayoutEffect, useRef, type KeyboardEventHandler } from 'react';
import { renderEryaMarkdown } from './markdown';
/** Serialize only supported editing elements; pasted HTML never enters the editor. */
export function editorMarkdown(root: HTMLElement): string {
  const read = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof HTMLElement)) return '';
    const content = Array.from(node.childNodes).map(read).join('');
    const tag = node.tagName;
    if (tag === 'BR') return '\n';
    if (tag === 'STRONG' || tag === 'B') return `**${content}**`;
    if (tag === 'EM' || tag === 'I') return `*${content}*`;
    if (tag === 'DEL') return `~~${content}~~`;
    if (tag === 'PRE') {
      const language = node.querySelector('code')?.className.match(/language-([\w+-]+)/)?.[1] ?? '';
      return '\n```' + language + '\n' + (node.textContent ?? '').replace(/\n$/, '') + '\n```\n';
    }
    if (tag === 'CODE') return '`' + content + '`';
    if (/^H[1-6]$/.test(tag)) return '#'.repeat(Number(tag[1])) + ' ' + content + '\n\n';
    if (tag === 'A') return `[${content}](${node.getAttribute('href') ?? ''})`;
    if (tag === 'INPUT') return (node as HTMLInputElement).checked ? '[x] ' : '[ ] ';
    if (tag === 'HR') return '\n---\n';
    if (tag === 'TABLE') {
      const rows = Array.from(node.querySelectorAll('tr')).map(
        (row) =>
          '| ' +
          Array.from(row.children)
            .map((cell) =>
              Array.from(cell.childNodes)
                .map(read)
                .join('')
                .trim()
                .replace(/\|/g, '\\|')
                .replace(/\n/g, '<br>'),
            )
            .join(' | ') +
          ' |',
      );
      if (rows.length)
        rows.splice(
          1,
          0,
          '| ' +
            Array.from(node.querySelector('tr')?.children ?? [])
              .map(() => '---')
              .join(' | ') +
            ' |',
        );
      return '\n\n' + rows.join('\n') + '\n\n';
    }
    if (tag === 'LI')
      return (
        (node.parentElement?.tagName === 'OL'
          ? `${Array.from(node.parentElement.children).indexOf(node) + 1}. `
          : '- ') +
        content.trim() +
        '\n'
      );
    if (tag === 'BLOCKQUOTE')
      return (
        content
          .trim()
          .split('\n')
          .map((line) => '> ' + line)
          .join('\n') + '\n\n'
      );
    if (tag === 'DIV') return '\n' + content;
    if (['P', 'UL', 'OL'].includes(tag))
      return (node.previousSibling ? '\n\n' : '') + content + '\n\n';
    return content;
  };
  return Array.from(root.childNodes).map(read).join('').trimEnd();
}
export const EryaMarkdownEditor = forwardRef<
  HTMLDivElement,
  {
    value: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  }
>(function EryaMarkdownEditor({ value, disabled, onChange, onKeyDown }, forwardedRef) {
  const root = useRef<HTMLDivElement | null>(null);
  const emitted = useRef<string | null>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (root.current && value !== emitted.current) {
      root.current.innerHTML = renderEryaMarkdown(value);
      emitted.current = value;
    }
  }, [value]);
  const publish = () => {
    if (!root.current || composing.current) return;
    const next = editorMarkdown(root.current);
    if (next.length > 4096) {
      root.current.innerHTML = renderEryaMarkdown(value);
      return;
    }
    emitted.current = next;
    onChange(next);
  };
  return (
    <div
      ref={(node) => {
        root.current = node;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      }}
      className="erya-markdown erya-markdown-editor"
      role="textbox"
      aria-label="给二丫下达指令"
      aria-multiline="true"
      aria-disabled={disabled}
      contentEditable={!disabled}
      suppressContentEditableWarning
      data-placeholder="提出问题或后续修改要求…"
      onInput={publish}
      onKeyDown={onKeyDown}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        publish();
      }}
      onBlur={() => {
        if (root.current && !composing.current) root.current.innerHTML = renderEryaMarkdown(value);
      }}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain');
        const selection = window.getSelection();
        if (!selection?.rangeCount || !root.current?.contains(selection.anchorNode)) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        publish();
      }}
      onDrop={(event) => event.preventDefault()}
    />
  );
});
