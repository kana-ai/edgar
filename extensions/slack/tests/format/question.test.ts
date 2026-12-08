import { describe, expect, test } from 'bun:test';
import { answerWhere, type NoticeCard, type QuestionUpdate } from '@edgar/core';
import { questionText, updateText } from '../../src/format/question';

const card: NoticeCard = {
  id: 'ENG-123',
  url: 'https://tracker.example.com/issue/ENG-123',
  title: 'Improvement: tidy the export (audit)',
  source: 'audit',
};

const head =
  '<https://tracker.example.com/issue/ENG-123|ENG-123> - Improvement: tidy the export (audit)';

describe('questionText, as earlier versions asked the channel', () => {
  test('shows the card, then the brief as one plain line, with no bold, link or answer line', () => {
    const brief =
      'My change failed the same way twice in a row; should I try one more round, or stop?';
    expect(questionText(card, brief, `Long text. ${answerWhere}`)).toBe(
      `${head}\nRequires a human: ${brief}`,
    );
  });

  test('shows a brief longer than 240 characters whole, never cut', () => {
    const brief = `${'a long account of what happened, '.repeat(8).trim()}; should I stop?`;
    expect(brief.length).toBeGreaterThan(240);
    expect(questionText(card, brief, '')).toBe(`${head}\nRequires a human: ${brief}`);
  });

  test('adds the source in plain words when the title does not end with it, and nothing when there is none', () => {
    const renamed = { ...card, title: 'Improvement: tidy the export' };
    expect(questionText(renamed, 'Ok?', '').split('\n')[0]).toBe(head);
    expect(questionText({ ...renamed, source: undefined }, 'Ok?', '').split('\n')[0]).toEndWith(
      'tidy the export',
    );
  });

  test('links the title of a card with no short key and no source, since nothing else can carry the link, never a tracker id', () => {
    const finding = {
      id: undefined,
      url: 'https://app.example.com/tests/code-review',
      title: 'Code changes approved',
      source: undefined,
    };
    expect(questionText(finding, 'Ok?', '')).toBe(
      '<https://app.example.com/tests/code-review|Code changes approved>\nRequires a human: Ok?',
    );
  });

  test('shows the title of a card with no key as plain text when a source carries the link to the card', () => {
    const named = {
      id: undefined,
      url: 'https://app.example.com/f/1',
      title: 'Old lodash',
      source: 'scanner',
    };
    expect(questionText(named, 'Ok?', '')).toBe(
      'Old lodash (<https://app.example.com/f/1|scanner>)\nRequires a human: Ok?',
    );
  });

  test('links the source to the original finding when there is one, and leaves it plain otherwise', () => {
    const renamed = { ...card, title: 'Improvement: tidy the export', source: 'Scanner' };
    const found = { ...renamed, finding: 'https://scanner.example.com/findings/41' };
    expect(questionText(found, 'Ok?', '').split('\n')[0]).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Improvement: tidy the export (<https://scanner.example.com/findings/41|scanner>)',
    );
    expect(questionText(renamed, 'Ok?', '').split('\n')[0]).toEndWith('tidy the export (scanner)');
  });

  test('links the title of a card with no key whose title already ends with its source, to the finding', () => {
    const named = {
      id: undefined,
      url: undefined,
      title: 'Old lodash (scanner)',
      source: 'scanner',
      finding: 'https://scanner.example.com/findings/41',
    };
    expect(questionText(named, 'Ok?', '')).toBe(
      '<https://scanner.example.com/findings/41|Old lodash (scanner)>\nRequires a human: Ok?',
    );
  });

  test('a card with no key and no card shows the title with its linked source and no EDGAR suffix', () => {
    const unfiled = {
      id: undefined,
      url: undefined,
      title: 'Old lodash',
      source: 'scanner',
      finding: 'https://scanner.example.com/findings/41',
    };
    expect(questionText(unfiled, 'Ok?', '')).toBe(
      'Old lodash (<https://scanner.example.com/findings/41|scanner>)\nRequires a human: Ok?',
    );
  });

  test('shows the bare key when the card has no link', () => {
    expect(questionText({ ...card, url: undefined }, 'Ok?', '')).toStartWith(
      'ENG-123 - Improvement',
    );
  });

  test('escapes the title, the source and the brief', () => {
    const text = questionText(
      { ...card, title: 'Fix <a> & b', source: '<!here>' },
      'Is <@U1> & <!channel> right?',
      '',
    );
    expect(text).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Fix &lt;a&gt; &amp; b (&lt;!here&gt;)\nRequires a human: Is &lt;@U1&gt; &amp; &lt;!channel&gt; right?',
    );
  });
});

