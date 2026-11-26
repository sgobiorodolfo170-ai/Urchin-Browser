// @vitest-environment node
import { it, expect } from 'vitest';
import { createServer as createNetServer, type Socket } from 'node:net';
import { ImapClient } from '../../src/main/mail/imap-client';
it('reads real loopback IMAP envelope identity and MIME under the same controlled path', async () => {
  const sockets = new Set<Socket>();
  const mime =
    'Message-ID: <meeting@example.invalid>\r\nReferences: <prior@example.invalid>\r\nFrom: Author <author@example.invalid>\r\nTo: sender@example.invalid\r\nSubject: Synthetic meeting\r\nDate: Thu, 26 Nov 2026 09:00:00 +0800\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nExplicit meeting 2026-11-26 15:00-16:00 Asia/Shanghai. Prepare slides.\r\n';
  const imap = createNetServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR] Synthetic server\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const space = line.indexOf(' '),
          tag = line.slice(0, space),
          cmd = line.slice(space + 1).toUpperCase();
        const ok = () => socket.write(tag + ' OK done\r\n');
        if (cmd.startsWith('CAPABILITY')) {
          socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR\r\n');
          ok();
        } else if (cmd.startsWith('SELECT') || cmd.startsWith('EXAMINE')) {
          socket.write(
            '* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 123] stable\r\n* OK [UIDNEXT 8] next\r\n',
          );
          socket.write(tag + ' OK [READ-WRITE] selected\r\n');
        } else if (cmd.includes('FETCH') && (cmd.includes('BODY') || cmd.includes('RFC822 '))) {
          socket.write(`* 1 FETCH (UID 7 BODY[] {${Buffer.byteLength(mime)}}\r\n${mime})\r\n`);
          ok();
        } else if (cmd.includes('FETCH')) {
          if (!cmd.startsWith('UID FETCH 8'))
            socket.write(
              '* 1 FETCH (UID 7 FLAGS () RFC822.SIZE 400 ENVELOPE ("Thu, 26 Nov 2026 09:00:00 +0800" "Synthetic meeting" (("Author" NIL "author" "example.invalid")) (("Author" NIL "author" "example.invalid")) (("Author" NIL "author" "example.invalid")) (("Sender" NIL "sender" "example.invalid")) NIL NIL NIL "<meeting@example.invalid>"))\r\n',
            );
          ok();
        } else if (cmd.startsWith('LOGOUT')) {
          socket.write('* BYE logout\r\n');
          ok();
          socket.end();
        } else if (cmd.startsWith('NAMESPACE')) {
          socket.write('* NAMESPACE (("" "/")) NIL NIL\r\n');
          ok();
        } else if (cmd.startsWith('LIST')) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          ok();
        } else if (cmd.startsWith('STATUS')) {
          socket.write('* STATUS "INBOX" (MESSAGES 1 UIDNEXT 8 UIDVALIDITY 123 UNSEEN 1)\r\n');
          ok();
        } else ok();
      }
    });
  });

  await new Promise<void>((resolve) => imap.listen(0, '127.0.0.1', resolve));
  const address = imap.address();
  if (!address || typeof address === 'string') throw Error('server');
  const client = new ImapClient();
  try {
    await client.connect({
      host: '127.0.0.1',
      port: address.port,
      secure: false,
      auth: { user: 'synthetic', pass: 'synthetic' },
    });
    const result = await client.listMessages('INBOX', 50, 0);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      uid: 7,
      uidValidity: '123',
      messageId: '<meeting@example.invalid>',
    });
    const body = await client.fetchMessage('INBOX', 7, {
      uidValidity: '123',
      messageId: '<meeting@example.invalid>',
    });
    expect(body.text).toContain('Explicit meeting');
  } finally {
    await client.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((r) => imap.close(() => r()));
  }
});
