import { describe, it, expect } from 'vitest';
import { runToolLoop } from './loop';
import type { ChatMessage, LlmResponse } from './llm';

type Call = { id: string; name: string; args?: string };

const reply = (content: string | null, calls: Call[] = []): LlmResponse => ({
  message: {
    role: 'assistant',
    content,
    tool_calls: calls.length
      ? calls.map((c) => ({
          id: c.id,
          type: 'function' as const,
          function: { name: c.name, arguments: c.args ?? '{}' },
        }))
      : undefined,
  },
});

describe('runToolLoop', () => {
  it('runs tools in order, feeds results back, and stops when the model stops asking for tools', async () => {
    const script = [
      reply(null, [{ id: 't1', name: 'get_cart' }]),
      reply(null, [{ id: 't2', name: 'send_message', args: '{"body":"Hi!"}' }]),
      reply('done'),
    ];
    let i = 0;
    const calls: { name: string; input: unknown }[] = [];
    const messages: ChatMessage[] = [{ role: 'user', content: 'start' }];

    const res = await runToolLoop({
      messages,
      llm: async () => script[i++],
      runTool: async (name, input) => {
        calls.push({ name, input });
        return { ok: true };
      },
    });

    expect(calls).toEqual([
      { name: 'get_cart', input: {} },
      { name: 'send_message', input: { body: 'Hi!' } },
    ]);
    expect(res).toEqual({ steps: 3, hitLimit: false });
    // user, assistant, tool, assistant, tool, assistant
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  });

  it('stops at the step limit if the model never finishes', async () => {
    let n = 0;
    const res = await runToolLoop({
      messages: [{ role: 'user', content: 'start' }],
      maxSteps: 4,
      llm: async () => reply(null, [{ id: 't' + n++, name: 'get_cart' }]),
      runTool: async () => ({ ok: true }),
    });
    expect(res).toEqual({ steps: 4, hitLimit: true });
  });

  it('reports a failing tool back to the model instead of crashing', async () => {
    const script = [reply(null, [{ id: 't1', name: 'get_cart' }]), reply('ok')];
    let i = 0;
    const messages: ChatMessage[] = [{ role: 'user', content: 'start' }];
    await runToolLoop({
      messages,
      llm: async () => script[i++],
      runTool: async () => {
        throw new Error('db down');
      },
    });
    const toolMsg = messages[2];
    expect(toolMsg.role).toBe('tool');
    expect(toolMsg.content).toContain('db down');
  });

  it('does not run a tool when the model sends malformed JSON arguments', async () => {
    const script = [reply(null, [{ id: 't1', name: 'send_message', args: '{not json' }]), reply('ok')];
    let i = 0;
    let ran = false;
    const messages: ChatMessage[] = [{ role: 'user', content: 'start' }];
    await runToolLoop({
      messages,
      llm: async () => script[i++],
      runTool: async () => {
        ran = true;
        return {};
      },
    });
    expect(ran).toBe(false);
    expect(messages[2].content).toContain('error');
  });
});
