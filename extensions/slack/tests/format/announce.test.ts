import { describe, expect, test } from 'bun:test';
import type { MergeRisk, Notice, NoticePull, RepositoryName } from '@edgar/core';
import { announcement } from '../../src/format/announce';

type Announced = Extract<Notice, { readonly kind: 'pulls_ready' | 'review_done' }>;

/**
 * Builds a pull request a notice lists.
 * @param repository The repository, as owner/name.
 * @param number The pull request's number.
 * @returns The pull request.
 */
function pull(repository: RepositoryName, number: number): NoticePull {
  return {
    repository,
    number,
    url: `https://github.com/${repository}/pull/${number}`,
    title: 'unused',
  };
}

const card = {
  id: 'ENG-695',
  url: 'https://tracker.example.com/issue/ENG-695',
  title: 'unused',
  source: 'audit',
};

const moderate: MergeRisk = {
  level: 'moderate',
  reasons: ['Developers might actually want X instead of Y'],
  notices: ['Frontend affected'],
};

const ready: Announced = {
  kind: 'pulls_ready',
  card,
  change: 'security_fix',
  summary: 'Check the payload length before slicing it',
  source: 'audit',
  behalf: { name: 'Ada Lovelace', email: 'ada@example.com' },
  pulls: [pull('octo/example', 7), pull('octo/web', 12)],
  risk: moderate,
};

