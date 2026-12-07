import { describe, expect, test } from 'bun:test';
import { cardIdOf, Secret, upstreamId } from '@edgar/core';
import { recordId } from '../../src/issues/find';
import { linearTracker } from '../../src/issues/write';
import { z } from 'zod';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const ask = { key: 'chat:C0ASKS00001:1795701157.992089', title: 'Fix the login', body: 'Fix it.' };

const filedCard = { identifier: 'ENG-7', url: 'https://linear.app/example/issue/ENG-7' };

/**
 * Builds Linear's answer to the filing read.
 * @param teams The team ids the key names.
 * @param issues The cards already filed under the derived id.
 * @param labels The team's labels of the card's names.
 * @param users The users the assignee's email names.
 * @returns The response.
 */
function filing(
  teams: readonly string[],
  issues: readonly (typeof filedCard)[],
  labels: readonly { readonly id: string; readonly name: string }[] = [],
  users: readonly string[] = [],
): Response {
  return answer(200, {
    data: {
      viewer: { id: 'user-edgar' },
      users: { nodes: users.map((id) => ({ id })) },
      teams: { nodes: teams.map((id) => ({ id, labels: { nodes: labels } })) },
      issueLabels: { nodes: [] },
      issues: { nodes: issues },
    },
  });
}

