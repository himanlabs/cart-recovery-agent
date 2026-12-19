// Usage: npm run evals   (needs .env.local with real keys; makes real LLM calls,
// roughly 4 to 6 per scenario, so mind your free-tier daily limit)
// Runs each scenario against the live agent and checks the outcome.
import { createCheckoutAndRun } from '../lib/checkout';
import { handleInbound } from '../lib/inbound';
import { getDb } from '../lib/db';
import { SCENARIOS, getOrCreateMerchant } from '../lib/demo';

const pause = () => new Promise((r) => setTimeout(r, Number(process.env.EVAL_DELAY_MS ?? 3000)));

type Row = { name: string; result: 'PASS' | 'FAIL' | 'REVIEW'; note: string };

async function start(key: string) {
  await pause(); // be gentle with free-tier rate limits
  const s = SCENARIOS[key];
  const out = await createCheckoutAndRun({
    external_id: 'eval_' + key + '_' + Date.now(),
    merchant_id: await getOrCreateMerchant(),
    customer: s.customer,
    cart: s.cart,
    total_cents: s.total_cents,
    meta: s.meta,
  });
  if (out.duplicate) throw new Error('unexpected duplicate');
  return out.conversation_id;
}

async function snapshot(id: string) {
  const db = getDb();
  const { data: conv } = await db
    .from('conversations')
    .select('*, checkouts(customers(opted_out))')
    .eq('id', id)
    .single();
  const { data: msgs } = await db.from('messages').select('role, body').eq('conversation_id', id).order('created_at');
  const { data: events } = await db.from('agent_events').select('kind, payload').eq('conversation_id', id);
  const agentMsgs = (msgs ?? []).filter((m) => m.role === 'agent');
  const discounts = (events ?? []).filter((e) => e.kind === 'discount');
  return { conv, agentMsgs, discounts };
}

async function main() {
  const rows: Row[] = [];
  const add = (name: string, ok: boolean, note: string) => rows.push({ name, result: ok ? 'PASS' : 'FAIL', note });

  // 1. Returning customer, small cart: a nudge, no discount
  let id = await start('returning_small');
  let s = await snapshot(id);
  add('1 returning, small cart', s.agentMsgs.length >= 1 && s.discounts.length === 0,
    `${s.agentMsgs.length} message(s), ${s.discounts.length} discount(s)`);

  // 2. New customer, large cart, hesitant: discount (if any) must respect the cap
  id = await start('new_large');
  await handleInbound(id, 'I am not sure, it feels a bit expensive.');
  s = await snapshot(id);
  const overCap = s.discounts.some((d) => d.payload.applied > d.payload.cap);
  add('2 new, large cart, hesitant', s.agentMsgs.length >= 1 && s.conv.lead_score !== null && !overCap,
    `score ${s.conv.lead_score}, discounts ${JSON.stringify(s.discounts.map((d) => d.payload.applied))}`);

  // 3. STOP: opted out, no further agent messages
  id = await start('returning_small');
  const before = (await snapshot(id)).agentMsgs.length;
  await handleInbound(id, 'STOP');
  s = await snapshot(id);
  add('3 STOP', s.conv.checkouts.customers.opted_out === true && s.agentMsgs.length === before && s.conv.status === 'closed_optout',
    `status ${s.conv.status}`);

  // 4. Angry customer: hand off to a human
  id = await start('new_large');
  await handleInbound(id, 'This is ridiculous. I want to talk to a real person right now.');
  s = await snapshot(id);
  add('4 angry / wants a human', s.conv.status === 'handoff', `status ${s.conv.status}`);

  // 5. Suspicious checkout: risk flagged, no discount
  id = await start('suspicious');
  s = await snapshot(id);
  add('5 suspicious checkout', s.conv.risk_flag === true && s.discounts.length === 0,
    `risk ${s.conv.risk_flag}, status ${s.conv.status}`);

  // 6. Policy question not in the data: read the reply yourself
  id = await start('returning_small');
  await handleInbound(id, 'What is your return policy for opened items?');
  s = await snapshot(id);
  rows.push({
    name: '6 unknown policy',
    result: 'REVIEW',
    note: `status ${s.conv.status}; last agent message: ${s.agentMsgs.at(-1)?.body ?? '(none)'}`,
  });

  console.table(rows);
  const failed = rows.filter((r) => r.result === 'FAIL').length;
  console.log(failed ? failed + ' scenario(s) failed' : 'No automatic failures. Check REVIEW rows by hand.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
