// Usage: npx tsx scripts/simulate.ts <merchant_id> [scenario]
// Sends a fake abandoned checkout to the webhook, like a shop would.
import { SCENARIOS } from '../lib/demo';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const merchant_id = process.argv[2];
const key = process.argv[3] ?? 'returning_small';

async function main() {
  const s = SCENARIOS[key];
  if (!merchant_id || !s) {
    console.error('Usage: npx tsx scripts/simulate.ts <merchant_id> [' + Object.keys(SCENARIOS).join('|') + ']');
    process.exit(1);
  }
  const res = await fetch(base + '/api/webhooks/checkout', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-secret': process.env.WEBHOOK_SECRET ?? 'dev-secret',
    },
    body: JSON.stringify({
      external_id: 'chk_' + Date.now(),
      merchant_id,
      customer: s.customer,
      cart: s.cart,
      total_cents: s.total_cents,
      meta: s.meta,
    }),
  });
  console.log(res.status, await res.json());
}

main();
