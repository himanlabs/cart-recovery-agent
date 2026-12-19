import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb } from '@/lib/db';
import { isRetryableHandoff } from '@/lib/agent';
import { MAX_DISCOUNT_LEAD_SCORE, MIN_DISCOUNT_CART_CENTS } from '@/lib/guardrails';
import ReplyBox from '@/components/ReplyBox';
import RetryButton from '@/components/RetryButton';

export const dynamic = 'force-dynamic';

const usd = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

// Illustrative Flash-Lite pricing (per 1M tokens) for unit-economics display only.
const EST_INPUT_USD_PER_M = 0.1;
const EST_OUTPUT_USD_PER_M = 0.4;

type CartItem = { sku?: string; name?: string; qty?: number; price_cents?: number };
type Item =
  | { type: 'message'; at: string; role: string; body: string }
  | { type: 'event'; at: string; kind: string; payload: Record<string, unknown> | null };

function formatEvent(kind: string, payload: Record<string, unknown> | null): string {
  if (!payload) return kind;
  switch (kind) {
    case 'model_step': {
      const tools = Array.isArray(payload.tool_calls) ? payload.tool_calls : [];
      const tokens = payload.tokens as { in?: number; out?: number } | undefined;
      const fb = Array.isArray(payload.fallback_from) ? ` · fallback from ${payload.fallback_from.join(', ')}` : '';
      return `step ${payload.step ?? '?'} · ${payload.model ?? 'unknown'} · ${payload.duration_ms ?? '?'}ms · tools: ${tools.length ? tools.join(', ') : '(final reply)'} · tokens: ${tokens?.in ?? '?'}/${tokens?.out ?? '?'}${fb}`;
    }
    case 'llm_retry':
      return `retrying ${payload.model ?? '?'} (${payload.status ?? 'error'}): ${payload.error ?? ''}`;
    case 'llm_fallback':
      return `${payload.model ?? '?'} failed (${payload.status ?? 'error'})${payload.next_model ? ` → switching to ${payload.next_model}` : ' (no more fallbacks)'}`;
    case 'agent_start':
      return `trigger: ${payload.trigger ?? ''} (history: ${payload.history_count ?? 0})`;
    case 'agent_done':
      return `finished in ${payload.steps ?? '?'} step(s) · ${payload.duration_ms ?? '?'}ms${payload.hit_limit ? ' (hit step limit)' : ''}`;
    case 'retry':
      return `manual retry after: ${payload.previous_reason ?? ''}`;
    default:
      return JSON.stringify(payload);
  }
}

function eventTone(kind: string): string {
  if (kind === 'agent_error' || kind === 'step_limit' || kind === 'blocked_message' || kind === 'blocked_discount') {
    return 'text-red-600 dark:text-red-400';
  }
  if (kind === 'llm_retry' || kind === 'llm_fallback' || kind === 'risk') {
    return 'text-amber-700 dark:text-amber-400';
  }
  return 'text-zinc-500';
}

