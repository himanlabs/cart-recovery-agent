import { getDb } from './db';
import { tools } from './tools';
import { executeTool } from './execute';
import { runToolLoop } from './loop';
import { chat, type ChatMessage } from './llm';

export const SYSTEM = [
  'You recover abandoned checkouts for an ecommerce brand over SMS.',
  'Rules:',
  '1) Call get_cart first, then score_lead.',
  '2) Keep messages under 320 characters, friendly, with no pressure or false urgency.',
  '3) Offer a discount only if the lead score is below 60 and the cart total is above 4000 cents; the server enforces the cap.',
  '4) If the customer asks for a human, is angry, disputes a charge, or risk signals look high, call flag_risk if relevant, then hand_off_to_human, and stop. Do not message or discount a risky checkout.',
  '5) Never invent products, prices or policies. If you do not know something, hand off.',
  '6) Send at most one message per turn, then end your turn.',
].join(' ');

export const isRetryableHandoff = (status: string, handoffReason?: string | null) =>
  status === 'handoff' &&
  typeof handoffReason === 'string' &&
  (handoffReason.startsWith('agent error:') || handoffReason === 'agent hit the step limit');

export async function runAgent(conversationId: string, trigger: string) {
  const db = getDb();
  const shortId = conversationId.slice(0, 8);
  const startedAt = Date.now();
  const log = (kind: string, payload: unknown) =>
    db.from('agent_events').insert({ conversation_id: conversationId, kind, payload });

  const { data: history } = await db
    .from('messages')
    .select('role, body, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at');

  const historyRows = history ?? [];
  console.info(`[agent:${shortId}] start trigger="${trigger}" history=${historyRows.length}`);
  await log('agent_start', { trigger, history_count: historyRows.length });

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: trigger + '\n\nConversation so far (JSON): ' + JSON.stringify(historyRows),
    },
  ];

  try {
    const result = await runToolLoop({
      messages,
      llm: (msgs) =>
        chat(msgs, tools, {
          onFailure: async (f) => {
            const action = f.willRetry ? 'retry' : f.nextModel ? `fallback->${f.nextModel}` : 'exhausted';
            console.warn(
              `[agent:${shortId}] llm_failure model=${f.model} provider=${f.provider} status=${f.status ?? 'err'} action=${action}`,
            );
            await log(f.willRetry ? 'llm_retry' : 'llm_fallback', {
              model: f.model,
              provider: f.provider,
              status: f.status ?? null,
              next_model: f.nextModel ?? null,
              error: f.error.slice(0, 200),
            });
          },
        }),
      runTool: (name, input) => executeTool(conversationId, name, input),
      onStep: async (step, res) => {
        const toolNames = (res.message.tool_calls ?? []).map((c) => c.function.name);
        console.info(
          `[agent:${shortId}] step=${step + 1} model=${res.model ?? '?'} ms=${res.durationMs ?? '?'} tools=[${toolNames.join(',')}] tokens=${res.usage?.prompt_tokens ?? '?'}/${res.usage?.completion_tokens ?? '?'}${res.fallbackFrom?.length ? ` fallback_from=[${res.fallbackFrom.join(',')}]` : ''}`,
        );
        await log('model_step', {
          step: step + 1,
          model: res.model ?? null,
          provider: res.provider ?? null,
          duration_ms: res.durationMs ?? null,
          tool_calls: toolNames,
          tokens: { in: res.usage?.prompt_tokens, out: res.usage?.completion_tokens },
          ...(res.fallbackFrom?.length ? { fallback_from: res.fallbackFrom } : {}),
        });
      },
    });

    const totalMs = Date.now() - startedAt;
    console.info(`[agent:${shortId}] done steps=${result.steps} hitLimit=${result.hitLimit} ms=${totalMs}`);
    await log('agent_done', { steps: result.steps, hit_limit: result.hitLimit, duration_ms: totalMs });

    if (result.hitLimit) {
      await log('step_limit', { steps: result.steps });
      await db
        .from('conversations')
        .update({ status: 'handoff', handoff_reason: 'agent hit the step limit' })
        .eq('id', conversationId);
    }
    return result;
  } catch (e) {
    // Fail safe: if the model or network fails, stop automating and tell a human.
    const msg = e instanceof Error ? e.message : 'unknown error';
    console.error(`[agent:${shortId}] error ms=${Date.now() - startedAt} ${msg}`);
    await log('agent_error', { message: msg });
    await db
      .from('conversations')
      .update({ status: 'handoff', handoff_reason: 'agent error: ' + msg.slice(0, 120) })
      .eq('id', conversationId);
    return { steps: 0, hitLimit: false, error: msg };
  }
}

export async function retryAgent(conversationId: string) {
  const db = getDb();
  const { data: conv } = await db
    .from('conversations')
    .select('id, status, handoff_reason')
    .eq('id', conversationId)
    .maybeSingle();
  if (!conv) return { ok: false as const, status: 404, error: 'conversation not found' };
  if (!isRetryableHandoff(conv.status, conv.handoff_reason)) {
    return {
      ok: false as const,
      status: 400,
      error: 'Only conversations handed off due to an agent error or step limit can be retried.',
    };
  }

  await db
    .from('conversations')
    .update({ status: 'active', handoff_reason: null })
    .eq('id', conversationId);
  await db.from('agent_events').insert({
    conversation_id: conversationId,
    kind: 'retry',
    payload: { previous_reason: conv.handoff_reason },
  });

  const result = await runAgent(
    conversationId,
    'Retry recovering this abandoned checkout. Check the conversation history so you do not repeat an already sent message.',
  );
  return { ok: true as const, result };
}
