/** Reject credential-shaped data instead of quietly uploading or altering a bound action. */
export function assertEryaOutboundSafe(body: string, credential?: string) {
  if (
    (credential && body.includes(credential)) ||
    /\b(?:Bearer\s+[A-Za-z0-9._~+/-]{12,}|sk-[A-Za-z0-9_-]{16,})/i.test(body) ||
    /(?:["']?(?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie|authorization|密码|密钥)["']?\s*[:=：]\s*["']?)[^\s"',;\\]{6,}/i.test(
      body,
    )
  ) {
    throw Error('OUTBOUND_DENIED');
  }
}