function buildRepOpener(opts: {
  name: string;
  firstItem: string;
  riskFlag: boolean;
  isError: boolean;
  discountEligible: boolean;
  capPct: number;
  lastCustomerMsg?: string;
}): string {
  if (opts.riskFlag) {
    return 'Hold outbound sales call — route to fraud/verification team to review flagged checkout signals before shipping or offering any discount.';
  }
  if (opts.isError) {
    return `"Hi ${opts.name}, calling from the store — I saw you had ${opts.firstItem} in your cart and wanted to make sure checkout went smoothly. Any questions I can answer?"`;
  }
  if (opts.lastCustomerMsg) {
    return `"Hi ${opts.name}, following up on your note about ${opts.firstItem}. I'd be happy to help sort that out${opts.discountEligible ? ` — I can also check if up to ${opts.capPct}% off applies` : ''}."`;
  }
  return `"Hi ${opts.name}, reaching out about the ${opts.firstItem} in your cart — happy to help get that wrapped up over the phone."`;
}

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();

  const { data: conv } = await db
    .from('conversations')
    .select('*, checkouts(total_cents, cart, meta, customers(name, phone, past_orders, opted_out), merchants(discount_cap_pct))')
    .eq('id', id)
    .maybeSingle();
  if (!conv) notFound();

  const [{ data: msgs }, { data: events }] = await Promise.all([
    db.from('messages').select('*').eq('conversation_id', id),
    db.from('agent_events').select('*').eq('conversation_id', id),
  ]);

  const allMsgs = msgs ?? [];
  const allEvents = events ?? [];

  const items: Item[] = [
    ...allMsgs.map((m): Item => ({ type: 'message', at: m.created_at, role: m.role, body: m.body })),
    ...allEvents.map((e): Item => ({ type: 'event', at: e.created_at, kind: e.kind, payload: e.payload })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const customer = conv.checkouts?.customers;
  const merchant = conv.checkouts?.merchants;
  const totalCents = Number(conv.checkouts?.total_cents) || 0;
  const capPct = Number(merchant?.discount_cap_pct ?? 10);
  const cartItems: CartItem[] = Array.isArray(conv.checkouts?.cart) ? conv.checkouts.cart : [];
  const riskSignals: string[] = Array.isArray(conv.checkouts?.meta?.signals) ? conv.checkouts.meta.signals : [];
  const closed = conv.status !== 'active';
  const canRetry = isRetryableHandoff(conv.status, conv.handoff_reason);

  // Telemetry & unit-economics summary from logged model_step / retry / fallback events
  const stepEvents = allEvents.filter((e) => e.kind === 'model_step');
  const retryCount = allEvents.filter((e) => e.kind === 'llm_retry').length;
  const fallbackCount = allEvents.filter((e) => e.kind === 'llm_fallback').length;
  const totalIn = stepEvents.reduce((a, e) => a + (Number(e.payload?.tokens?.in) || 0), 0);
  const totalOut = stepEvents.reduce((a, e) => a + (Number(e.payload?.tokens?.out) || 0), 0);
  const totalMs = stepEvents.reduce((a, e) => a + (Number(e.payload?.duration_ms) || 0), 0);
  const estCostUsd = (totalIn * EST_INPUT_USD_PER_M + totalOut * EST_OUTPUT_USD_PER_M) / 1_000_000;
  const modelsUsed = [...new Set(stepEvents.map((e) => String(e.payload?.model ?? '')).filter(Boolean))];
  const hasTelemetry = stepEvents.length > 0 || retryCount > 0 || fallbackCount > 0;

  // Handoff brief facts for phone-sales reps
  const discountEvent = allEvents.find((e) => e.kind === 'discount');
  const alreadyDiscounted = Boolean(discountEvent);
  const discountEligible =
    !conv.risk_flag &&
    !customer?.opted_out &&
    totalCents > MIN_DISCOUNT_CART_CENTS &&
    (conv.lead_score === null || conv.lead_score < MAX_DISCOUNT_LEAD_SCORE);
  const maxDiscountCents = discountEligible ? Math.round((totalCents * capPct) / 100) : 0;
  const lastCustomerMsg = [...allMsgs]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .filter((m) => m.role === 'customer')
    .at(-1)?.body;
  const firstItem = cartItems[0]?.name ?? 'your cart';
  const handoffTag = conv.risk_flag
    ? { label: 'Fraud / Risk Review', cls: 'border-amber-500 text-amber-700 dark:text-amber-400' }
    : canRetry
      ? { label: 'Agent Fallback', cls: 'border-red-400 text-red-600 dark:text-red-400' }
      : { label: 'Sales Rep Handoff', cls: 'border-zinc-400 text-zinc-700 dark:text-zinc-300' };

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <Link href="/" className="text-sm underline">
        ← All conversations
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">{customer?.name ?? 'Customer'}</h1>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Cart {usd(totalCents)} · {customer?.past_orders ?? 0} past orders · status <b>{conv.status}</b> · lead score{' '}
        <b>{conv.lead_score ?? '–'}</b>
        {conv.risk_flag ? ' · risk flagged' : ''}
        {conv.handoff_reason ? ' · handoff: ' + conv.handoff_reason : ''}
      </p>

      {hasTelemetry && (
        <p className="mt-2 font-mono text-xs text-zinc-500">
          Telemetry: {stepEvents.length} step{stepEvents.length === 1 ? '' : 's'} · {(totalMs / 1000).toFixed(2)}s LLM
          time · {totalIn.toLocaleString()} in / {totalOut.toLocaleString()} out tokens · est. $
          {estCostUsd.toFixed(5)} · {retryCount} retr{retryCount === 1 ? 'y' : 'ies'} / {fallbackCount} fallback
          {fallbackCount === 1 ? '' : 's'}
          {modelsUsed.length ? ` · ${modelsUsed.join(', ')}` : ''}
        </p>
      )}

      {conv.status === 'handoff' && (
        <section className="mt-5 rounded border border-zinc-300 p-4 dark:border-zinc-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Phone-Rep Handoff Brief</h2>
            <span className={`rounded border px-2 py-0.5 text-xs font-medium ${handoffTag.cls}`}>
              {handoffTag.label}
            </span>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div>
              <p className="text-zinc-500">Cart &amp; value</p>
              <p className="mt-0.5 font-medium">{usd(totalCents)}</p>
              <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
                {cartItems.length
                  ? cartItems.map((c) => `${c.qty ?? 1}× ${c.name ?? c.sku ?? 'Item'}`).join(', ')
                  : 'No item details'}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">Customer &amp; intent</p>
              <p className="mt-0.5 font-medium">
                Score {conv.lead_score ?? 'unscored'} · {customer?.past_orders ?? 0} past orders
              </p>
              <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
                {customer?.opted_out ? 'Opted out — do not call/text' : customer?.phone ?? 'No phone'}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">Discount authority</p>
              <p className="mt-0.5 font-medium">
                {alreadyDiscounted
                  ? `${discountEvent?.payload?.applied ?? 0}% already offered`
                  : discountEligible
                    ? `Up to ${capPct}% (${usd(maxDiscountCents)})`
                    : '$0 (not eligible)'}
              </p>
              <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
                {conv.risk_flag
                  ? 'Blocked: risk flagged'
                  : totalCents <= MIN_DISCOUNT_CART_CENTS
                    ? `Cart ≤ ${usd(MIN_DISCOUNT_CART_CENTS)}`
                    : conv.lead_score !== null && conv.lead_score >= MAX_DISCOUNT_LEAD_SCORE
                      ? `High intent (score ≥ ${MAX_DISCOUNT_LEAD_SCORE})`
                      : 'Merchant cap enforced'}
              </p>
            </div>
          </div>

          {riskSignals.length > 0 && (
            <div className="mt-3 border-t border-zinc-200 pt-2.5 text-xs dark:border-zinc-800">
              <p className="font-medium text-amber-700 dark:text-amber-400">Risk signals</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-zinc-600 dark:text-zinc-400">
                {riskSignals.map((sig, i) => (
                  <li key={i}>{sig}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-3 border-t border-zinc-200 pt-2.5 text-xs dark:border-zinc-800">
            <p className="text-zinc-500">{conv.risk_flag ? 'Recommended action' : 'Suggested rep opener'}</p>
            <p className="mt-1 text-zinc-800 dark:text-zinc-200">
              {buildRepOpener({
                name: customer?.name ?? 'there',
                firstItem,
                riskFlag: Boolean(conv.risk_flag),
                isError: canRetry,
                discountEligible: discountEligible && !alreadyDiscounted,
                capPct,
                lastCustomerMsg,
              })}
            </p>
          </div>
        </section>
      )}

      {canRetry && <RetryButton conversationId={id} />}

      <ol className="mt-6 space-y-2">
        {items.map((it, i) =>
          it.type === 'message' ? (
            <li
              key={i}
              className={
                'max-w-[85%] rounded px-3 py-2 text-sm ' +
                (it.role === 'agent'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'ml-auto border border-zinc-300 dark:border-zinc-700')
              }
            >
              <span className="mb-0.5 block text-xs opacity-60">{it.role}</span>
              {it.body}
            </li>
          ) : (
            <li key={i} className={`font-mono text-xs break-words ${eventTone(it.kind)}`}>
              <span className="opacity-60">{new Date(it.at).toLocaleTimeString()}</span>{' '}
              <b>{it.kind}</b>: {formatEvent(it.kind, it.payload)}
            </li>
          ),
        )}
      </ol>

      <ReplyBox conversationId={id} disabled={closed} />
    </main>
  );
}