/**
 * Builds a tracker of a mount with the given teams over a fake fetcher.
 * @param answers The fetcher's answers.
 * @param teams The mount's teams.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly (Response | Error)[], teams: readonly string[] = ['ENG']) {
  const fake = replay(answers);
  const tracker = linearTracker({
    environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
    fetch: fake.fetch,
    options: { teams },
  });
  return { tracker, sent: fake.sent };
}

describe('linearTracker.file', () => {
  test("creates the card in the mount's first team, assigned to Edgar, under an id derived from the key", async () => {
    const created = answer(200, { data: { issueCreate: { success: true, issue: filedCard } } });
    const { tracker, sent } = trackerWith([filing(['team-eng'], []), created]);
    expect(await tracker.file?.(ask, signal)).toEqual({
      ok: true,
      value: { key: 'ENG-7', url: filedCard.url },
    });
    const id = cardIdOf(ask.key);
    expect(id).toBe(upstreamId.parse(recordId(`card:${ask.key}`)));
    expect(sent[0]?.body).toMatchObject({ variables: { id, team: 'ENG' } });
    expect(sent[1]?.body).toMatchObject({
      variables: {
        input: {
          id,
          teamId: 'team-eng',
          title: 'Fix the login',
          description: 'Fix it.',
          assigneeId: 'user-edgar',
        },
      },
    });
  });

  test('returns the card already filed for the key without filing a second one', async () => {
    const { tracker, sent } = trackerWith([filing(['team-eng'], [filedCard])]);
    expect(await tracker.file?.(ask, signal)).toEqual({
      ok: true,
      value: { key: 'ENG-7', url: filedCard.url },
    });
    expect(sent).toHaveLength(1);
  });

  test('refuses a mount with no team, or a team Linear does not have', async () => {
    const none = trackerWith([filing([], [])], []);
    const result = await none.tracker.file?.(ask, signal);
    expect(result?.ok === false ? result.error.code : undefined).toBe('error_linear_team_unknown');
    expect(none.sent).toHaveLength(1);
  });

  test('files a card unassigned when asked, with its labels, creating one the team lacks', async () => {
    const label = answer(200, {
      data: { issueLabelCreate: { success: true, issueLabel: { id: 'label-9' } } },
    });
    const created = answer(200, { data: { issueCreate: { success: true, issue: filedCard } } });
    const known = [{ id: 'label-1', name: 'incident' }];
    const { tracker, sent } = trackerWith([filing(['team-eng'], [], known), label, created]);
    const incident = { ...ask, labels: ['incident', 'api'], assign: false };
    expect(await tracker.file?.(incident, signal)).toEqual({
      ok: true,
      value: { key: 'ENG-7', url: filedCard.url },
    });
    expect(sent[0]?.body).toMatchObject({ variables: { names: ['incident', 'api'] } });
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { teamId: 'team-eng', name: 'api' } },
    });
    const input = sent[2]?.body;
    expect(input).toMatchObject({ variables: { input: { labelIds: ['label-1', 'label-9'] } } });
    expect(JSON.stringify(input)).not.toContain('assigneeId');
  });

  test('files a card in the team the request names, assigned to the person its email names', async () => {
    const created = answer(200, { data: { issueCreate: { success: true, issue: filedCard } } });
    const { tracker, sent } = trackerWith([filing(['team-ops'], [], [], ['user-dana']), created]);
    const routed = { ...ask, team: 'OPS', assignee: 'dana@acme.example', assign: false };
    expect(await tracker.file?.(routed, signal)).toEqual({
      ok: true,
      value: { key: 'ENG-7', url: filedCard.url },
    });
    expect(sent[0]?.body).toMatchObject({
      variables: { team: 'OPS', assignee: 'dana@acme.example' },
    });
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { teamId: 'team-ops', assigneeId: 'user-dana' } },
    });
  });

  test('refuses an assignee Linear has no user for, and files nothing', async () => {
    const { tracker, sent } = trackerWith([filing(['team-eng'], [])]);
    const result = await tracker.file?.({ ...ask, assignee: 'nobody@acme.example' }, signal);
    expect(result?.ok === false ? result.error.code : undefined).toBe(
      'error_linear_assignee_unknown',
    );
    expect(sent).toHaveLength(1);
  });

  test('never retries a create whose answer was lost, so the next send finds it first', async () => {
    const { tracker } = trackerWith([filing(['team-eng'], []), answer(504, null)]);
    expect(await tracker.file?.(ask, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unavailable', retry: 'permanent' },
    });
  });
});

const issue = {
  id: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
  url: 'https://linear.app/acme/issue/ENG-12/database-timeouts',
};

const listedCard = { id: upstreamId.parse(issue.id), url: issue.url };

describe('linearTracker.incidents', () => {
  test('lists one page of the open cards that wear the label, in the team asked for, with the next cursor', async () => {
    const page = answer(200, {
      data: {
        issues: {
          nodes: [
            { ...issue, title: 'Database timeouts', description: 'Seen 3 times.' },
            {
              id: 'b2',
              url: 'https://linear.app/acme/issue/ENG-13',
              title: 'Disk full',
              description: null,
            },
          ],
          pageInfo: { hasNextPage: true, endCursor: 'cursor-2' },
        },
      },
    });
    const { tracker, sent } = trackerWith([page]);
    if (tracker.incidents === undefined) throw new Error('the Linear tracker lists no cards');
    const listed = await tracker.incidents(
      { label: 'incident', team: 'ENG', cursor: null, limit: 500 },
      signal,
    );
    expect(listed).toEqual({
      ok: true,
      value: {
        cards: [
          { ...listedCard, title: 'Database timeouts', body: 'Seen 3 times.' },
          {
            id: upstreamId.parse('b2'),
            url: 'https://linear.app/acme/issue/ENG-13',
            title: 'Disk full',
            body: '',
          },
        ],
        next: 'cursor-2',
      },
    });
    expect(sent[0]?.body).toMatchObject({
      variables: {
        first: 50,
        after: null,
        filter: {
          labels: { name: { eq: 'incident' } },
          state: { type: { nin: ['completed', 'canceled'] } },
          team: { key: { eq: 'ENG' } },
        },
      },
    });
  });

  test('ends on the last page', async () => {
    const page = answer(200, {
      data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
    });
    const { tracker } = trackerWith([page]);
    if (tracker.incidents === undefined) throw new Error('the Linear tracker lists no cards');
    const listed = await tracker.incidents(
      { label: 'incident', cursor: 'cursor-2', limit: 10 },
      signal,
    );
    expect(listed).toEqual({ ok: true, value: { cards: [], next: null } });
  });
});

describe('linearTracker.keyPrefixes', () => {
  const workspace = (keys: readonly string[]) =>
    answer(200, { data: { teams: { nodes: keys.map((key) => ({ key })) } } });

  test("reads every team key of the workspace, beyond the teams the mount reads, joined with the mount's own", async () => {
    const { tracker, sent } = trackerWith([workspace(['ENG', 'OPS'])], ['ENG', 'UI']);
    expect(await tracker.keyPrefixes?.(signal)).toEqual({ ok: true, value: ['ENG', 'UI', 'OPS'] });
    expect(sent).toHaveLength(1);
  });

  test('reads every team key from Linear when the settings name no team', async () => {
    const fake = replay([workspace(['ENG', 'OPS'])]);
    const tracker = linearTracker({
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
      options: {},
    });
    expect(await tracker.keyPrefixes?.(signal)).toEqual({ ok: true, value: ['ENG', 'OPS'] });
    expect(fake.sent).toHaveLength(1);
  });

  test('answers a failed read as a failure, never as the configured teams alone, and reads again when asked again', async () => {
    const failed = answer(500, { errors: [{ message: 'down' }] });
    const { tracker, sent } = trackerWith([failed, workspace(['ENG', 'OPS'])], ['ENG']);
    expect(await tracker.keyPrefixes?.(signal)).toMatchObject({ ok: false });
    expect(await tracker.keyPrefixes?.(signal)).toEqual({ ok: true, value: ['ENG', 'OPS'] });
    expect(sent).toHaveLength(2);
  });
});

describe('linearTracker.cardOf', () => {
  const found = (nodes: readonly object[]) => answer(200, { data: { issues: { nodes } } });

  test("finds a card by its short key, by its team's key and number, with the id its writes name", async () => {
    const issue = {
      id: 'issue-12',
      identifier: 'ENG-12',
      url: 'https://linear.app/example/issue/ENG-12',
    };
    const { tracker, sent } = trackerWith([found([issue])]);
    expect(await tracker.cardOf?.('ENG-12', signal)).toEqual({
      ok: true,
      value: { id: upstreamId.parse('issue-12'), key: 'ENG-12', url: issue.url },
    });
    expect(sent[0]?.body).toMatchObject({
      variables: { filter: { team: { key: { eq: 'ENG' } }, number: { eq: 12 } } },
    });
  });

  test('answers no card when Linear has none of that key, or the text names no key, asking nothing for the latter', async () => {
    const { tracker, sent } = trackerWith([found([])]);
    expect(await tracker.cardOf?.('ENG-99', signal)).toEqual({ ok: true, value: undefined });
    expect(await tracker.cardOf?.('not a key', signal)).toEqual({ ok: true, value: undefined });
    expect(sent).toHaveLength(1);
  });

  test('answers a failed read as a failure, never as no card', async () => {
    const { tracker } = trackerWith([answer(500, { errors: [{ message: 'down' }] })]);
    expect(await tracker.cardOf?.('ENG-12', signal)).toMatchObject({ ok: false });
  });
});

describe('linearTracker.retext', () => {
  const card = upstreamId.parse('5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01');

  const sentText =
    'EDGAR is working on this item from logs: https://logs.example.com/a1\n\n* The log line.';

  test('replaces only the description and answers the card as Linear stores it after the write', async () => {
    const issue = {
      title: 'Checkout fails',
      description:
        'EDGAR is working on this item from logs: https://logs.example.com/a1\n\n- The log line.',
      updatedAt: '2026-12-07T10:00:00.000Z',
      state: { type: 'started' },
    };
    const updated = answer(200, { data: { issueUpdate: { success: true, issue } } });
    const { tracker, sent } = trackerWith([updated]);
    expect(await tracker.retext?.write(card, sentText, signal)).toEqual({
      ok: true,
      value: {
        title: 'Checkout fails',
        body: 'EDGAR is working on this item from logs: https://logs.example.com/a1\n\n- The log line.',
        version: '2026-12-07T10:00:00.000Z',
        open: true,
      },
    });
    expect(sent[0]?.body).toMatchObject({
      variables: { id: card, input: { description: sentText } },
    });
    const Input = z.object({ variables: z.object({ input: z.record(z.string(), z.unknown()) }) });
    expect(Object.keys(Input.parse(sent[0]?.body).variables.input)).toEqual(['description']);
  });

  test('answers a card Linear does not have as a permanent invalid write, and a rate limit as temporary and refused', async () => {
    const missing = trackerWith([await fixture('errors/missing')]);
    expect(await missing.tracker.retext?.write(card, sentText, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_invalid', retry: 'permanent', progress: 'refused' },
    });
    const limited = trackerWith([await fixture('errors/limited')]);
    expect(await limited.tracker.retext?.write(card, sentText, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_rate_limited', retry: 'temporary', progress: 'refused' },
    });
  });

  test('reads the card as Linear stores it, closed for a completed state, and none when Linear has no such card', async () => {
    const issue = {
      title: 'Checkout fails',
      description: null,
      updatedAt: '2026-12-07T09:00:00.000Z',
      state: { type: 'completed' },
    };
    const read = (nodes: readonly object[]) => answer(200, { data: { issues: { nodes } } });
    const { tracker, sent } = trackerWith([read([issue]), read([])]);
    expect(await tracker.retext?.read(card, signal)).toEqual({
      ok: true,
      value: { title: 'Checkout fails', body: '', version: issue.updatedAt, open: false },
    });
    expect(await tracker.retext?.read(card, signal)).toEqual({ ok: true, value: undefined });
    expect(sent[0]?.body).toMatchObject({ variables: { id: card } });
  });
});
