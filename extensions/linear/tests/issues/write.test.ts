import { describe, expect, test } from 'bun:test';
import { marker, operationId, Secret } from '@edgar/core';
import { recordId } from '../../src/issues/find';
import { linearTracker } from '../../src/issues/write';
import { answer, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const operation = operationId('row-1', 1);

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    tracker: linearTracker({
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

describe('linearTracker.write', () => {
  test('posts a comment once, under the derived record id, ending with the marker', async () => {
    const created = answer(200, {
      data: { commentCreate: { success: true, comment: { id: 'c-1' } } },
    });
    const { tracker, sent } = trackerWith([created]);
    const result = await tracker.write(owed(`comment:${operation}`, 'Plan is ready.'), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: 'c-1' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      variables: {
        input: {
          id: recordId(operation),
          issueId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
          body: `Plan is ready.\n\n${marker(operation)}`,
        },
      },
    });
  });

  test('posts a reply under the comment it answers, and a top-level comment under none', async () => {
    const created = (id: string) =>
      answer(200, { data: { commentCreate: { success: true, comment: { id } } } });
    const { tracker, sent } = trackerWith([created('c-2'), created('c-3')]);
    const reply = { ...owed(`comment:reply:c-1`, 'Yes.'), parentId: 'c-1' };
    expect(await tracker.write(reply, signal)).toEqual({ ok: true, value: { remoteId: 'c-2' } });
    await tracker.write(owed(`comment:${operation}`, 'Plan is ready.'), signal);
    expect(sent.map((call) => call.body)).toMatchObject([
      {
        variables: {
          input: {
            id: recordId(operation),
            issueId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
            parentId: 'c-1',
            body: `Yes.\n\n${marker(operation)}`,
          },
        },
      },
      { variables: { input: { body: `Plan is ready.\n\n${marker(operation)}` } } },
    ]);
    expect(sent[1]?.body).not.toHaveProperty('variables.input.parentId');
  });

  test('never retries a comment whose answer was a server error, and marks it permanent', async () => {
    const { tracker, sent } = trackerWith([answer(502, null)]);
    const result = await tracker.write(owed(`comment:${operation}`, 'Plan is ready.'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unavailable', retry: 'permanent' },
    });
    expect(sent).toHaveLength(1);
  });

  test('maps a created answer of the wrong shape to a bad answer', async () => {
    const { tracker } = trackerWith([answer(200, { data: { commentCreate: { success: false } } })]);
    const result = await tracker.write(owed(`comment:${operation}`, 'x'), signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_linear_bad_answer' } });
  });

  test('moves the card to the state with the desired name', async () => {
    const states = answer(200, {
      data: { issue: { team: { states: { nodes: [{ id: 's-2' }] } } } },
    });
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([states, updated]);
    const result = await tracker.write(owed('status', 'In Progress'), signal);
    expect(result).toEqual({
      ok: true,
      value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
    expect(sent[0]?.body).toMatchObject({ variables: { name: 'In Progress' } });
    expect(sent[1]?.body).toMatchObject({ variables: { input: { stateId: 's-2' } } });
  });

  test('refuses a state the team does not have, without updating', async () => {
    const { tracker, sent } = trackerWith([
      answer(200, { data: { issue: { team: { states: { nodes: [] } } } } }),
    ]);
    const result = await tracker.write(owed('status', 'Shipped'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_state_unknown', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(1);
  });

  test('sets labels from the team and the workspace', async () => {
    const labels = answer(200, {
      data: {
        issue: { team: { labels: { nodes: [{ id: 'l-1', name: 'edgar' }] } } },
        issueLabels: { nodes: [{ id: 'l-9', name: 'bug' }] },
      },
    });
    const { tracker, sent } = trackerWith([
      labels,
      answer(200, { data: { issueUpdate: { success: true } } }),
    ]);
    const result = await tracker.write(owed('labels', '["edgar","bug"]'), signal);
    expect(result.ok).toBe(true);
    expect(sent[1]?.body).toMatchObject({ variables: { input: { labelIds: ['l-1', 'l-9'] } } });
  });

  test('refuses a label Linear does not have', async () => {
    const labels = answer(200, {
      data: { issue: { team: { labels: { nodes: [] } } }, issueLabels: { nodes: [] } },
    });
    const { tracker } = trackerWith([labels]);
    const result = await tracker.write(owed('labels', '["edgar"]'), signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_linear_label_unknown' } });
  });

  test('refuses labels that are not a JSON array of names, without calling Linear', async () => {
    const { tracker, sent } = trackerWith([]);
    const result = await tracker.write(owed('labels', 'edgar,bug'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_desired_invalid', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('adds the eyes reaction under the derived record id', async () => {
    const reacted = answer(200, {
      data: { reactionCreate: { success: true, reaction: { id: 'r-1' } } },
    });
    const { tracker, sent } = trackerWith([reacted]);
    const result = await tracker.write(owed('reaction:seen', ''), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: 'r-1' } });
    expect(sent[0]?.body).toMatchObject({
      variables: { input: { id: recordId(operation), emoji: 'eyes' } },
    });
  });
});

describe('linearTracker.write of the assignee', () => {
  test('assigns the card to the API key user, read first', async () => {
    const viewer = answer(200, { data: { viewer: { id: 'me-1' } } });
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([viewer, updated]);
    const result = await tracker.write(owed('assignee', 'self'), signal);
    expect(result).toEqual({
      ok: true,
      value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
    expect(sent.map((call) => call.body)).toMatchObject([
      { variables: {} },
      {
        variables: {
          id: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
          input: { assigneeId: 'me-1' },
        },
      },
    ]);
  });

  test('refuses any assignee but the API key user without calling Linear', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.write(owed('assignee', 'someone@example.com'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_desired_invalid', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('passes a failed read of the user through without updating the card', async () => {
    const { tracker, sent } = trackerWith([answer(401, null)]);
    expect(await tracker.write(owed('assignee', 'self'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unauthenticated' },
    });
    expect(sent).toHaveLength(1);
  });
});
