/** 普通问答不需要网页或业务目标；逐次确认精确外发内容，不赋予任何工具权限。 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { EryaChatMessage } from '../../shared/erya-chat';
import type { EryaModelSettingsStore } from './model-settings';
import type { EryaOutboundGate } from './outbound-gate';

const responseSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().min(1).max(32768) }) }))
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative(),
      completion_tokens: z.number().int().nonnegative(),
      total_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});
export class EryaChatSession {
  readonly messages: EryaChatMessage[] = [];
  private receipts = new Map<string, string>();
  private controller?: AbortController;
  get busy() {
    return !!this.controller;
  }
  constructor(
    private readonly models: EryaModelSettingsStore,
    private readonly gate: EryaOutboundGate,
    private readonly recordUsage: (tokens: number) => void,
  ) {}
  abort() {
    this.controller?.abort();
  }
  start(prompt: string, key: string, live: () => boolean) {
    const hash = createHash('sha256').update(prompt).digest('hex');
    const prior = this.receipts.get(key);
    if (prior) {
      if (prior !== hash) throw Error('IDEMPOTENCY_CONFLICT');
      return;
    }
    if (this.busy || this.gate.pending) throw Error('STATE');
    const config = this.models.read();
    if (!config) throw Error('MODEL_NOT_CONFIGURED');
    if (!live()) throw Error('PERMISSION_DENIED');
    if (this.receipts.size >= 256) throw Error('BUDGET_EXCEEDED');
    const controller = new AbortController();
    this.controller = controller;
    const history = this.messages
      .filter((m) => m.state === 'completed' && m.response)
      .slice(-4)
      .flatMap((m) => [
        { role: 'user', content: m.prompt },
        { role: 'assistant', content: m.response! },
      ]);
    const message: EryaChatMessage = { id: randomUUID(), prompt, state: 'awaiting_approval' };
    if (this.messages.length >= 32) this.messages.shift();
    this.messages.push(message);
    this.receipts.set(key, hash);
    const valid = () => {
      try {
        return live() && this.models.read()?.revision === config.revision;
      } catch {
        return false;
      }
    };
    void this.respond(message, config, history, controller, valid).finally(() => {
      if (this.controller === controller) this.controller = undefined;
    });
  }
  private async respond(
    message: EryaChatMessage,
    config: NonNullable<ReturnType<EryaModelSettingsStore['read']>>,
    history: { role: string; content: string }[],
    controller: AbortController,
    live: () => boolean,
  ) {
    const signal = controller.signal;
    const watcher = setInterval(() => {
      if (!live()) controller.abort();
    }, 200);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const makeBody = () =>
        JSON.stringify({
          model: config.settings.model,
          messages: [
            {
              role: 'system',
              content:
                '你是二丫，一位中文 AI 助手。直接回答用户的问题。当前为普通对话，没有网页读取或业务操作工具；不要声称已读取页面、创建文件或执行操作。',
            },
            ...history,
            { role: 'user', content: message.prompt },
          ],
          max_completion_tokens: config.settings.maxOutputTokens,
          stream: false,
          store: false,
        });
      let body = makeBody();
      while (Buffer.byteLength(body) > 65536 && history.length) {
        history.splice(0, 2);
        body = makeBody();
      }
      if (Buffer.byteLength(body) > 65536) throw Error('MODEL_LIMIT');
      const endpoint = new URL('chat/completions', config.settings.endpoint).href;
      const approved = await this.gate.confirm(
        {
          purpose: 'chat',
          revision: config.revision,
          endpoint,
          model: config.settings.model,
          body,
          bytes: Buffer.byteLength(body),
          payloadHash: createHash('sha256').update(body).digest('hex'),
        },
        signal,
        live,
      );
      if (!approved || !approved() || signal.aborted) {
        message.state = 'cancelled';
        return;
      }
      const token = await this.models.credential(config.revision);
      if (!approved() || signal.aborted) {
        message.state = 'cancelled';
        return;
      }
      message.state = 'running';
      timeout = setTimeout(() => controller.abort(), config.settings.timeoutMs);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body,
        signal,
        redirect: 'error',
        credentials: 'omit',
      });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
        throw Error('MODEL_RESPONSE');
      const reader = response.body?.getReader();
      if (!reader) throw Error('MODEL_RESPONSE');
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > 131072) throw Error('MODEL_LIMIT');
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const result = responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (result.usage && Number.isSafeInteger(result.usage.total_tokens))
        this.recordUsage(result.usage.total_tokens);
      if (!approved() || signal.aborted) {
        message.state = 'cancelled';
        return;
      }
      message.response = result.choices[0]!.message.content;
      message.state = 'completed';
    } catch {
      message.state = signal.aborted || !live() ? 'cancelled' : 'failed';
      message.error =
        message.state === 'cancelled'
          ? '对话已取消或配置已变化，请重新发送。'
          : '模型请求未完成，请检查服务地址、密钥和模型后重试。';
    } finally {
      clearInterval(watcher);
      if (timeout) clearTimeout(timeout);
      controller.abort();
    }
  }
}
