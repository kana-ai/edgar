import { describe, expect, test } from 'bun:test';
import {
  draftParts,
  highlightCode,
  insertMention,
  matchMentions,
  mentionBefore,
  mentionQuery,
  parseInline,
  totalCents,
} from '#ui/screens/chat/text';
import type { Mention } from '#ui/screens/chat/types';

describe('parseInline', () => {
  test('splits refs and bold out of plain text', () => {
    expect(parseInline('Two things. `PLAT-418` costs **$4.05** today')).toEqual([
      { kind: 'plain', text: 'Two things. ' },
      { kind: 'ref', text: 'PLAT-418' },
      { kind: 'plain', text: ' costs ' },
      { kind: 'bold', text: '$4.05' },
      { kind: 'plain', text: ' today' },
    ]);
  });

  test('leaves an unclosed mark as plain text', () => {
    expect(parseInline('a `b and **c')).toEqual([{ kind: 'plain', text: 'a `b and **c' }]);
  });

  test('an empty line has no parts', () => {
    expect(parseInline('')).toEqual([]);
  });
});

describe('highlightCode', () => {
  test('marks keywords, strings, numbers and comments', () => {
    const parts = highlightCode('const n = 500; // why\nreturn `x`');
    expect(parts.filter((p) => p.tone !== 'plain')).toEqual([
      { tone: 'keyword', text: 'const' },
      { tone: 'string', text: '500' },
      { tone: 'comment', text: '// why' },
      { tone: 'keyword', text: 'return' },
      { tone: 'string', text: '`x`' },
    ]);
    expect(parts.map((p) => p.text).join('')).toBe('const n = 500; // why\nreturn `x`');
  });

  test('does not colour a keyword inside a longer name', () => {
    expect(highlightCode('exported')).toEqual([{ tone: 'plain', text: 'exported' }]);
  });
});

const MENTIONS: readonly Mention[] = [
  {
    group: 'Tickets',
    id: 'PLAT-409',
    state: 'running',
    title: 'Add an audit log export',
    meta: 'Running',
  },
  { group: 'Tickets', id: 'PLAT-418', state: 'waiting', title: 'Move sessions', meta: 'Waiting' },
  {
    group: 'Runs',
    id: 'R-2488',
    state: 'running',
    title: 'PLAT-409 · Review, round 2',
    meta: '22m',
  },
];

describe('mentions', () => {
  test.each([
    ['Compare #PLAT-4', 'PLAT-4'],
    ['#', ''],
    ['Compare #PLAT-4 and more', undefined],
    ['issue#12', undefined],
    ['Why #checkout-service#11', 'checkout-service#11'],
    ['no mention', undefined],
  ] as const)('%p is typing %p', (draft, expected) => {
    expect(mentionQuery(draft)).toBe(expected);
  });

  test('matches id or title, ignoring case', () => {
    expect(matchMentions(MENTIONS, 'plat-409').map((m) => m.id)).toEqual(['PLAT-409', 'R-2488']);
    expect(matchMentions(MENTIONS, 'sessions').map((m) => m.id)).toEqual(['PLAT-418']);
    expect(matchMentions(MENTIONS, '')).toHaveLength(3);
  });

  test('replaces the typed mention with the picked id', () => {
    expect(insertMention('Compare the cost of #PLAT-4', 'PLAT-409')).toBe(
      'Compare the cost of #PLAT-409 ',
    );
    expect(insertMention('Why #checkout-service#11', 'checkout-service#1182')).toBe(
      'Why #checkout-service#1182 ',
    );
  });
});

const IDS: ReadonlySet<string> = new Set(['PLAT-409', 'R-2488', 'api#7']);

describe('draftParts', () => {
  test('colours a known #mention, a # still being typed and a known name without #', () => {
    expect(draftParts('Compare #PLAT-409 with R-2488 and #PLA', IDS)).toEqual([
      { kind: 'plain', text: 'Compare ', start: 0 },
      { kind: 'mention', text: '#PLAT-409', start: 8 },
      { kind: 'plain', text: ' with ', start: 17 },
      { kind: 'name', text: 'R-2488', start: 23 },
      { kind: 'plain', text: ' and ', start: 29 },
      { kind: 'draft', text: '#PLA', start: 34 },
    ]);
  });

  test('keeps every character, so the parts laid side by side are the draft', () => {
    const draft = 'why did #api#7 fail?\n\nsee #R-2488, then PLAT-4090';
    expect(
      draftParts(draft, IDS)
        .map((part) => part.text)
        .join(''),
    ).toBe(draft);
  });

  test('leaves a # inside a word and a longer name that only starts with an id as plain text', () => {
    expect(draftParts('issue#12 PLAT-4090 xR-2488', IDS)).toEqual([
      { kind: 'plain', text: 'issue#12 PLAT-4090 xR-2488', start: 0 },
    ]);
  });

  test('a run name with its number is one token', () => {
    expect(draftParts('#api#7', IDS)).toEqual([{ kind: 'mention', text: '#api#7', start: 0 }]);
  });

  test('an empty draft has no parts', () => {
    expect(draftParts('', IDS)).toEqual([]);
  });
});

describe('mentionBefore', () => {
  test('finds the whole #mention ending at the caret', () => {
    expect(mentionBefore('Compare #PLAT-409', 17, IDS)).toEqual({ start: 8, end: 17 });
    expect(mentionBefore('#api#7 failed', 6, IDS)).toEqual({ start: 0, end: 6 });
  });

  test('ignores a caret inside or after a mention, a # still being typed and a plain name', () => {
    expect(mentionBefore('Compare #PLAT-409', 12, IDS)).toBeUndefined();
    expect(mentionBefore('Compare #PLAT-409 ', 18, IDS)).toBeUndefined();
    expect(mentionBefore('Compare #PLA', 12, IDS)).toBeUndefined();
    expect(mentionBefore('Compare R-2488', 14, IDS)).toBeUndefined();
  });
});

describe('totalCents', () => {
  test('adds a cost table', () => {
    expect(totalCents([{ cents: 487 }, { cents: 240 }, { cents: 310 }, { cents: 640 }])).toBe(1677);
    expect(totalCents([])).toBe(0);
  });
});
