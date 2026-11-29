import { describe, expect, test } from 'bun:test';
import { Secret, upstreamId, type Feeder } from '@edgar/core';
import { linearFeeder } from '../../src/issues/poll';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Builds a Linear feeder over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The feeder's assignees reader and what was sent.
 */
function readerWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const feeder: Feeder = linearFeeder({
    options: { assigned: 'me' },
    environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
    fetch: fake.fetch,
  });
  const read = feeder.assignees;
  if (read === undefined) throw new Error('the Linear feeder reads no assignees');
  return { read, sent: fake.sent };
}

const ids = ['issue-1', 'issue-2', 'issue-3'].map((id) => upstreamId.parse(id));

describe('linearFeeder assignees', () => {
  test('tells a card a person took from one assigned to its own user or to nobody, and leaves out a card Linear did not find', async () => {
    const data = {
      viewer: { id: 'me-1' },
      issues: {
        nodes: [
          { id: 'issue-1', assignee: { id: 'u-1', email: 'lead@example.com', name: 'Lead' } },
          { id: 'issue-2', assignee: { id: 'me-1', email: 'edgar@example.com', name: 'EDGAR' } },
          { id: 'issue-3', assignee: null },
          { id: 'issue-4', assignee: { id: 'u-2', email: 'dev@example.com', name: ' ' } },
        ],
      },
    };
    const { read, sent } = readerWith([answer(200, { data })]);
    const result = await read(
      [...ids, upstreamId.parse('issue-4'), upstreamId.parse('gone')],
      signal,
    );
    expect(sent[0]?.body).toMatchObject({
      variables: { ids: ['issue-1', 'issue-2', 'issue-3', 'issue-4', 'gone'], first: 5 },
    });
    expect(result.ok ? Object.fromEntries(result.value) : result.error.code).toEqual({
      'issue-1': { kind: 'person', person: { name: 'Lead', email: 'lead@example.com' } },
      'issue-2': { kind: 'edgar' },
      'issue-3': { kind: 'nobody' },
      'issue-4': { kind: 'person', person: { name: 'dev@example.com', email: 'dev@example.com' } },
    });
  });

  test('asks for fifty cards a call', async () => {
    const many = Array.from({ length: 51 }, (_, index) => upstreamId.parse(`issue-${index}`));
    const empty = () => answer(200, { data: { viewer: { id: 'me-1' }, issues: { nodes: [] } } });
    const { read, sent } = readerWith([empty(), empty()]);
    expect(await read(many, signal)).toMatchObject({ ok: true });
    expect(sent.map((each) => each.body)).toMatchObject([
      { variables: { first: 50 } },
      { variables: { ids: ['issue-50'], first: 1 } },
    ]);
  });

  test('passes a vendor failure through', async () => {
    const { read } = readerWith([await fixture('errors/unauthenticated')]);
    expect(await read(ids, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unauthenticated' },
    });
  });

  test("reads no assignees on a mount that does not take only the cards assigned to its user, where a card may be a person's from the start", () => {
    const feeder = linearFeeder({
      options: { label: 'edgar' },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: replay([]).fetch,
    });
    expect(feeder.assignees).toBeUndefined();
  });

  test('maps an answer of the wrong shape to a bad answer', async () => {
    const { read } = readerWith([answer(200, { data: { issues: { nodes: 'none' } } })]);
    expect(await read(ids, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_bad_answer' },
    });
  });
});
