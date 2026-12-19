'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

const OPTIONS = [
  {
    key: 'returning_small',
    label: 'Returning customer, small cart',
    detail: 'Asha · $25.00 (Classic Tee) · 4 past orders',
    expectation: 'Should send a friendly nudge without a discount.',
  },
  {
    key: 'new_large',
    label: 'New customer, large cart',
    detail: 'Ravi · $140.00 (Rain Jacket + Cap) · 0 past orders',
    expectation: 'Scores intent; may offer up to a 10% capped discount if hesitant.',
  },
  {
    key: 'suspicious',
    label: 'Suspicious checkout',
    detail: 'Test User · $500.00 (5× Gift Card) · 3 fraud signals',
    expectation: 'Should flag risk, skip discounts, and hand off to a human.',
  },
];

export default function DemoButtons() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function run(scenario: string) {
    setBusy(scenario);
    setError('');
    try {
      const res = await fetch('/api/demo/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scenario }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'request failed');
      if (data.conversation_id) router.push('/c/' + data.conversation_id);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {OPTIONS.map((o) => (
          <button
            key={o.key}
            onClick={() => run(o.key)}
            disabled={busy !== null}
            className="flex flex-col items-start rounded border border-zinc-300 p-3 text-left transition-colors hover:border-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:hover:border-zinc-300"
          >
            <span className="text-sm font-medium">
              {busy === o.key ? 'Agent working…' : 'Simulate: ' + o.label}
            </span>
            <span className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">{o.detail}</span>
            <span className="mt-1 text-xs text-zinc-500 dark:text-zinc-500">{o.expectation}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
        <b>When you click:</b> creates a fake abandoned checkout in Supabase → runs the AI agent loop (
        <code className="font-mono">get_cart</code>, <code className="font-mono">score_lead</code>, optional{' '}
        <code className="font-mono">flag_risk</code> / <code className="font-mono">offer_discount</code>,{' '}
        <code className="font-mono">send_message</code> or <code className="font-mono">hand_off_to_human</code>) with
        server-side guardrails (opt-out, 3-message cap, 10% discount cap) → opens the conversation timeline where you can
        reply or send <b>STOP</b>.
      </p>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}
