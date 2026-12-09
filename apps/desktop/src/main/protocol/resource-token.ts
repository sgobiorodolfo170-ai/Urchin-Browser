/**
 * urchin://file-resource 访问令牌（主进程内生成，供受信渲染层取用）
 *
 * 为什么需要：file-resource 只靠 Referer 白名单挡不住远程网页——远程页面可用
 * `referrerpolicy="no-referrer"` 清空 Referer 绕过（空 Referer 原本为兼容媒体
 * 子资源请求而放行）。令牌是唯一可信渲染层才拿得到的凭证：preload 只对
 * urchin: / file: / localhost 暴露 urchin API，BrowserView 不注入 preload，
 * 远程网页无从取得令牌，因此也无法伪造 file-resource 请求。
 *
 * 单进程单令牌：主进程模块加载时生成一次，窗口重建/会话恢复后仍然有效。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN = randomBytes(32).toString('hex');

/** 取当前进程令牌（仅主进程内部与 file.resourceToken 通道使用）。 */
export function getFileResourceToken(): string {
  return TOKEN;
}

/** 常量时间比对请求携带的令牌；长度不等或为空一律拒绝。 */
export function isValidFileResourceToken(provided: string | null): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(TOKEN, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