describe('announcement of pulls ready (A7)', () => {
  test('never links the change, also when the card has no short key, and never shows a tracker id', () => {
    const keyless = {
      ...ready,
      card: { ...card, id: undefined },
      behalf: undefined,
      risk: undefined,
    };
    expect(announcement(keyless, undefined).split('\n')[0]).toBe(
      'Security-fix: Check the payload length before slicing it (audit)',
    );
  });

  test('links the key to the card filed for a finding, and names the source in plain words', () => {
    const filed: Announced = {
      ...ready,
      card: {
        id: 'ENG-700',
        url: 'https://tracker.example.com/issue/ENG-700',
        title: 'unused',
        source: 'scanner',
      },
      source: 'scanner',
      behalf: undefined,
      pulls: [pull('octo/example', 7)],
    };
    expect(announcement(filed, undefined)).toBe(
      [
        '<https://tracker.example.com/issue/ENG-700|ENG-700> - Security-fix: Check the payload length before slicing it (scanner)',
        '• <https://github.com/octo/example/pull/7|PR example/pull/7>',
        'Merge risk - Moderate:',
        '• Developers might actually want X instead of Y',
        '• Frontend affected',
      ].join('\n'),
    );
  });

  test('links the source to the original finding, and leaves a finding-less source plain', () => {
    const base = { ...ready, behalf: undefined, risk: undefined, pulls: [] };
    const found = {
      ...base,
      card: { ...card, finding: 'https://scanner.example.com/findings/41' },
    };
    expect(announcement(found, undefined)).toBe(
      '<https://tracker.example.com/issue/ENG-695|ENG-695> - Security-fix: Check the payload length before slicing it (<https://scanner.example.com/findings/41|audit>)',
    );
    expect(announcement(base, undefined)).toEndWith('slicing it (audit)');
  });

  test('a card with no key shows the summary alone, with a linked source and no card link', () => {
    const unfiled: Announced = {
      ...ready,
      card: {
        id: undefined,
        url: undefined,
        title: 'x',
        source: 'audit',
        finding: 'https://scanner.example.com/findings/41',
      },
      behalf: undefined,
      risk: undefined,
      pulls: [],
    };
    expect(announcement(unfiled, undefined)).toBe(
      'Security-fix: Check the payload length before slicing it (<https://scanner.example.com/findings/41|audit>)',
    );
  });

  test('says who asked, the card and the change, every pull request, and the merge risk', () => {
    expect(announcement(ready, 'U0123ABCD')).toBe(
      [
        '_On behalf of <@U0123ABCD>:_',
        '<https://tracker.example.com/issue/ENG-695|ENG-695> - Security-fix: Check the payload length before slicing it (audit)',
        '• <https://github.com/octo/example/pull/7|PR example/pull/7>',
        '• <https://github.com/octo/web/pull/12|PR web/pull/12>',
        'Merge risk - Moderate:',
        '• Developers might actually want X instead of Y',
        '• Frontend affected',
      ].join('\n'),
    );
  });

  test('names a person Slack does not know in bold, never by address', () => {
    const text = announcement(ready, undefined);
    expect(text.startsWith('_On behalf of *Ada Lovelace*:_\n')).toBe(true);
    expect(text).not.toContain('example.com>:');
    expect(
      announcement({ ...ready, behalf: { name: 'ada@example.com', email: undefined } }, undefined),
    ).toStartWith('_On behalf of *ada*:_\n');
  });

  test('leaves out the request line, the card, the kind and the source when there are none', () => {
    const bare: Announced = {
      ...ready,
      card: undefined,
      change: undefined,
      source: undefined,
      behalf: undefined,
      pulls: [pull('octo/example', 7)],
      risk: undefined,
    };
    expect(announcement(bare, undefined)).toBe(
      'Check the payload length before slicing it\n• <https://github.com/octo/example/pull/7|PR example/pull/7>',
    );
  });

  test.each([
    ['bug_fix', 'Bug-fix'],
    ['improvement', 'Improvement'],
    ['security_fix', 'Security-fix'],
    ['performance_fix', 'Performance-fix'],
  ] as const)('words the change kind %s as %s', (change, word) => {
    const text = announcement({ ...ready, change, behalf: undefined, risk: undefined }, undefined);
    expect(text.split('\n')[0]).toBe(
      `<https://tracker.example.com/issue/ENG-695|ENG-695> - ${word}: Check the payload length before slicing it (audit)`,
    );
  });

  test('lower-cases the source and drops a blank one', () => {
    const shouted = announcement(
      { ...ready, source: ' Audit ', behalf: undefined, risk: undefined },
      undefined,
    );
    const blank = announcement(
      { ...ready, source: '  ', behalf: undefined, risk: undefined },
      undefined,
    );
    expect(shouted.split('\n')[0]).toEndWith('slicing it (audit)');
    expect(blank.split('\n')[0]).toEndWith('slicing it');
  });

  test('escapes the model-written summary, reasons and notices, and the card and source', () => {
    const text = announcement(
      {
        ...ready,
        card: { ...card, id: 'A&B' },
        summary: 'Use <b> & <@U999>',
        source: '<!here>',
        behalf: undefined,
        risk: { level: 'high', reasons: ['a <script> & more'], notices: ['<!channel>'] },
      },
      undefined,
    );
    expect(text).toBe(
      [
        '<https://tracker.example.com/issue/ENG-695|A&amp;B> - Security-fix: Use &lt;b&gt; &amp; &lt;@U999&gt; (&lt;!here&gt;)',
        '• <https://github.com/octo/example/pull/7|PR example/pull/7>',
        '• <https://github.com/octo/web/pull/12|PR web/pull/12>',
        'Merge risk - High:',
        '• a &lt;script&gt; &amp; more',
        '• &lt;!channel&gt;',
      ].join('\n'),
    );
  });

  test('shows the pull request URL itself when it cannot shorten it', () => {
    const odd: NoticePull = { ...pull('octo/example', 7), url: 'https://example.com' };
    const text = announcement(
      { ...ready, pulls: [odd], behalf: undefined, risk: undefined },
      undefined,
    );
    expect(text.split('\n')[1]).toBe('• <https://example.com|https://example.com>');
  });
});

