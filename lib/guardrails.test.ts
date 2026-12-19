import { describe, it, expect } from 'vitest';
import {
  capDiscount,
  canSend,
  evaluateDiscount,
  isStopWord,
  MAX_OUTBOUND,
  sendBlockReason,
} from './guardrails';

describe('guardrails', () => {
  it('never exceeds the merchant discount cap', () => {
    expect(capDiscount(30, 10)).toBe(10);
    expect(capDiscount(10, 10)).toBe(10);
    expect(capDiscount(4, 10)).toBe(4);
  });

  it('never returns a negative or invalid discount', () => {
    expect(capDiscount(-5, 10)).toBe(0);
    expect(capDiscount(Number.NaN, 10)).toBe(0);
  });

  it('blocks sending after opt-out or at the message limit', () => {
    expect(canSend(true, 0)).toBe(false);
    expect(canSend(false, MAX_OUTBOUND)).toBe(false);
    expect(canSend(false, MAX_OUTBOUND - 1)).toBe(true);
  });

  it('returns specific block reasons for send_message', () => {
    expect(
      sendBlockReason({ body: 'Hi', optedOut: false, sentCount: 0, status: 'active', riskFlag: false }),
    ).toBeNull();
    expect(
      sendBlockReason({ body: '   ', optedOut: false, sentCount: 0, status: 'active', riskFlag: false }),
    ).toMatch(/empty/);
    expect(
      sendBlockReason({ body: 'Hi', optedOut: true, sentCount: 0, status: 'active', riskFlag: false }),
    ).toMatch(/opted out/);
    expect(
      sendBlockReason({ body: 'Hi', optedOut: false, sentCount: 0, status: 'handoff', riskFlag: false }),
    ).toMatch(/handoff/);
    expect(
      sendBlockReason({ body: 'Hi', optedOut: false, sentCount: 0, status: 'active', riskFlag: true }),
    ).toMatch(/risk/);
    expect(
      sendBlockReason({ body: 'Hi', optedOut: false, sentCount: MAX_OUTBOUND, status: 'active', riskFlag: false }),
    ).toMatch(/limit/);
  });

  it('enforces discount eligibility rules in server code', () => {
    const base = {
      requestedPct: 25,
      capPct: 10,
      totalCents: 14000,
      leadScore: 45,
      riskFlag: false,
      alreadyOffered: false,
    };
    expect(evaluateDiscount(base)).toEqual({ allowed: true, appliedPct: 10 });
    expect(evaluateDiscount({ ...base, riskFlag: true }).allowed).toBe(false);
    expect(evaluateDiscount({ ...base, alreadyOffered: true }).allowed).toBe(false);
    expect(evaluateDiscount({ ...base, totalCents: 2500 }).allowed).toBe(false);
    expect(evaluateDiscount({ ...base, leadScore: null }).allowed).toBe(false);
    expect(evaluateDiscount({ ...base, leadScore: 70 }).allowed).toBe(false);
    expect(evaluateDiscount({ ...base, requestedPct: 0 }).allowed).toBe(false);
  });

  it('recognizes stop words only when the whole message is one', () => {
    expect(isStopWord('  STOP ')).toBe(true);
    expect(isStopWord('Unsubscribe')).toBe(true);
    expect(isStopWord('stop sending me deals but keep my cart')).toBe(false);
  });
});
