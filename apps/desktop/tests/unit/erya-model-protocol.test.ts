// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildEryaModelBody,
  eryaModelEndpoint,
  normalizeEryaModelResponse,
} from '../../src/main/erya/model-protocol';

const messages = [
  { role: 'system', content: 'SYS' },
  {
    role: 'user',
    content: [
      { type: 'text', text: 'look' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    ],
  },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: 'call-1', type: 'function', function: { name: 'page.read', arguments: '{}' } },
    ],
  },
  { role: 'tool', tool_call_id: 'call-1', content: 'ok' },
];
const tools = [
  {
    type: 'function',
    function: {
      name: 'page.read',
      description: 'read page',
      parameters: { type: 'object', properties: {} },
    },
  },
];

describe('二丫模型协议适配', () => {
  it('keeps the chat completions request shape and endpoint unchanged', () => {
    expect(eryaModelEndpoint('https://example.invalid/v1/', 'chat-completions')).toBe(
      'https://example.invalid/v1/chat/completions',
    );
    expect(
      JSON.parse(
        buildEryaModelBody('chat-completions', {
          model: 'm',
          messages,
          tools,
          maxOutputTokens: 512,
          jsonResponse: true,
        }),
      ),
    ).toEqual({
      model: 'm',
      messages,
      tools,
      tool_choice: 'auto',
      response_format: { type: 'json_object' },
      max_completion_tokens: 512,
      stream: false,
      store: false,
    });
  });
  it('builds a responses request with instructions, input items and flat tools', () => {
    expect(eryaModelEndpoint('https://example.invalid/v1/', 'responses')).toBe(
      'https://example.invalid/v1/responses',
    );
    const body = JSON.parse(
      buildEryaModelBody('responses', {
        model: 'm',
        messages,
        tools,
        maxOutputTokens: 512,
        jsonResponse: true,
      }),
    ) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'm',
      instructions: 'SYS',
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'look' },
            { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
          ],
        },
        { type: 'function_call', call_id: 'call-1', name: 'page.read', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call-1', output: 'ok' },
      ],
      tools: [
        {
          type: 'function',
          name: 'page.read',
          description: 'read page',
          parameters: { type: 'object', properties: {} },
        },
      ],
      tool_choice: 'auto',
      text: { format: { type: 'json_object' } },
      max_output_tokens: 512,
      stream: false,
      store: false,
    });
  });
  it('normalizes responses text, tool calls and usage to the existing response shape', () => {
    expect(
      normalizeEryaModelResponse('responses', {
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              { type: 'output_text', text: 'first' },
              { type: 'output_text', text: ' second' },
            ],
          },
          { type: 'function_call', call_id: 'call-1', name: 'page.read', arguments: '{"a":1}' },
          { type: 'reasoning', summary: [] },
        ],
        usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
      }),
    ).toEqual({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: 'first second',
            tool_calls: [
              {
                id: 'call-1',
                type: 'function',
                function: { name: 'page.read', arguments: '{"a":1}' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    });
  });
  it('passes chat completions responses through for the existing strict schemas', () => {
    const raw = { choices: [{ message: { content: 'reply' } }] };
    expect(normalizeEryaModelResponse('chat-completions', raw)).toBe(raw);
  });
  it('rejects incomplete or oversized responses envelopes', () => {
    expect(() =>
      normalizeEryaModelResponse('responses', {
        status: 'incomplete',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'partial' }] }],
      }),
    ).toThrow();
    expect(() =>
      normalizeEryaModelResponse('responses', {
        output: Array.from({ length: 65 }, () => ({ type: 'reasoning' })),
      }),
    ).toThrow();
  });
});
