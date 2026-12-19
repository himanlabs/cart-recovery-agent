import { NextResponse } from 'next/server';
import { retryAgent } from '@/lib/agent';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const { conversation_id } = await req.json();
    if (!conversation_id || typeof conversation_id !== 'string') {
      return NextResponse.json({ error: 'conversation_id is required' }, { status: 400 });
    }
    const out = await retryAgent(conversation_id);
    if (!out.ok) {
      return NextResponse.json({ error: out.error }, { status: out.status });
    }
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}
