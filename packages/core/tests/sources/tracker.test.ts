import { describe, expect, test } from 'bun:test';
import { groupChange, labelGroupOf } from '../../src/sources/tracker';

describe('groupChange', () => {
  test('puts the one stage label on and takes every other stage label off, leaving labels outside the group', () => {
    const group = { on: ['edgar:stage:review'], off: [], prefix: 'edgar:stage:' };
    expect(groupChange(group, ['bug', 'edgar:stage:implement', 'edgar:working'])).toEqual({
      add: ['edgar:stage:review'],
      remove: ['edgar:stage:implement'],
    });
  });

  test('takes the named labels of the group off and keeps the one it wears', () => {
    const group = { on: ['edgar:needs-human'], off: ['edgar:working', 'edgar:needs-human'] };
    expect(groupChange(group, ['edgar:working', 'edgar:needs-human', 'p1'])).toEqual({
      add: [],
      remove: ['edgar:working'],
    });
  });

  test('changes nothing when the card already says the right thing', () => {
    const group = { on: [], off: ['edgar:working'], prefix: 'edgar:stage:' };
    expect(groupChange(group, ['bug'])).toEqual({ add: [], remove: [] });
  });
});

describe('labelGroupOf', () => {
  test('reads a group and refuses anything else', () => {
    expect(labelGroupOf('{"on":["a"],"off":["b"]}')).toEqual({ on: ['a'], off: ['b'] });
    expect(labelGroupOf('["a"]')).toBeUndefined();
    expect(labelGroupOf('{"on":["a"],"off":[],"extra":1}')).toBeUndefined();
    expect(labelGroupOf('not json')).toBeUndefined();
  });
});
