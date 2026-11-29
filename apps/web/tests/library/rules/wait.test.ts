import type { TimelineStage } from '@edgar/ui/timeline';
import { describe, expect, test } from 'bun:test';
import { waitBlocksOf } from '#web/library/rules/wait';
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
