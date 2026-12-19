import { getDb } from './db';
import { runAgent } from './agent';
import { isStopWord } from './guardrails';

// Handles a customer reply (simulated in the dashboard). STOP is handled in code, not by the model.
export async function handleInbound(conversationId: string, body: string) {
  const db = getDb();
  await db.from('messages').insert({ conversation_id: conversationId, role: 'customer', body });

  const { data: conv } = await db
    .from('conversations')
    .select('status, checkouts(customer_id)')
    .eq('id', conversationId)
    .single();
  if (!conv) return { status: 'not_found' };

  if (isStopWord(body)) {
    // PostgREST returns a single object for this many-to-one link; the generated type says array.
    const checkout = conv.checkouts as unknown as { customer_id: string };
    await db.from('customers').update({ opted_out: true }).eq('id', checkout.customer_id);
    await db.from('conversations').update({ status: 'closed_optout' }).eq('id', conversationId);
    await db.from('agent_events').insert({
      conversation_id: conversationId,
      kind: 'opt_out',
      payload: { body },
    });
    return { status: 'opted_out' };
  }
  if (conv.status !== 'active') return { status: conv.status as string };

  await runAgent(conversationId, 'The customer replied. Continue the conversation.');
  return { status: 'ok' };
}
