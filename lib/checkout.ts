import { getDb } from './db';
import { runAgent } from './agent';

export type CheckoutPayload = {
  external_id: string;
  merchant_id: string;
  customer: { name: string; phone: string; past_orders: number };
  cart: unknown;
  total_cents: number;
  meta?: Record<string, unknown>;
};

// Shared by the webhook and the demo route. Idempotent on external_id.
export async function createCheckoutAndRun(p: CheckoutPayload) {
  const db = getDb();

  const { data: existing } = await db
    .from('checkouts')
    .select('id')
    .eq('external_id', p.external_id)
    .maybeSingle();
  if (existing) return { duplicate: true as const };

  const { data: customer, error: cErr } = await db
    .from('customers')
    .insert({ merchant_id: p.merchant_id, ...p.customer })
    .select()
    .single();
  if (cErr) throw new Error('customer insert failed: ' + cErr.message);

  const { data: checkout, error: kErr } = await db
    .from('checkouts')
    .insert({
      merchant_id: p.merchant_id,
      customer_id: customer.id,
      cart: p.cart,
      total_cents: p.total_cents,
      external_id: p.external_id,
      meta: p.meta ?? {},
    })
    .select()
    .single();
  if (kErr) {
    if (kErr.code === '23505') return { duplicate: true as const }; // lost a race with a retry
    throw new Error('checkout insert failed: ' + kErr.message);
  }

  const { data: conv, error: vErr } = await db
    .from('conversations')
    .insert({ checkout_id: checkout.id })
    .select()
    .single();
  if (vErr) throw new Error('conversation insert failed: ' + vErr.message);

  await runAgent(conv.id, 'A customer abandoned this checkout. Start recovery.');
  return { duplicate: false as const, conversation_id: conv.id as string };
}
