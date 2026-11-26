/** 按中文约 300 字/分钟、英文约 200 词/分钟估算阅读时间，另留 2 秒反应时间。 */
export function bubbleReadingMs(text: string): number {
  const words = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? [];
  const characters = Array.from(
    text.replace(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g, '').replace(/[\s\p{P}\p{S}]/gu, ''),
  ).length;
  return Math.max(5000, Math.ceil(2000 + characters * 200 + words.length * 300));
}
