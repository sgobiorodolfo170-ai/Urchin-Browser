/**
 * 错误文本的紧凑呈现（2026-12-10 用户反馈：工作区编辑弹窗的报错文本过长）。
 *
 * 背景：IPC / 文件系统错误的原文可能非常长——包含超长路径、多行堆栈，或同一种
 * 错误逐文件重复（例如递归删除被占用目录时每个文件一行 EPERM）。直接整段渲染
 * 会把弹窗撑大，也几乎读不出有用信息。
 *
 * 本模块只做展示层处理，不改错误原文：
 * - 同类行折叠：抹掉路径 / UUID / 十六进制 / 数字等易变片段后分组，同组只显示
 *   一行并标注「×N」；
 * - 长度上限：默认最多显示 ERROR_MAX_LINES 行、ERROR_MAX_CHARS 个字符，超出
 *   部分以省略号收起，可展开查看完整（折叠后的）文本；
 * - 完整原文保留在 title 与展开态中，排查时信息不丢失。
 */
import { useState } from 'react';
import { cn } from './utils';

/** 收起态最多显示的字符数（含省略号前的原文）。 */
export const ERROR_MAX_CHARS = 200;
/** 收起态最多显示的折叠行数。 */
export const ERROR_MAX_LINES = 4;

export interface FoldedErrorLine {
  /** 同类判定键（去掉易变片段后的「骨架」）。 */
  readonly key: string;
  /** 该组第一行的原文，作为代表展示。 */
  readonly text: string;
  /** 同组出现次数（≥1）。 */
  readonly count: number;
}

/**
 * 生成同类判定键：抹掉路径、UUID、十六进制与数字，只保留错误「骨架」。
 * 例：`EPERM: ..., unlink 'C:\a\b.tmp'` 与 `EPERM: ..., unlink 'C:\a\c.tmp'`
 * 归一为同一键，从而折叠成一行。
 */
export function errorLineKey(line: string): string {
  return (
    line
      // 引号内且含路径分隔符的片段整体视为路径（路径可能含空格，如 Program Files）
      .replace(/(['"])([^'"\r\n]*[\\/][^'"\r\n]*)\1/g, '<path>')
      // 未加引号的路径（Windows 盘符或 POSIX 绝对路径）
      .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s'"\\/]+)+/g, '<path>')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
      .replace(/0x[0-9a-f]+/gi, '<hex>')
      .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
      .replace(/\d+/g, '#')
      .trim()
  );
}

/** 按行拆分错误原文，并把同类行折叠成一组（保留首次出现的原文）。 */
export function foldErrorLines(raw: string): FoldedErrorLine[] {
  const groups = new Map<string, { key: string; text: string; count: number }>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const text = rawLine.trim();
    if (!text) continue;
    const key = errorLineKey(text);
    const existing = groups.get(key);
    if (existing) existing.count += 1;
    else groups.set(key, { key, text, count: 1 });
  }
  return [...groups.values()];
}

/** 折叠后的完整文本：同类行追加「（×N）」。 */
export function foldedErrorText(lines: readonly FoldedErrorLine[]): string {
  return lines
    .map((line) => (line.count > 1 ? `${line.text}（×${line.count}）` : line.text))
    .join('\n');
}

export interface ErrorSummary {
  /** 收起态展示文本（已折叠、已截断）。 */
  readonly text: string;
  /** 是否因行数或长度上限被收起（决定是否提供展开入口）。 */
  readonly condensed: boolean;
}

/** 计算收起态摘要：先折叠同类行，再套用行数与字符数上限。 */
export function summarizeError(raw: string): ErrorSummary {
  const lines = foldErrorLines(raw);
  const full = foldedErrorText(lines);
  if (lines.length <= ERROR_MAX_LINES && full.length <= ERROR_MAX_CHARS) {
    return { text: full, condensed: false };
  }
  const head = foldedErrorText(lines.slice(0, ERROR_MAX_LINES));
  const text = head.length > ERROR_MAX_CHARS ? head.slice(0, ERROR_MAX_CHARS).trimEnd() : head;
  return { text: `${text}…`, condensed: true };
}

/**
 * 紧凑错误文本：默认显示折叠 + 截断后的摘要，超限时可展开。
 * 完整原文放在 title 上，长文本始终 break-words，不再撑宽或撑高容器。
 */
export function CompactErrorText({
  message,
  className,
}: {
  readonly message: string;
  readonly className?: string;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const summary = summarizeError(message);
  const full = foldedErrorText(foldErrorLines(message));
  return (
    <div className={cn('min-w-0', className)}>
      <p
        role="alert"
        title={message}
        className={cn(
          'whitespace-pre-wrap break-words text-xs text-error',
          expanded && 'max-h-32 overflow-y-auto',
        )}
      >
        {expanded ? full : summary.text}
      </p>
      {summary.condensed && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-0.5 text-[11px] text-text-secondary hover:text-text"
        >
          {expanded ? '收起' : '展开'}
        </button>
      )}
    </div>
  );
}
