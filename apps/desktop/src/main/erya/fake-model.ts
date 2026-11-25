/** 固定脚本的本地假模型，不读取Pi配置或向外发送内容。 */
import type { EryaPrototypeModel } from './runtime';
export class FakeEryaModel implements EryaPrototypeModel {
  readonly mode = 'synthetic-local' as const;
  constructor(private readonly script: unknown) {}
  plan(_input: Parameters<EryaPrototypeModel['plan']>[0], signal: AbortSignal): Promise<unknown> {
    return signal.aborted
      ? Promise.reject(new Error('CANCELLED'))
      : Promise.resolve(structuredClone(this.script));
  }
}
