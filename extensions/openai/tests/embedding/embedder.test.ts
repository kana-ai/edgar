import { describe, expect, test } from 'bun:test';
import { openai } from '../../src';
import { embedder } from '../../src/embedding/embedder';

/** The fake transport's shape. */
type Send = Parameters<typeof embedder>[1];

const key = 'sk-test-0000';
const vector = Array.from({ length: 1024 }, (_, index) => index / 1024);
const signal = new AbortController().signal;

/**
 * Builds a fake transport that answers every request with one response.
 * @param status The HTTP status.
 * @param body The JSON body.
 * @returns The transport and the requests it saw.
 */
function answering(
  status: number,
  body: unknown,
): { readonly send: Send; readonly seen: RequestInit[] } {
  const seen: RequestInit[] = [];
  const send: Send = (_url, init) => {
    seen.push(init);
    return Promise.resolve(Response.json(body, { status }));
  };
  return { send, seen };
}

/**
 * Builds an OpenAI error body in the shape the API sends.
 * @param type The error type.
 * @param code The error code.
 * @param message The message, which may echo part of the key.
 * @returns The body.
 */
function vendor(type: string, code: string | null, message: string): unknown {
  return { error: { message, type, param: null, code } };
}

const failures = [
  {
    status: 400,
    body: vendor(
      'invalid_request_error',
      null,
      "This model's maximum context length is 8192 tokens.",
    ),
    code: 'error_embedding_invalid',
    retry: 'permanent',
  },
  {
    status: 401,
    body: vendor(
      'invalid_request_error',
      'invalid_api_key',
      'Incorrect API key provided: sk-test-0000.',
    ),
    code: 'error_embedding_unauthenticated',
    retry: 'permanent',
  },
  {
    status: 429,
    body: vendor('insufficient_quota', 'insufficient_quota', 'You exceeded your current quota.'),
    code: 'error_embedding_quota',
    retry: 'permanent',
  },
  {
    status: 429,
    body: vendor(
      'requests',
      'rate_limit_exceeded',
      'Rate limit reached for text-embedding-3-large.',
    ),
    code: 'error_embedding_rate_limited',
    retry: 'temporary',
  },
  {
    status: 503,
    body: vendor('server_error', null, 'The server is overloaded or not ready yet.'),
    code: 'error_embedding_unavailable',
    retry: 'temporary',
  },
  { status: 418, body: {}, code: 'error_embedding_unexpected', retry: 'permanent' },
  { status: 200, body: { data: [] }, code: 'error_embedding_bad_answer', retry: 'permanent' },
  {
    status: 200,
    body: { data: [{ embedding: [1, 2] }] },
    code: 'error_embedding_bad_answer',
    retry: 'permanent',
  },
] as const;

describe('embedder', () => {
  test('embeds a text, sending the model and the key only in the header', async () => {
    const fake = answering(200, {
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: vector }],
      model: 'text-embedding-3-large',
    });
    const result = await embedder(key, fake.send).embed('hello', signal);
    expect(result).toEqual({
      ok: true,
      value: { model: 'text-embedding-3-large@1024', vector },
    });
    expect(fake.seen.map((init) => init.body)).toEqual([
      '{"model":"text-embedding-3-large","input":"hello","dimensions":1024}',
    ]);
  });

  test('is what the OpenAI provider embeds with, and sends the key as a bearer token', async () => {
    const fake = answering(200, { data: [{ embedding: vector }] });
    const built = openai.embedder?.(key, fake.send);
    expect(built?.model).toBe('text-embedding-3-large@1024');
    expect(await built?.embed('hello', signal)).toMatchObject({ ok: true });
    expect(new Headers(fake.seen[0]?.headers).get('authorization')).toBe(`Bearer ${key}`);
  });

  test('cuts a long text to 8,191 bytes, never inside a character', async () => {
    const fake = answering(200, { data: [{ embedding: vector }] });
    await embedder(key, fake.send).embed('é'.repeat(5000), signal);
    await embedder(key, fake.send).embed('a'.repeat(8191), signal);
    expect(fake.seen.map((init) => init.body)).toEqual([
      JSON.stringify({
        model: 'text-embedding-3-large',
        input: 'é'.repeat(4095),
        dimensions: 1024,
      }),
      JSON.stringify({
        model: 'text-embedding-3-large',
        input: 'a'.repeat(8191),
        dimensions: 1024,
      }),
    ]);
  });

  test('tells how many tokens were counted, and nothing when the answer has no readable count', async () => {
    const data = [{ embedding: vector }];
    const counted = await embedder(
      key,
      answering(200, { data, usage: { prompt_tokens: 3, total_tokens: 3 } }).send,
    ).embed('hello', signal);
    expect(counted).toEqual({
      ok: true,
      value: { model: 'text-embedding-3-large@1024', vector, tokens: 3 },
    });
    for (const usage of [undefined, { total_tokens: 'three' }]) {
      const result = await embedder(key, answering(200, { data, usage }).send).embed(
        'hello',
        signal,
      );
      expect(result).toEqual({ ok: true, value: { model: 'text-embedding-3-large@1024', vector } });
    }
  });

  test.each(failures)('maps status $status to $code', async ({ status, body, code, retry }) => {
    const result = await embedder(key, answering(status, body).send).embed('hello', signal);
    expect(result).toMatchObject({ ok: false, error: { code, retry, provider: 'openai' } });
    expect(JSON.stringify(result).includes(key)).toBe(false);
  });

  test('maps a request that never got an answer to a temporary outage', async () => {
    const refused: Send = () => Promise.reject(new TypeError('fetch failed'));
    expect(await embedder(key, refused).embed('hello', signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_embedding_unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
  });
});
