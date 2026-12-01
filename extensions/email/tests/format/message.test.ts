import { describe, expect, test } from 'bun:test';
import { answerWhere, type Notice, type NoticePull } from '@edgar/core';
import { mailAnswer, mailOf } from '../../src/format/message';

const card = {
  id: 'ENG-1',
  url: 'https://tracker.example.com/ENG-1',
  title: 'Fix the login',
  source: undefined,
};
const pull: NoticePull = {
  repository: 'acme/web',
  number: 13,
  url: 'https://forge.example.com/acme/web/pull/13',
  title: 'Stop the crash',
};
const run = 'https://edgar.example.com/runs/run-1';

describe('mailOf', () => {
  test('writes pulls ready with the card, the summary, each pull request once and the run page', () => {
    const notice: Notice = {
      kind: 'pulls_ready',
      card,
      change: 'bug_fix',
      summary: 'Stop the crash on sign in',
      source: undefined,
      behalf: undefined,
      pulls: [pull],
      risk: undefined,
      context: { run, pulls: [pull] },
    };
    const mail = mailOf(notice);
    expect(mail.subject).toBe('Ready for review: ENG-1 - Fix the login');
    expect(mail.text).toBe(
      [
        'ENG-1 - Fix the login',
        'Stop the crash on sign in',
        [
          `ENG-1 - Fix the login: ${card.url}`,
          `acme/web#13: Stop the crash: ${pull.url}`,
          `Run page: ${run}`,
        ].join('\n'),
        'EDGAR',
      ].join('\n\n'),
    );
    expect(mail.html).toContain(`<li><a href="${pull.url}">acme/web#13: Stop the crash</a></li>`);
  });

  test.each(['question', 'ask'] as const)(
    'a %s mail says a reply to it is not read, in place of where to answer',
    (kind) => {
      const question = `Keep the old sessions? ${answerWhere}`;
      const notice: Notice =
        kind === 'question'
          ? { kind, card, question }
          : {
              kind,
              card,
              question,
              ask: {
                kind: 'question',
                questionId: 'q-1',
                options: [{ id: 'a', label: 'Left' }],
                recommended: 'a',
              },
              people: [],
              thread: undefined,
            };
      const mail = mailOf(notice);
      expect(mail.text).not.toContain(answerWhere);
      expect(mail.text).toContain('Keep the old sessions?');
      expect(mail.text).toContain(mailAnswer);
    },
  );

  test.each(['pulls_ready', 'review_done'] as const)(
    'says on whose behalf %s was done, by name, never by address',
    (kind) => {
      const behalf = { name: 'ada@example.com', email: 'ada@example.com' };
      const shared = { card, summary: 'Stop the crash', behalf, pulls: [], risk: undefined };
      const notice: Notice =
        kind === 'pulls_ready'
          ? { kind, ...shared, change: undefined, source: undefined }
          : { kind, ...shared };
      expect(mailOf(notice).text).toStartWith(
        'ENG-1 - Fix the login\n\nOn behalf of ada.\n\nStop the crash\n\n',
      );
    },
  );

  test.each([
    [
      {
        kind: 'review_done',
        card: undefined,
        summary: 'Looks fine',
        behalf: undefined,
        pulls: [],
        risk: undefined,
      },
      'Review done: Looks fine',
      'Looks fine',
    ],
    [
      { kind: 'question', card, question: 'Keep the old sessions?' },
      'Question: ENG-1 - Fix the login',
      'Keep the old sessions?',
    ],
    [
      { kind: 'declined', card, reason: 'A person must sign off.' },
      'Needs a person: ENG-1 - Fix the login',
      'A person must sign off.',
    ],
    [
      {
        kind: 'ask',
        card,
        question: 'Which way?',
        ask: {
          kind: 'question',
          questionId: 'q-1',
          options: [{ id: 'a', label: 'Left' }],
          recommended: 'a',
        },
        people: [],
        thread: undefined,
      },
      'Question: ENG-1 - Fix the login',
      'Which way?',
    ],
    [
      {
        kind: 'question_update',
        thread: 'op-1',
        update: {
          kind: 'answered',
          by: { name: 'ada@example.com', email: undefined },
          answer: 'Option A',
        },
      },
      'Update on a question',
      'Answered by ada: Option A',
    ],
    [
      {
        kind: 'question_update',
        thread: 'op-1',
        update: { kind: 'taken', by: { name: 'ada@example.com', email: undefined } },
      },
      'Update on a question',
      'This has been taken by ada.',
    ],
    [
      { kind: 'question_update', thread: 'op-1', update: { kind: 'ended', outcome: 'timed_out' } },
      'Update on a question',
      'I stopped: the run ran out of time.',
    ],
    [
      { kind: 'ended', outcome: 'stopped', card, text: 'I stopped: the run ran out of time.' },
      'Stopped: ENG-1 - Fix the login',
      'I stopped: the run ran out of time.',
    ],
    [
      {
        kind: 'ended',
        outcome: 'finished',
        card,
        text: 'It finished. Its page shows what it did.',
      },
      'Finished: ENG-1 - Fix the login',
      'It finished. Its page shows what it did.',
    ],
    [
      { kind: 'ended', outcome: 'cancelled', card, text: 'Cancelled: the card is out of scope.' },
      'Cancelled: ENG-1 - Fix the login',
      'Cancelled: the card is out of scope.',
    ],
  ] satisfies readonly (readonly [Notice, string, string])[])(
    'writes %#: %p',
    (notice, subject, line) => {
      const mail = mailOf(notice);
      expect(mail.subject).toBe(subject);
      expect(mail.text).toContain(line);
      expect(mail.text.endsWith('EDGAR')).toBe(true);
    },
  );

  test('escapes every value put into html and keeps only web links', () => {
    const notice: Notice = {
      kind: 'question',
      card: {
        id: undefined,
        url: 'javascript:alert(1)',
        title: '<b>"x"</b> & \'y\'',
        source: undefined,
      },
      question: 'Is <script>alert(1)</script> fine?\nSecond line',
      context: { run: 'https://edgar.example.com/runs/1?a="b"' },
    };
    const mail = mailOf(notice);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('javascript:');
    expect(mail.html).toContain('&lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &#39;y&#39;');
    expect(mail.html).toContain('fine?<br>Second line');
    expect(mail.html).toContain('href="https://edgar.example.com/runs/1?a=&quot;b&quot;"');
    expect(mail.text).not.toContain('javascript:');
  });

  test('writes a health notice under an EDGAR subject with its summary and the run page', () => {
    const mail = mailOf({
      kind: 'health',
      state: 'budget',
      summary: 'The run for "Fix the login" spent its whole budget and stopped.',
      context: { run },
    });
    expect(mail.subject).toBe('EDGAR: Run out of budget');
    expect(mail.text).toContain('The run for "Fix the login" spent its whole budget and stopped.');
    expect(mail.text).toContain(`Run page: ${run}`);
  });

  test.each([
    ['started', 'EDGAR: Worker started'],
    ['stopped', 'EDGAR: Worker stopped'],
    ['unhealthy', 'EDGAR: Unhealthy'],
    ['paused', 'EDGAR: New work paused or resumed'],
    ['daily', 'EDGAR: Daily summary'],
    ['test', 'EDGAR: Test email'],
  ] as const)('names the %s health state in its subject', (state, subject) => {
    expect(mailOf({ kind: 'health', state, summary: 'It happened.' }).subject).toBe(subject);
  });

  test('folds the subject onto one short line', () => {
    const mail = mailOf({
      kind: 'question',
      card: { ...card, title: `Fix\n${'a'.repeat(300)}` },
      question: 'Why?',
    });
    expect(mail.subject).not.toContain('\n');
    expect(mail.subject.length).toBeLessThanOrEqual(151);
  });
});

describe('the run page link of an ending', () => {
  test('names the run page by the card and step the ending gave, and says where the run stopped', () => {
    const mail = mailOf({
      kind: 'question_update',
      thread: 'op-1',
      update: {
        kind: 'ended',
        outcome: 'failed',
        said: 'I stopped at the Triage step. The program claude could not be checked.',
        link: 'Open run ENG-412 · Triage',
      },
      context: { run: 'https://edgar.example.com/runs/1' },
    });
    expect(mail.text).toContain(
      'I stopped at the Triage step. The program claude could not be checked.',
    );
    expect(mail.text).toContain('Open run ENG-412 · Triage');
    expect(mail.text).not.toContain('Run page');
  });
});
