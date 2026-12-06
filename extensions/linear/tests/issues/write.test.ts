import { describe, expect, test } from 'bun:test';
import { marker, operationId, Secret } from '@edgar/core';
import { recordId } from '../../src/issues/find';
import { linearTracker } from '../../src/issues/write';
import { answer, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const operation = operationId('row-1', 1);

/** A move to In Review that leaves a card in In Testing or Done. */
const review = JSON.stringify({ state: 'In Review', ahead: ['In Testing', 'Done'] });

/**
 * Builds Linear's answer to the states read of a status write.
 * @param state The card's state now.
 * @param state.name Its name.
 * @param state.type Its type, such as started or completed.
 * @param nodes The team's states with the desired name.
 * @returns The response.
 */
function statesAnswer(
  state: { readonly name: string; readonly type: string },
  nodes: readonly { readonly id: string }[],
): Response {
  return answer(200, { data: { issue: { state, team: { states: { nodes } } } } });
}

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
    const states = statesAnswer({ name: 'Todo', type: 'unstarted' }, [{ id: 's-2' }]);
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
    const { tracker, sent } = trackerWith([statesAnswer({ name: 'Todo', type: 'unstarted' }, [])]);
    const result = await tracker.write(owed('status', 'Shipped'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_state_unknown', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['a person completed', { name: 'Done', type: 'completed' }],
    ['a person canceled', { name: 'Canceled', type: 'canceled' }],
    ['a person marked a duplicate', { name: 'Duplicate', type: 'duplicate' }],
    ['already in the desired state', { name: 'in review', type: 'started' }],
    ['in a state ahead of it', { name: 'In Testing', type: 'started' }],
  ])('leaves a card %s where it is, without updating', async (_case, now) => {
    const { tracker, sent } = trackerWith([statesAnswer(now, [{ id: 's-3' }])]);
    const result = await tracker.write(owed('status', review), signal);
    expect(result).toEqual({
      ok: true,
      value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ variables: { name: 'In Review' } });
  });

  test('moves a card forward from a state behind it, and a waiting card back to work', async () => {
    const updated = () => answer(200, { data: { issueUpdate: { success: true } } });
    const working = JSON.stringify({ state: 'In Progress', ahead: ['In Review', 'Done'] });
    const { tracker, sent } = trackerWith([
      statesAnswer({ name: 'In Progress', type: 'started' }, [{ id: 's-3' }]),
      updated(),
      statesAnswer({ name: 'Waiting', type: 'started' }, [{ id: 's-1' }]),
      updated(),
    ]);
    expect(await tracker.write(owed('status', review), signal)).toMatchObject({ ok: true });
    expect(await tracker.write(owed('status', working), signal)).toMatchObject({ ok: true });
    expect(sent.map((call) => call.body)).toMatchObject([
      { variables: { name: 'In Review' } },
      { variables: { input: { stateId: 's-3' } } },
      { variables: { name: 'In Progress' } },
      { variables: { input: { stateId: 's-1' } } },
    ]);
  });

  test('moves a card on to done from an earlier column the team counts as finished', async () => {
    const done = JSON.stringify({
      state: 'Done',
      ahead: [],
      behind: ['In Progress', 'In Testing'],
    });
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([
      statesAnswer({ name: 'In Testing', type: 'completed' }, [{ id: 's-9' }]),
      updated,
    ]);
    expect(await tracker.write(owed('status', done), signal)).toMatchObject({ ok: true });
    expect(sent[1]?.body).toMatchObject({ variables: { input: { stateId: 's-9' } } });
  });

  test('reads the state of a move that names its stage', async () => {
    const staged = JSON.stringify({ state: 'In Review', ahead: [], behind: [], stage: 'review' });
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([
      statesAnswer({ name: 'In Progress', type: 'started' }, [{ id: 's-2' }]),
      updated,
    ]);
    expect(await tracker.write(owed('status', staged), signal)).toMatchObject({ ok: true });
    expect(sent[0]?.body).toMatchObject({ variables: { name: 'In Review' } });
  });

  test('passes a failed read of the state through without updating the card', async () => {
    const { tracker, sent } = trackerWith([answer(502, null)]);
    const result = await tracker.write(owed('status', review), signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_linear_unavailable' } });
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

  test.each(['someone@example.com', 'person:not-an-address', 'person:'])(
    'refuses %s, which names nobody it can assign, without calling Linear',
    async (desired) => {
      const { tracker, sent } = trackerWith([]);
      expect(await tracker.write(owed('assignee', desired), signal)).toMatchObject({
        ok: false,
        error: { code: 'error_linear_desired_invalid', progress: 'not_sent' },
      });
      expect(sent).toHaveLength(0);
    },
  );

  test('assigns the card to the member a run waits on, by the active Linear user with their email', async () => {
    const users = answer(200, { data: { users: { nodes: [{ id: 'u-ana' }] } } });
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([users, updated]);
    const result = await tracker.write(owed('assignee', 'person:ana@acme.dev'), signal);
    expect(result).toEqual({
      ok: true,
      value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
    expect(sent.map((call) => call.body)).toMatchObject([
      { variables: { email: 'ana@acme.dev' } },
      { variables: { input: { assigneeId: 'u-ana' } } },
    ]);
  });

  test.each([
    ['no Linear account', [], 'no active Linear user has the address'],
    [
      'an address two users share',
      [{ id: 'u-1' }, { id: 'u-2' }],
      'several active Linear users share the address',
    ],
  ])(
    'leaves the card as it is for a member with %s, and says why',
    async (_case, nodes, skipped) => {
      const users = answer(200, { data: { users: { nodes } } });
      const { tracker, sent } = trackerWith([users]);
      expect(await tracker.write(owed('assignee', 'person:ana@acme.dev'), signal)).toEqual({
        ok: true,
        value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01', skipped },
      });
      expect(sent).toHaveLength(1);
    },
  );

  test('takes the card from everyone for nobody, without reading a user', async () => {
    const updated = answer(200, { data: { issueUpdate: { success: true } } });
    const { tracker, sent } = trackerWith([updated]);
    expect(await tracker.write(owed('assignee', 'none'), signal)).toMatchObject({ ok: true });
    expect(sent.map((call) => call.body)).toMatchObject([
      { variables: { input: { assigneeId: null } } },
    ]);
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

describe('linearTracker.write of a move that hands the card over', () => {
  const card = '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01';
  const updated = () => answer(200, { data: { issueUpdate: { success: true } } });

  /**
   * A move to Waiting that hands the card over.
   * @param assignee Who the card goes to, as an assignee write names them.
   * @returns The desired value.
   */
  function waiting(assignee: string): string {
    return JSON.stringify({
      state: 'Waiting',
      ahead: ['In Testing'],
      behind: ['In Progress', 'In Review'],
      stage: 'waiting',
      assignee,
    });
  }

  /**
   * A move back to In Progress that hands the card back to Edgar while the person an EDGAR run handed it to still has it.
   * @returns The desired value.
   */
  function working(): string {
    return JSON.stringify({
      state: 'In Progress',
      ahead: ['In Review', 'In Testing'],
      behind: ['Waiting'],
      stage: 'working',
      assignee: 'back:ana@acme.dev',
    });
  }

  test('moves the card and hands it to the member in one update', async () => {
    const users = answer(200, { data: { users: { nodes: [{ id: 'u-ana' }] } } });
    const states = statesAnswer({ name: 'In Progress', type: 'started' }, [{ id: 's-wait' }]);
    const { tracker, sent } = trackerWith([states, users, updated()]);
    const result = await tracker.write(owed('status', waiting('person:ana@acme.dev')), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: card } });
    expect(sent.map((call) => call.body)).toMatchObject([
      { variables: { name: 'Waiting' } },
      { variables: { email: 'ana@acme.dev' } },
      { variables: { input: { stateId: 's-wait', assigneeId: 'u-ana' } } },
    ]);
  });

  test('leaves a card in a state ahead of the move, such as testing, in its state and with its assignee', async () => {
    const states = statesAnswer({ name: 'In Testing', type: 'started' }, [{ id: 's-wait' }]);
    const { tracker, sent } = trackerWith([states]);
    const result = await tracker.write(owed('status', waiting('person:ana@acme.dev')), signal);
    expect(result).toEqual({ ok: true, value: { remoteId: card } });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['no Linear account', [], 'no active Linear user has the address'],
    [
      'an address two users share',
      [{ id: 'u-1' }, { id: 'u-2' }],
      'several active Linear users share the address',
    ],
  ])(
    'moves the card but says the assignee was skipped for a member with %s',
    async (_case, nodes, reason) => {
      const users = answer(200, { data: { users: { nodes } } });
      const states = statesAnswer({ name: 'In Progress', type: 'started' }, [{ id: 's-wait' }]);
      const { tracker, sent } = trackerWith([states, users, updated()]);
      const result = await tracker.write(owed('status', waiting('person:ana@acme.dev')), signal);
      expect(result).toEqual({ ok: true, value: { remoteId: card, skipped: reason } });
      expect(sent[2]?.body).toEqual(
        expect.objectContaining({ variables: { id: card, input: { stateId: 's-wait' } } }),
      );
    },
  );

  test('hands the card back to Edgar while the member an EDGAR run handed it to still has it', async () => {
    const held = answer(200, {
      data: { viewer: { id: 'me-1' }, issue: { assignee: { id: 'u-ana', email: 'Ana@acme.dev' } } },
    });
    const states = statesAnswer({ name: 'Waiting', type: 'started' }, [{ id: 's-work' }]);
    const { tracker, sent } = trackerWith([states, held, updated()]);
    expect(await tracker.write(owed('status', working()), signal)).toMatchObject({ ok: true });
    expect(sent[2]?.body).toMatchObject({
      variables: { input: { stateId: 's-work', assigneeId: 'me-1' } },
    });
  });

  test('leaves the assignee a person chose since alone when the card moves back to work', async () => {
    const taken = answer(200, {
      data: { viewer: { id: 'me-1' }, issue: { assignee: { id: 'u-bo', email: 'bo@acme.dev' } } },
    });
    const states = statesAnswer({ name: 'Waiting', type: 'started' }, [{ id: 's-work' }]);
    const { tracker, sent } = trackerWith([states, taken, updated()]);
    expect(await tracker.write(owed('status', working()), signal)).toEqual({
      ok: true,
      value: { remoteId: card },
    });
    expect(sent[2]?.body).toEqual(
      expect.objectContaining({ variables: { id: card, input: { stateId: 's-work' } } }),
    );
  });

  test('hands the card back to Edgar in a card already in the state of the move', async () => {
    const held = answer(200, {
      data: { viewer: { id: 'me-1' }, issue: { assignee: { id: 'u-ana', email: 'ana@acme.dev' } } },
    });
    const states = statesAnswer({ name: 'In Progress', type: 'started' }, [{ id: 's-work' }]);
    const { tracker, sent } = trackerWith([states, held, updated()]);
    expect(await tracker.write(owed('status', working()), signal)).toMatchObject({ ok: true });
    expect(sent[2]?.body).toEqual(
      expect.objectContaining({ variables: { id: card, input: { assigneeId: 'me-1' } } }),
    );
  });
});
