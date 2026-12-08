import { describe, expect, test } from 'bun:test';
import {
  answerWhere,
  Secret,
  type LogFields,
  type Logger,
  type Notice,
  type NoticeCard,
  type NoticeContext,
  type NoticeDelivery,
  type NoticePerson,
  type NoticePull,
} from '@edgar/core';
import { z } from 'zod';
import { slackNotifier } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'xoxb-test-token-never-logged';
const options = { requests: 'C0123456789', questions: 'C0QUESTION1' };
const thread = 'C0QUESTION1:1795701157.992089';

/**
 * Posts one notice through a notifier answered by the given responses.
 * @param notice The notice.
 * @param answers The fetcher's answers, in order.
 * @param mountOptions The mount's channels.
 * @returns The result, what was sent and every warning logged.
 */
async function post(
  notice: Notice,
  answers: readonly (Response | Error)[],
  mountOptions: { readonly requests?: string; readonly questions?: string } = options,
) {
  const fake = replay(answers);
  const warned: (readonly [string, LogFields | undefined])[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (message, fields) => {
      warned.push([message, fields]);
    },
    error: () => undefined,
  };
  const notifier = slackNotifier({
    options: mountOptions,
    environment: { SLACK_BOT_TOKEN: new Secret(token) },
    fetch: fake.fetch,
    log,
  });
  const delivery: NoticeDelivery = { operationId: 'op-1', notice };
  const result = await notifier.post(delivery, new AbortController().signal);
  return { result, sent: fake.sent, warned };
}

const unnamed = 'slack notice names a person with no chat account';

const ready: Notice = {
  kind: 'pulls_ready',
  card: undefined,
  change: 'bug_fix',
  summary: 'Stop the crash',
  source: undefined,
  behalf: { name: 'Ada Lovelace', email: 'ada@example.com' },
  pulls: [],
  risk: undefined,
};

/**
 * Reads whoever a ready pull request is on behalf of.
 * @param notice The notice.
 * @returns The person.
 */
function behalfOf(notice: Notice): NoticePerson {
  if (notice.kind !== 'pulls_ready' || notice.behalf === undefined)
    throw new Error('the notice names nobody');
  return notice.behalf;
}

