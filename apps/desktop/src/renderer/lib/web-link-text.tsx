export interface WebLinkTextProps {
  readonly text: string;
  readonly onOpenWebLink: (url: string) => Promise<void>;
}

interface TextPart {
  readonly text: string;
  readonly url?: string;
}

const WEB_LINK_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_LINK_PUNCTUATION = /[、，。；！？）】》]+$/u;
const BALANCED_LINK_TRAILING = new Set([')', ']', '}']);

export function webLinkTextParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(WEB_LINK_PATTERN)) {
    const raw = match[0];
    const start = match.index;
    let end = start + raw.length;
    while (end > start) {
      const last = raw[end - start - 1]!;
      if (TRAILING_LINK_PUNCTUATION.test(last)) {
        end--;
        continue;
      }
      if (BALANCED_LINK_TRAILING.has(last)) {
        const opening = last === ')' ? '(' : last === ']' ? '[' : '{';
        const value = raw.slice(0, end - start);
        if (value.split(last).length <= value.split(opening).length) break;
        end--;
        continue;
      }
      break;
    }
    const trimmed = raw.slice(0, end - start);
    const url = safeWebLink(trimmed);
    if (!url) continue;
    if (start > cursor) parts.push({ text: text.slice(cursor, start) });
    parts.push({ text: trimmed, url });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts.length > 0 ? parts : [{ text }];
}

export function safeWebLink(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function WebLinkText({ text, onOpenWebLink }: WebLinkTextProps) {
  return (
    <>
      {webLinkTextParts(text).map((part, index) =>
        part.url ? (
          <a
            key={`${index}-${part.url}`}
            href={part.url}
            target="_blank"
            rel="noopener noreferrer"
            className="cursor-pointer text-primary underline underline-offset-2 hover:no-underline"
            draggable={false}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!part.url) return;
              void onOpenWebLink(part.url).catch(() => undefined);
            }}
          >
            {part.text}
          </a>
        ) : (
          <span key={`${index}-${part.text}`}>{part.text}</span>
        ),
      )}
    </>
  );
}
