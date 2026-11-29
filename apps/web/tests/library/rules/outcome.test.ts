import { describe, expect, test } from 'bun:test';
import { createClient } from '@edgar/contracts';
import {
  confirmationOf,
  refusalStateOf,
  remoteOf,
  resultOf,
  valueOf,
} from '#web/library/rules/outcome';
import { questionId } from '#tests/fixtures/runs';

/**
 * Builds a fake fetch that answers one status and JSON body.
 * @param status The HTTP status.
 * @param body The JSON body.
 * @returns The fake fetch.
 */
function answering(status: number, body: unknown): typeof fetch {
  return Object.assign(async () => Response.json(body, { status }), {
    preconnect: fetch.preconnect,
  });
}

/**
 * Answers a question through a client whose edgard gives the status and body.
 * @param status The HTTP status.
 * @param body The JSON body.
 * @returns The outcome.
 */
async function answer(status: number, body: unknown) {
  const client = createClient({
    origin: 'https://edgar.example.com',
    fetch: answering(status, body),
  });
  return client.call('questionsAnswer', { questionId, optionId: 'csv' });
}

const forbidden = {
  ok: false,
  error: {
    code: 'not_permitted',
    message: 'Only an operator can answer.',
    fix: 'Ask an admin for the operator role.',
  },
};

const stale = {
  ok: false,
  error: { code: 'stale', message: 'Someone answered this question first.' },
};

describe('confirmationOf', () => {
  test('a 403 shows the server sentence with its fix', async () => {
    expect(confirmationOf(await answer(403, forbidden))).toEqual({
      ok: false,
      message: 'Only an operator can answer. Ask an admin for the operator role.',
    });
  });

  test('a 409 shows the server sentence', async () => {
    expect(confirmationOf(await answer(409, stale))).toEqual({
      ok: false,
      message: 'Someone answered this question first.',
    });
  });

  test('an accepted change confirms', async () => {
    const accepted = { ok: true, value: { runId: questionId, version: 5 } };
    expect(confirmationOf(await answer(200, accepted))).toEqual({ ok: true });
  });
});

describe('resultOf', () => {
  test('a refusal is an error carrying the server sentence', async () => {
    expect(resultOf(await answer(409, stale))).toEqual({
      ok: false,
      error: 'Someone answered this question first.',
    });
  });

  test('an accepted change is ok with nothing in it', async () => {
    expect(
      resultOf(await answer(200, { ok: true, value: { runId: questionId, version: 5 } })),
    ).toEqual({
      ok: true,
      value: null,
    });
  });
});

describe('refusalStateOf', () => {
  test('tells a page the person may not see from one that does not exist and one that did not load', () => {
    const codes = [
      'not_authenticated',
      'not_permitted',
      'not_found',
      'invalid_input',
      'unavailable',
    ] as const;
    expect(codes.map((code) => refusalStateOf({ code, message: 'Refused.' }))).toEqual([
      'denied',
      'denied',
      'missing',
      'missing',
      'failed',
    ]);
  });
});

describe('remoteOf and valueOf', () => {
  test('a refusal reads as unavailable to a screen and as nothing to a page part', async () => {
    const refused = await answer(409, stale);
    expect(remoteOf(refused)).toEqual({
      state: 'loaded',
      result: { ok: false, error: 'unavailable' },
    });
    expect(valueOf(refused)).toBeUndefined();
    expect(valueOf({ ok: true, value: 1 })).toBe(1);
  });
});
