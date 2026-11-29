import { describe, expect, test } from 'bun:test';
import { Secret, upstreamId, type Silence } from '@edgar/core';
import { alertsFeeder } from '../../src/feeder/alerts';
import { dismissAlert, dismissedComment } from '../../src/feeder/dismiss';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const repo = 'octocat/hello-world';

const decided: Silence = {
  upstreamId: upstreamId.parse(`${repo}/dependabot/42`),
  note: 'The parser only ever reads our own files, so this risk is accepted.',
  reason: 'accepted',
  decidedAt: '2026-11-20T10:00:00Z',
};

/**
 * Builds a Dependabot alert as GitHub answers for one alert, with the fields the dismissal reads.
 * @param state Its state.
 * @param updated When it last changed.
 * @returns The alert.
 */
function alertAt(state: string, updated = '2026-11-19T08:00:00Z') {
  return {
    number: 42,
    state,
    updated_at: updated,
    dismissed_at: state === 'dismissed' ? updated : null,
    dismissed_reason: state === 'dismissed' ? 'tolerable_risk' : null,
    dismissed_comment: null,
    html_url: `https://github.com/${repo}/security/dependabot/42`,
  };
}

/**
 * Builds the dismissal over a fake fetcher, on a mount that may close alerts.
 * @param answers The fetcher's answers.
 * @returns The dismissal and what it sent.
 */
function dismissWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const context = {
    options: { repos: [repo], upstream: true },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch: fake.fetch,
  };
  return { dismiss: (silence: Silence) => dismissAlert(context, silence, signal), sent: fake.sent };
}

describe('dismissAlert', () => {
  test('reads the alert first, then dismisses an open one as a tolerable risk with the words as the comment', async () => {
    const { dismiss, sent } = dismissWith([
      answer(200, alertAt('open')),
      answer(200, alertAt('dismissed', '2026-11-20T10:01:00Z')),
    ]);
    const result = await dismiss(decided);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent.map((each) => [each.init.method, new URL(each.url).pathname])).toEqual([
      ['GET', `/repos/${repo}/dependabot/alerts/42`],
      ['PATCH', `/repos/${repo}/dependabot/alerts/42`],
    ]);
    expect(sent[1]?.body).toEqual({
      state: 'dismissed',
      dismissed_reason: 'tolerable_risk',
      dismissed_comment: decided.note,
    });
  });

  test.each([
    ['inaccurate', 'inaccurate'],
    ['unused', 'not_used'],
  ] as const)(
    "dismisses a finding the person calls %s with GitHub's reason %s",
    async (reason, dismissed) => {
      const { dismiss, sent } = dismissWith([
        answer(200, alertAt('open')),
        answer(200, alertAt('dismissed')),
      ]);
      await dismiss({ ...decided, reason });
      expect(sent[1]?.body).toMatchObject({ dismissed_reason: dismissed });
    },
  );

  test.each(['dismissed', 'fixed', 'auto_dismissed'])(
    'leaves an alert that is already %s as it is',
    async (state) => {
      const { dismiss, sent } = dismissWith([answer(200, alertAt(state))]);
      expect(await dismiss(decided)).toEqual({ ok: true, value: undefined });
      expect(sent).toHaveLength(1);
    },
  );

  test('never dismisses an alert that changed after the person decided, such as one reopened since', async () => {
    const { dismiss, sent } = dismissWith([answer(200, alertAt('open', '2026-11-20T10:05:00Z'))]);
    const result = await dismiss(decided);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_alert_changed', retry: 'permanent' },
    });
    expect(sent).toHaveLength(1);
  });

  test.each([
    'someone/else/dependabot/42',
    `${repo}#42`,
    `${repo}/dependabot/0`,
    `${repo}/dependabot/42/extra`,
  ])('sends nothing for %s, which names no alert of a mounted repository', async (target) => {
    const { dismiss, sent } = dismissWith([]);
    const result = await dismiss({ ...decided, upstreamId: upstreamId.parse(target) });
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_alert_unknown' } });
    expect(sent).toHaveLength(0);
  });

  test('passes on a refused dismissal as GitHub classified it', async () => {
    const { dismiss } = dismissWith([
      answer(200, alertAt('open')),
      answer(403, { message: 'Resource not accessible by personal access token' }),
    ]);
    expect(await dismiss(decided)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied', retry: 'permanent' },
    });
  });

  test('an answer that is not an alert is a bad answer, and nothing is dismissed', async () => {
    const { dismiss, sent } = dismissWith([answer(200, { number: 42 })]);
    expect(await dismiss(decided)).toMatchObject({ ok: false, error: { progress: 'bad_answer' } });
    expect(sent).toHaveLength(1);
  });
});

describe('dismissedComment', () => {
  test('keeps words that fit, on one line', () => {
    expect(dismissedComment('We accept this.\n\nIt is only a test tool.')).toBe(
      'We accept this. It is only a test tool.',
    );
  });

  test('cuts long words to the 280 characters GitHub takes, at a sentence end when one is near', () => {
    const long = `${'Our parser never reads outside input. '.repeat(10)}And more.`;
    const cut = dismissedComment(long);
    expect(Array.from(cut).length).toBeLessThanOrEqual(280);
    expect(cut).toEndWith('outside input.');
  });

  test('ends a cut with no sentence end in reach with an ellipsis', () => {
    const cut = dismissedComment('a'.repeat(400));
    expect(Array.from(cut)).toHaveLength(280);
    expect(cut).toEndWith('…');
  });
});

describe('alertsFeeder', () => {
  test('can close an alert only on a mount that sets upstream = true', () => {
    const context = {
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: replay([]).fetch,
    };
    expect(alertsFeeder({ ...context, options: { repos: [repo] } }).silence).toBeUndefined();
    expect(
      alertsFeeder({ ...context, options: { repos: [repo], upstream: true } }).silence,
    ).toBeFunction();
  });
});
