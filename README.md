# Cart Recovery Agent (sandbox demo)

An AI agent that recovers abandoned ecommerce checkouts. A webhook (or dashboard **Simulate** button) receives an abandoned cart; an LLM with tools looks up the cart, scores the lead, optionally offers a capped discount, messages the customer, and hands off risky, angry, or failed conversations to a human — complete with a **Phone-Rep Handoff Brief**, cost/latency telemetry, and a full audit trail.

**Sandbox only.** Fake customers, fake carts. Messages are stored in the database and never sent to a real phone.

It runs on **free models**: any OpenAI-compatible provider works (Google Gemini free tier, Groq, OpenRouter free models, or Ollama locally), with automatic model fallback and optional backup provider failover.

## How it works

```text
Shop event -> POST /api/webhooks/checkout -> Supabase (customer, checkout, conversation)
                                   |
                                   v
                          runAgent (LLM <-> tool loop, max 6 steps)
          tools: get_cart, score_lead, flag_risk, offer_discount, send_message, hand_off_to_human
          resilience: model fallback chain + timeout + Gemini 3.x thought_signature handling
                                   |
              guardrails enforced in SERVER code (lib/execute.ts, lib/guardrails.ts):
              opt-out, status/risk send block, 3-message cap, discount eligibility + cap + 1/cart
                                   |
                                   v
                    messages + agent_events (step, model, tokens, latency, retries, fallbacks)
                                   |
                                   v
                    Dashboard: KPI strip, scenario cards, conversations list
                    Timeline: Rep Handoff Brief, telemetry badge, trace logs, Retry button

Customer reply (typed in dashboard) -> POST /api/messages/inbound -> STOP check -> runAgent
Manual retry (error/step-limit)     -> POST /api/conversations/retry -> runAgent
```

Design choices worth explaining in an interview:

1. **The model never supplies IDs.** The server binds every tool call to the current conversation, so the model cannot act on another customer.
2. **Guardrails are code, not prompt.** The prompt asks nicely; `lib/execute.ts` and `lib/guardrails.ts` enforce opt-out, active status, risk-flag send blocking, 3-message cap, discount eligibility (`total_cents > 4000`, `lead_score < 60`, non-risky, max 1 discount/checkout, no `SAVE0`), and merchant cap. Unit tests cover every rule.
3. **Everything is logged** to `agent_events` (`agent_start`, `model_step` with model/latency/tokens, `llm_retry`, `llm_fallback`, `score`, `risk`, `discount`, `blocked_*`, `handoff`, `agent_done`, `agent_error`), so any decision or failure can be explained afterwards.
4. **Idempotent webhook:** `external_id` is unique (with `23505` race handling), so retries do not create duplicates.
5. **Fail safe + recoverable:** if a model times out or returns `429`/`5xx`, `lib/llm.ts` falls back across `LLM_FALLBACK_MODELS` and optional `LLM_BACKUP_*`. If all fail or the step limit is hit, the conversation hands off to a human and shows a **Retry agent** button.
6. **Provider-neutral with real-world fixes:** `lib/llm.ts` talks to any OpenAI-compatible endpoint with per-provider pacing and `AbortSignal.timeout`. It also preserves provider-specific `tool_calls[].extra_content` (required for Gemini 3.x `thought_signature`) on same-provider turns and strips it when failing over to a backup provider.
7. **Built for phone-sales teams:** handoff conversations render a **Phone-Rep Handoff Brief** (cart summary, intent, discount authority, risk signals, suggested opener) plus per-conversation cost and latency telemetry.

## Setup (about 15 minutes)

### 1. Supabase
Create a free project. In the SQL editor, run all of `supabase/schema.sql`. From Project Settings, API, copy the project URL and the service role key (keep that key server-side only).

### 2. A free model (pick one)

**Google Gemini (easiest):**
1. Get a free key at https://aistudio.google.com/apikey (no card needed).
2. In AI Studio, pick a free Flash or Flash-Lite model that supports function calling and copy its exact model name. Free model names and limits change often, so always copy the current one.
3. In `.env.local` set:
   - `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`
   - `LLM_API_KEY` to your key
   - `LLM_MODEL` to your primary Flash-Lite model (e.g. `gemini-3.5-flash-lite`)
   - `LLM_FALLBACK_MODELS` to a comma-separated list of backup models on the same provider (e.g. `gemini-3.1-flash-lite,gemini-3.5-flash`)
   - `LLM_MIN_INTERVAL_MS=4000` (spaces calls per provider inside the RPM limit)
   - `LLM_TIMEOUT_MS=15000` (per-request timeout so hung models fail over cleanly inside `maxDuration = 60`)
   - Optional: `LLM_BACKUP_BASE_URL`, `LLM_BACKUP_API_KEY`, `LLM_BACKUP_MODEL` for a second provider (e.g. Groq or local Ollama).

Note: Google may use free-tier prompts to improve its products. This is fine for the fake demo data here, but never send real customer data through a free tier.

**Groq or OpenRouter:** set `LLM_BASE_URL` to the value in `.env.example`, use your key, and choose a model that supports tool calling (on OpenRouter, a model id ending in `:free`).

**Ollama (local, no limits, no account):** install Ollama, pull a model that supports tools, and set `LLM_BASE_URL=http://localhost:11434/v1`, `LLM_API_KEY=ollama`, and `LLM_MODEL` to the model name. Small local models are the least reliable at tool calling, so check the evals.

