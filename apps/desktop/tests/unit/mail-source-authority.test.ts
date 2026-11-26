// @vitest-environment node
import { it, expect, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { MailManager } from '../../src/main/mail/mail-manager';
import type { TranslateManager } from '../../src/main/translate/translate-manager';
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {}, shell: {} }));
import { registerMailHandlers } from '../../src/main/mail/register-handlers';
it('requires the trusted main frame before and after asynchronous native source reading', async () => {
  const handlers = new Map<string, (event: unknown, req: unknown) => Promise<unknown>>();
  const sender = {},
    frame = {};
  let active = true;
  const read = vi.fn(() =>
    Promise.resolve({ sourceId: 'a'.repeat(64), valid: true, text: 'PRIVATE_SOURCE' }),
  );
  registerMailHandlers({
    ipcMain: {
      handle: (name: string, handler: (e: unknown, r: unknown) => Promise<unknown>) =>
        handlers.set(name, handler),
    } as unknown as IpcMain,
    mailManager: {
      setNotifyNewMessage: () => undefined,
      setNotifyFoldersUpdated: () => undefined,
    } as unknown as MailManager,
    getMainWindow: () => null,
    translateManager: {} as TranslateManager,
    authorizeSource: (s, f) => active && s === sender && f === frame,
    readSource: read,
  });
  const invoke = handlers.get('mail.source.read')!,
    request = { sourceId: 'a'.repeat(64), confirmed: true };
  expect(await invoke({ sender, senderFrame: {} }, request)).toMatchObject({ code: 'PERMISSION' });
  expect(read).not.toHaveBeenCalled();
  expect(await invoke({ sender, senderFrame: frame }, request)).toMatchObject({
    valid: true,
    text: 'PRIVATE_SOURCE',
  });
  read.mockImplementationOnce(() => {
    active = false;
    return Promise.resolve({ sourceId: request.sourceId, valid: true, text: 'PRIVATE_SOURCE' });
  });
  const result = await invoke({ sender, senderFrame: frame }, request);
  expect(result).toMatchObject({ code: 'PERMISSION' });
  expect(JSON.stringify(result)).not.toContain('PRIVATE_SOURCE');
});
