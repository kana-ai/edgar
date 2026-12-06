import { describe, expect, test } from 'bun:test';
import { marker, operationId, upstreamId, Secret } from '@edgar/core';
import { githubTracker } from '../../src/tracker/write';
import { answer, captured, fixture, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const operation = operationId('row-1', 1);

const issue = '/repos/octocat/Hello-World/issues/566';

/** A move to the review label that leaves an issue in testing or done and takes it on from working or waiting. */
const review = JSON.stringify({
  state: 'edgar: review',
  ahead: ['edgar: testing', 'edgar: done'],
  behind: ['edgar: working', 'edgar: waiting'],
  stage: 'review',
});

/** A move to done, from every earlier stage. */
const done = JSON.stringify({
  state: 'edgar: done',
  ahead: [],
  behind: ['edgar: working', 'edgar: review', 'edgar: waiting', 'edgar: testing'],
  stage: 'done',
});

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    tracker: githubTracker({
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

describe('githubTracker.write', () => {
  test.each(['self', 'none', 'person:ana@acme.dev'])(
    'leaves the assignee %s as it is, never as a comment, and succeeds without calling GitHub',
    async (desired) => {
      const { tracker, sent } = trackerWith([]);
      const result = await tracker.write(owed('assignee', desired), signal);
      expect(result).toMatchObject({ ok: true });
      expect(sent).toHaveLength(0);
      expect(await tracker.find(owed('assignee', desired), signal)).toEqual({
        ok: true,
        value: 'present',
      });
    },
  );

  test('posts a comment once, ending with the marker', async () => {
    const { tracker, sent } = trackerWith([answer(201, { id: 77 })]);
    const result = await tracker.write(owed(`comment:${operation}`, 'Plan is ready.'), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: '77' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      init: { method: 'POST' },
      body: { body: `Plan is ready.\n\n${marker(operation)}` },
    });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe(`${issue}/comments`);
  });

  test.each([
    [
      '1200',
      `> Replying to https://github.com/octocat/Hello-World/issues/566#issuecomment-1200\n\nYes.`,
    ],
    ['ui:message-1', 'Yes.'],
  ])(
    'opens a reply to comment %s with a quote line only GitHub can link, since issue comments have no threads',
    async (parentId, text) => {
      const { tracker, sent } = trackerWith([answer(201, { id: 78 })]);
      const reply = { ...owed('comment:reply:1200', 'Yes.'), parentId };
      expect(await tracker.write(reply, signal)).toEqual({ ok: true, value: { remoteId: '78' } });
      expect(sent[0]?.body).toEqual({ body: `${text}\n\n${marker(operation)}` });
    },
  );

  test("answers a question asked in a line comment's thread inside that thread, under the thread's first comment", async () => {
    const asked = await captured('forge/reviews/reply');
    const { tracker, sent } = trackerWith([
      answer(200, asked.body),
      await fixture('forge/reviews/comments'),
      await fixture('forge/reviews/reply'),
    ]);
    const reply = { ...owed('comment:reply:reply:90000003', 'Yes.'), parentId: 'reply:90000003' };
    expect(await tracker.write(reply, signal)).toEqual({
      ok: true,
      value: { remoteId: '90000003' },
    });
    expect(sent.map((each) => [each.init.method, new URL(each.url).pathname])).toEqual([
      ['GET', '/repos/octocat/Hello-World/pulls/comments/90000003'],
      ['GET', '/repos/octocat/Hello-World/pulls/566/comments'],
      ['POST', '/repos/octocat/Hello-World/pulls/566/comments/90000001/replies'],
    ]);
    expect(sent[2]?.body).toEqual({ body: `Yes.\n\n${marker(operation)}` });
  });

  test('never retries a comment whose answer was a server error, and marks it permanent', async () => {
    const { tracker, sent } = trackerWith([answer(502, null)]);
    const result = await tracker.write(owed(`comment:${operation}`, 'x'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_unavailable', retry: 'permanent' },
    });
    expect(sent).toHaveLength(1);
  });

  test('marks a comment GitHub answered 404 temporary, sent once, with its status and words kept', async () => {
    const { tracker, sent } = trackerWith([answer(404, { message: 'Not Found' })]);
    const result = await tracker.write(owed(`comment:${operation}`, 'x'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found', retry: 'temporary', vendorCode: '404' },
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).toEndWith('GitHub said: 404 Not Found.');
    expect(sent).toHaveLength(1);
  });

  test('maps a created answer of the wrong shape to a bad answer', async () => {
    const { tracker } = trackerWith([answer(201, { id: 'seventy' })]);
    expect(await tracker.write(owed(`comment:${operation}`, 'x'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer' },
    });
  });

  test('closes the issue', async () => {
    const { tracker, sent } = trackerWith([answer(200, { number: 566, state: 'closed' })]);
    const result = await tracker.write(owed('status', 'closed'), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: 'octocat/Hello-World#566' } });
    expect(sent[0]).toMatchObject({ init: { method: 'PATCH' }, body: { state: 'closed' } });
  });

  test('moves an open issue to the label of its stage and takes off the label of an earlier stage', async () => {
    const { tracker, sent } = trackerWith([
      answer(200, { state: 'open', labels: [{ name: 'bug' }, { name: 'Edgar: Working' }] }),
      answer(200, [{ name: 'bug' }, { name: 'Edgar: Working' }, { name: 'edgar: review' }]),
      answer(200, [{ name: 'bug' }, { name: 'edgar: review' }]),
    ]);
    const result = await tracker.write(owed('status', review), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: 'octocat/Hello-World#566' } });
    expect(sent.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ['GET', issue],
      ['POST', `${issue}/labels`],
      ['DELETE', `${issue}/labels/Edgar%3A%20Working`],
    ]);
    expect(sent[1]?.body).toEqual({ labels: ['edgar: review'] });
  });

  test('moves the label of a move that also hands the card over, and leaves the assignees as they are', async () => {
    const { tracker, sent } = trackerWith([
      answer(200, { state: 'open', labels: [{ name: 'Edgar: Working' }] }),
      answer(200, [{ name: 'Edgar: Working' }, { name: 'edgar: review' }]),
      answer(200, [{ name: 'edgar: review' }]),
    ]);
    const handing = JSON.stringify({ ...JSON.parse(review), assignee: 'person:ana@acme.dev' });
    expect(await tracker.write(owed('status', handing), signal)).toMatchObject({ ok: true });
    expect(sent[1]?.body).toEqual({ labels: ['edgar: review'] });
  });

  test('closes the issue as completed on done, after moving its label', async () => {
    const { tracker, sent } = trackerWith([
      answer(200, { state: 'open', labels: [{ name: 'edgar: testing' }] }),
      answer(200, [{ name: 'edgar: testing' }, { name: 'edgar: done' }]),
      answer(200, [{ name: 'edgar: done' }]),
      answer(200, { number: 566, state: 'closed' }),
    ]);
    expect(await tracker.write(owed('status', done), signal)).toMatchObject({ ok: true });
    expect(sent.map((call) => call.init.method)).toEqual(['GET', 'POST', 'DELETE', 'PATCH']);
    expect(sent[3]?.body).toEqual({ state: 'closed', state_reason: 'completed' });
  });

  test.each([
    ['a person closed', { state: 'closed', labels: [{ name: 'edgar: working' }] }],
    [
      'that already carries the label of a later stage',
      { state: 'open', labels: [{ name: 'edgar: testing' }] },
    ],
    [
      'that already carries its label alone',
      { state: 'open', labels: [{ name: 'edgar: review' }] },
    ],
  ])('leaves an issue %s as it is', async (_case, now) => {
    const { tracker, sent } = trackerWith([answer(200, now)]);
    expect(await tracker.write(owed('status', review), signal)).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
  });

  test('stops at a refused label, before it takes any label off', async () => {
    const { tracker, sent } = trackerWith([
      answer(200, { state: 'open', labels: [{ name: 'edgar: working' }] }),
      answer(422, { message: 'Validation Failed' }),
    ]);
    expect(await tracker.write(owed('status', review), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_invalid' },
    });
    expect(sent).toHaveLength(2);
  });

  test('refuses a status other than open or closed, without calling GitHub', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.write(owed('status', 'done'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_desired_invalid' },
    });
    expect(sent).toHaveLength(0);
  });

  test('sets the labels exactly', async () => {
    const { tracker, sent } = trackerWith([answer(200, [{ name: 'edgar' }])]);
    expect((await tracker.write(owed('labels', '["edgar"]'), signal)).ok).toBe(true);
    expect(sent[0]).toMatchObject({ init: { method: 'PUT' }, body: { labels: ['edgar'] } });
  });

  test('refuses labels that are not a JSON array, without calling GitHub', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.write(owed('labels', 'edgar'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_desired_invalid' },
    });
    expect(sent).toHaveLength(0);
  });

  test('adds the eyes reaction', async () => {
    const { tracker, sent } = trackerWith([answer(201, { id: 9 })]);
    expect(await tracker.write(owed('reaction:seen', ''), signal)).toEqual({
      ok: true,
      value: { remoteId: '9' },
    });
    expect(sent[0]).toMatchObject({ init: { method: 'POST' }, body: { content: 'eyes' } });
  });

  test('refuses a target that is not a GitHub issue, without calling GitHub', async () => {
    const { tracker, sent } = trackerWith([]);
    const write = { ...owed('status', 'closed'), target: upstreamId.parse('octocat/Hello-World') };
    expect(await tracker.write(write, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_target_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});