describe('post', () => {
  test('never posts a health notice, and answers with its operation id so a retry never posts it either', async () => {
    const health: Notice = { kind: 'health', state: 'budget', summary: 'A run spent its budget.' };
    const { result, sent } = await post(health, []);
    expect(result).toEqual({ ok: true, value: { thread: 'op-1' } });
    expect(sent).toEqual([]);
  });

  test('posts an announcement to the requests channel with its operation, unfurling nothing', async () => {
    const { result, sent } = await post(ready, [await fixture('lookup'), await fixture('posted')]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent.map((request) => request.url)).toEqual([
      'https://slack.com/api/users.lookupByEmail?email=ada%40example.com',
      'https://slack.com/api/chat.postMessage',
    ]);
    expect(sent[1]?.body).toEqual({
      channel: 'C0123456789',
      text: '_On behalf of <@U0ADA00001>:_\nBug-fix: Stop the crash',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  test('names whoever asked in bold when Slack knows nobody at the address or refuses the lookup for good', async () => {
    const missed = await post(ready, [await fixture('nobody'), await fixture('posted')]);
    const refused = await post(ready, [await fixture('errors/scope'), await fixture('posted')]);
    for (const { sent } of [missed, refused]) {
      expect(sent[1]?.body).toMatchObject({
        text: '_On behalf of *Ada Lovelace*:_\nBug-fix: Stop the crash',
      });
    }
  });

  test('logs one warning with the address and the notice kind when whoever asked is shown by name only', async () => {
    const { warned } = await post(ready, [await fixture('nobody'), await fixture('posted')]);
    expect(warned).toEqual([[unnamed, { email: 'ada@example.com', kind: 'pulls_ready' }]]);
  });

  test('logs nothing when whoever asked is mentioned', async () => {
    const { warned } = await post(ready, [await fixture('lookup'), await fixture('posted')]);
    expect(warned).toEqual([]);
  });

  test('mentions the account whoever asked linked in EDGAR, looking nobody up', async () => {
    const linked: Notice = { ...ready, behalf: { ...behalfOf(ready), chatUser: 'U0ADA00009' } };
    const { sent } = await post(linked, [await fixture('posted')]);
    expect(sent.map((request) => request.url)).toEqual(['https://slack.com/api/chat.postMessage']);
    expect(sent[0]?.body).toMatchObject({
      text: '_On behalf of <@U0ADA00009>:_\nBug-fix: Stop the crash',
    });
  });

  test('names whoever asked without their domain when they linked no account and their address finds nobody', async () => {
    const behalf = { name: 'charles@example.com', email: 'charles@example.com' };
    const { sent } = await post({ ...ready, behalf }, [
      await fixture('nobody'),
      await fixture('posted'),
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      text: '_On behalf of *charles*:_\nBug-fix: Stop the crash',
    });
  });

  test.each([
    ['the network fails', new TypeError('network down'), 'error_slack_unavailable'],
    ['Slack rate limits it', 'errors/ratelimited', 'error_slack_rate_limited'],
  ])(
    'posts nothing and fails for now when the lookup of whoever asked fails because %s',
    async (_case, failure, code) => {
      const first = typeof failure === 'string' ? await fixture(failure) : failure;
      const { result, sent } = await post(ready, [first, await fixture('posted')]);
      expect(result).toMatchObject({ ok: false, error: { code, retry: 'temporary' } });
      expect(sent).toHaveLength(1);
    },
  );

  test('posts a card only a person can resolve to the questions channel', async () => {
    const declined: Notice = {
      kind: 'declined',
      card: { id: 'ENG-2', url: undefined, title: 'Justify the merge', source: undefined },
      reason: 'Add a justification for the merged pull request.',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(declined, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-2 - Justify the merge\nRequires a human: Add a justification for the merged pull request.',
    });
  });

  test("posts how a run that never posted ended to the questions channel, with its card's key and the card comment's sentence", async () => {
    const ended: Notice = {
      kind: 'ended',
      outcome: 'stopped',
      card: { id: 'ENG-3', url: undefined, title: 'Fix the login', source: undefined },
      text: 'I stopped: the run ran out of time. Retry the run from its page.',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(ended, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-3 - Fix the login\nStopped: I stopped: the run ran out of time. Retry the run from its page.',
    });
  });

  test('puts a question to the questions channel', async () => {
    const question: Notice = {
      kind: 'question',
      card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
      question: 'May it?',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(question, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-1 - Fix it\nRequires a human: May it?',
    });
  });

  test("replies to an update under the question, and returns the question's thread", async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { result, sent } = await post(update, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toEqual({
      channel: 'C0QUESTION1',
      text: 'No longer needed. Now cancelled.',
      thread_ts: '1795701157.992089',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  describe('a review done', () => {
    const announced = 'C0123456789:1795794471.929239';
    const done: Extract<Notice, { readonly kind: 'review_done' }> = {
      kind: 'review_done',
      card: undefined,
      summary: 'Performed the requested review and fixes.',
      behalf: undefined,
      pulls: [],
      risk: undefined,
    };

    test("replies under its pull request's announcement, and returns that thread", async () => {
      const posted = answer(200, { ok: true, channel: 'C0123456789', ts: '1795809999.000001' });
      const { result, sent } = await post({ ...done, thread: announced }, [posted]);
      expect(result).toEqual({ ok: true, value: { thread: announced } });
      expect(sent[0]?.body).toMatchObject({
        channel: 'C0123456789',
        text: 'Performed the requested review and fixes.',
        thread_ts: '1795794471.929239',
      });
    });

    test('with no announcement, a notice stored before threads, posts on its own in the requests channel', async () => {
      const { result, sent } = await post(done, [await fixture('posted')]);
      expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
      expect(sent[0]?.body).toMatchObject({ channel: 'C0123456789' });
      expect(sent[0]?.body).not.toHaveProperty('thread_ts');
    });

    test('refuses a thread that is not a Slack thread, posting nothing', async () => {
      const { result, sent } = await post({ ...done, thread: 'channel-1' }, []);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_slack_thread_invalid', progress: 'not_sent' },
      });
      expect(sent).toHaveLength(0);
    });

    test('with no requests channel and no announcement, is refused as a ready pull request is', async () => {
      const { result } = await post(done, [], { questions: 'C0QUESTION1' });
      expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_channel_unset' } });
    });
  });

  test.each([
    ['answered', 'Answered by Ada. Picking it back up.'],
    ['taken', 'This has been taken by Ada.'],
  ] as const)(
    'names the person when the question was %s, by name, with no lookup',
    async (kind, text) => {
      const update: Notice = {
        kind: 'question_update',
        thread,
        update: { kind, by: { name: 'Ada', email: 'ada@example.com' } },
      };
      const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
      const { sent } = await post(update, [posted]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.body).toMatchObject({ text });
    },
  );

  test('asks again under the question, mentioning whoever answered', async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: {
        kind: 'asked_again',
        question: 'Still?',
        by: { name: 'Ada', email: 'ada@example.com' },
      },
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { sent } = await post(update, [await fixture('lookup'), posted]);
    expect(sent[1]?.body).toMatchObject({
      text: 'Requires a human again (<@U0ADA00001>): Still?',
    });
  });

  describe('an ask of a person wait', () => {
    const findings: Notice = {
      kind: 'ask',
      card: { id: 'acme/app#16', url: undefined, title: 'Fix the login', source: undefined },
      question: 'I reviewed pull request #16; which findings should I apply?',
      ask: {
        kind: 'question',
        questionId: 'step-2',
        options: [
          { id: 'apply', label: 'Apply all' },
          { id: 'skip', label: 'Skip' },
        ],
        recommended: undefined,
      },
      people: [],
      thread,
    };
    const pressed = [
      { k: 'answer', q: 'step-2', o: 'apply' },
      { k: 'answer', q: 'step-2', o: 'skip' },
    ];

    /**
     * Reads what each button of a posted message carries back.
     * @param body The message's body.
     * @returns The buttons' values.
     */
    function valuesOf(body: unknown): unknown[] {
      const Blocks = z.object({
        blocks: z.array(
          z.object({ elements: z.array(z.object({ value: z.string().optional() })) }).partial(),
        ),
      });
      const elements = Blocks.parse(body).blocks.flatMap((block) => block.elements ?? []);
      return elements.flatMap(({ value }): unknown[] =>
        value === undefined ? [] : [JSON.parse(value)],
      );
    }

    test('asked again is one message in the thread with the new buttons, naming whoever answered, and no card', async () => {
      const notice: Notice = { ...findings, again: { name: 'Ada', email: 'ada@example.com' } };
      const { result, sent } = await post(notice, [
        await fixture('lookup'),
        await fixture('posted'),
      ]);
      expect(result).toEqual({ ok: true, value: { thread } });
      const posts = sent.filter((request) => request.url.endsWith('/chat.postMessage'));
      expect(posts).toHaveLength(1);
      const text =
        'Requires a human again (<@U0ADA00001>): I reviewed pull request #16; which findings should I apply?';
      expect(posts[0]?.body).toMatchObject({ text, thread_ts: '1795701157.992089' });
      expect(valuesOf(posts[0]?.body)).toEqual(pressed);
      expect(JSON.stringify(posts[0]?.body)).not.toContain('Fix the login');
    });

    test('asked again logs one warning when whoever answered is shown by name only', async () => {
      const notice: Notice = { ...findings, again: { name: 'Ada', email: 'ada@example.com' } };
      const { sent, warned } = await post(notice, [
        await fixture('nobody'),
        await fixture('posted'),
      ]);
      const { text } = z.object({ text: z.string() }).parse(sent[1]?.body);
      expect(text).toStartWith('Requires a human again (Ada):');
      expect(warned).toEqual([[unnamed, { email: 'ada@example.com', kind: 'ask' }]]);
    });

    test('asked first mentions each person by the account they linked, or else by the account their address finds', async () => {
      const people = [
        { name: 'Ada', email: 'ada@example.com', chatUser: 'U0ADA00009' },
        { name: 'Grace', email: 'grace@example.com' },
      ];
      const { sent } = await post({ ...findings, people }, [
        await fixture('lookup'),
        await fixture('posted'),
      ]);
      expect(sent.map((request) => request.url)).toEqual([
        'https://slack.com/api/users.lookupByEmail?email=grace%40example.com',
        'https://slack.com/api/chat.postMessage',
      ]);
      const { text } = z.object({ text: z.string() }).parse(sent[1]?.body);
      expect(text).toContain('\nRequires a human (<@U0ADA00009>, <@U0ADA00001>): ');
    });

    test('asked first logs one warning for each person shown by name only', async () => {
      const people = [
        { name: 'Ada', email: 'ada@example.com', chatUser: 'U0ADA00009' },
        { name: 'Grace', email: 'grace@example.com' },
      ];
      const { sent, warned } = await post({ ...findings, people }, [
        await fixture('nobody'),
        await fixture('posted'),
      ]);
      const { text } = z.object({ text: z.string() }).parse(sent[1]?.body);
      expect(text).toContain('\nRequires a human (<@U0ADA00009>, *Grace*): ');
      expect(warned).toEqual([[unnamed, { email: 'grace@example.com', kind: 'ask' }]]);
    });

    test('asked first is the full card in the thread, with its buttons', async () => {
      const { sent } = await post(findings, [await fixture('posted')]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.body).toMatchObject({
        text: 'acme/app#16 - Fix the login\nRequires a human: I reviewed pull request #16; which findings should I apply?',
        thread_ts: '1795701157.992089',
      });
      expect(valuesOf(sent[0]?.body)).toEqual(pressed);
    });
  });

  test('fails for now, instead of finding nobody to ask, when the lookup of whoever answered fails', async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: {
        kind: 'asked_again',
        question: 'Still?',
        by: { name: 'Ada', email: 'ada@example.com' },
      },
    };
    const { result, sent } = await post(update, [await fixture('errors/internal')]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_unavailable', retry: 'temporary' },
    });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['Slack knows nobody at the address', { name: 'Ada', email: 'ada@example.com' }, ['nobody']],
    ['whoever answered has no address', { name: 'Ada', email: undefined }, []],
  ])('asks again naming whoever answered by name when %s', async (_case, by, fixtures) => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'asked_again', question: 'Still?', by },
    };
    const answers = await Promise.all([...fixtures, 'posted'].map((name) => fixture(name)));
    const { result, sent, warned } = await post(update, answers);
    expect(result.ok).toBe(true);
    const posted = sent.filter((request) => request.url.endsWith('chat.postMessage'));
    expect(posted).toMatchObject([
      {
        body: {
          text: 'Requires a human again (Ada): Still?',
          thread_ts: '1795701157.992089',
        },
      },
    ]);
    expect(warned).toEqual([[unnamed, { email: by.email ?? null, kind: 'question_update' }]]);
  });

  test.each([['nobody answered before', undefined, []]])(
    'posts nothing when asking again and %s, as a typed nothing to post',
    async (_case, by, fixtures) => {
      const update: Notice = {
        kind: 'question_update',
        thread,
        update: { kind: 'asked_again', question: 'Still?', by },
      };
      const answers = await Promise.all(fixtures.map((name) => fixture(name)));
      const { result, sent } = await post(update, answers);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_slack_nobody_to_ask', progress: 'not_sent', retry: 'permanent' },
      });
      expect(sent.filter((request) => request.url.endsWith('chat.postMessage'))).toHaveLength(0);
    },
  );

  test.each([
    'C0QUESTION1',
    'C0QUESTION1:1795701157',
    'X0QUESTION1:1795701157.992089',
    `${thread}:x`,
  ])('refuses the update thread %s before sending anything', async (bad) => {
    const update: Notice = {
      kind: 'question_update',
      thread: bad,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
    const { result, sent } = await post(update, []);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_thread_invalid', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('looks up at most twenty of the people an ask names', async () => {
    const people = Array.from({ length: 25 }, (_unused, index) => ({
      name: `Person ${index}`,
      email: `person${index}@example.com`,
    }));
    const notice: Notice = {
      kind: 'ask',
      card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
      question: 'Which way?',
      ask: { kind: 'approval', approvalId: 'deploy-7', version: 3 },
      people,
      thread,
    };
    const lookups = await Promise.all(Array.from({ length: 20 }, () => fixture('lookup')));
    const { result, sent } = await post(notice, [...lookups, await fixture('posted')]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent).toHaveLength(21);
  });

  test('refuses a notice for a channel the mount does not name', async () => {
    const { result, sent } = await post(ready, [], { questions: 'C0QUESTION1' });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_channel_unset', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('reports a timeout after sending as sent without answer, so the caller looks first', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const { result } = await post({ ...ready, behalf: undefined }, [timeout]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_unavailable',
        progress: 'sent_without_answer',
        retry: 'permanent',
      },
    });
  });

  test('reports a 429 as a temporary refusal', async () => {
    const { result } = await post({ ...ready, behalf: undefined }, [
      await fixture('errors/ratelimited'),
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_rate_limited', retry: 'temporary' },
    });
  });

  test('reports an answer without a channel and timestamp as a bad answer', async () => {
    const { result } = await post({ ...ready, behalf: undefined }, [answer(200, { ok: true })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_bad_answer' } });
  });

  test('keeps the token out of every failure', async () => {
    const failures = await Promise.all([
      post({ ...ready, behalf: undefined }, [await fixture('errors/auth')]),
      post({ ...ready, behalf: undefined }, [new TypeError(`boom ${'x'}`)]),
      post({ ...ready, behalf: undefined }, [await fixture('errors/unknown')]),
      post({ ...ready, behalf: undefined }, [answer(503, null)]),
      post(ready, [], {}),
    ]);
    for (const { result } of failures) {
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(token);
    }
  });
});

