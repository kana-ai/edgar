import { routes } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { answerInput, gateOf, needOf, questionOf } from '#web/library/rules/decide';
import { approvalId, changes, checks, detail, questionId, runId } from '#tests/fixtures/runs';

const question = {
  questionId,
  prompt: 'Which export format?',
  options: [
    { optionId: 'csv', label: 'CSV' },
    { optionId: 'json', label: 'JSON' },
  ],
  recommendation: 'json',
};

const approval = {
  approvalId,
  version: 4,
  action: 'Merge the pull request',
  reason: 'Checks passed.',
};

describe('answerInput', () => {
  test('sends the option with the instruction beside it, the option alone, or the instruction alone, each as the answer route takes it', () => {
    const inputs = [
      answerInput(questionId, { kind: 'option', id: 'one_more_round', text: 'Use GO 1.27.2' }),
      answerInput(questionId, { kind: 'option', id: 'stop' }),
      answerInput(questionId, { kind: 'text', text: 'Use GO 1.27.2' }),
    ];
    expect(inputs).toEqual([
      { questionId, optionId: 'one_more_round', text: 'Use GO 1.27.2' },
      { questionId, optionId: 'stop' },
      { questionId, text: 'Use GO 1.27.2' },
    ]);
    expect(inputs.map((input) => routes.questionsAnswer.input.safeParse(input).success)).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe('questionOf', () => {
  test('maps options and marks the recommended one', () => {
    const mapped = questionOf(detail({ question }), question, { index: 1, total: 3 });
    expect(mapped).toMatchObject({
      key: runId,
      ticket: 'OCT-12',
      runTitle: 'Add the export button',
      text: 'Which export format?',
      context: [],
      position: { index: 1, total: 3 },
    });
    expect(mapped.options).toEqual([
      { id: 'csv', title: 'CSV', description: '', recommended: false },
      { id: 'json', title: 'JSON', description: '', recommended: true },
    ]);
  });

  test('the question links its ticket to the address the tracker stored', () => {
    const card = 'https://linear.app/acme/issue/OCT-12';
    const mapped = questionOf(detail({ question, ticketUrl: card }), question, {
      index: 1,
      total: 1,
    });
    expect(mapped.ticketHref).toBe(card);
  });

  test('no recommendation marks none', () => {
    const mapped = questionOf(
      detail(),
      { ...question, recommendation: null },
      { index: 1, total: 1 },
    );
    expect(mapped.options.some((option) => option.recommended)).toBe(false);
  });
});

describe('needOf', () => {
  test('a question says what it asks', () => {
    expect(needOf(detail({ question }), undefined, undefined)).toEqual({
      kind: 'question',
      question: 'Which export format?',
      waiting: 'on an answer',
    });
  });

  test('an approval carries the change and the checks that passed', () => {
    expect(needOf(detail({ approval }), changes, checks)).toEqual({
      kind: 'approval',
      question: 'Merge the pull request',
      waiting: 'on an approval',
      changes: { added: 42, removed: 4, files: 2 },
      checksPassed: 2,
    });
  });

  test('an approval whose changes and checks did not load counts none', () => {
    expect(needOf(detail({ approval }), undefined, undefined)).toMatchObject({
      changes: { added: 0, removed: 0, files: 0 },
      checksPassed: 0,
    });
  });

  test('a run that needs no one has no need', () => {
    expect(needOf(detail(), changes, checks)).toBeUndefined();
  });
});

describe('gateOf', () => {
  test('a merge shows the change and the checks', () => {
    const gate = gateOf(detail(), approval, changes, checks);
    expect(gate).toMatchObject({
      kind: 'merge',
      title: 'Merge the pull request',
      description: 'Checks passed.',
    });
    expect(gate.facts).toEqual([
      { label: 'Run', value: 'OCT-12', mono: true },
      { label: 'Changes', value: '2 files', changes: { added: 42, removed: 4, files: 2 } },
      { label: 'Checks', value: '2 of 3 passed', state: 'failed' },
    ]);
  });

  test('the action names a deploy or a secret', () => {
    expect(
      gateOf(detail(), { ...approval, action: 'Deploy to production' }, undefined, undefined).kind,
    ).toBe('deploy');
    expect(
      gateOf(detail(), { ...approval, action: 'Read the signing secret' }, undefined, undefined)
        .kind,
    ).toBe('secret');
  });

  test('missing changes and checks leave their facts out', () => {
    expect(gateOf(detail(), approval, undefined, undefined).facts).toEqual([
      { label: 'Run', value: 'OCT-12', mono: true },
    ]);
  });
});
