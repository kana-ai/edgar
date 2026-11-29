import { describe, expect, test } from 'bun:test';
import { upstreamId } from '@edgar/core';
import { answerWhere, blockedQuestion, questionNotice } from '../../src/flows/messages';

const item = {
  upstreamId: upstreamId.parse('00000000-0000-4000-8000-000000000412'),
  url: 'https://linear.app/acme/issue/ENG-412/export-fails',
  title: 'Export fails on an empty list',
};

describe('questionNotice', () => {
  test("names the card by its short key, such as ENG-412, not the tracker's internal id", () => {
    const { notice } = questionNotice({ ...item, key: 'ENG-412' }, 'park', 1, 'Should I stop?');
    expect(notice).toEqual({
      kind: 'question',
      card: { id: 'ENG-412', url: item.url, title: item.title, source: undefined },
      question: 'Should I stop?',
    });
  });

  test("names a card read without a key by its title alone, never the tracker's internal id", () => {
    const { notice } = questionNotice(item, 'park', 1, 'Should I stop?');
    expect(notice).toEqual({
      kind: 'question',
      card: { id: undefined, url: item.url, title: item.title, source: undefined },
      question: 'Should I stop?',
    });
  });
});

describe('blockedQuestion', () => {
  test('asks, shows each log, and says where to answer last', () => {
    const text = blockedQuestion('These checks did not pass: lint.', [
      { check: 'lint', tail: 'src/a.ts: 1 problem' },
    ]);
    expect(text).toBe(
      `My change failed the same way twice in a row. These checks did not pass: lint. Should I try one more round, or stop?\n\nThe last lines of lint:\n\`\`\`\nsrc/a.ts: 1 problem\n\`\`\`\n\n${answerWhere}`,
    );
  });
});
