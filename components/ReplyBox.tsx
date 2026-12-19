'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function ReplyBox({ conversationId, disabled }: { conversationId: string; disabled: boolean }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function send(body: string) {
    if (!body.trim()) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/messages/inbound', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversation_id: conversationId, body }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'request failed');
      setText('');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 rounded border border-zinc-300 p-3 dark:border-zinc-700">
      <p className="mb-2 text-sm text-zinc-600 dark:text-zinc-400">
        {disabled ? 'This conversation is closed or handed off.' : 'Play the customer (sandbox):'}
      </p>
      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && !disabled && send(text)}
          disabled={disabled || busy}
          placeholder="Type a customer reply"
          className="flex-1 rounded border border-zinc-300 bg-transparent px-3 py-1.5 text-sm dark:border-zinc-700"
        />
        <button
          onClick={() => send(text)}
          disabled={disabled || busy}
          className="rounded bg-zinc-900 px-3 py-1.5 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {busy ? 'Working…' : 'Send'}
        </button>
        <button
          onClick={() => send('STOP')}
          disabled={disabled || busy}
          className="rounded border border-zinc-300 px-3 py-1.5 text-sm disabled:opacity-50 dark:border-zinc-700"
        >
          STOP
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}
