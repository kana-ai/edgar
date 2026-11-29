import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { recordId } from '../../src/issues/find';
import { linearTracker } from '../../src/issues/write';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const ask = { key: 'chat:C0ASKS00001:1795701157.992089', title: 'Fix the login', body: 'Fix it.' };

const filedCard = { identifier: 'ENG-7', url: 'https://linear.app/example/issue/ENG-7' };

/**
 * Builds Linear's answer to the filing read.
 * @param teams The team ids the key names.
 * @param issues The cards already filed under the derived id.
 * @returns The response.
 */
function filing(teams: readonly string[], issues: readonly (typeof filedCard)[]): Response {
  return answer(200, {
    data: {
      viewer: { id: 'user-edgar' },
      teams: { nodes: teams.map((id) => ({ id })) },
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
    const id = recordId(`card:${ask.key}`);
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
});
