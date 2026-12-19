'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function RetryButton({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function retry() {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/conversations/retry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'retry failed');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'retry failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button
        onClick={retry}
        disabled={busy}
        className="rounded border border-zinc-400 px-3 py-1.5 text-sm font-medium hover:border-zinc-900 disabled:opacity-50 dark:border-zinc-600 dark:hover:border-zinc-200"
      >
        {busy ? 'Retrying agent…' : 'Retry agent'}
      </button>
      <span className="text-xs text-zinc-500">
        Re-runs the agent using the configured primary and fallback models.
      </span>
      {error && <p className="w-full text-sm text-red-600">{error}</p>}
    </div>
  );
}