describe('merge risk block', () => {
  /**
   * Renders the risk block of an announcement with the given risk.
   * @param risk The risk.
   * @returns The lines after the pull requests.
   */
  function block(risk: MergeRisk | undefined): string {
    const text = announcement({ ...ready, behalf: undefined, pulls: [], risk }, undefined);
    return text.split('\n').slice(1).join('\n');
  }

  test('leaves out a low risk with no notice, and an unrated one with none', () => {
    expect(block({ level: 'low', reasons: ['tiny'], notices: [] })).toBe('');
    expect(block({ level: undefined, reasons: [], notices: [' ', ''] })).toBe('');
  });

  test('shows a notice under a low risk without its reason, and under no level with a bare header', () => {
    expect(block({ level: 'low', reasons: ['tiny'], notices: ['Frontend affected'] })).toBe(
      'Merge risk - Low:\n• Frontend affected',
    );
    expect(
      block({
        level: undefined,
        reasons: ['x'],
        notices: ['Frontend affected', 'Frontend affected'],
      }),
    ).toBe('Merge risk:\n• Frontend affected');
  });

  test('tidies a reason: one line, no bullet, brackets or full stop of its own', () => {
    expect(
      block({ level: 'high', reasons: ['-   (Breaks the\n  public API.)  '], notices: [] }),
    ).toBe('Merge risk - High:\n• Breaks the public API');
  });

  test('tidies a long reason of spaces and full stops in linear time', () => {
    const started = performance.now();
    const shown = block({
      level: 'high',
      reasons: [`Breaks ${'. \t'.repeat(100_000)}the API . .`],
      notices: [],
    });
    expect(shown.startsWith('Merge risk - High:\n• Breaks . . .')).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('cuts a reason over 220 characters at a word, with an ellipsis', () => {
    const long = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
    const shown = block({ level: 'moderate', reasons: [long], notices: [] }).split('\n')[1] ?? '';
    expect(shown.endsWith('…')).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(2 + 220 + 1);
    expect(long.startsWith(shown.slice(2, -1))).toBe(true);
    expect(long.charAt(shown.length - 3)).toBe(' ');
  });
});

describe('announcement of a review done (A8)', () => {
  const titled: NoticePull = { ...pull('octo/example', 7), title: 'Check the payload length' };

  test('wears the headline of its announcement, then the pull request, the risk and what the review did last', () => {
    const done: Announced = {
      kind: 'review_done',
      card: { ...card, id: 'ENG-12', url: 'https://tracker.example.com/issue/ENG-12' },
      change: 'security_fix',
      source: 'audit',
      summary: 'Performed the requested review and fixes.',
      behalf: { name: 'Ada Lovelace', email: 'ada@example.com' },
      pulls: [titled],
      risk: moderate,
    };
    expect(announcement(done, 'U0123ABCD')).toBe(
      [
        '_On behalf of <@U0123ABCD>:_',
        '<https://tracker.example.com/issue/ENG-12|ENG-12> - Security-fix: Check the payload length (audit)',
        '• <https://github.com/octo/example/pull/7|PR example/pull/7>',
        'Merge risk - Moderate:',
        '• Developers might actually want X instead of Y',
        '• Frontend affected',
        'Performed the requested review and fixes.',
      ].join('\n'),
    );
  });

  test('a notice stored before kinds and sources were kept leads with its pull request title and still says what the review did', () => {
    const done: Announced = {
      kind: 'review_done',
      card: {
        ...card,
        id: 'ENG-12',
        url: 'https://tracker.example.com/issue/ENG-12',
        source: undefined,
      },
      summary:
        'Applied part of the changes asked for in review. Not done: Rename it: it breaks callers.',
      behalf: undefined,
      pulls: [titled],
      risk: undefined,
    };
    expect(announcement(done, undefined)).toBe(
      [
        '<https://tracker.example.com/issue/ENG-12|ENG-12> - Check the payload length',
        '• <https://github.com/octo/example/pull/7|PR example/pull/7>',
        'Applied part of the changes asked for in review. Not done: Rename it: it breaks callers.',
      ].join('\n'),
    );
  });

  test('with no card and no pull request, says the risk and then what the review did, escaped', () => {
    const done: Announced = {
      kind: 'review_done',
      card: undefined,
      summary: '  Changed it as asked & pushed it. ',
      behalf: undefined,
      pulls: [],
      risk: { level: 'moderate', reasons: ['Touches billing'], notices: [] },
    };
    expect(announcement(done, undefined)).toBe(
      'Merge risk - Moderate:\n• Touches billing\nChanged it as asked &amp; pushed it.',
    );
  });
});
