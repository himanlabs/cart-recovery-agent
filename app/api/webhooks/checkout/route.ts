import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { createCheckoutAndRun, type CheckoutPayload } from '@/lib/checkout';

export const maxDuration = 60;

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function POST(req: Request) {
  const secret = process.env.WEBHOOK_SECRET;
  const given = req.headers.get('x-webhook-secret') ?? '';
  if (!secret || !safeEqual(given, secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const body = (await req.json()) as CheckoutPayload;
    if (!body.external_id || !body.merchant_id || !body.customer || !body.total_cents) {
      return NextResponse.json({ error: 'missing fields' }, { status: 400 });
    }
    return NextResponse.json(await createCheckoutAndRun(body));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}