/**
 * Reads the text a post sent.
 * @param body The request body.
 * @returns Its text.
 */
function textOf(body: unknown): string {
  return z.object({ text: z.string() }).parse(body).text;
}

describe('every post is shaped as earlier versions posted it, with no run line or footer', () => {
  const run = 'https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412';
  const card: NoticeCard = {
    id: 'ENG-412',
    url: 'https://tracker.example.com/issue/ENG-412',
    title: 'Export fails',
    source: 'prod-error',
  };
  const head = '<https://tracker.example.com/issue/ENG-412|ENG-412> - Export fails (prod-error)';
  const pull = (repository: 'acme/web' | 'acme/api', number: number): NoticePull => ({
    repository,
    number,
    url: `https://github.com/${repository}/pull/${number}`,
    title: 'Stop the crash',
  });
  const context: NoticeContext = { run, pulls: [pull('acme/web', 13)] };
  const brief = 'My run ran out of time. A retry from its page starts it with a fresh deadline.';
  const notices: readonly (readonly [string, Notice, string])[] = [
    [
      'pull requests ready, on behalf of a person, with every pull request and the merge risk',
      {
        kind: 'pulls_ready',
        change: 'bug_fix',
        source: 'prod-error',
        card,
        summary: 'Stop the export crash on an empty list',
        behalf: { name: 'Ada', email: undefined },
        pulls: [pull('acme/web', 13), pull('acme/api', 14)],
        risk: {
          level: 'moderate',
          reasons: ['The export path also writes the audit log.'],
          notices: ['Frontend affected'],
        },
        context,
      },
      [
        '_On behalf of *Ada*:_',
        '<https://tracker.example.com/issue/ENG-412|ENG-412> - Bug-fix: Stop the export crash on an empty list (prod-error)',
        '• <https://github.com/acme/web/pull/13|PR web/pull/13>',
        '• <https://github.com/acme/api/pull/14|PR api/pull/14>',
        'Merge risk - Moderate:',
        '• The export path also writes the audit log',
        '• Frontend affected',
      ].join('\n'),
    ],
    [
      'a question',
      {
        kind: 'question',
        card,
        question: `Long text.\n\n\`\`\`\nlog\n\`\`\`\n\n${answerWhere}`,
        brief: 'Should I stop?',
        context,
      },
      `${head}\nRequires a human: Should I stop?`,
    ],
    [
      'a card only a person can resolve',
      {
        kind: 'declined',
        card,
        reason: 'Justify the merge.',
        brief:
          'This needs a person, not a code change: Justify the merge; can a person take it from here?',
        context,
      },
      `${head}\nRequires a human: This needs a person, not a code change: Justify the merge; can a person take it from here?`,
    ],
    [
      'how a run ended',
      {
        kind: 'ended',
        outcome: 'stopped',
        card,
        text: 'I stopped at the Slot step.',
        link: 'Open run',
        brief,
        context,
      },
      `${head}\nStopped: ${brief}`,
    ],
  ];

  test.each(notices)('%s', async (_case, notice, text) => {
    const { sent } = await post(notice, [await fixture('posted')]);
    expect(textOf(sent[0]?.body)).toBe(text);
  });

  test.each([
    [
      'answered',
      { kind: 'answered', by: { name: 'Ada', email: undefined } },
      'Answered by Ada. Picking it back up.',
    ],
    [
      'taken',
      { kind: 'taken', by: { name: 'Ada', email: undefined } },
      'This has been taken by Ada.',
    ],
    ['closed', { kind: 'ended', outcome: 'closed' }, 'No longer needed. Now closed.'],
  ] as const)('a thread reply when %s is one line', async (_case, update, text) => {
    const notice: Notice = { kind: 'question_update', thread, update, context };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { sent } = await post(notice, [posted]);
    expect(textOf(sent[0]?.body)).toBe(text);
  });
});

