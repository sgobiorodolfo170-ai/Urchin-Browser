import { describe, expect, it } from 'vitest';
import { importEryaText } from '../../src/renderer/erya/text-import';
function file(text: string, name = 'note.md') {
  const bytes = new TextEncoder().encode(text);
  return { name, size: bytes.byteLength, arrayBuffer: () => Promise.resolve(bytes.buffer) } as File;
}
describe('explicit text import into Erya drafts', () => {
  it('preserves Unicode and newlines and appends to the original draft', async () => {
    expect(await importEryaText(file('内容\n第二行'), '指令')).toBe('指令\n\n内容\n第二行');
  });
  it('rejects unsupported types, oversized files, binary controls, empty and oversized drafts', async () => {
    await expect(importEryaText(file('x', 'x.exe'), '')).rejects.toThrow();
    await expect(importEryaText({ ...file('x'), size: 16385 }, '')).rejects.toThrow();
    await expect(importEryaText(file('x\0y'), '')).rejects.toThrow();
    await expect(importEryaText(file(' '), '')).rejects.toThrow();
    await expect(importEryaText(file('x'), 'y'.repeat(4096))).rejects.toThrow();
  });
});
