import { describe, expect, test } from 'bun:test';
import { err, problem } from '@edgar/core';
import { errors } from '../../src/error';
import { backoff, connection } from '../../src/channel/socket';
import { fakeSockets, frame } from '../fixtures/socket';

describe('backoff', () => {
  test('doubles from one second, keeps half of each wait random, and stops at five minutes', () => {
    expect([0, 1, 2, 3].map((attempt) => backoff(attempt, 0))).toEqual([500, 1000, 2000, 4000]);
    expect([0, 1, 2, 3].map((attempt) => backoff(attempt, 1))).toEqual([1000, 2000, 4000, 8000]);
    expect([9, 20, 500].map((attempt) => backoff(attempt, 1))).toEqual([300_000, 300_000, 300_000]);
    expect(backoff(500, 0)).toBe(150_000);
  });
});

describe('connection', () => {
  test('acknowledges every envelope before handing it on, and ends when Slack asks to reconnect', async () => {
    const sockets = fakeSockets();
    const running = connection(
      sockets.connect,
      'wss://wss-primary.slack.com/link/?ticket=1',
      (envelope) => {
        sockets.log.push(`handled ${envelope.type}`);
      },
      new AbortController().signal,
      () => {
        sockets.log.push('greeted');
      },
    );
    const [socket] = sockets.handlers;
    socket?.message(await frame('hello'));
    socket?.message(await frame('pressed'));
    socket?.message('not json');
    socket?.message(await frame('disconnect'));
    expect(await running).toEqual({ ok: true, value: { greeted: true } });
    expect(sockets.log).toEqual([
      'greeted',
      'sent {"envelope_id":"env-1"}',
      'handled interactive',
      'closed',
    ]);
  });

  test('ends ungreeted when the socket closes, and closes it when the signal aborts', async () => {
    const sockets = fakeSockets();
    const closedEarly = connection(
      sockets.connect,
      'wss://a.slack.com/',
      () => undefined,
      new AbortController().signal,
      () => undefined,
    );
    sockets.handlers[0]?.close();
    const stopper = new AbortController();
    const stopped = connection(
      sockets.connect,
      'wss://a.slack.com/',
      () => undefined,
      stopper.signal,
      () => undefined,
    );
    stopper.abort();
    expect(await closedEarly).toEqual({ ok: true, value: { greeted: false } });
    expect(await stopped).toEqual({ ok: true, value: { greeted: false } });
  });

  test('returns a refused connect as its problem', async () => {
    const refused = problem(errors, 'error_slack_app_token_unset');
    const result = await connection(
      () => err(refused),
      'wss://evil.com/',
      () => undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_app_token_unset' } });
  });
});
