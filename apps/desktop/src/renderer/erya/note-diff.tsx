/** 线性时间提取公共前后缀；中间整段按连续替换展示，不冒充最小编辑差异。 */
export function noteChangeRegion(before: string, after: string) {
  const a = before.split('\n'),
    b = after.split('\n');
  let prefix = 0,
    suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  return {
    changed: before !== after,
    prefix,
    suffix,
    removed: a.slice(prefix, a.length - suffix),
    added: b.slice(prefix, b.length - suffix),
  };
}
export function NoteChangePreview({ before, after }: { before: string; after: string }) {
  const diff = noteChangeRegion(before, after);
  if (!diff.changed) return <p>正文未变化，请核对标题。</p>;
  const style = {
    whiteSpace: 'pre-wrap' as const,
    overflowWrap: 'anywhere' as const,
    maxHeight: 180,
    overflow: 'auto',
  };
  return (
    <details>
      <summary>查看正文变更区段</summary>
      <p>
        连续替换区：移除{diff.removed.length}行，写入{diff.added.length}行；保留前{diff.prefix}
        行、后{diff.suffix}行。
      </p>
      <p>移除：</p>
      <pre style={style}>{diff.removed.join('\n') || '（空）'}</pre>
      <p>写入：</p>
      <pre style={style}>{diff.added.join('\n') || '（空）'}</pre>
    </details>
  );
}
