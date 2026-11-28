import { describe, expect, test } from 'bun:test';
import { actionOf, type AnswerKeys } from '#ui/screens/decide/answer-keys';

const calls: string[] = [];
const keys = (answered = false): AnswerKeys => ({
  count: 3,
  answered,
  pick: (index) => {
    calls.push(`pick ${index}`);
  },
  send: () => {
    calls.push('send');
  },
  onLater: () => {
    calls.push('later');
  },
  onPrevious: () => {
    calls.push('previous');
  },
  onNext: () => {
    calls.push('next');
  },
});

const press = (
  key: string,
  over: Partial<Parameters<typeof actionOf>[0]> = {},
  answered = false,
) => {
  calls.length = 0;
  actionOf(
    { key, metaKey: false, ctrlKey: false, altKey: false, target: document.body, ...over },
    keys(answered),
  )?.();
  return [...calls];
};

describe('actionOf', () => {
  test('numbers pick an answer in range, Enter sends, L is later, J and K move on', () => {
    expect([
      press('1'),
      press('3'),
      press('4'),
      press('Enter'),
      press('L'),
      press('j'),
      press('k'),
    ]).toEqual([['pick 0'], ['pick 2'], [], ['send'], ['later'], ['next'], ['previous']]);
  });

  test('Enter on a focused radio sends the picked answer, and on a button it clicks the button', () => {
    const radio = document.createElement('span');
    radio.setAttribute('role', 'radio');
    expect(press('Enter', { target: radio })).toEqual(['send']);
    expect(press('Enter', { target: document.createElement('button') })).toEqual([]);
  });

  test('keys typed into a text field or with a modifier are left alone', () => {
    expect(press('1', { target: document.createElement('input') })).toEqual([]);
    expect(press('j', { target: document.createElement('textarea') })).toEqual([]);
    expect(press('j', { metaKey: true })).toEqual([]);
  });

  test('once answered only J and K still act', () => {
    expect([
      press('1', {}, true),
      press('Enter', {}, true),
      press('l', {}, true),
      press('j', {}, true),
    ]).toEqual([[], [], [], ['next']]);
  });
});
