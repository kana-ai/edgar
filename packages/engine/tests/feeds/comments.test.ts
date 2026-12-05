import { describe, expect, test } from 'bun:test';
import { mentioned } from '../../src/feeds/comments';
import { replyAnswer } from '../../src/feeds/questions';

describe('mentioned', () => {
  test.each([
    ['@edgar can you look?', ['@edgar'], true],
    ['Thanks @EDGAR.', ['@edgar'], true],
    ['ping @edgarbot', ['@edgar'], false],
    ['mail me at me@edgar.example', ['@edgar'], false],
    ['x@edgar', ['@edgar'], false],
    ['Hey Edgar, why?', ['edgar'], true],
    ['edgarian lore', ['edgar'], false],
    ['no handle here', ['@edgar', 'edgar'], false],
  ] as const)('reads %p with %p as %p', (text, words, expected) => {
    expect(mentioned(text, words)).toBe(expected);
  });
});

describe('replyAnswer', () => {
  const options = [
    { optionId: 'one_more_round', label: 'One more round' },
    { optionId: 'ship', label: 'Ship as it is' },
    { optionId: 'stop', label: 'Stop' },
  ];

  test.each([
    ['One more round', { answer: 'one_more_round' }],
    ['one_more_round', { answer: 'one_more_round' }],
    ['**Stop.**\nIt is not worth it.', { answer: 'stop', text: 'It is not worth it.' }],
    ['- Ship as it is', { answer: 'ship' }],
    ['@edgar ship', { answer: 'ship' }],
    ['> Should I try one more round?\n\nstop', { answer: 'stop' }],
    ['\n\n  SHIP AS IT IS!  ', { answer: 'ship' }],
    [
      'One more round\n\nUse Go 1.27.2 instead.',
      { answer: 'one_more_round', text: 'Use Go 1.27.2 instead.' },
    ],
    ['> Should I try one more round?\nUse Go 1.27.2 instead.', { text: 'Use Go 1.27.2 instead.' }],
    ['Please stop and think about it.', { text: 'Please stop and think about it.' }],
  ] as const)('reads %p as %p', (body, expected) => {
    expect(replyAnswer(body, options)).toEqual(expected);
  });

  test('reads a reply that only quotes, or is empty, as no answer', () => {
    expect(replyAnswer('> stop', options)).toBeUndefined();
    expect(replyAnswer('  \n', options)).toBeUndefined();
  });

  test('keeps at most 4000 characters of an instruction', () => {
    expect(replyAnswer(`stop\n${'x'.repeat(5000)}`, options)?.text).toHaveLength(4000);
  });

  test('never cuts a character in two at the limit', () => {
    const text = replyAnswer(`stop\n${'x'.repeat(3999)}\u{1F600}tail`, options)?.text ?? '';
    expect(text).toBe('x'.repeat(3999));
  });
});
