// Provider-neutral chat client. Works with any OpenAI-compatible endpoint:
// Google Gemini (AI Studio), Groq, OpenRouter, Ollama (local), and others.
// Configure with LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, optional LLM_FALLBACK_MODELS,
// and optional LLM_BACKUP_BASE_URL / LLM_BACKUP_API_KEY / LLM_BACKUP_MODEL.

export type ToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  // Provider-specific metadata (e.g. Google Gemini 3.x thought_signature) that must be
  // echoed back to the same provider on subsequent tool-loop turns.
  extra_content?: unknown;
};
export type AssistantMessage = {
  role: 'assistant';
  content: string | null;
  tool_calls?: ToolCall[];
};
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | AssistantMessage
  | { role: 'tool'; tool_call_id: string; content: string };
export type ToolDef = {
  type: 'function';
  function: { name: string; description: string; parameters?: Record<string, unknown> };
};
export type LlmResponse = {
  message: AssistantMessage;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
  provider?: string;
  durationMs?: number;
  fallbackFrom?: string[];
};
export type LlmTarget = {
  baseUrl: string;
  model: string;
  apiKey: string;
  label: string;
};
export type LlmFailure = {
  model: string;
  provider: string;
  status?: number;
  error: string;
  willRetry: boolean;
  nextModel?: string;
};

const lastCallByProvider = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanUrl = (u: string) => u.replace(/\/+$/, '');

export function llmConfig() {
  const baseUrl = cleanUrl(process.env.LLM_BASE_URL ?? '');
  const model = (process.env.LLM_MODEL ?? '').trim();
  if (!baseUrl || !model) {
    throw new Error('Set LLM_BASE_URL, LLM_MODEL and LLM_API_KEY in .env.local (see .env.example)');
  }
  const fallbackModels = (process.env.LLM_FALLBACK_MODELS ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m && m !== model);

  const backupBaseUrl = cleanUrl(process.env.LLM_BACKUP_BASE_URL ?? '');
  const backupModel = (process.env.LLM_BACKUP_MODEL ?? '').trim();

  return {
    baseUrl,
    model,
    apiKey: process.env.LLM_API_KEY ?? '',
    fallbackModels,
    backup:
      backupBaseUrl && backupModel
        ? {
            baseUrl: backupBaseUrl,
            model: backupModel,
            apiKey: process.env.LLM_BACKUP_API_KEY ?? '',
          }
        : null,
    // Free tiers have low requests-per-minute limits; this spaces calls out per provider.
    minIntervalMs: Number(process.env.LLM_MIN_INTERVAL_MS ?? 0),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 15000),
  };
}

