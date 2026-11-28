import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { EryaMarkdown, summarizeEryaReply } from '../../src/renderer/erya/markdown';
import { EryaMarkdownEditor } from '../../src/renderer/erya/markdown-editor';
describe('二丫 Markdown', () => {
  it('renders structure while blocking HTML, script links and remote images', () => {
    const { container } = render(
      <EryaMarkdown
        source={
          '# 标题\n\n**重点**\n\n- 条目\n\n<script>alert(1)</script>\n\n[危险](javascript:alert(1))\n\n![跟踪](https://example.invalid/a.png)'
        }
      />,
    );
    expect(screen.getByRole('heading', { name: '标题' })).toBeInTheDocument();
    expect(container.querySelector('strong')).toHaveTextContent('重点');
    expect(container.querySelector('li')).toHaveTextContent('条目');
    expect(container.querySelector('script, img, a')).toBeNull();
  });
  it('prioritizes conclusions and bounds bubble content without changing the original', () => {
    const source =
      '背景说明'.repeat(100) + '\n\n## 结论\n**已完成**，下一步验收。\n\n```js\nsecretCode()\n```';
    const summary = summarizeEryaReply(source);
    expect(summary.startsWith('## 结论')).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(260);
    expect(summary).not.toContain('secretCode');
    expect(source).toContain('secretCode');
  });
  it('edits rich text as Markdown, formats typed Markdown on blur and handles external reset', () => {
    const change = vi.fn();
    const { rerender } = render(
      <EryaMarkdownEditor value="**重点**" onChange={change} onKeyDown={vi.fn()} />,
    );
    const editor = screen.getByRole('textbox');
    expect(editor.querySelector('strong')).toHaveTextContent('重点');
    editor.innerHTML = '<strong>修改</strong><p>内容</p>';
    fireEvent.input(editor);
    expect(change).toHaveBeenCalledWith('**修改**\n\n内容');
    rerender(<EryaMarkdownEditor value="# 新标题" onChange={change} onKeyDown={vi.fn()} />);
    fireEvent.blur(editor);
    expect(screen.getByRole('heading', { name: '新标题' })).toBeInTheDocument();
    rerender(<EryaMarkdownEditor value="" onChange={change} onKeyDown={vi.fn()} />);
    expect(editor).toBeEmptyDOMElement();
  });
});
