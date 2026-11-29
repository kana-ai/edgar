import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { linearTracker } from '../../src/issues/write';
import { answer, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const stage = JSON.stringify({ on: ['edgar:stage:review'], off: [], prefix: 'edgar:stage:' });

/**
 * Builds Linear's answer to the read of a label group write.
 * @param worn The card's labels.
 * @param team The team's labels of the names the write puts on.
 * @returns The response.
 */
function heldAnswer(
  worn: readonly { readonly id: string; readonly name: string }[],
  team: readonly { readonly id: string; readonly name: string }[] = [],
): Response {
  return answer(200, {
    data: {
      issue: { labels: { nodes: worn }, team: { id: 'team-1', labels: { nodes: team } } },
      issueLabels: { nodes: [] },
    },
  });
}

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly Response[]) {
  const fake = replay(answers);
  return {
    tracker: linearTracker({
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

/**
 * Builds Linear's answer to the card update.
 * @returns The response.
 */
function updated(): Response {
  return answer(200, { data: { issueUpdate: { success: true } } });
}

describe('linearTracker label groups', () => {
  test("swaps the stage label in one update that names only the group's labels, leaving the card's other labels", async () => {
    const worn = [
      { id: 'l-bug', name: 'bug' },
      { id: 'l-impl', name: 'edgar:stage:implement' },
    ];
    const team = [{ id: 'l-review', name: 'edgar:stage:review' }];
    const { tracker, sent } = trackerWith([heldAnswer(worn, team), updated()]);
    expect(await tracker.write(owed('labels:stage', stage), signal)).toEqual({
      ok: true,
      value: { remoteId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { addedLabelIds: ['l-review'], removedLabelIds: ['l-impl'] } },
    });
  });

  test("creates a label the card's team lacks, then puts it on", async () => {
    const created = answer(200, {
      data: { issueLabelCreate: { success: true, issueLabel: { id: 'l-new' } } },
    });
    const { tracker, sent } = trackerWith([heldAnswer([]), created, updated()]);
    expect((await tracker.write(owed('labels:stage', stage), signal)).ok).toBe(true);
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { teamId: 'team-1', name: 'edgar:stage:review' } },
    });
    expect(sent[2]?.body).toMatchObject({
      variables: { input: { addedLabelIds: ['l-new'], removedLabelIds: [] } },
    });
  });

  test('sends no update when the card already says the right thing', async () => {
    const { tracker, sent } = trackerWith([
      heldAnswer([{ id: 'l-review', name: 'edgar:stage:review' }]),
    ]);
    expect((await tracker.write(owed('labels:stage', stage), signal)).ok).toBe(true);
    expect(sent).toHaveLength(1);
  });

  test('refuses a value that is no label group without a call', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.write(owed('labels:stage', '["bug"]'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_desired_invalid' },
    });
    expect(sent).toEqual([]);
  });

  test("reads a group back as present only when the card wears exactly the group's labels", async () => {
    const right = trackerWith([heldAnswer([{ id: 'l-review', name: 'edgar:stage:review' }])]);
    const stale = trackerWith([
      heldAnswer([
        { id: 'l-review', name: 'edgar:stage:review' },
        { id: 'l-impl', name: 'edgar:stage:implement' },
      ]),
    ]);
    expect(await right.tracker.find(owed('labels:stage', stage), signal)).toEqual({
      ok: true,
      value: 'present',
    });
    expect(await stale.tracker.find(owed('labels:stage', stage), signal)).toEqual({
      ok: true,
      value: 'absent',
    });
  });
});