describe('questionText for a notice queued before briefs existed', () => {
  test('drops every log and the answer line, and folds the rest onto one line', () => {
    const text = `My change failed.\n\nShould I stop?\n\nThe last lines of lint:\n\`\`\`\nsrc/a.ts: 1 problem\n\`\`\`\n\n${answerWhere}`;
    expect(questionText(card, undefined, text)).toBe(
      `${head}\nRequires a human: My change failed. Should I stop? The last lines of lint:`,
    );
  });

  test('cuts a text over 1000 characters at a word, with an ellipsis', () => {
    const long = Array.from({ length: 300 }, (_, index) => `word${index}`).join(' ');
    const shown = (questionText(card, undefined, long).split('\n')[1] ?? '').slice(
      'Requires a human: '.length,
    );
    expect(shown.endsWith('…')).toBe(true);
    expect(long.startsWith(shown.slice(0, -1))).toBe(true);
  });

  test('takes an empty brief as none', () => {
    expect(questionText(card, ' ', 'Should I stop?')).toBe(
      `${head}\nRequires a human: Should I stop?`,
    );
  });
});

describe('updateText, in the words earlier versions said in a thread', () => {
  const ada = { name: 'Ada Lovelace', email: 'ada@example.com' };

  test('asks again under the question, mentioning whoever answered, with the brief', () => {
    const update: QuestionUpdate = {
      kind: 'asked_again',
      question: `Does that still hold? ${answerWhere}`,
      brief: 'Does that still hold?',
      by: ada,
    };
    expect(updateText(update, 'U0123ABCD')).toBe(
      'Requires a human again (<@U0123ABCD>): Does that still hold?',
    );
  });

  test('names whoever answered by name when Slack does not know them', () => {
    const update: QuestionUpdate = { kind: 'asked_again', question: 'Still?', by: ada };
    expect(updateText(update, undefined)).toBe('Requires a human again (Ada Lovelace): Still?');
  });

  test('asks again naming nobody when nobody Slack knows answered before', () => {
    const update: QuestionUpdate = { kind: 'asked_again', question: 'Still?', by: undefined };
    expect(updateText(update, undefined)).toBe('Requires a human again: Still?');
  });

  test('says who answered, with the answer they chose, and who took it, by name, never by address', () => {
    expect(updateText({ kind: 'answered', by: ada, answer: 'Option A' }, undefined)).toBe(
      'Answered by Ada Lovelace: Option A. Picking it back up.',
    );
    expect(updateText({ kind: 'taken', by: ada }, undefined)).toBe(
      'This has been taken by Ada Lovelace.',
    );
    expect(
      updateText({ kind: 'taken', by: { name: 'grace@example.com', email: undefined } }, undefined),
    ).toBe('This has been taken by grace.');
    expect(updateText({ kind: 'answered', by: { name: ' ', email: undefined } }, undefined)).toBe(
      'Answered by somebody. Picking it back up.',
    );
  });

  test('escapes a name', () => {
    expect(
      updateText({ kind: 'taken', by: { name: 'A <b> & c', email: undefined } }, undefined),
    ).toBe('This has been taken by A &lt;b&gt; &amp; c.');
  });

  test.each([
    ['closed', 'No longer needed. Now closed.'],
    ['cancelled', 'No longer needed. Now cancelled.'],
    ['duplicate', 'No longer needed. Now closed as duplicate.'],
    ['deleted', 'No longer needed. The card was deleted.'],
    ['failed', 'I stopped: the run hit a problem I could not get past.'],
    ['timed_out', 'I stopped: the run ran out of time.'],
  ] as const)('says what became of a question whose run %s', (outcome, text) => {
    expect(updateText({ kind: 'ended', outcome }, undefined)).toBe(text);
  });

  test('says how a run ended by its brief, with no step, code or run link', () => {
    const update = {
      kind: 'ended',
      outcome: 'failed',
      said: 'I stopped at the Ci 1 step. error_stack_helper_failed.',
      link: 'Open run ENG-412 · Ci 1',
      brief:
        'My run stopped on a fault in me, not in this card. A retry from its page picks it up again.',
    } as const;
    expect(updateText(update, undefined)).toBe(update.brief);
  });
});
