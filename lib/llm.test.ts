import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { chat } from './llm';

const ok = (message: unknown) =>
  new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 5, completion_tokens: 2 } }), { status: 200 });

beforeEach(() => {
  process.env.LLM_BASE_URL = 'https://example.test/v1/';
  process.env.LLM_MODEL = 'test-model';
  process.env.LLM_API_KEY = 'k';
  process.env.LLM_MIN_INTERVAL_MS = '0';
  delete process.env.LLM_FALLBACK_MODELS;
  delete process.env.LLM_BACKUP_BASE_URL;
  delete process.env.LLM_BACKUP_API_KEY;
  delete process.env.LLM_BACKUP_MODEL;
  delete process.env.LLM_TIMEOUT_MS;
});
afterEach(() => vi.unstubAllGlobals());

describe('chat', () => {
  it('retries on 429 and then returns the reply', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
      .mockResolvedValueOnce(ok({ content: 'hello' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await chat([{ role: 'user', content: 'hi' }], [], { baseDelayMs: 1 });
    expect(res.message.content).toBe('hello');
    expect(res.model).toBe('test-model');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.test/v1/chat/completions');
  });

  it('fills in missing tool call ids, stringifies object arguments, and preserves extra_content', async () => {
    const extra = { google: { thought_signature: 'sig123' } };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        ok({
          content: null,
          tool_calls: [{ function: { name: 'get_cart', arguments: { a: 1 } }, extra_content: extra }],
        }),
      ),
    );
    const res = await chat([{ role: 'user', content: 'hi' }], []);
    const call = res.message.tool_calls![0];
    expect(call.id).toBeTruthy();
    expect(call.function.name).toBe('get_cart');
    expect(call.function.arguments).toBe('{"a":1}');
    expect(call.extra_content).toEqual(extra);
  });

  it('falls back to the next model on 503 and strips extra_content for backup provider', async () => {
    process.env.LLM_FALLBACK_MODELS = 'fb-model';
    process.env.LLM_BACKUP_BASE_URL = 'https://backup.test/v1';
    process.env.LLM_BACKUP_MODEL = 'backup-model';
    process.env.LLM_BACKUP_API_KEY = 'b';

    const failures: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(ok({ content: 'from fallback' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await chat([{ role: 'user', content: 'hi' }], [], {
      baseDelayMs: 1,
      maxRetries: 1,
      onFailure: (f) => {
        failures.push(`${f.model}:${f.status}:${f.nextModel}`);
      },
    });
    expect(res.message.content).toBe('from fallback');
    expect(res.model).toBe('fb-model');
    expect(res.fallbackFrom).toEqual(['test-model']);
    expect(failures).toEqual(['test-model:503:test-model', 'test-model:503:fb-model']);

    // Now test backup provider strips Google-specific extra_content
    const backupFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(ok({ content: 'from backup' }));
    vi.stubGlobal('fetch', backupFetch);

    const backupRes = await chat(
      [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'get_cart', arguments: '{}' },
              extra_content: { google: { thought_signature: 'sig' } },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: '{}' },
      ],
      [],
      { baseDelayMs: 1, maxRetries: 0 },
    );
    expect(backupRes.model).toBe('backup-model');
    const sentBody = JSON.parse(backupFetch.mock.calls[2][1].body);
    expect(sentBody.messages[1].tool_calls[0].extra_content).toBeUndefined();
  });

  it('throws a readable error listing all failed models', async () => {
    process.env.LLM_FALLBACK_MODELS = 'fb-model';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
        .mockResolvedValueOnce(new Response('not found', { status: 404 })),
    );
    await expect(chat([{ role: 'user', content: 'hi' }], [], { baseDelayMs: 1, maxRetries: 0 })).rejects.toThrow(
      /test-model.*503.*fb-model.*404/,
    );
  });

  it('throws a readable error on a 400 without retrying', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('bad model name', { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(chat([{ role: 'user', content: 'hi' }], [])).rejects.toThrow('400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('explains missing configuration', async () => {
    delete process.env.LLM_MODEL;
    await expect(chat([{ role: 'user', content: 'hi' }], [])).rejects.toThrow('LLM_MODEL');
  });
});
