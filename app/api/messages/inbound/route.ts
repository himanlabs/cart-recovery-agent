import { NextResponse } from 'next/server';
import { handleInbound } from '@/lib/inbound';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const { conversation_id, body } = await req.json();
    if (!conversation_id || typeof body !== 'string' || !body.trim()) {
      return NextResponse.json({ error: 'conversation_id and body are required' }, { status: 400 });
    }
    return NextResponse.json(await handleInbound(conversation_id, body.slice(0, 1000)));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'failed' }, { status: 500 });
  }
}
