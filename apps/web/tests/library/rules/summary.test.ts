import { describe, expect, test } from 'bun:test';
import { Timeline } from '@edgar/contracts';
import { plainTimeline, summaryOf } from '#web/library/rules/summary';
import { cardTimeline, detail, now, runId, timeline } from '#tests/fixtures/runs';

describe('plainTimeline', () => {
  test('a step that ran more than once carries its round; a step that ran once stays plain', () => {
    const step = (id: string, label: string) => ({ id, label, state: 'done', kind: 'model' });
    const sent = Timeline.parse({
      now: 60,
      stages: [
        {
          id: 'stage-6',
          label: 'Stage 6',
          number: 6,
          state: 'done',
          steps: [step('a', 'review'), step('b', 'bounce'), step('c', 'review'), step('d', 'vet')],
        },
      ],
    });
    const labels = (workflow: string) =>
      plainTimeline(workflow, sent)?.stages[0]?.steps.map((row) => row.label);
    expect(labels('card.to-pr')).toEqual([
      'Review, round 1',
      'Reproduce the findings',
      'Review, round 2',
      'Final check before the pull request',
    ]);
    expect(labels('other.flow')).toEqual(['review, round 1', 'bounce', 'review, round 2', 'vet']);
  });

  test("pr.review's steps after the review read in plain words", () => {
    const step = (id: string, label: string) => ({ id, label, state: 'done', kind: 'tool' });
    const sent = Timeline.parse({
      now: 60,
      stages: [
        {
          id: 'stage-5',
          label: 'Review',
          number: 5,
          state: 'done',
          steps: [step('a', 'posted'), step('b', 'apply'), step('c', 'discuss'), step('d', 'push')],
        },
      ],
    });
    expect(plainTimeline('pr.review', sent)?.stages[0]?.steps.map((row) => row.label)).toEqual([
      'Posted the review on the pull request',
      'Waiting for the author',
      'Answer on the pull request',
      'Pushed the changes',
    ]);
  });

  test("a stage reads as the server labels it, whatever the workflow's number for it", () => {
    const sent = Timeline.parse({
      now: 60,
      stages: [{ id: 'stage-6', label: 'Checkout', number: 6, state: 'done', steps: [] }],
    });
    expect(plainTimeline('card.to-pr', sent)?.stages.map((stage) => stage.label)).toEqual([
      'Checkout',
    ]);
  });

  test('the pull request pace and the CI hand-off read in plain words', () => {
    const step = (id: string, label: string) => ({ id, label, state: 'done', kind: 'tool' });
    const sent = Timeline.parse({
      now: 60,
      stages: [
        {
          id: 'stage-7',
          label: 'Stage 7',
          number: 7,
          state: 'done',
          steps: [
            step('a', 'pace'),
            step('b', 'pace-wait'),
            step('c', 'pace-again'),
            step('d', 'ci-next'),
          ],
        },
      ],
    });
    expect(plainTimeline('card.to-pr', sent)?.stages[0]?.steps.map((row) => row.label)).toEqual([
      'Counted the pull requests opened lately',
      'Waited under the pull request limit',
      'Counted again',
      'Moved on to the next CI cycle',
    ]);
  });
});

describe('summaryOf', () => {
  test('names the run, its stage and the stages done', () => {
    const summary = summaryOf(detail(), timeline(), now, 'UTC');
    expect(summary).toMatchObject({
      key: runId,
      ticket: 'OCT-12',
      goal: 'Working in Implement',
      status: { state: 'running', label: 'Running', stage: 'Implement' },
      startedBy: 'Lena Roy',
      started: '09:40',
      cost: '$4.12',
      stages: { names: ['Plan', 'Implement', 'Review'], current: 1, tone: 'run' },
    });
  });

  test('a run Edgar declined or only answered reads Declined, a stopped run Stopped, and a run a guard refused Failed', () => {
    const declined = detail({
      state: 'cancelled',
      failure: 'Edgar declined the card at triage: it repeats OCT-11.',
      failureCode: 'error_flow_declined',
    });
    const answered = detail({ state: 'cancelled', failureCode: 'error_flow_read_only' });
    const stopped = detail({ state: 'cancelled', failureCode: 'error_run_cancelled' });
    const refused = detail({ state: 'failed', failureCode: 'error_flow_read_only' });
    expect(
      [declined, answered, stopped, refused].map(
        (run) => summaryOf(run, timeline('done'), now, 'UTC').status,
      ),
    ).toMatchObject([
      { state: 'declined', label: 'Declined' },
      { state: 'declined', label: 'Declined' },
      { state: 'cancelled', label: 'Stopped' },
      { state: 'failed', label: 'Failed' },
    ]);
  });

  test('a run that stopped names the stage holding the step it stopped at, not the last stage', () => {
    const declined = detail({
      state: 'cancelled',
      failureCode: 'error_flow_declined',
      stoppedAt: 'read the ticket',
    });
    expect([
      summaryOf(declined, timeline('done'), now, 'UTC').status.stage,
      summaryOf({ ...declined, stoppedAt: 'unknown step' }, timeline('done'), now, 'UTC').status
        .stage,
    ]).toEqual(['Plan', 'Review']);
  });

  test('a run no member started says where it came from, never its trigger key', () => {
    const retried = summaryOf(detail({ who: 'retry:run-1:17' }), timeline(), now, 'UTC');
    expect(retried.startedBy).toBe('Retry');
  });

  test('links its ticket to the address the tracker stored', () => {
    const card = 'https://linear.app/acme/issue/OCT-12';
    expect(summaryOf(detail({ ticketUrl: card }), timeline(), now, 'UTC').ticketHref).toBe(card);
  });

  test('a waiting run waits on the stage that asked, and says what it asked for', () => {
    const summary = summaryOf(
      detail({ state: 'waiting', needs: 'question' }),
      timeline('waiting'),
      now,
      'UTC',
    );
    expect(summary.stages).toMatchObject({ current: 1, tone: 'wait', note: 'Asked a question' });
  });

  test('what happened lists finished steps, newest first, with how long ago', () => {
    const summary = summaryOf(detail(), timeline(), now, 'UTC');
    expect(summary.happened).toEqual([{ text: 'Read the ticket', ago: '18m ago' }]);
  });

  test('a card.to-pr run says in plain words that it opened its pull request and ended', () => {
    const summary = summaryOf(
      detail({ workflow: 'card.to-pr', state: 'running', detail: 'opened' }),
      cardTimeline,
      now,
      'UTC',
    );
    expect(summary.goal).toBe('Told the card the pull request is open');
    expect(summary.status.stage).toBe('Merge');
    expect(summary.stages.names).toEqual(['Pull request', 'Merge']);
    expect(summary.happened.map((step) => step.text)).toEqual([
      'Ended the run and told the card why',
      'Told the card how the pull request closed',
      'Told the card the pull request is open',
      'Opened a draft pull request',
    ]);
  });

  test('no timeline gives no stages and nothing happened', () => {
    const summary = summaryOf(detail(), undefined, now, 'UTC');
    expect(summary.stages).toEqual({ names: [], current: 0, tone: 'run' });
    expect(summary.status.stage).toBe('Stage 2 of 4');
    expect(summary.happened).toEqual([]);
    expect(
      summaryOf(detail({ startedAt: null }), Timeline.parse({ now: 0, stages: [] }), now, 'UTC')
        .happened,
    ).toEqual([]);
  });
});
