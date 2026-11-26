import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
export interface MailSendGuard {
  canSubmit(draftId: string): boolean;
  reserve(record: { operationId: string; draftId: string; requestHash: string }): void;
}
const recordSchema = z
  .object({
    operationId: z.string().uuid(),
    draftId: z.string().uuid(),
    requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
/** SQLite快照之外的至多一次发送占位；缺失、损坏或锁未释放时停写，不猜测修复。 */
export class FileMailSendGuard implements MailSendGuard {
  private readonly file: string;
  private initializationFailed = false;
  private readonly lock: string;
  constructor(root: string, canInitialize: () => boolean) {
    const dir = join(root, 'mail-collaboration');
    this.file = join(dir, 'send-ledger.jsonl');
    this.lock = join(dir, 'send-ledger.lock');
    if (!existsSync(this.file) && canInitialize()) {
      let fd: number | undefined;
      try {
        mkdirSync(dir, { recursive: true });
        fd = openSync(this.file, 'wx');
        writeFileSync(fd, '{"version":1}\n');
        fsyncSync(fd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !existsSync(this.file))
          this.initializationFailed = true;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
  }
  private records() {
    const body = readFileSync(this.file, 'utf8');
    if (Buffer.byteLength(body) > 1024 * 1024 || !body.endsWith('\n'))
      throw Error('OUTCOME_UNKNOWN');
    const lines = body.trimEnd().split('\n');
    z.object({ version: z.literal(1) })
      .strict()
      .parse(JSON.parse(lines.shift()!));
    const records = lines.map((line) => recordSchema.parse(JSON.parse(line)));
    if (
      records.length > 1000 ||
      new Set(records.map((r) => r.draftId)).size !== records.length ||
      new Set(records.map((r) => r.operationId)).size !== records.length
    )
      throw Error('OUTCOME_UNKNOWN');
    return records;
  }
  canSubmit(draftId: string) {
    if (this.initializationFailed) return false;
    try {
      const records = this.records();
      return (
        !existsSync(this.lock) &&
        records.length < 1000 &&
        !records.some((r) => r.draftId === draftId)
      );
    } catch {
      return false;
    }
  }
  reserve(raw: Parameters<MailSendGuard['reserve']>[0]) {
    if (this.initializationFailed) throw Error('OUTCOME_UNKNOWN');
    const record = recordSchema.parse(raw);
    const fd = openSync(this.lock, 'wx');
    try {
      const records = this.records();
      if (
        records.length >= 1000 ||
        records.some((r) => r.draftId === record.draftId || r.operationId === record.operationId)
      )
        throw Error('OUTCOME_UNKNOWN');
      const log = openSync(this.file, 'a');
      try {
        appendFileSync(log, JSON.stringify(record) + '\n');
        fsyncSync(log);
      } finally {
        closeSync(log);
      }
    } finally {
      closeSync(fd);
      unlinkSync(this.lock);
    }
  }
}
