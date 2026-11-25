import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import {
  journalRequestSchema,
  journalResponseSchema,
  type JournalAction,
  type JournalRecord,
  type OperationJournal,
} from './journal-contract';
/** 有界请求/超时/退出即失败关闭；写入超时不自动重发。宿主必须在退出时close。 */
export class EryaJournalClient implements OperationJournal {
  private failed = false;
  private readonly pending = new Map<
    string,
    {
      resolve: (v: JournalRecord[]) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    private readonly worker: Worker,
    private readonly timeoutMs = 10000,
  ) {
    worker.on('message', (raw: unknown) => {
      const parsed = journalResponseSchema.safeParse(raw);
      if (!parsed.success) {
        this.fail();
        return;
      }
      const p = this.pending.get(parsed.data.id);
      if (!p) {
        this.fail();
        return;
      }
      this.pending.delete(parsed.data.id);
      clearTimeout(p.timer);
      if (parsed.data.ok) p.resolve(parsed.data.records);
      else p.reject(Error(parsed.data.code));
    });
    worker.on('error', () => this.fail());
    worker.on('exit', () => this.fail());
  }
  static open(workerPath: string, dataDir: string, profileId: string) {
    return new EryaJournalClient(new Worker(workerPath, { workerData: { dataDir, profileId } }));
  }
  private fail() {
    this.failed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error('OUTCOME_UNKNOWN'));
    }
    this.pending.clear();
    void this.worker.terminate();
  }
  request(action: JournalAction): Promise<JournalRecord[]> {
    if (this.failed || this.pending.size >= 16) return Promise.reject(Error('TOOL_FAILED'));
    const request = journalRequestSchema.parse({ version: 1, id: randomUUID(), payload: action });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), this.timeoutMs);
      this.pending.set(request.id, { resolve, reject, timer });
      try {
        this.worker.postMessage(request);
      } catch {
        this.fail();
      }
    });
  }
  async close() {
    try {
      if (!this.failed) await this.request({ action: 'close' });
    } finally {
      this.fail();
      await this.worker.terminate();
    }
  }
}
