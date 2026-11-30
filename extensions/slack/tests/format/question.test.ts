import { describe, expect, test } from 'bun:test';
import { answerWhere, type NoticeCard, type NoticePull, type QuestionUpdate } from '@edgar/core';
import { declinedText, questionText, updateText } from '../../src/format/question';

const card: NoticeCard = {
  id: 'ENG-123',
  url: 'https://tracker.example.com/issue/ENG-123',
  title: 'Improvement: tidy the export (audit)',
  source: 'audit',
};

describe('declinedText', () => {
  test('heads with the card, says in bold that a person must act, and quotes the reason, escaped', () => {
    expect(declinedText(card, ' Add a justification for <the> merge & close it ')).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Improvement: tidy the export (audit)\n*Needs a person, not code.*\n>Add a justification for &lt;the&gt; merge &amp; close it',
    );
  });

  test('quotes every paragraph of a long reason', () => {
    const text = declinedText(card, 'The merge already happened.\n\nSomeone must write down why.');
    expect(text.split('\n').slice(-2)).toEqual([
      '>The merge already happened.',
      '>Someone must write down why.',
    ]);
  });
});

describe('a card filed for a finding', () => {
  test('links its source to the finding', () => {
    const filed: NoticeCard = {
      id: 'ENG-700',
      url: 'https://tracker.example.com/issue/ENG-700',
      title: 'Old lodash',
      source: 'scanner',
      sourceUrl: 'https://scanner.example.com/findings/41',
    };
    expect(questionText(filed, 'Ok?').split('\n')[0]).toBe(
      '<https://tracker.example.com/issue/ENG-700|ENG-700> - Old lodash (<https://scanner.example.com/findings/41|scanner>)',
    );
  });
});

describe('a card with no short key', () => {
  test('links its title, never a tracker id', () => {
    const vanta = {
      id: undefined,
      url: 'https://app.example.com/tests/code-review',
      title: 'Vanta test failing: code changes approved',
      source: undefined,
    };
    expect(questionText(vanta, 'Ok?')).toBe(
      '<https://app.example.com/tests/code-review|Vanta test failing: code changes approved>\n*Requires a human:* Ok?',
    );
  });
});

describe('questionText (Q1)', () => {
  test('links the card, names its title once with its source, and asks the question', () => {
    expect(questionText(card, 'May this be marked a false positive?')).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Improvement: tidy the export (audit)\n*Requires a human:* May this be marked a false positive?',
    );
  });

  test('adds the source when the title does not end with it, and nothing when there is none', () => {
    const renamed = { ...card, title: 'Improvement: tidy the export' };
    expect(questionText(renamed, 'Ok?').split('\n')[0]).toEndWith('tidy the export (audit)');
    expect(questionText({ ...renamed, source: undefined }, 'Ok?').split('\n')[0]).toEndWith(
      'tidy the export',
    );
  });

  test('shows the bare id when the card has no link', () => {
    expect(questionText({ ...card, url: undefined }, 'Ok?')).toStartWith('ENG-123 - Improvement');
  });

  test('escapes the title, the source and the model-written question', () => {
    const text = questionText(
      { ...card, title: 'Fix <a> & b', source: '<!here>' },
      'Is <@U1> & <!channel> right?',
    );
    expect(text).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Fix &lt;a&gt; &amp; b (&lt;!here&gt;)\n*Requires a human:* Is &lt;@U1&gt; &amp; &lt;!channel&gt; right?',
    );
  });

  test('shows a long question whole, with its question mark and where to answer', () => {
    const question = `I tried 3 times and my change still fails the same checks: ${'the build cannot find the module it needs, '.repeat(3).trim()} Should I try one more round, or stop? Reply on the card, or answer in EDGAR's web app.`;
    const asked = (questionText(card, question).split('\n')[1] ?? '').slice(
      '*Requires a human:* '.length,
    );
    expect(question.length).toBeGreaterThan(240);
    expect(asked).toBe(question);
  });

  test('cuts a question over 1000 characters at a word, with an ellipsis', () => {
    const long = Array.from({ length: 300 }, (_, index) => `word${index}`).join(' ');
    const asked = (questionText(card, long).split('\n')[1] ?? '').slice(
      '*Requires a human:* '.length,
    );
    expect(asked.endsWith('…')).toBe(true);
    expect(asked.length).toBeLessThanOrEqual(1001);
    expect(long.startsWith(asked.slice(0, -1))).toBe(true);
  });
});

