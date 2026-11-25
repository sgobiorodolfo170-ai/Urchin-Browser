/** 仅保留一个短期内存确认；不落盘，不恢复，不把写入审批当成外发批准。 */
import { randomUUID } from 'node:crypto';
import type { EryaOutboundRequest } from './network-model';
export class EryaOutboundGate {
  pending: (EryaOutboundRequest & { ticketId: string; expiresAt: number }) | null = null;
  private settle?: (approved: boolean) => void;
  private generation = 0;
  invalidate() {
    this.generation++;
    this.settle?.(false);
    this.pending = null;
  }
  async confirm(
    request: EryaOutboundRequest,
    signal: AbortSignal,
    live: () => boolean,
  ): Promise<(() => boolean) | null> {
    this.invalidate();
    if (signal.aborted || !live()) return null;
    const generation = this.generation,
      expiresAt = Date.now() + 60000;
    this.pending = { ...request, ticketId: randomUUID(), expiresAt };
    const approved = await new Promise<boolean>((resolve) => {
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(false), 60000);
      const finish = (value: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.settle = undefined;
        this.pending = null;
        resolve(value);
      };
      this.settle = finish;
      signal.addEventListener('abort', abort, { once: true });
    });
    return approved
      ? () => this.generation === generation && Date.now() < expiresAt && !signal.aborted && live()
      : null;
  }
  decide(id: string, hash: string, approve: boolean) {
    const pending = this.pending;
    if (pending?.ticketId !== id || pending.payloadHash !== hash || pending.expiresAt <= Date.now())
      throw Error('REVISION_CONFLICT');
    this.settle?.(approve);
  }
}