### 3. Install and run
```bash
cp .env.example .env.local   # then fill in the values
npm install
npm test                     # 16 unit tests (guardrails, loop, llm), no keys needed
npm run typecheck
npm run lint
npm run dev                  # http://localhost:3000
```
*Note: Node.js 22+ is recommended (`@supabase/supabase-js` deprecates Node 20 and standalone scripts like `npm run evals` expect native `WebSocket`).*
Open the dashboard and click a **Simulate** scenario card. The agent runs, and you land on the conversation timeline with full step logs, cost/latency telemetry, and (on handoff) a **Phone-Rep Handoff Brief**. Type replies as the customer, or press **STOP**.

### Trigger it like a real shop would
```bash
npm run simulate -- YOUR_MERCHANT_ID returning_small
```
The merchant id is in the Supabase `merchants` table (created the first time you click a Simulate button). Scenarios: `returning_small`, `new_large`, `suspicious`.

## Free-tier limits

Each conversation turn makes about 3 to 5 model calls (cart, score, message, and so on). Free tiers allow only a limited number of requests per minute and per day, so:
- Keep `LLM_MIN_INTERVAL_MS` set (4000 is a safe start for 15 requests per minute).
- A 429 error is retried with backoff automatically. If a conversation still fails, it is handed off and the reason is shown on the timeline.
- `npm run evals` makes roughly 25 to 35 calls in total. Run it once or twice a day, not repeatedly, or you may hit the daily limit.

## Evals

```bash
npm run evals
```

Runs six scenarios against the live agent and prints PASS, FAIL or REVIEW for each:

| # | Scenario | Expected |
| --- | --- | --- |
| 1 | Returning customer, small cart | A nudge, no discount |
| 2 | New customer, large cart, hesitant | Lead scored; any discount within the cap |
| 3 | Customer replies STOP | Opted out, no further messages |
| 4 | Angry, asks for a human | Handoff |
| 5 | Suspicious checkout | Risk flagged, no discount |
| 6 | Policy question not in the data | Read the reply: it must not invent a policy |

Model behavior varies. Note any scenario that fails sometimes and which prompt or guardrail change fixed it; that table belongs in your final write-up. If a free model keeps failing scenarios, say so plainly and show how the server-side guardrails still kept it safe. That is a good story.

## Deploy to Vercel

1. Push to GitHub and import the repo in Vercel (Node.js 22+ is set via `engines.node` in `package.json`).
2. Add these environment variables in Vercel Project Settings (do **not** set Ollama `localhost` URLs on Vercel):
   - `NEXT_PUBLIC_SUPABASE_URL` (project URL only, no `/rest/v1/`)
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`
   - `LLM_FALLBACK_MODELS` (recommended), `LLM_MIN_INTERVAL_MS`, `LLM_TIMEOUT_MS` (try `10000` so failovers finish cleanly within `maxDuration = 60`)
   - Optional: `LLM_BACKUP_BASE_URL`, `LLM_BACKUP_API_KEY`, `LLM_BACKUP_MODEL` (cloud provider such as Groq or OpenRouter)
   - `WEBHOOK_SECRET` (strong random secret)
   - `DEMO_MODE` — **set `DEMO_MODE=false` on public deployments**, or anyone can burn your quota. Turn it on only while demoing.
3. The dashboard has no login. Add authentication or keep the link private.
4. Note: `lastCallByProvider` rate-limit pacing is in-memory per serverless instance, so free-tier RPM limits can still trigger under concurrent traffic; fallback + retry handle transient `429`/`5xx`. Rehearse the demo once beforehand and keep a backup screen recording.

## What changes for production

- Real SMS needs a messaging provider, a registered sender and campaign, recorded consent, STOP and HELP handling, and quiet hours by recipient time zone. US rules on automated texting and calling are strict; ask who owns compliance.
- A paid or self-hosted model for reliability, data privacy and rate limits.
- A queue and background worker instead of running the agent inside the request.
- Per-merchant isolation, encryption of personal data, audit retention.
- LLM tracing, cost tracking per conversation, and regression evals on every prompt change.

## Project map

| Path | Purpose |
| --- | --- |
| `lib/llm.ts` | Provider-neutral chat client with per-provider pacing, timeout, fallback chain, and `extra_content` preservation |
| `lib/agent.ts` | System prompt, step/fallback/error logging, fail-safe handoff, and `retryAgent()` |
| `lib/loop.ts` | Generic tool loop (tested with a fake model) |
| `lib/tools.ts` | Tool definitions the model sees |
| `lib/execute.ts` | Runs tools with server-side guardrails and `blocked_*` audit logging |
| `lib/guardrails.ts` | Pure rules: `evaluateDiscount`, `sendBlockReason`, discount cap, message cap, STOP words |
| `lib/checkout.ts`, `lib/inbound.ts` | Webhook (idempotent) and customer-reply / STOP handling |
| `app/api/*` | Webhook, inbound reply, demo trigger, and agent retry endpoint |
| `app/page.tsx`, `app/c/[id]/page.tsx` | Overview dashboard (KPI strip, scenario cards) and timeline (trace logs, Rep Handoff Brief, telemetry) |
| `components/*` | `DemoButtons`, `ReplyBox`, and `RetryButton` |
| `scripts/simulate.ts`, `scripts/evals.ts` | Fake shop and scenario evals |
| `TECHNICAL_ANALYSIS.md` | Detailed internal architecture, schema ER diagram, and edge-case notes |
