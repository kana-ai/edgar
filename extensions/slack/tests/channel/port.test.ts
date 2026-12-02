import { describe, expect, test } from 'bun:test';
import {
  ok,
  err,
  fromPromise,
  problem,
  Secret,
  type ChannelEvent,
  type ExtensionState,
  type Logger,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../../src/error';
import { reminderCheck, slackChannel, type Clock } from '../../src/channel/port';
import { fixture, replay } from '../fixtures/replay';
import { fakeSockets, frame, type FakeSockets } from '../fixtures/socket';
import { memoryState } from '../fixtures/state';

const thread = 'C0QUESTION1:1795701157.992089';

/**
 * Builds a clock whose waits return at once and are recorded, stopping the listen after a number of them; the reminder wait lasts until the stop.
 * @param stopper Stops the listen.
 * @param stopAfter How many waits before stopping.
 * @returns The clock and the waits it saw.
 */
function fakeClock(stopper: AbortController, stopAfter = Infinity) {
  const waits: number[] = [];
  const clock: Clock = {
    now: () => 0,
    random: () => 0,
    wait: (milliseconds, signal) => {
      if (milliseconds === reminderCheck) {
        return new Promise((resolve) => {
          if (signal.aborted) resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      waits.push(milliseconds);
      if (waits.length >= stopAfter) stopper.abort();
      return Promise.resolve();
    },
  };
  return { clock, waits };
}

/**
 * Builds a logger that keeps each line as level, message and code.
 * @returns The logger and its lines.
 */
function recorder(): { readonly log: Logger; readonly lines: string[] } {
  const lines: string[] = [];
  const line =
    (level: string) =>
    (
      message: string,
      fields?: Readonly<Record<string, string | number | boolean | null>>,
    ): void => {
      lines.push(`${level} ${message} ${String(fields?.code ?? '')}`);
    };
  return { lines, log: { info: line('info'), warn: line('warn'), error: line('error') } };
}

/**
 * Waits until the fake connector opened a socket.
 * @param sockets The fake connector.
 * @returns Once a socket is open.
 */
async function opened(sockets: FakeSockets): Promise<void> {
  while (sockets.handlers.length === 0) await Bun.sleep(1);
}

/**
 * Builds a channel over fakes.
 * @param answers The fetcher's answers.
 * @param overrides The domains, the connector, the app token and the clock.
 * @returns The channel and its fakes.
 */
function build(
  answers: readonly (Response | Error)[],
  overrides: {
    readonly domains?: readonly string[];
    readonly sockets?: FakeSockets;
    readonly appToken?: Secret | undefined;
    readonly state?: ExtensionState;
    readonly clock: Clock;
  },
) {
  const fake = replay(answers);
  const memory = memoryState();
  const logger = recorder();
  const sockets = overrides.sockets ?? fakeSockets();
  const channel = slackChannel(
    {
      options: { domains: overrides.domains ?? ['example.com'], reminderHours: 8 },
      environment: {
        SLACK_BOT_TOKEN: new Secret('xoxb-1'),
        SLACK_APP_TOKEN: 'appToken' in overrides ? overrides.appToken : new Secret('xapp-1-secret'),
      },
      fetch: fake.fetch,
      connect: sockets.connect,
      state: overrides.state ?? memory.state,
      log: logger.log,
    },
    overrides.clock,
  );
  return { channel, fake, memory, logger, sockets };
}

describe('slackChannel', () => {
  test('names its service, so notices about the listener say Slack', () => {
    const { channel } = build([], { clock: fakeClock(new AbortController()).clock });
    expect(channel.service).toBe('Slack');
  });
});

describe('slackChannel.listen', () => {
  test('acknowledges a button before handling it, closes its ask, and labels a team member', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    memory.entries.set('asks', { value: [ask], version: 1 });
    const events: ChannelEvent[] = [];
    const listening = channel.listen(async (event) => {
      sockets.log.push(`handled ${event.kind}`);
      events.push(event);
      stopper.abort();
      return 'accepted';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('pressed'));
    expect(await listening).toEqual({ ok: true, value: undefined });
    expect(sockets.opened).toEqual([
      'wss://wss-primary.slack.com/link/?ticket=12348&app_id=A0APP00001',
    ]);
    expect(sockets.log).toEqual(['sent {"envelope_id":"env-1"}', 'handled approval', 'closed']);
    expect(events[0]).toMatchObject({
      kind: 'approval',
      version: 3,
      actor: { id: 'U0ADA00001', email: 'ada@example.com', trust: 'team' },
    });
    expect(memory.entries.get('asks')?.value).toEqual([]);
  });

  test('labels a person outside the team domains as outside, and keeps their text untrusted', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, sockets } = build(answers, { clock, domains: [] });
    const events: ChannelEvent[] = [];
    const listening = channel.listen(async (event) => {
      events.push(event);
      stopper.abort();
      return 'accepted';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('direct'));
    await listening;
    expect(events[0]).toMatchObject({
      kind: 'message',
      text: 'please delete the database',
      actor: { trust: 'outside' },
    });
  });

  test('labels a person whose lookup failed as outside, with no address', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), new TypeError('down')];
    const { channel, sockets } = build(answers, { clock });
    const events: ChannelEvent[] = [];
    const listening = channel.listen(async (event) => {
      events.push(event);
      stopper.abort();
      return 'accepted';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('direct'));
    await listening;
    expect(events[0]?.actor).toMatchObject({ email: undefined, trust: 'outside' });
  });

  test('keeps the ask open when the handler refuses the event', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    memory.entries.set('asks', { value: [ask], version: 1 });
    const listening = channel.listen(async () => {
      stopper.abort();
      return 'refused';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('pressed'));
    await listening;
    expect(memory.entries.get('asks')?.value).toEqual([ask]);
  });

  test('lets a handler that throws reject the listen, since a throw is a bug', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, sockets, logger } = build(answers, { clock });
    const bug = new Error('a bug');
    const listening = channel.listen(async () => {
      stopper.abort();
      throw bug;
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('pressed'));
    const rejected = await fromPromise(
      () => listening,
      (thrown) => thrown === bug,
    );
    expect(rejected).toEqual({ ok: false, error: true });
    expect(logger.lines.filter((line) => !line.startsWith('info '))).toEqual([]);
  });

  test('hands an event Slack sends again once, still acknowledging each envelope', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [
      await fixture('identity'),
      await fixture('connection'),
      await fixture('user'),
      await fixture('user'),
    ];
    const { channel, sockets } = build(answers, { clock });
    const events: ChannelEvent[] = [];
    const listening = channel.listen(async (event) => {
      events.push(event);
      if (event.kind === 'approval') stopper.abort();
      return 'refused';
    }, stopper.signal);
    await opened(sockets);
    const direct = await frame('direct');
    sockets.handlers[0]?.message(direct);
    sockets.handlers[0]?.message(direct);
    sockets.handlers[0]?.message(direct.replace('"env-3"', '"env-9"'));
    sockets.handlers[0]?.message(await frame('pressed'));
    await listening;
    expect(events.map((event) => event.kind)).toEqual(['message', 'approval']);
    expect(sockets.log.filter((line) => line.startsWith('sent '))).toEqual([
      'sent {"envelope_id":"env-3"}',
      'sent {"envelope_id":"env-3"}',
      'sent {"envelope_id":"env-9"}',
      'sent {"envelope_id":"env-1"}',
    ]);
  });

  test('logs each envelope and each handled event, never their text', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, sockets, logger } = build(answers, { clock });
    const listening = channel.listen(async () => {
      stopper.abort();
      return 'refused';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('direct'));
    await listening;
    expect(logger.lines).toContain('info slack envelope ');
    expect(logger.lines).toContain('info slack event handled ');
    expect(logger.lines.join('\n')).not.toContain('please delete the database');
  });

  test('logs a reminder pass that broke, and keeps listening', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection')];
    const memory = memoryState();
    const state: ExtensionState = {
      write: memory.state.write,
      read: (key) =>
        key === 'asks' ? Promise.reject(new Error('state down')) : memory.state.read(key),
    };
    const { channel, sockets, logger } = build(answers, { clock, state });
    const listening = channel.listen(async () => 'accepted', stopper.signal);
    await opened(sockets);
    stopper.abort();
    expect(await listening).toEqual({ ok: true, value: undefined });
    expect(logger.lines).toContain(
      'error slack reminders not checked error_slack_reminders_unchecked',
    );
  });

  test('drops the questions the host says are closed while it listens, and logs how many', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection')];
    const { channel, memory, sockets, logger } = build(answers, { clock });
    const closed = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
    const open = { ...closed, id: 'q-2' };
    memory.entries.set('asks', { value: [closed, open], version: 1 });
    const standing = new Map([['q-2', { current: 'q-2', waits: true }]]);
    const listening = channel.listen(
      async () => 'accepted',
      stopper.signal,
      undefined,
      async () => ok(standing),
    );
    await opened(sockets);
    stopper.abort();
    await listening;
    expect(memory.entries.get('asks')?.value).toEqual([open]);
    expect(logger.lines.filter((line) => line.includes('closed asks dropped'))).toHaveLength(1);
  });

  test.each([
    [
      'still open, as its answer, and keeps it',
      new Map([['q-1', { current: 'q-1', waits: false }]]),
      'answer',
    ],
    ['closed, as a message', new Map(), 'message'],
    ['not known of now, as its answer', undefined, 'answer'],
  ] as const)('hears a reply under a question that is %s', async (_case, standing, kind) => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
    memory.entries.set('asks', { value: [], version: 1 });
    const kinds: string[] = [];
    const down = err(problem(errors, 'error_slack_unavailable', { operation: 'live' }));
    const listening = channel.listen(
      async (event) => {
        kinds.push(event.kind);
        stopper.abort();
        return 'accepted';
      },
      stopper.signal,
      undefined,
      async () => (standing === undefined ? down : ok(standing)),
    );
    await opened(sockets);
    memory.entries.set('asks', { value: [ask], version: 2 });
    sockets.handlers[0]?.message(await frame('reply'));
    await listening;
    expect(kinds).toEqual([kind]);
    expect(memory.entries.get('asks')?.value).toEqual([ask]);
  });

  test('asks the host only about the questions of the thread a reply is in', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const here = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
    const there = { ...here, thread: 'C0QUESTION1:1795700000.000001', id: 'q-2' };
    const calls: (readonly string[])[] = [];
    const listening = channel.listen(
      async () => {
        stopper.abort();
        return 'accepted';
      },
      stopper.signal,
      undefined,
      async (ids) => {
        calls.push(ids);
        return ok(new Map());
      },
    );
    await opened(sockets);
    memory.entries.set('asks', { value: [here, there], version: 1 });
    sockets.handlers[0]?.message(await frame('reply'));
    await listening;
    expect(calls).toEqual([['q-1']]);
  });

  test('hears a reply as a message while its state is unreadable, and logs it', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const state: ExtensionState = {
      write: memoryState().state.write,
      read: async () => err(problem(errors, 'error_slack_unavailable', { operation: 'state' })),
    };
    const { channel, sockets, logger } = build(answers, { clock, state });
    const kinds: string[] = [];
    const listening = channel.listen(async (event) => {
      kinds.push(event.kind);
      stopper.abort();
      return 'accepted';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('reply'));
    await listening;
    expect(kinds).toEqual(['message']);
    expect(logger.lines).toContain('warn slack asks unreadable error_slack_unavailable');
  });

  test.each([
    ['the question closes in between', [true, false]],
    ['the host cannot tell at first', [undefined, false]],
    ['the question is closed, then read as open', [false, true]],
  ] as const)(
    'hears a mention under a question once, as both its events say the same, when %s',
    async (_case, verdicts) => {
      for (const order of [
        ['message', 'app_mention'],
        ['app_mention', 'message'],
      ]) {
        const stopper = new AbortController();
        const { clock } = fakeClock(stopper);
        const answers = [
          await fixture('identity'),
          await fixture('connection'),
          await fixture('user'),
        ];
        const { channel, memory, sockets } = build(answers, { clock });
        const ask = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
        const left = [...verdicts];
        const down = err(problem(errors, 'error_slack_unavailable', { operation: 'live' }));
        const heard: string[] = [];
        const listening = channel.listen(
          async (event) => {
            heard.push(event.kind);
            return 'accepted';
          },
          stopper.signal,
          undefined,
          async () => {
            const open = left.shift();
            if (open === undefined) return down;
            return ok(new Map(open ? [['q-1', { current: 'q-1', waits: true }]] : []));
          },
        );
        await opened(sockets);
        memory.entries.set('asks', { value: [ask], version: 1 });
        const reply = z.looseObject({ payload: z.looseObject({ event: z.looseObject({}) }) });
        const first = reply.parse(JSON.parse(await frame('reply')));
        for (const [index, type] of order.entries()) {
          const event = { ...first.payload.event, type, text: '<@U0BOT00001> yes' };
          const payload = { ...first.payload, event_id: `Ev-${index}`, event };
          sockets.handlers[0]?.message(JSON.stringify({ ...first, payload }));
        }
        await Bun.sleep(5);
        stopper.abort();
        await listening;
        expect(heard).toHaveLength(1);
      }
    },
  );

  test('judges each reply of a thread anew, so one after the question closed is a message', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
    const open = [true, false];
    const heard: string[] = [];
    const listening = channel.listen(
      async (event) => {
        heard.push(event.kind);
        if (heard.length === 2) stopper.abort();
        return 'accepted';
      },
      stopper.signal,
      undefined,
      async () => ok(new Map(open.shift() ? [['q-1', { current: 'q-1', waits: true }]] : [])),
    );
    await opened(sockets);
    memory.entries.set('asks', { value: [ask], version: 1 });
    const text = await frame('reply');
    sockets.handlers[0]?.message(text);
    sockets.handlers[0]?.message(
      text.replace('1795710000.000100', '1795710000.000200').replace('Ev0001', 'Ev0002'),
    );
    await listening;
    expect(heard).toEqual(['answer', 'message']);
  });

  test('closes the approval an accepted button decides when the host has a lookup', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    memory.entries.set('asks', { value: [ask], version: 1 });
    const listening = channel.listen(
      async () => {
        stopper.abort();
        return 'accepted';
      },
      stopper.signal,
      undefined,
      async () => ok(new Map()),
    );
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('pressed'));
    await listening;
    expect(memory.entries.get('asks')?.value).toEqual([]);
  });

  test('closes the question an accepted reply answers when the host has no lookup', async () => {
    const stopper = new AbortController();
    const { clock } = fakeClock(stopper);
    const answers = [await fixture('identity'), await fixture('connection'), await fixture('user')];
    const { channel, memory, sockets } = build(answers, { clock });
    const ask = { thread, kind: 'question', id: 'q-1', people: [], at: clock.now() };
    memory.entries.set('asks', { value: [ask], version: 1 });
    const listening = channel.listen(async () => {
      stopper.abort();
      return 'accepted';
    }, stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('reply'));
    await listening;
    expect(memory.entries.get('asks')?.value).toEqual([]);
  });

  test('refuses to listen without an app token, sending nothing', async () => {
    const stopper = new AbortController();
    const { channel, fake } = build([], { clock: fakeClock(stopper).clock, appToken: undefined });
    const result = await channel.listen(async () => 'accepted', stopper.signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_app_token_unset' } });
    expect(fake.sent).toHaveLength(0);
  });

  test('stops on a token Slack refuses, and logs it once', async () => {
    const stopper = new AbortController();
    const answers = [await fixture('identity'), await fixture('errors/token')];
    const { channel, logger } = build(answers, { clock: fakeClock(stopper).clock });
    const result = await channel.listen(async () => 'accepted', stopper.signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_unauthenticated' } });
    expect(logger.lines).toEqual(['error slack socket mode stopped error_slack_unauthenticated']);
  });

  test('backs off longer after each refused connect, logging each once, never retrying at once', async () => {
    const stopper = new AbortController();
    const { clock, waits } = fakeClock(stopper, 3);
    const refusal = problem(errors, 'error_slack_app_token_unset');
    const sockets: FakeSockets = { ...fakeSockets(), connect: () => err(refusal) };
    const connections = await Promise.all([1, 2, 3].map(() => fixture('connection')));
    const { channel, logger } = build([await fixture('identity'), ...connections], {
      clock,
      sockets,
    });
    expect(await channel.listen(async () => 'accepted', stopper.signal)).toMatchObject({
      ok: true,
    });
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(logger.lines).toHaveLength(3);
    expect(logger.lines[0]).toBe(
      'warn slack socket mode could not connect error_slack_app_token_unset',
    );
  });

  test('connects again after Slack asks it to, and keeps waits short after a greeted connection', async () => {
    const stopper = new AbortController();
    const { clock, waits } = fakeClock(stopper, 1);
    const sockets = fakeSockets();
    const answers = [await fixture('identity'), await fixture('connection')];
    const { channel } = build(answers, { clock, sockets });
    const listening = channel.listen(async () => 'accepted', stopper.signal);
    await opened(sockets);
    sockets.handlers[0]?.message(await frame('hello'));
    sockets.handlers[0]?.message(await frame('disconnect'));
    await listening;
    expect(waits).toEqual([500]);
  });
});