describe('a question and a ready pull request read as the first version wrote them', () => {
  const removed = [
    ' (draft)',
    'Draft:',
    '(recommended)',
    'Something else',
    'Needs a person',
    'I recommend',
    'first answer',
  ];
  const card: NoticeCard = { id: 'ENG-7', url: undefined, title: 'Fix it', source: undefined };
  const asked: Notice = {
    kind: 'ask',
    card,
    question: `My change failed twice. Should I try once more, or stop? I recommend: Stop. ${answerWhere}`,
    ask: {
      kind: 'question',
      questionId: 'q-7',
      options: [
        { id: 'go', label: 'Go on' },
        { id: 'stop', label: 'Stop' },
      ],
      recommended: 'stop',
    },
    people: [{ name: 'Ada', email: 'ada@example.com', chatUser: 'U0ADA00009' }],
    thread: undefined,
  };
  const url = 'https://github.com/acme/web/pull/7';
  const held: Notice = {
    ...ready,
    behalf: undefined,
    draft: true,
    pulls: [{ repository: 'acme/web', number: 7, url, title: 'Fix it' }],
  };

  test('says a question in one line that requires a human, and a draft pull request plainly', async () => {
    const question = await post(asked, [await fixture('posted')]);
    const pulls = await post(held, [await fixture('posted')]);
    const said = JSON.stringify([question.sent[0]?.body, pulls.sent[0]?.body]);
    for (const phrase of removed) expect(said).not.toContain(phrase);
    expect(textOf(question.sent[0]?.body)).toBe(
      'ENG-7 - Fix it\nRequires a human (<@U0ADA00009>): My change failed twice. Should I try once more, or stop?',
    );
    expect(textOf(pulls.sent[0]?.body)).toBe(`Bug-fix: Stop the crash\n• <${url}|PR web/pull/7>`);
  });
});
