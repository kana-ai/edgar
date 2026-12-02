import { describe, expect, test } from 'bun:test';
import { plainAnswer, type PlainAnswer } from '../../src/pull/words';

/** The ids of a review with three findings. */
const ids = ['F1', 'F2', 'F3'];

/** Plain words that name findings, with what each says. */
const named: readonly (readonly [string, PlainAnswer])[] = [
  ['only F1', { kind: 'approve', ids: ['F1'] }],
  ['Only f1 and f3', { kind: 'approve', ids: ['F1', 'F3'] }],
  ['not F2', { kind: 'leave', ids: ['F2'] }],
  ['skip F3.', { kind: 'leave', ids: ['F3'] }],
];

describe('plainAnswer', () => {
  test.each(['fix it', 'Fix', 'YES', 'do it.', 'Go ahead!', 'apply', 'OK', '@edgar fix it'])(
    '%s approves',
    (line) => {
      expect(plainAnswer(line, ids)).toEqual({ kind: 'approve' });
    },
  );

  test.each(['skip', 'No.', 'Leave it'])('%s leaves', (line) => {
    expect(plainAnswer(line, ids)).toEqual({ kind: 'leave' });
  });

  test.each(named)('%s names its findings', (line, said) => {
    expect(plainAnswer(line, ids)).toEqual(said);
  });

  test.each([
    'fix it, but rename the helper',
    'only F9',
    'not now',
    'Why does Enter matter?',
    'okay then',
  ])('%s is not plain words', (line) => {
    expect(plainAnswer(line, ids)).toBeUndefined();
  });
});
