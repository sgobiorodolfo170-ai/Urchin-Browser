/**
 * Chat Completions 与 Responses 两种 OpenAI 兼容协议的适配层。
 * 响应统一归一化成 Chat Completions 形状，沿用调用点已有的 zod 大小与结构校验。
 */
import { z } from 'zod';
import type { EryaProtocol } from '../../shared/erya-model-settings';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function eryaModelEndpoint(base: string, protocol: EryaProtocol): string {
  return new URL(protocol === 'responses' ? 'responses' : 'chat/completions', base).href;
}

export interface EryaModelBodyInput {
  model: string;
  messages: readonly unknown[];
  maxOutputTokens: number;
  tools?: readonly unknown[];
  jsonResponse?: boolean;
}

function responseInputPart(value: unknown): Record<string, unknown> | null {
  const part = asRecord(value);
  if (!part) return null;
  if (part.type === 'text' && typeof part.text === 'string')
    return { type: 'input_text', text: part.text };
  if (part.type === 'image_url') {
    const image = asRecord(part.image_url);
    if (typeof image?.url === 'string') return { type: 'input_image', image_url: image.url };
  }
  return null;
}

/** 系统提示进入 instructions；工具调用与工具结果拆成 Responses 顶层 item。 */
function responseInput(messages: readonly unknown[]) {
  const instructions: string[] = [];
  const input: Record<string, unknown>[] = [];
  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) continue;
    if (message.role === 'system' || message.role === 'developer') {
      if (typeof message.content === 'string') instructions.push(message.content);
      continue;
    }
    if (message.role === 'user') {
      const content = Array.isArray(message.content)
        ? message.content
            .map(responseInputPart)
            .filter((part): part is Record<string, unknown> => part !== null)
        : typeof message.content === 'string'
          ? message.content
          : '';
      input.push({ role: 'user', content });
      continue;
    }
    if (message.role === 'assistant') {
      if (typeof message.content === 'string' && message.content)
        input.push({ role: 'assistant', content: message.content });
      for (const rawCall of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const call = asRecord(rawCall);
        const fn = asRecord(call?.function);
        if (
          call &&
          typeof call.id === 'string' &&
          fn &&
          typeof fn.name === 'string' &&
          typeof fn.arguments === 'string'
        )
          input.push({
            type: 'function_call',
            call_id: call.id,
            name: fn.name,
            arguments: fn.arguments,
          });
      }
      continue;
    }
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: typeof message.tool_call_id === 'string' ? message.tool_call_id : '',
        output: typeof message.content === 'string' ? message.content : '',
      });
    }
  }
  return { instructions: instructions.join('\n\n'), input };
}

function responseTools(tools: readonly unknown[]): Record<string, unknown>[] {
  const converted: Record<string, unknown>[] = [];
  for (const raw of tools) {
    const tool = asRecord(raw);
    if (tool?.type !== 'function') continue;
    if (typeof tool.name === 'string') {
      converted.push(tool);
      continue;
    }
    const fn = asRecord(tool.function);
    if (!fn || typeof fn.name !== 'string') continue;
    converted.push({
      type: 'function',
      name: fn.name,
      ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
      ...(fn.parameters === undefined ? {} : { parameters: fn.parameters }),
    });
  }
  return converted;
}

export function buildEryaModelBody(protocol: EryaProtocol, input: EryaModelBodyInput): string {
  if (protocol === 'chat-completions')
    return JSON.stringify({
      model: input.model,
      messages: input.messages,
      ...(input.tools?.length ? { tools: input.tools, tool_choice: 'auto' } : {}),
      ...(input.jsonResponse ? { response_format: { type: 'json_object' } } : {}),
      max_completion_tokens: input.maxOutputTokens,
      stream: false,
      store: false,
    });
  const { instructions, input: items } = responseInput(input.messages);
  const tools = input.tools?.length ? responseTools(input.tools) : [];
  return JSON.stringify({
    model: input.model,
    instructions,
    input: items,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    ...(input.jsonResponse ? { text: { format: { type: 'json_object' } } } : {}),
    max_output_tokens: input.maxOutputTokens,
    stream: false,
    store: false,
  });
}

const responseItemSchema = z
  .object({
    type: z.string().max(64),
    content: z
      .array(z.object({ type: z.string().max(64), text: z.string().optional() }).passthrough())
      .max(32)
      .optional(),
    call_id: z.string().max(200).optional(),
    name: z.string().max(80).optional(),
    arguments: z.string().max(8192).optional(),
  })
  .passthrough();
const responseEnvelopeSchema = z
  .object({
    /** status 如 incomplete/failed/cancelled 由下方显式转成业务错误码，不再在 schema 层误报为解析失败。 */
    status: z.string().max(32).optional(),
    output: z.array(responseItemSchema).max(64),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative().optional(),
        output_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .passthrough();

export function normalizeEryaModelResponse(protocol: EryaProtocol, raw: unknown): unknown {
  if (protocol === 'chat-completions') return raw;
  const response = responseEnvelopeSchema.parse(raw);
  if (response.status && response.status !== 'completed') throw Error('MODEL_RESPONSE_INCOMPLETE');
  let content = '';
  const toolCalls: {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }[] = [];
  for (const item of response.output) {
    if (item.type === 'message') {
      for (const part of item.content ?? []) if (part.type === 'output_text') content += part.text;
    } else if (
      item.type === 'function_call' &&
      item.call_id &&
      item.name &&
      item.arguments !== undefined
    ) {
      toolCalls.push({
        id: item.call_id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments },
      });
    }
  }
  return {
    choices: [
      {
        finish_reason: 'stop',
        message: {
          content: content || null,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    ...(response.usage
      ? {
          usage: {
            prompt_tokens: response.usage.input_tokens,
            completion_tokens: response.usage.output_tokens,
            total_tokens: response.usage.total_tokens,
          },
        }
      : {}),
  };
}
