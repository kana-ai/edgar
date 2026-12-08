import { describe, expect, test } from 'bun:test';
import { askIds } from '../../src/pull/answers';
import type { Posted } from '../../src/pull/state';

/** A posted review with two open findings and no list of what its author's level asks about. */
const review: Posted['review'] = {
  findings: [
    { id: 'F1', path: 'src/form.ts', severity: 'blocker', summary: 'Drops the data.' },
    { id: 'F2', path: 'src/button.ts', severity: 'major', summary: 'Submits twice.' },
  ],
  exchanges: 0,
  turns: [],
  revised: [],
};

describe('askIds', () => {
  test('a review that kept no list of what to ask about asks about nothing, since nobody chose to be asked', () => {
    expect(askIds(review)).toEqual([]);
  });

  test('a review asks only about the open findings its author chose to be asked about, and not the ones the author left', () => {
    expect(askIds({ ...review, asks: ['F2'] })).toEqual(['F2']);
    expect(askIds({ ...review, asks: ['F1', 'F2'], left: ['F1'] })).toEqual(['F2']);
  });
});
