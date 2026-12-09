import { useEffect, useState } from 'react';

/**
 * 取 urchin://file-resource 访问令牌（主进程进程级随机串）。
 *
 * 令牌经 file.resourceToken 通道下发，只有 preload 暴露 urchin API 的受信来源
 * 才拿得到；file-resource 协议缺令牌一律 403。取不到时返回 null，调用方不渲染
 * 本地资源（避免用空 src 触发解码失败兜底）。
 */
export function useFileResourceToken(): string | null {
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = (await window.urchin.invoke('file.resourceToken', {})) as { token: string };
        if (!cancelled) setToken(res.token);
      } catch {
        /* 保持 null：本地资源不渲染 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return token;
}
