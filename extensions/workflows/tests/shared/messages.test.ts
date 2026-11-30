import { describe, expect, test } from 'bun:test';
import { answerWhere, upstreamId, type NoticePull } from '@edgar/core';
import {
  blockedQuestion,
  declinedText,
  openedText,
  questionNotice,
  reviseQuestion,
} from '../../src/shared/messages';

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

describe('questionNotice with an open pull request', () => {
  test('carries the open pull requests, and no context when there are none', () => {
    const pull: NoticePull = {
      repository: 'acme/web',
      number: 13,
      url: 'https://github.com/acme/web/pull/13',
      title: 'Stop the crash',
    };
    const asked = questionNotice(item, 'question', 1, 'Which?', [pull]);
    expect(asked.notice).toMatchObject({ kind: 'question', context: { pulls: [pull] } });
    expect(Object.keys(questionNotice(item, 'question', 1, 'Which?', []).notice)).not.toContain(
      'context',
    );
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

describe('model text in a message', () => {
  test('starts a model reason with a capital, as its own sentence', () => {
    expect(declinedText('plan', 'the fix belongs in the vendor SDK')).toBe(
      "I looked into this and won't change any code. The fix belongs in the vendor SDK.",
    );
  });

  test("ends the reviser's question with a question mark, whatever it ended with", () => {
    expect(reviseQuestion('Should the redirect keep the query string.')).toBe(
      `Should the redirect keep the query string? ${answerWhere}`,
    );
    expect(reviseQuestion('Keep the query string?')).toBe(`Keep the query string? ${answerWhere}`);
  });
});

describe('openedText', () => {
  test('names whose request the card is, by name, when a person asked for it', () => {
    expect(
      openedText('[acme/web#7](https://example.com/7)', 'passed', 'none', 'Ada Lovelace'),
    ).toBe(
      'I opened a pull request for this on behalf of Ada Lovelace: [acme/web#7](https://example.com/7). My checks passed; this repository has no CI. It needs a review and a merge.',
    );
  });

  test('names a person known only by address by the part before the @, and nobody for a blank name', () => {
    expect(openedText('link', 'passed', 'none', 'ada@example.com')).toStartWith(
      'I opened a pull request for this on behalf of ada: link.',
    );
    expect(openedText('link', 'passed', 'none', ' ')).toStartWith(
      'I opened a pull request for this: link.',
    );
  });
});
