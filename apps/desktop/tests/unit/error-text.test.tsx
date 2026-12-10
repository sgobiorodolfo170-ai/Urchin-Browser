import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  CompactErrorText,
  ERROR_MAX_CHARS,
  ERROR_MAX_LINES,
  errorLineKey,
  foldErrorLines,
  foldedErrorText,
  summarizeError,
} from '../../src/renderer/lib/error-text';

describe('error-text folding', () => {
  it('normalizes paths and numbers into the same key', () => {
    expect(errorLineKey("EPERM: operation not permitted, unlink 'C:\\tmp\\a.tmp'")).toBe(
      errorLineKey("EPERM: operation not permitted, unlink 'C:\\tmp\\b.tmp'"),
    );
    expect(errorLineKey('其他窗口仍有 2 个标签打开')).toBe(
      errorLineKey('其他窗口仍有 5 个标签打开'),
    );
  });

  it('keeps different kinds of errors apart', () => {
    expect(errorLineKey("EPERM: operation not permitted, unlink 'C:\\tmp\\a.tmp'")).not.toBe(
      errorLineKey("ENOENT: no such file or directory, open 'C:\\tmp\\a.tmp'"),
    );
  });

  it('folds repeated and same-kind lines while keeping the first text', () => {
    const lines = foldErrorLines(
      [
        "EPERM: operation not permitted, unlink 'C:\\tmp\\a.tmp'",
        "EPERM: operation not permitted, unlink 'C:\\tmp\\b.tmp'",
        '',
        'ENOENT: no such file or directory',
      ].join('\n'),
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      count: 2,
      text: "EPERM: operation not permitted, unlink 'C:\\tmp\\a.tmp'",
    });
    expect(lines[1]).toMatchObject({ count: 1, text: 'ENOENT: no such file or directory' });
  });

  it('annotates folded groups with a multiplier', () => {
    expect(foldedErrorText(foldErrorLines('失败\n失败\n另一种错误'))).toBe(
      '失败（×2）\n另一种错误',
    );
  });
});

describe('error-text summary', () => {
  it('leaves short distinct errors untouched', () => {
    expect(summarizeError('工作区名称不能为空')).toEqual({
      text: '工作区名称不能为空',
      condensed: false,
    });
  });

  it('clamps a single over-long line to the character budget', () => {
    const raw = '错'.repeat(ERROR_MAX_CHARS * 3);
    const summary = summarizeError(raw);

    expect(summary.condensed).toBe(true);
    expect(summary.text).toHaveLength(ERROR_MAX_CHARS + 1);
    expect(summary.text.endsWith('…')).toBe(true);
  });

  it('clamps the number of distinct lines shown', () => {
    const raw = Array.from(
      { length: ERROR_MAX_LINES + 3 },
      (_, i) => `错误类型 ${String.fromCharCode(65 + i)}`,
    ).join('\n');
    const summary = summarizeError(raw);

    expect(summary.condensed).toBe(true);
    expect(summary.text.split('\n')).toHaveLength(ERROR_MAX_LINES);
    expect(summary.text.endsWith('…')).toBe(true);
  });
});

describe('CompactErrorText', () => {
  it('folds many similar errors into one line with a count', () => {
    const raw = Array.from({ length: 30 }, (_, i) => `EPERM: unlink 'C:\\tmp\\file-${i}.tmp'`).join(
      '\n',
    );
    render(<CompactErrorText message={raw} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('×30');
    expect(alert.textContent.length).toBeLessThan(ERROR_MAX_CHARS);
    expect(alert).toHaveAttribute('title', raw);
    // 仅折叠、未截断时无需展开：被折叠的都是同类行。
    expect(screen.queryByRole('button', { name: '展开' })).not.toBeInTheDocument();
  });

  it('expands and collapses the full folded text on demand', () => {
    const long = '错误'.repeat(ERROR_MAX_CHARS * 2);
    render(<CompactErrorText message={long} />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent.length).toBeLessThanOrEqual(ERROR_MAX_CHARS + 1);

    fireEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(alert).toHaveTextContent(long);
    expect(screen.getByRole('button', { name: '收起' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(alert.textContent.length).toBeLessThanOrEqual(ERROR_MAX_CHARS + 1);
  });
});
