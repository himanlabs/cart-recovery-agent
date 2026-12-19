import type { AssistantMessage, ChatMessage, LlmResponse } from './llm';

export type LlmCall = (messages: ChatMessage[]) => Promise<LlmResponse>;
export type ToolRunner = (name: string, input: unknown) => Promise<unknown>;

// The generic tool loop. It knows nothing about databases or carts, so it can be
// tested with a fake model. It decides "is the model done?" by whether it asked for
// tools, not by finish_reason, because free providers report finish_reason inconsistently.
export async function runToolLoop(opts: {
  llm: LlmCall;
  runTool: ToolRunner;
  messages: ChatMessage[];
  maxSteps?: number;
  onStep?: (step: number, res: LlmResponse) => Promise<void> | void;
}): Promise<{ steps: number; hitLimit: boolean }> {
  const max = opts.maxSteps ?? 6;
  const messages = opts.messages;

  for (let step = 0; step < max; step++) {
    const res = await opts.llm(messages);
    const assistant: AssistantMessage = res.message;
    messages.push(assistant);
    await opts.onStep?.(step, res);

    const calls = assistant.tool_calls ?? [];
    if (calls.length === 0) return { steps: step + 1, hitLimit: false };

    for (const call of calls) {
      let content: string;
      try {
        const input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        content = JSON.stringify(await opts.runTool(call.function.name, input));
      } catch (e) {
        // Bad JSON from the model or a failing tool: report it back so the model can recover.
        content = JSON.stringify({ error: e instanceof Error ? e.message : 'tool failed' });
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content });
    }
  }
  return { steps: max, hitLimit: true };
}
