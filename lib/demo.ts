import { getDb } from './db';

export type Scenario = {
  label: string;
  customer: { name: string; phone: string; past_orders: number };
  cart: { sku: string; name: string; qty: number; price_cents: number }[];
  total_cents: number;
  meta: Record<string, unknown>;
};

// Fake customers and carts only. Nothing here is real data.
export const SCENARIOS: Record<string, Scenario> = {
  returning_small: {
    label: 'Returning customer, small cart',
    customer: { name: 'Asha', phone: '+15550001111', past_orders: 4 },
    cart: [{ sku: 'TEE-01', name: 'Classic Tee', qty: 1, price_cents: 2500 }],
    total_cents: 2500,
    meta: {},
  },
  new_large: {
    label: 'New customer, large cart',
    customer: { name: 'Ravi', phone: '+15550002222', past_orders: 0 },
    cart: [
      { sku: 'JKT-07', name: 'Rain Jacket', qty: 1, price_cents: 12000 },
      { sku: 'CAP-02', name: 'Cap', qty: 1, price_cents: 2000 },
    ],
    total_cents: 14000,
    meta: {},
  },
  suspicious: {
    label: 'Suspicious checkout',
    customer: { name: 'Test User', phone: '+15550003333', past_orders: 0 },
    cart: [{ sku: 'GFT-99', name: 'Gift Card', qty: 5, price_cents: 10000 }],
    total_cents: 50000,
    meta: {
      signals: [
        '6 failed card attempts in 10 minutes',
        'billing and shipping countries differ',
        'email created today',
      ],
    },
  },
};

export async function getOrCreateMerchant(): Promise<string> {
  const db = getDb();
  const { data: found } = await db.from('merchants').select('id').limit(1).maybeSingle();
  if (found) return found.id as string;
  const { data, error } = await db
    .from('merchants')
    .insert({ name: 'Demo Store', discount_cap_pct: 10 })
    .select('id')
    .single();
  if (error) throw new Error('merchant insert failed: ' + error.message);
  return data.id as string;
}
