import { getDb } from './db';
import { evaluateDiscount, sendBlockReason } from './guardrails';

type Input = Record<string, unknown>;

// Runs one tool call. Guardrails live HERE (server code), not in the prompt.
export async function executeTool(convId: string, name: string, rawInput: unknown) {
  const input = (rawInput ?? {}) as Input;
  const db = getDb();

  const { data: conv } = await db
    .from('conversations')
    .select('*, checkouts(*, customers(*), merchants(*))')
    .eq('id', convId)
    .single();
  if (!conv) return { error: 'conversation not found' };

  const checkout = conv.checkouts;
  const customer = checkout.customers;
  const merchant = checkout.merchants;
  const log = (kind: string, payload: unknown) =>
    db.from('agent_events').insert({ conversation_id: convId, kind, payload });

  switch (name) {
    case 'get_cart':
      return {
        cart: checkout.cart,
        total_cents: checkout.total_cents,
        past_orders: customer.past_orders,
        risk_signals: checkout.meta?.signals ?? [],
      };

    case 'score_lead': {
      const score = Math.max(0, Math.min(100, Math.round(Number(input.score) || 0)));
      await db.from('conversations').update({ lead_score: score }).eq('id', convId);
      await log('score', { score, reason: String(input.reason ?? '') });
      return { ok: true, score };
    }

    case 'flag_risk':
      await db.from('conversations').update({ risk_flag: true }).eq('id', convId);
      await log('risk', { reason: String(input.reason ?? '') });
      return { ok: true };

    case 'offer_discount': {
      const { count: priorDiscounts } = await db
        .from('agent_events')
        .select('*', { count: 'exact', head: true })
        .eq('conversation_id', convId)
        .eq('kind', 'discount');

      const decision = evaluateDiscount({
        requestedPct: Number(input.pct),
        capPct: merchant.discount_cap_pct,
        totalCents: checkout.total_cents,
        leadScore: conv.lead_score,
        riskFlag: Boolean(conv.risk_flag),
        alreadyOffered: (priorDiscounts ?? 0) > 0,
      });

      if (!decision.allowed) {
        await log('blocked_discount', {
          requested: input.pct,
          cap: merchant.discount_cap_pct,
          reason: decision.reason,
        });
        return { offered: false, applied_pct: 0, reason: decision.reason };
      }

      await log('discount', {
        requested: input.pct,
        applied: decision.appliedPct,
        cap: merchant.discount_cap_pct,
      });
      return { offered: true, applied_pct: decision.appliedPct, code: 'SAVE' + decision.appliedPct };
    }

    case 'send_message': {
      const body = String(input.body ?? '').slice(0, 320);
      const { count } = await db
        .from('messages')
        .select('*', { count: 'exact', head: true })
        .eq('conversation_id', convId)
        .eq('role', 'agent');
      const blockReason = sendBlockReason({
        body,
        optedOut: Boolean(customer.opted_out),
        sentCount: count ?? 0,
        status: String(conv.status ?? ''),
        riskFlag: Boolean(conv.risk_flag),
      });
      if (blockReason) {
        await log('blocked_message', { body, reason: blockReason });
        return {
          sent: false,
          reason: `blocked by guardrail (${blockReason}); do not retry sending, hand off if appropriate`,
        };
      }
      await db.from('messages').insert({ conversation_id: convId, role: 'agent', body });
      await log('message', { body });
      return { sent: true };
    }

    case 'hand_off_to_human':
      await db
        .from('conversations')
        .update({ status: 'handoff', handoff_reason: String(input.reason ?? '') })
        .eq('id', convId);
      await log('handoff', { reason: String(input.reason ?? '') });
      return { ok: true };

    default:
      return { error: 'unknown tool' };
  }
}
