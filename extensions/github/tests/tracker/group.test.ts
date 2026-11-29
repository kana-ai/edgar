import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { githubTracker } from '../../src/tracker/write';
import { answer, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const issue = '/repos/octocat/Hello-World/issues/566';

const owner = JSON.stringify({
  on: ['edgar:needs-human'],
  off: ['edgar:working', 'edgar:needs-human', 'edgar:waiting'],
});

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly Response[]) {
  const fake = replay(answers);
  return {
    tracker: githubTracker({
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

/**
 * Builds GitHub's answer to the issue read.
 * @param labels The issue's label names.
 * @returns The response.
 */
function issueWith(labels: readonly string[]): Response {
  return answer(200, { state: 'open', labels: labels.map((name) => ({ name })) });
}

describe('githubTracker label groups', () => {
  test("adds the group's label and takes off its other one, leaving the issue's other labels", async () => {
    const { tracker, sent } = trackerWith([
      issueWith(['bug', 'edgar:working']),
      answer(200, [{ name: 'bug' }, { name: 'edgar:working' }, { name: 'edgar:needs-human' }]),
      answer(200, [{ name: 'bug' }, { name: 'edgar:needs-human' }]),
    ]);
    expect((await tracker.write(owed('labels:owner', owner), signal)).ok).toBe(true);
    expect(sent.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ['GET', issue],
      ['POST', `${issue}/labels`],
      ['DELETE', `${issue}/labels/edgar%3Aworking`],
    ]);
    expect(sent[1]?.body).toEqual({ labels: ['edgar:needs-human'] });
  });

  test('sends only the read when the issue already says the right thing', async () => {
    const { tracker, sent } = trackerWith([issueWith(['edgar:needs-human'])]);
    expect((await tracker.write(owed('labels:owner', owner), signal)).ok).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test('refuses a value that is no label group without a call', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.write(owed('labels:owner', 'edgar:working'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_desired_invalid' },
    });
    expect(sent).toEqual([]);
  });

  test('reads a group back as absent while one of its other labels is still on', async () => {
    const { tracker } = trackerWith([issueWith(['edgar:needs-human', 'edgar:working'])]);
    expect(await tracker.find(owed('labels:owner', owner), signal)).toEqual({
      ok: true,
      value: 'absent',
    });
  });
});
