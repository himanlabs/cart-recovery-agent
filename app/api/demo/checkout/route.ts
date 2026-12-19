import { NextResponse } from 'next/server';
import { createCheckoutAndRun } from '@/lib/checkout';
import { SCENARIOS, getOrCreateMerchant } from '@/lib/demo';

export const maxDuration = 60;

// Only works when DEMO_MODE=true. Turn it off on any public deployment, because
// each call spends LLM tokens.
export async function POST(req: Request) {
  if (process.env.DEMO_MODE !== 'true') {
    return NextResponse.json({ error: 'Demo mode is off. Set DEMO_MODE=true.' }, { status: 403 });
  }
  try {
    const { scenario } = await req.json();
    const s = SCENARIOS[scenario];
    if (!s) return NextResponse.json({ error: 'unknown scenario' }, { status: 400 });
    const merchant_id = await getOrCreateMerchant();
    const out = await createCheckoutAndRun({
      external_id: 'demo_' + Date.now(),
      merchant_id,
      customer: s.customer,
      cart: s.cart,
      total_cents: s.total_cents,
      meta: s.meta,
    });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}