export function llmTargets(): LlmTarget[] {
  const cfg = llmConfig();
  const seen = new Set<string>();
  const targets: LlmTarget[] = [];
  const push = (baseUrl: string, model: string, apiKey: string, label: string) => {
    const key = `${baseUrl}|${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ baseUrl, model, apiKey, label });
  };

  push(cfg.baseUrl, cfg.model, cfg.apiKey, 'primary');
  for (const fb of cfg.fallbackModels) {
    push(cfg.baseUrl, fb, cfg.apiKey, 'fallback');
  }
  if (cfg.backup) {
    push(cfg.backup.baseUrl, cfg.backup.model, cfg.backup.apiKey, 'backup');
  }
  return targets;
}

// Strip Google/provider-specific extra_content when sending conversation history to a
// different provider endpoint, so OpenAI-compatible servers don't reject unknown fields.
function sanitizeMessagesForProvider(messages: ChatMessage[], keepExtra: boolean): unknown[] {
  if (keepExtra) return messages;
  return messages.map((m) => {
    if (m.role !== 'assistant' || !m.tool_calls?.length) return m;
    return {
      ...m,
      tool_calls: m.tool_calls.map((tc) => ({
        id: tc.id,
        type: tc.type,
        function: tc.function,
      })),
    };
  });
}

function providerHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export async function chat(
  messages: ChatMessage[],
  tools: ToolDef[],
  opts: {
    maxRetries?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
    onFailure?: (info: LlmFailure) => Promise<void> | void;
  } = {},
): Promise<LlmResponse> {
  const cfg = llmConfig();
  const targets = llmTargets();
  const maxRetries = opts.maxRetries ?? (targets.length > 1 ? 1 : 2);
  const baseDelay = opts.baseDelayMs ?? 1500;
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;

  const tried: string[] = [];
  const errors: string[] = [];

  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    const target = targets[tIdx];
    const nextTarget = targets[tIdx + 1];
    const host = providerHost(target.baseUrl);
    const keepExtra = target.baseUrl === cfg.baseUrl;
    const payloadMessages = sanitizeMessagesForProvider(messages, keepExtra);

    for (let attempt = 0; ; attempt++) {
      const last = lastCallByProvider.get(target.baseUrl) ?? 0;
      const wait = last + cfg.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastCallByProvider.set(target.baseUrl, Date.now());

      const started = Date.now();
      let res: Response;
      try {
        res = await fetch(target.baseUrl + '/chat/completions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(target.apiKey ? { authorization: 'Bearer ' + target.apiKey } : {}),
          },
          body: JSON.stringify({
            model: target.model,
            messages: payloadMessages,
            tools,
            tool_choice: 'auto',
            temperature: 0.2,
            max_tokens: 800,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'network error';
        const willRetry = attempt < maxRetries;
        await opts.onFailure?.({
          model: target.model,
          provider: host,
          error: errMsg,
          willRetry,
          nextModel: willRetry ? target.model : nextTarget?.model,
        });
        if (willRetry) {
          await sleep(Math.min(baseDelay * 2 ** attempt, 10000));
          continue;
        }
        tried.push(target.model);
        errors.push(`${target.model}: ${errMsg}`);
        break;
      }

      if (!res.ok) {
        const text = (await res.text()).slice(0, 260);
        const retryable = res.status === 429 || res.status >= 500;
        const willRetry = retryable && attempt < maxRetries;
        await opts.onFailure?.({
          model: target.model,
          provider: host,
          status: res.status,
          error: text,
          willRetry,
          nextModel: willRetry ? target.model : nextTarget?.model,
        });
        if (willRetry) {
          const retryAfter = Number(res.headers.get('retry-after'));
          await sleep(Math.min(retryAfter > 0 ? retryAfter * 1000 : baseDelay * 2 ** attempt, 10000));
          continue;
        }
        tried.push(target.model);
        errors.push(`${target.model} (${res.status}): ${text}`);
        // Auth errors won't fix themselves on other models using the same provider URL.
        if ((res.status === 401 || res.status === 403) && nextTarget?.baseUrl === target.baseUrl) {
          while (tIdx + 1 < targets.length && targets[tIdx + 1].baseUrl === target.baseUrl) {
            tIdx++;
          }
        }
        break;
      }

      const data = await res.json();
      const msg = data?.choices?.[0]?.message;
      if (!msg) {
        const errMsg = 'LLM returned no message';
        tried.push(target.model);
        errors.push(`${target.model}: ${errMsg}`);
        await opts.onFailure?.({
          model: target.model,
          provider: host,
          error: errMsg,
          willRetry: false,
          nextModel: nextTarget?.model,
        });
        break;
      }

      // Rebuild tool calls in a clean shape. Preserve extra_content (e.g. Gemini 3.x
      // thought_signature) so multi-step tool calling succeeds. Some providers omit ids.
      const calls: ToolCall[] = (msg.tool_calls ?? []).map(
        (
          c: { id?: string; function?: { name?: string; arguments?: unknown }; extra_content?: unknown },
          i: number,
        ) => {
          const call: ToolCall = {
            id: c.id || 'call_' + Date.now() + '_' + i,
            type: 'function' as const,
            function: {
              name: String(c.function?.name ?? ''),
              arguments:
                typeof c.function?.arguments === 'string'
                  ? c.function.arguments
                  : JSON.stringify(c.function?.arguments ?? {}),
            },
          };
          if (c.extra_content !== undefined) {
            call.extra_content = c.extra_content;
          }
          return call;
        },
      );

      return {
        message: { role: 'assistant', content: msg.content ?? null, tool_calls: calls.length ? calls : undefined },
        usage: data.usage,
        model: target.model,
        provider: host,
        durationMs: Date.now() - started,
        fallbackFrom: tried.length ? tried : undefined,
      };
    }
  }

  throw new Error(`All LLM models failed. ${errors.join(' | ').slice(0, 600)}`);
}
