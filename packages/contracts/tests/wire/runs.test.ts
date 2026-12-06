import { describe, expect, it } from 'bun:test';
import { AnswerInput, declinedRun, RunDetail, RunListItem, RunsQuery } from '../../src/wire/runs';

const item = {
  runId: '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1',
  version: 3,
  state: 'waiting',
  ticket: 'ENG-12',
  source: 'linear',
  title: 'Fix the retry loop',
  detail: 'Asked which branch to use',
  needs: 'question',
  who: 'Implementer',
  project: 'api',
  stage: { current: 2, total: 6 },
  costCents: 41,
  budgetCents: null,
  elapsedSeconds: 312,
  createdAt: '2026-01-01T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
};

describe('run wire types', () => {
  it('accepts a run list item with no budget', () => {
    expect(RunListItem.safeParse(item).success).toBe(true);
  });

  it('counts revisions from one', () => {
    const revision = (value: number) => RunListItem.safeParse({ ...item, revision: value }).success;
    expect([revision(1), revision(0), revision(1.5)]).toEqual([true, false, false]);
  });

  it('refuses a run list item with an extra key', () => {
    expect(RunListItem.safeParse({ ...item, secret: 'x' }).success).toBe(false);
  });

  it('takes an option, an instruction, or both, and refuses neither or a blank instruction', () => {
    const questionId = item.runId;
    expect(AnswerInput.safeParse({ questionId, optionId: 'a' }).success).toBe(true);
    expect(AnswerInput.safeParse({ questionId, text: 'Use main.' }).success).toBe(true);
    expect(AnswerInput.safeParse({ questionId }).success).toBe(false);
    expect(AnswerInput.safeParse({ questionId, text: '   ' }).success).toBe(false);
    expect(AnswerInput.safeParse({ questionId, optionId: 'a', text: ' Use main. ' })).toEqual({
      success: true,
      data: { questionId, optionId: 'a', text: 'Use main.' },
    });
  });

  it('takes a starter as me or an email, a repository as owner/name, and a start time', () => {
    const query = {
      startedBy: 'lena@example.com',
      repository: 'acme/web',
      since: '2026-11-28T10:00:00Z',
    };
    expect(RunsQuery.safeParse(query).success).toBe(true);
    expect(RunsQuery.safeParse({ startedBy: 'me' }).success).toBe(true);
    expect(RunsQuery.safeParse({ startedBy: 'lena' }).success).toBe(false);
    expect(RunsQuery.safeParse({ repository: 'web' }).success).toBe(false);
    expect(RunsQuery.safeParse({ since: 'yesterday' }).success).toBe(false);
  });

  it('takes up to 100 run ids joined by commas', () => {
    const id = '0b7c3f2e-8a4d-4e1f-9c2a-5d6e7f8a9b0c';
    expect(RunsQuery.safeParse({ ids: `${id},${id}` }).success).toBe(true);
    expect(RunsQuery.safeParse({ ids: Array(100).fill(id).join(',') }).success).toBe(true);
    expect(RunsQuery.safeParse({ ids: Array(101).fill(id).join(',') }).success).toBe(false);
    expect(RunsQuery.safeParse({ ids: `${id},` }).success).toBe(false);
    expect(RunsQuery.safeParse({ ids: 'run-1' }).success).toBe(false);
  });

  it('reads the list limit from a query string and caps it', () => {
    expect(RunsQuery.parse({ limit: '20' }).limit).toBe(20);
    expect(RunsQuery.parse({}).limit).toBe(50);
    expect(RunsQuery.safeParse({ limit: '1000' }).success).toBe(false);
  });

  it('takes a ticket address and a pull request address only over https', () => {
    const detail = {
      ...item,
      workflow: 'card.to-pr',
      failure: null,
      retryOf: null,
      question: null,
      approval: null,
    };
    const ticket = (ticketUrl: string) => RunListItem.safeParse({ ...item, ticketUrl }).success;
    const pull = (pullUrl: string) => RunDetail.safeParse({ ...detail, pullUrl }).success;
    expect(ticket('https://linear.app/acme/issue/ENG-12')).toBe(true);
    expect(ticket('javascript:alert(1)')).toBe(false);
    expect(ticket('http://example.com/ENG-12')).toBe(false);
    expect(pull('https://github.com/acme/web/pull/7')).toBe(true);
    expect(pull('data:text/html,x')).toBe(false);
    const code = (failureCode: string) => RunDetail.safeParse({ ...detail, failureCode }).success;
    expect([code('error_flow_declined'), code('Checks failed'), code('error_')]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('reads an offset from a query string and refuses a negative one', () => {
    expect(RunsQuery.parse({ offset: '100' }).offset).toBe(100);
    expect(RunsQuery.safeParse({ offset: '-1' }).success).toBe(false);
  });
});

describe('declinedRun', () => {
  it('reads a run as declined only when it was cancelled because Edgar declined or only answered its card', () => {
    expect([
      declinedRun('cancelled', 'error_flow_declined'),
      declinedRun('cancelled', 'error_flow_followed'),
      declinedRun('cancelled', 'error_flow_read_only'),
      declinedRun('failed', 'error_flow_read_only'),
      declinedRun('cancelled', 'error_run_cancelled'),
      declinedRun('cancelled', undefined),
    ]).toEqual([true, true, true, false, false, false]);
  });
});
