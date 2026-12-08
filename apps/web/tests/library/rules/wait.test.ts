import { Timeline } from '@edgar/contracts';
import type { TimelineStage } from '@edgar/ui/timeline';
import { describe, expect, test } from 'bun:test';
import { askedBlocksOf, heardLabelsOf, waitBlocksOf } from '#web/library/rules/wait';
import { approvalId, detail, questionId } from '#tests/fixtures/runs';

const stages: readonly TimelineStage[] = [
  { id: 'plan', label: 'Plan', state: 'done', number: 1, steps: [] },
  {
    id: 'verify',
    label: 'Verify',
    state: 'waiting',
    number: 2,
    steps: [
      { id: 'checks', label: 'Ran the checks', state: 'done', kind: 'tool' },
      { id: 'ask', label: 'Asked how to go on', state: 'waiting', kind: 'tool' },
    ],
  },
];

const question = {
  questionId,
  prompt:
    "My change failed the same way twice in a row. Should I try one more round, or stop? Answer in Edgar's web app.",
  options: [{ optionId: 'stop', label: 'Stop' }],
  recommendation: null,
};

describe('waitBlocksOf', () => {
  test('the waiting stage and its waiting step say what was asked and open the question', () => {
    const blocks = waitBlocksOf(detail({ state: 'waiting', question }), stages);
    expect(Object.keys(blocks ?? {})).toEqual(['verify', 'ask']);
    expect(blocks?.['ask']).toEqual([
      { kind: 'text', lead: 'Asked:', text: 'Should I try one more round, or stop?' },
      {
        kind: 'actions',
        actions: [{ id: 'answer', label: 'Answer the question', primary: true }],
      },
    ]);
  });

  test('an approval opens the approval beside the run', () => {
    const approval = {
      approvalId,
      version: 4,
      action: 'Merge the pull request',
      reason: 'Checks passed.',
    };
    const blocks = waitBlocksOf(detail({ state: 'waiting', approval }), stages);
    expect(blocks?.['verify']?.at(-1)).toEqual({
      kind: 'actions',
      actions: [{ id: 'approval', label: 'Review the approval', primary: true }],
    });
  });

  test('a run that waits on no one adds nothing', () => {
    expect(waitBlocksOf(detail(), stages)).toBeUndefined();
  });
});

describe('askedBlocksOf', () => {
  const first = '00000000-0000-4000-8000-000000000011';
  const stopped = '00000000-0000-4000-8000-000000000012';
  const asked = [
    {
      stepId: first,
      prompt: 'CI failed. Should I try one more round?',
      askedAt: '2026-01-01T10:00:00.000Z',
      answer: { text: 'One more round: the flake is known', at: '2026-01-01T10:05:00.000Z' },
    },
    {
      stepId: stopped,
      prompt: 'CI failed again. Stop?',
      askedAt: '2026-01-01T11:00:00.000Z',
    },
    { stepId: questionId, prompt: question.prompt, askedAt: '2026-01-01T12:00:00.000Z' },
  ];

  test('each step that asked says what it asked and the answer it got, or that none came', () => {
    const blocks = askedBlocksOf(detail({ state: 'waiting', question, asked }), 'UTC');
    expect(blocks).toEqual({
      [first]: [
        { kind: 'text', lead: 'Asked:', text: 'Should I try one more round?' },
        {
          kind: 'text',
          lead: 'Answered at 10:05:',
          text: 'One more round: the flake is known',
        },
      ],
      [stopped]: [
        { kind: 'text', lead: 'Asked:', text: 'Stop?' },
        { kind: 'text', text: 'Not answered.', quiet: true },
      ],
    });
  });

  test('a run that asked nothing adds no blocks', () => {
    expect(askedBlocksOf(detail({ state: 'running' }), 'UTC')).toBeUndefined();
  });
});

describe('heardLabelsOf', () => {
  test("a held draft's question that heard the merge says when the pull request merged, as the merge wait does", () => {
    const run = detail({
      workflow: 'card.to-pr',
      outcome: 'merged',
      startedAt: '2026-11-30T01:12:00Z',
    });
    const held = {
      id: 'held',
      label: 'held',
      state: 'done',
      kind: 'tool',
      span: { start: 0, end: 600 },
    };
    const stage = { id: 'merge', label: 'Merge', state: 'done', number: 9, steps: [held] };
    const timeline = Timeline.parse({ now: 700, stages: [stage] });
    expect(heardLabelsOf(run, timeline, 'UTC').get('held')).toBe('Merged at 01:22');
  });
});