describe('questionText code blocks', () => {
  const card = {
    id: 'ENG-7',
    url: 'https://tracker.example.com/issue/ENG-7',
    title: 'Export fails',
    source: undefined,
  };
  const long = `label "ubuntu-99" is unknown. available labels are ${Array.from({ length: 60 }, (_, index) => `"runner-${index}"`).join(', ')}`;
  const question = [
    'My change failed the same way twice in a row. These checks did not pass: workflows (failed). Should I try one more round, or stop?',
    '',
    'The last lines of workflows:',
    '```',
    ...Array.from({ length: 12 }, (_, index) => `line ${index + 1}`),
    '    |',
    '288 |     runs-on: ubuntu-99',
    long,
    '```',
  ].join('\n');

  test('keeps a log as one closed code block: its last lines, each long line cut, the dropped lines marked', () => {
    const text = questionText(card, question);
    const blocks = [...text.matchAll(/```\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? '');
    expect(text.split('```').length).toBe(3);
    expect(blocks).toHaveLength(1);
    const lines = (blocks[0] ?? '').split('\n');
    expect(lines[0]).toBe('…');
    expect(lines.slice(1)).toHaveLength(8);
    expect(lines.at(-2)).toBe('288 |     runs-on: ubuntu-99');
    expect(lines.every((line) => line.length <= 121)).toBe(true);
    expect(lines.at(-1)?.endsWith('…')).toBe(true);
    expect(text).toContain('*Requires a human:* My change failed the same way twice in a row.');
    expect(text).toContain('\nThe last lines of workflows:\n```');
  });

  test('keeps a short log whole and a question with no log as it is', () => {
    const short = 'Should I stop?\n\nThe last lines of lint:\n```\nsrc/a.ts: 1 problem\n```';
    expect(questionText(card, short)).toBe(
      '<https://tracker.example.com/issue/ENG-7|ENG-7> - Export fails\n*Requires a human:* Should I stop?\nThe last lines of lint:\n```\nsrc/a.ts: 1 problem\n```',
    );
  });
});

describe('updateText (Q3-Q6)', () => {
  const ada = { name: 'Ada Lovelace', email: 'ada@example.com' };

  test('asks again under the question, mentioning whoever answered (Q3)', () => {
    const update: QuestionUpdate = {
      kind: 'asked_again',
      question: 'Does that still hold?',
      by: ada,
    };
    expect(updateText(update, 'U0123ABCD')).toBe(
      '*Requires a human again* (<@U0123ABCD>): Does that still hold?',
    );
  });

  test('names whoever answered by name when Slack does not know them', () => {
    const update: QuestionUpdate = { kind: 'asked_again', question: 'Still?', by: ada };
    expect(updateText(update, undefined)).toBe('*Requires a human again* (Ada Lovelace): Still?');
  });

  test('says nothing when nobody Slack knows can be asked again', () => {
    const update: QuestionUpdate = { kind: 'asked_again', question: 'Still?', by: undefined };
    expect(updateText(update, undefined)).toBeUndefined();
  });

  test('says who answered (Q4), and who took it (Q5), by name never address', () => {
    expect(updateText({ kind: 'answered', by: ada }, undefined)).toBe(
      'It was taken by Ada Lovelace.',
    );
    expect(
      updateText({ kind: 'answered', by: ada, answer: 'Use the <b> & keep it' }, undefined),
    ).toBe('It was taken by Ada Lovelace: Use the &lt;b&gt; &amp; keep it');
    expect(updateText({ kind: 'taken', by: ada }, undefined)).toBe('It was taken by Ada Lovelace.');
    expect(
      updateText({ kind: 'taken', by: { name: 'grace@example.com', email: undefined } }, undefined),
    ).toBe('It was taken by grace.');
    expect(updateText({ kind: 'answered', by: { name: ' ', email: undefined } }, undefined)).toBe(
      'It was taken by somebody.',
    );
  });

  test('tags who answered (Q4) and who took it (Q5) when Slack knows them', () => {
    expect(updateText({ kind: 'answered', by: ada, answer: 'Option A' }, 'U0123ABCD')).toBe(
      'It was taken by <@U0123ABCD>: Option A',
    );
    expect(updateText({ kind: 'taken', by: ada }, 'U0123ABCD')).toBe(
      'It was taken by <@U0123ABCD>.',
    );
  });

  test('escapes a name', () => {
    expect(
      updateText({ kind: 'taken', by: { name: 'A <b> & c', email: undefined } }, undefined),
    ).toBe('It was taken by A &lt;b&gt; &amp; c.');
  });

  test.each([
    ['closed', 'No longer needed. Now closed.'],
    ['cancelled', 'No longer needed. Now cancelled.'],
    ['duplicate', 'No longer needed. Now closed as duplicate.'],
    ['deleted', 'No longer needed. The card was deleted.'],
  ] as const)('says a question whose card was %s is no longer needed (Q6)', (outcome, text) => {
    expect(updateText({ kind: 'ended', outcome }, undefined)).toBe(text);
  });

  test.each([
    ['failed', 'I stopped: the run hit a problem I could not get past.'],
    ['timed_out', 'I stopped: the run ran out of time.'],
  ] as const)('says in the thread that a run that %s stopped', (outcome, text) => {
    expect(updateText({ kind: 'ended', outcome }, undefined)).toBe(text);
  });

  test('says where a run stopped and why, and links its page by the card and step, never by its id', () => {
    const run = 'https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412';
    const update = {
      kind: 'ended',
      outcome: 'failed',
      said: 'I stopped at the Triage step. The program claude could not be checked.',
      link: 'Open run ENG-412 · Triage',
    } as const;
    expect(updateText(update, undefined, run)).toBe(
      `I stopped at the Triage step. The program claude could not be checked.\n<${run}|Open run ENG-412 · Triage>`,
    );
    expect(updateText(update, undefined)).toBe(
      'I stopped at the Triage step. The program claude could not be checked.',
    );
  });
});

describe('questionText with the run known (Q1)', () => {
  const run = 'https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412';
  const pull: NoticePull = {
    repository: 'acme/web',
    number: 13,
    url: 'https://github.com/acme/web/pull/13',
    title: 'unused',
  };

  test('lists each open pull request after the question, one bullet each', () => {
    expect(
      questionText(card, 'Ok?', {
        pulls: [pull, { ...pull, number: 14, url: 'https://github.com/acme/web/pull/14' }],
      }),
    ).toBe(
      '<https://tracker.example.com/issue/ENG-123|ENG-123> - Improvement: tidy the export (audit)\n*Requires a human:* Ok?\n• <https://github.com/acme/web/pull/13|acme/web#13>\n• <https://github.com/acme/web/pull/14|acme/web#14>',
    );
  });

  test("links where to answer to the run's page, and keeps it plain when the page is unknown", () => {
    const question = `Should I stop? ${answerWhere}`;
    expect(questionText(card, question, { run }).split('\n')[1]).toBe(
      `*Requires a human:* Should I stop? Reply on the card, or <${run}|answer in EDGAR's web app>.`,
    );
    expect(questionText(card, question, {}).split('\n')[1]).toBe(
      `*Requires a human:* Should I stop? ${answerWhere}`,
    );
  });

  test('links where to answer when a question is asked again (Q3)', () => {
    const update: QuestionUpdate = {
      kind: 'asked_again',
      question: `Still? ${answerWhere}`,
      by: undefined,
    };
    expect(updateText(update, 'U0123ABCD', run)).toBe(
      `*Requires a human again* (<@U0123ABCD>): Still? Reply on the card, or <${run}|answer in EDGAR's web app>.`,
    );
  });
});
