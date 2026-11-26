import { useEffect, useRef, useState } from 'react';
import { ipcSchema } from '@urchin/ipc-contract';
import type { IpcRes } from '@urchin/ipc-contract';
/** 只有用户点击才在线核验并读取原邮件；不加载HTML或远程资源，不触发模型外发。 */
export function EmailSourceReference({ sourceId }: { sourceId: string }) {
  const [result, setResult] = useState<IpcRes<'mail.source.read'> | null>(null),
    [busy, setBusy] = useState(false);
  const epoch = useRef(0),
    lifecycle = useRef({ alive: true });
  useEffect(() => {
    const life = { alive: true };
    lifecycle.current = life;
    setBusy(false);
    return () => {
      life.alive = false;
    };
  }, [sourceId]);
  const read = async () => {
    const current = ++epoch.current,
      life = lifecycle.current;
    setBusy(true);
    setResult(null);
    try {
      const value = ipcSchema['mail.source.read'].res.parse(
        await window.urchin.invoke('mail.source.read', { sourceId, confirmed: true }),
      );
      if (life.alive && current === epoch.current) setResult(value);
    } catch {
      if (life.alive && current === epoch.current) setResult({ sourceId, valid: false });
    } finally {
      if (life.alive && current === epoch.current) setBusy(false);
    }
  };
  const selected = result?.sourceId === sourceId ? result : null;
  return (
    <section aria-label="邮件来源">
      <button type="button" disabled={busy} onClick={() => void read()}>
        读取关联邮件（不外发）
      </button>
      {selected &&
        (selected.valid ? (
          <>
            <p>
              {selected.subject} · {selected.from}
            </p>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                maxHeight: 240,
                overflow: 'auto',
              }}
            >
              {selected.text}
            </pre>
            <button type="button" onClick={() => setResult(null)}>
              收起原文
            </button>
          </>
        ) : (
          <p role="alert">来源已失效或无法在线核验，未打开其他邮件。</p>
        ))}
    </section>
  );
}
