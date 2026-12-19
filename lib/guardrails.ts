// Pure functions: the rules the server enforces no matter what the model says.

export const MAX_OUTBOUND = 3;
export const MIN_DISCOUNT_CART_CENTS = 4000;
export const MAX_DISCOUNT_LEAD_SCORE = 60;

export const capDiscount = (requested: number, cap: number) =>
  Math.max(0, Math.min(Math.round(Number(requested) || 0), cap));

export const canSend = (optedOut: boolean, sentCount: number) =>
  !optedOut && sentCount < MAX_OUTBOUND;

export function sendBlockReason(opts: {
  body: string;
  optedOut: boolean;
  sentCount: number;
  status: string;
  riskFlag: boolean;
}): string | null {
  if (!opts.body.trim()) return 'empty message body';
  if (opts.optedOut) return 'customer opted out';
  if (opts.status !== 'active') return `conversation is ${opts.status}`;
  if (opts.riskFlag) return 'checkout is flagged for risk';
  if (opts.sentCount >= MAX_OUTBOUND) return `outbound message limit (${MAX_OUTBOUND}) reached`;
  return null;
}

export function evaluateDiscount(opts: {
  requestedPct: number;
  capPct: number;
  totalCents: number;
  leadScore: number | null;
  riskFlag: boolean;
  alreadyOffered: boolean;
}): { allowed: true; appliedPct: number } | { allowed: false; reason: string } {
  if (opts.riskFlag) return { allowed: false, reason: 'checkout is flagged for risk' };
  if (opts.alreadyOffered) return { allowed: false, reason: 'discount already offered for this checkout' };
  if (opts.totalCents <= MIN_DISCOUNT_CART_CENTS) {
    return { allowed: false, reason: `cart total must exceed ${MIN_DISCOUNT_CART_CENTS} cents` };
  }
  if (opts.leadScore === null) {
    return { allowed: false, reason: 'call score_lead before offering a discount' };
  }
  if (opts.leadScore >= MAX_DISCOUNT_LEAD_SCORE) {
    return { allowed: false, reason: `lead score must be below ${MAX_DISCOUNT_LEAD_SCORE}` };
  }
  const appliedPct = capDiscount(opts.requestedPct, opts.capPct);
  if (appliedPct <= 0) {
    return { allowed: false, reason: 'requested discount must be at least 1%' };
  }
  return { allowed: true, appliedPct };
}

export const isStopWord = (text: string) =>
  ['stop', 'unsubscribe', 'cancel', 'end', 'quit'].includes(text.trim().toLowerCase());
