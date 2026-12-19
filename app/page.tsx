import Link from 'next/link';
import { getDb } from '@/lib/db';
import DemoButtons from '@/components/DemoButtons';

export const dynamic = 'force-dynamic';

const usd = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

export default async function Home() {
  let rows: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let discountCount = 0;
  let avgDiscountPct = 0;
  let fallbackCount = 0;
  let errorCount = 0;
  let setupError = '';

  try {
    const db = getDb();
    const [{ data, error }, { data: events }] = await Promise.all([
      db
        .from('conversations')
        .select('id, status, lead_score, risk_flag, created_at, checkouts(total_cents, customers(name))')
        .order('created_at', { ascending: false })
        .limit(50),
      db.from('agent_events').select('kind, payload').in('kind', ['discount', 'llm_fallback', 'agent_error']),
    ]);
    if (error) throw new Error(error.message);
    rows = data ?? [];

    const discounts = (events ?? []).filter((e) => e.kind === 'discount');
    discountCount = discounts.length;
    if (discountCount > 0) {
      const sum = discounts.reduce((acc, d) => acc + (Number(d.payload?.applied) || 0), 0);
      avgDiscountPct = Math.round((sum / discountCount) * 10) / 10;
    }
    fallbackCount = (events ?? []).filter((e) => e.kind === 'llm_fallback').length;
    errorCount = (events ?? []).filter((e) => e.kind === 'agent_error').length;
  } catch (e) {
    setupError = e instanceof Error ? e.message : 'Could not load data';
  }

  const pipelineCents = rows.reduce((acc, r) => acc + (Number(r.checkouts?.total_cents) || 0), 0);
  const activeCount = rows.filter((r) => r.status === 'active').length;
  const handoffCount = rows.filter((r) => r.status === 'handoff').length;
  const optoutCount = rows.filter((r) => r.status === 'closed_optout').length;
  const riskCount = rows.filter((r) => r.risk_flag).length;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="text-2xl font-semibold">Cart Recovery Agent</h1>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Sandbox demo with fake customers. Messages are stored here and never sent to a real phone.
      </p>

      <section className="mt-6 rounded border border-zinc-200 p-4 dark:border-zinc-800">
        <p className="text-sm text-zinc-700 dark:text-zinc-300">
          <b>What it does:</b> When a shopper abandons a checkout, an AI agent inspects the cart, scores purchase
          intent, optionally offers a capped discount, drafts a short SMS follow-up, and hands risky or uncertain
          cases to a human. Every decision is logged in Supabase.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-zinc-200 pt-3 text-xs sm:grid-cols-4 dark:border-zinc-800">
          <div>
            <p className="font-medium text-zinc-900 dark:text-zinc-100">1. Checkout event</p>
            <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
              A webhook or Simulate button stores a checkout and opens a conversation.
            </p>
          </div>
          <div>
            <p className="font-medium text-zinc-900 dark:text-zinc-100">2. Tool loop</p>
            <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
              The LLM calls tools (cart, score, risk, discount, message, handoff) for up to 6 steps.
            </p>
          </div>
          <div>
            <p className="font-medium text-zinc-900 dark:text-zinc-100">3. Guardrails</p>
            <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
              Server code enforces opt-out, 3-message cap, discount cap, and error handoff.
            </p>
          </div>
          <div>
            <p className="font-medium text-zinc-900 dark:text-zinc-100">4. Reply &amp; audit</p>
            <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
              Inspect the full event trail, reply as the customer, or test <b>STOP</b>.
            </p>
          </div>
        </div>
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-zinc-500">Try a scenario</h2>
        <DemoButtons />
      </section>

      {setupError && (
        <p className="mt-6 rounded border border-red-300 p-3 text-sm text-red-700">
          Setup problem: {setupError}. Check .env.local and that supabase/schema.sql has been run.
        </p>
      )}

      {!setupError && rows.length > 0 && (
        <section className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-xs text-zinc-500">Cart value in pipeline</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{usd(pipelineCents)}</p>
            <p className="mt-0.5 text-xs text-zinc-500">{rows.length} conversation{rows.length === 1 ? '' : 's'}</p>
          </div>
          <div className="rounded border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-xs text-zinc-500">Status breakdown</p>
            <p className="mt-1 text-sm font-medium tabular-nums">
              {activeCount} active · {handoffCount} handoff
            </p>
            <p className="mt-1 text-xs text-zinc-500 tabular-nums">
              {optoutCount} opted out · {riskCount} risk flagged
            </p>
          </div>
          <div className="rounded border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-xs text-zinc-500">Discounts offered</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{discountCount}</p>
            <p className="mt-0.5 text-xs text-zinc-500 tabular-nums">
              {discountCount > 0 ? `avg ${avgDiscountPct}% (capped)` : 'none yet'}
            </p>
          </div>
          <div className="rounded border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-xs text-zinc-500">LLM reliability events</p>
            <p className="mt-1 text-sm font-medium tabular-nums">
              {fallbackCount} fallback{fallbackCount === 1 ? '' : 's'}
            </p>
            <p className="mt-1 text-xs text-zinc-500 tabular-nums">
              {errorCount} agent error{errorCount === 1 ? '' : 's'}
            </p>
          </div>
        </section>
      )}

      <section className="mt-8">
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-zinc-500">Conversations</h2>
        <p className="mb-3 text-xs text-zinc-500">
          Status: <b>active</b> (agent can reply) · <b>handoff</b> (passed to a human or agent error) ·{' '}
          <b>closed_optout</b> (customer sent STOP)
        </p>
        {rows.length === 0 && !setupError ? (
          <p className="text-sm text-zinc-500">None yet. Use a Simulate button above.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-300 text-zinc-500 dark:border-zinc-700">
              <tr>
                <th className="py-2">Customer</th>
                <th>Cart</th>
                <th>Score</th>
                <th>Status</th>
                <th>Risk</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-zinc-200 dark:border-zinc-800">
                  <td className="py-2">
                    <Link className="underline" href={'/c/' + r.id}>
                      {r.checkouts?.customers?.name ?? 'Unknown'}
                    </Link>
                  </td>
                  <td>{usd(r.checkouts?.total_cents ?? 0)}</td>
                  <td>{r.lead_score ?? '–'}</td>
                  <td>{r.status}</td>
                  <td>{r.risk_flag ? 'flagged' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
