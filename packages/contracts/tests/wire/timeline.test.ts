import { describe, expect, test } from 'bun:test';
import { Checks, StepDetail, TimelineStage, TimelineStep } from '../../src/wire/timeline';

const step = {
  stepId: '0195f0a0-0000-7000-8000-0000000000c1',
  name: 'plan',
  kind: 'agent',
  state: 'succeeded',
  attempt: 1,
  ranOn: null,
  startedAt: null,
  tookSeconds: null,
  tokens: null,
  costCents: 0,
};

const summary = {
  lines: ['Wrote the plan.'],
  items: [{ text: 'Changes src/a.ts' }, { text: 'F1 upheld', tone: 'bad' }],
};

describe('TimelineStep', () => {
  test('takes a good tag, for a write the card received', () => {
    const row = { id: 's1', label: 'opened', state: 'done', kind: 'tool' };
    expect(
      TimelineStep.safeParse({ ...row, tag: { text: 'Card told', tone: 'good' } }).success,
    ).toBe(true);
  });
});

describe('TimelineStage', () => {
  test('carries the label the workflow gives its stage, and refuses a stage without one', () => {
    const stage = { id: 'stage-1', label: 'Evidence', number: 1, state: 'done', steps: [] };
    const { label: _label, ...unlabelled } = stage;
    expect(TimelineStage.parse(stage).label).toBe('Evidence');
    expect(TimelineStage.safeParse(unlabelled).success).toBe(false);
    expect(TimelineStage.safeParse({ ...stage, label: 'a'.repeat(201) }).success).toBe(false);
  });
});

describe('Checks', () => {
  test("names the project's checks with no result, and says when the project lists none", () => {
    const listed = { failed: [], passed: [], notRun: [{ id: 'listed-1', name: 'lint' }] };
    expect(Checks.safeParse(listed).success).toBe(true);
    expect(Checks.safeParse({ failed: [], passed: [], listed: false }).success).toBe(true);
  });
});

describe('StepDetail', () => {
  test('accepts a step with or without a summary', () => {
    expect(StepDetail.safeParse(step).success).toBe(true);
    expect(StepDetail.safeParse({ ...step, summary }).success).toBe(true);
    expect(StepDetail.safeParse({ ...step, summary: { lines: [] } }).success).toBe(true);
  });

  test('refuses a summary past its limits, with an unknown tone or an extra key', () => {
    const refused = [
      { lines: Array.from({ length: 9 }, () => 'a') },
      { lines: ['a'.repeat(301)] },
      { lines: [], items: Array.from({ length: 51 }, () => ({ text: 'a' })) },
      { lines: [], items: [{ text: 'a', tone: 'run' }] },
      { ...summary, html: '<b>' },
    ];
    expect(
      refused.map((value) => StepDetail.safeParse({ ...step, summary: value }).success),
    ).toEqual([false, false, false, false, false]);
  });
});
