import { describe, expect, test } from 'bun:test';
import { upstreamId, type NoticePull } from '@edgar/core';
import {
  briefOf,
  catchUpQuestion,
  changeOpenedText,
  ciStoppedText,
  declinedNotice,
  declinedText,
  heldBecause,
  heldQuestion,
  heldText,
  holdQuestion,
  openedText,
  ownBrief,
  plain,
  questionNotice,
  ranOf,
  refusedText,
  reviewDoneSummary,
  revisedText,
  unprovedText,
  withEvidence,
} from '../../src/shared/messages';
import { RunInput } from '../../src/shared/state';

const asked = { prompt: 'Should I stop?', brief: 'My change failed; should I stop?' };

const item = {
  upstreamId: upstreamId.parse('00000000-0000-4000-8000-000000000412'),
  url: 'https://linear.app/acme/issue/ENG-412/export-fails',
  title: 'Export fails on an empty list',
};

describe('questionNotice', () => {
  test("names the card by its short key, such as ENG-412, not the tracker's internal id", () => {
    const { notice } = questionNotice({ ...item, key: 'ENG-412' }, 'park', 1, asked);
    expect(notice).toEqual({
      kind: 'question',
      card: { id: 'ENG-412', url: item.url, title: item.title, source: undefined },
      question: 'Should I stop?',
      brief: 'My change failed; should I stop?',
    });
  });

  test("names a card read without a key by its title alone, never the tracker's internal id", () => {
    const { notice } = questionNotice(item, 'park', 1, asked);
    expect(notice).toEqual({
      kind: 'question',
      card: { id: undefined, url: item.url, title: item.title, source: undefined },
      question: 'Should I stop?',
      brief: 'My change failed; should I stop?',
    });
  });
});

describe('declinedNotice', () => {
  const facts = { version: '1', authorId: 'ada', body: '', labels: [], state: 'open' };
  const input = RunInput.parse({ trust: 'team', item: { ...item, ...facts } });
  const choice = 'a person needs to take it from here.';
  const long = `I checked every place, and version 7.5.22 is in none. ${'It holds no packages. '.repeat(12)}`;
  const brief = (reason: string, ask?: string) => {
    const notice = declinedNotice(input, reason, ask);
    return notice.kind === 'declined' ? notice.brief : undefined;
  };

  test('asks for what the person must do, when triage said it and it fits', () => {
    expect(brief(`${long}Move the card.`, 'Name the image on the card.')).toBe(
      `Name the image on the card; ${choice}`,
    );
  });

  test('says a short reason whole', () => {
    expect(brief('Rotate the key.')).toBe(
      `This needs a person, not a code change: Rotate the key; ${choice}`,
    );
  });

  test.each([
    ['triage said nothing more', undefined],
    ['what triage said does not fit', 'a '.repeat(200)],
  ])("says a long reason's last sentence when %s", (_case, ask) => {
    expect(brief(`${long}Please add the image's name to this card.`, ask)).toBe(
      `Please add the image's name to this card; ${choice}`,
    );
  });

  test('never cuts a sentence: one that cannot fit is left to the card', () => {
    expect(brief('word '.repeat(90))).toBe(
      `This card needs a person, not a code change; ${choice}`,
    );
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
    const which = { prompt: 'Which?', brief: 'Which?' };
    const queued = questionNotice(item, 'question', 1, which, [pull]);
    expect(queued.notice).toMatchObject({ kind: 'question', context: { pulls: [pull] } });
    expect(Object.keys(questionNotice(item, 'question', 1, which, []).notice)).not.toContain(
      'context',
    );
  });
});

describe('refusedText', () => {
  test('says why the run stopped, then each log, and asks nothing', () => {
    expect(
      refusedText('These checks did not pass: lint.', [
        { check: 'lint', tail: 'src/a.ts: 1 problem' },
      ]),
    ).toBe(
      'I stopped without a pull request: my change failed the same way twice in a row. These checks did not pass: lint.\n\nThe last lines of lint:\n```\nsrc/a.ts: 1 problem\n```',
    );
    expect(refusedText('The tests fail.', [], 3)).toBe(
      'I stopped without a pull request: I tried 3 times, the most this workspace allows, and my change still fails. The tests fail.',
    );
  });
});

describe('heldBecause', () => {
  test("says the verifier's reason after because, and its question as what to check", () => {
    expect(heldBecause('No check drove the payment path.', 'Should a person test it first')).toBe(
      'because no check drove the payment path. What to check: Should a person test it first?',
    );
    expect(heldBecause('API keys are read from a new place', undefined)).toBe(
      'because API keys are read from a new place.',
    );
  });
});

describe('heldQuestion', () => {
  const link = 'https://example.com/octo/example/pull/7';

  /**
   * The line just above each listed hold in a prompt.
   * @param prompt The prompt.
   * @param hold The hold.
   * @returns That line.
   */
  function headingOf(prompt: string, hold: string): string {
    const lines = prompt.split('\n');
    return lines[lines.indexOf(`- ${hold}`) - 1] ?? '';
  }

  test('lists checks a person must run apart from findings review left open, each under its own words', () => {
    const { prompt } = heldQuestion(
      link,
      { checks: ['Run it on a phone'], open: ['TLS on every database'] },
      { reminder: false, closable: true },
    );
    const checks = headingOf(prompt, 'Run it on a phone');
    const open = headingOf(prompt, 'TLS on every database');
    expect(checks).not.toBe(open);
    expect(checks).toContain('only a person can run');
    expect(open).toContain('left open');
    expect(prompt).not.toContain('cannot check');
  });

  test('names only the kinds that hold the draft', () => {
    const { prompt } = heldQuestion(
      link,
      { checks: [], open: ['TLS on every database'] },
      { reminder: true, closable: true },
    );
    expect(prompt).not.toContain('only a person can run');
    expect(headingOf(prompt, 'TLS on every database')).toContain('left open');
  });
});

describe('model text in a message', () => {
  test('starts a model reason with a capital, as its own sentence', () => {
    expect(declinedText('plan', 'the fix belongs in the vendor SDK')).toBe(
      "I looked into this and won't change any code. The fix belongs in the vendor SDK.",
    );
  });
});

describe('openedText', () => {
  const ran = { text: 'My checks ran on this change: unit passed.', any: true };
  const none = { text: 'No check of mine ran on this change: the project lists none.', any: false };

  test('quotes the lines a check failing on the base commit too fails with there', () => {
    const checks = [
      { name: 'unit', verdict: 'passed' },
      {
        name: 'suites',
        verdict: 'failed',
        failsOnBase: true,
        baseLines: '`FAILED 1 of 12 suites`',
      },
    ] as const;
    const facts = {
      verify: { checks },
      project: { checks: [{}] },
      proof: 'not_a_bug',
      test: null,
    } as const;
    expect(openedText('link', ranOf(facts), 'passed', undefined)).toBe(
      'I opened a pull request for this: link. My checks ran on this change: unit passed; suites failed, and fails the same way on the base commit. On the base commit, suites prints `FAILED 1 of 12 suites`. CI passed. It needs a review and a merge.',
    );
  });

  test('quotes the base lines in the one comment of a change across repositories too', () => {
    const lines = [
      { repository: 'acme/api', stands: 'acme/api#1' },
      { repository: 'acme/web', stands: 'acme/web#2' },
    ];
    const ran = { text: 'My checks ran on this change: unit passed.', any: true };
    expect(
      changeOpenedText(
        lines,
        [],
        [],
        { ...ran, onBase: 'On the base commit, unit prints `x`.' },
        'passed',
        undefined,
      ),
    ).toContain(
      'In acme/api: My checks ran on this change: unit passed. On the base commit, unit prints `x`. CI passed.',
    );
  });

  test('names whose request the card is, by name, when a person asked for it', () => {
    expect(openedText('[acme/web#7](https://example.com/7)', ran, 'none', 'Ada Lovelace')).toBe(
      'I opened a pull request for this on behalf of Ada Lovelace: [acme/web#7](https://example.com/7). My checks ran on this change: unit passed. This repository has no CI. It needs a review and a merge.',
    );
  });

  test('says nothing tested a change no check ran on in a repository with no CI', () => {
    expect(openedText('link', none, 'none', undefined)).toBe(
      'I opened a pull request for this: link. No check of mine ran on this change: the project lists none. This repository has no CI, so nothing has tested it. It needs a review and a merge.',
    );
  });

  test('says no tests ran in CI when every CI check skipped', () => {
    expect(openedText('link', ran, 'unran', undefined)).toBe(
      'I opened a pull request for this: link. My checks ran on this change: unit passed. No tests ran in CI: every check skipped. It needs a review and a merge.',
    );
  });

  test('names a person known only by address by the part before the @, and nobody for a blank name', () => {
    expect(openedText('link', ran, 'none', 'ada@example.com')).toStartWith(
      'I opened a pull request for this on behalf of ada: link.',
    );
    expect(openedText('link', ran, 'none', ' ')).toStartWith(
      'I opened a pull request for this: link.',
    );
  });

  test('points to the images of the change at the top of the pull request when the run kept some', () => {
    expect(openedText('link', ran, 'passed', undefined, 2)).toBe(
      'I opened a pull request for this: link. My checks ran on this change: unit passed. CI passed. It shows 2 images of the change at the top. It needs a review and a merge.',
    );
    expect(openedText('link', ran, 'passed', undefined, 1)).toContain(
      'It shows 1 image of the change at the top.',
    );
    expect(openedText('link', ran, 'passed', undefined, 0)).not.toContain('image');
  });

  test('says what CI said once it decided, never that it is still running', () => {
    expect(openedText('link', ran, 'passed', undefined)).toContain('CI passed.');
    expect(openedText('link', ran, 'shown', undefined)).toContain(
      'The pull request shows where its CI stands.',
    );
    expect(
      (['passed', 'shown', 'none'] as const).map((ci) => openedText('link', ran, ci, undefined)),
    ).not.toContainEqual(expect.stringContaining('CI is running'));
  });
});

describe('ranOf', () => {
  const facts = {
    verify: { checks: [{ name: 'unit', verdict: 'passed' }] },
    project: { checks: [{}] },
    proof: 'not_a_bug',
    test: null,
  } as const;

  test('names each check that ran with its verdict, and the base result of a check failing there too', () => {
    const checks = [
      { name: 'unit', verdict: 'passed' },
      { name: 'lint', verdict: 'failed', failsOnBase: true },
    ] as const;
    expect(ranOf({ ...facts, verify: { checks } })).toEqual({
      text: 'My checks ran on this change: unit passed; lint failed, and fails the same way on the base commit.',
      any: true,
      onBase: '',
    });
  });

  test.each([
    [[], 'the project lists none'],
    [[{}], "none of the project's checks covers the paths it changes"],
  ])('says why no check ran', (checks, why) => {
    expect(ranOf({ ...facts, verify: { checks: [] }, project: { checks } })).toEqual({
      text: `No check of mine ran on this change: ${why}.`,
      any: false,
      onBase: '',
    });
  });

  test('adds the test written for the fault when it failed on the base commit', () => {
    expect(ranOf({ ...facts, proof: 'fails_on_base', test: { name: 'button' } }).text).toBe(
      'My checks ran on this change: unit passed. The test written for the fault, button, failed on the base commit, as it must.',
    );
  });
});

describe('ranOf with a check that could not run', () => {
  const facts = { project: { checks: [{}] }, proof: 'not_a_bug', test: null } as const;

  test('never says a check that could not run ran, and counts it as no check that ran', () => {
    const checks = [{ name: 'lint', verdict: 'unavailable', advisory: true }] as const;
    expect(ranOf({ ...facts, verify: { checks } })).toEqual({
      text: 'No check of mine ran on this change: lint, advisory, so it does not block the change, could not run.',
      any: false,
      onBase: '',
    });
  });

  test('names the checks that ran apart from one that could not', () => {
    const checks = [
      { name: 'unit', verdict: 'passed' },
      { name: 'e2e', verdict: 'unavailable' },
    ] as const;
    expect(ranOf({ ...facts, verify: { checks } }).text).toBe(
      'My checks ran on this change: unit passed. E2e could not run.',
    );
  });

  test('says a head pushed with none of my checks run on it had none', () => {
    expect(ranOf({ ...facts, verify: { checks: [] }, unchecked: true }).text).toBe(
      'No check of mine ran on this change: the head was pushed with no check of mine run on it.',
    );
  });
});

describe('revisedText', () => {
  const said = {
    done: [{ change: 'Moved the delay into a named constant' }],
    answered: [],
    refused: [{ point: 'Rename the module', reason: 'Renaming it would break two callers' }],
    noticed: [],
  };

  test('a pushed revision my checks proved nothing about says so', () => {
    const head = revisedText(said, {
      kind: 'pushed',
      link: 'the link',
      held: { upheld: [], untested: [], stopped: false },
      standing: 'draft',
      unproved: true,
    }).split('\n')[0];
    expect(head).toContain(unprovedText);
  });

  test('lists the changes as done once pushed, with what the verifier held for a person', () => {
    expect(
      revisedText(said, {
        kind: 'pushed',
        link: 'the link',
        held: { upheld: [], untested: ['The new constant'], stopped: false },
        standing: 'draft',
      }),
    ).toBe(
      [
        'I pushed the change to the link. My verifier held it for a person to check before the merge, since nothing proved this: The new constant. The pull request stays a draft until the checks on that commit pass and I decide again on it.',
        '',
        'Done:',
        '- Moved the delay into a named constant.',
        '',
        'Not done:',
        '- Rename the module: Renaming it would break two callers.',
      ].join('\n'),
    );
  });

  test.each([
    ['nothing to push', { kind: 'unchanged' } as const, 'I made no change to the code.'],
    [
      'failing checks, with those that fail on the base commit apart',
      { kind: 'failed', checks: ['unit'], onBase: ['lint'] } as const,
      'I made the change but did not push it, because these checks did not pass: unit. lint also fail on the base commit, so they did not count against it.',
    ],
    [
      'a refusal that is not a check',
      {
        kind: 'refused',
        reason: 'The change touches paths the project marks protected: a.ts.',
      } as const,
      'I did not push my edits: The change touches paths the project marks protected: a.ts.',
    ],
    [
      'a question the reviser still had',
      { kind: 'asked', question: 'Which delay' } as const,
      'I did not push my edits: I still had a question: Which delay.',
    ],
  ])('lists nothing as done when nothing was pushed: %s', (_name, outcome, head) => {
    expect(revisedText(said, outcome)).toBe(
      [
        head,
        '',
        'Not done:',
        '- Moved the delay into a named constant, not pushed.',
        '- Rename the module: Renaming it would break two callers.',
      ].join('\n'),
    );
  });
});

describe('reviewDoneSummary', () => {
  test('says the changes asked for in review were applied, never that EDGAR performed a requested review, and names each point not done and why the push is held', () => {
    const held = {
      upheld: ['Double submit (a.ts)'],
      untested: ['The new constant'],
      stopped: false,
    };
    expect(reviewDoneSummary(['Rename the module: it breaks callers'], held)).toBe(
      'Applied part of the changes asked for in review. Not done: Rename the module: it breaks callers. It is held for a person to check before the merge, since my review still upholds: Double submit (a.ts). My verifier also held it, since nothing proved this: The new constant.',
    );
    expect(reviewDoneSummary([], { upheld: [], untested: [], stopped: false })).toBe(
      'Applied the changes asked for in review.',
    );
    expect(reviewDoneSummary([], { upheld: [], untested: [], stopped: true })).toBe(
      'Applied the changes asked for in review. It is held for a person to check before the merge, since my review stopped short of clean.',
    );
  });
});

describe('heldText', () => {
  test.each([
    ['opened', 'I opened my pull request the link as a draft because'],
    ['kept', 'My pull request the link stays a draft after the latest push because'],
    ['ready', 'My pull request the link should be a draft because'],
  ] as const)('says how a held pull request stands: %s', (how, start) => {
    expect(heldText('the link', 'No check ran', undefined, how)).toStartWith(start);
  });

  test('says plainly that a draft is not ready for review, after what to check', () => {
    expect(heldText('the link', 'No check ran', 'Is the retry safe?', 'opened')).toBe(
      'I opened my pull request the link as a draft because no check ran. What to check: Is the retry safe? It is a draft, not ready for review.',
    );
    expect(heldText('the link', 'No check ran', undefined, 'kept')).toEndWith(
      'It is a draft, not ready for review.',
    );
  });
});

describe('ciStoppedText', () => {
  test('says a draft no check proved is not ready for review', () => {
    expect(
      ciStoppedText('the link', { reason: 'unproved', checks: [] }, 'My checks ran lint.'),
    ).toBe(
      'I left my pull request the link as a draft: my checks proved nothing about it, since each one that ran fails on the base commit too or is advisory, or none ran while its CI fails only where the base commit fails too. My checks ran lint. It is a draft, not ready for review.',
    );
  });

  test('says plainly that a draft CI could not vouch for is not ready for review', () => {
    const unverified = { reason: 'unverified', checks: [] } as const;
    const timedOut = { reason: 'timed_out', checks: ['build'] } as const;
    expect(ciStoppedText('the link', unverified, 'No check of mine ran.')).toBe(
      'I left my pull request the link as a draft: this repository has no CI, so nothing has tested it. No check of mine ran. It is a draft, not ready for review.',
    );
    expect(ciStoppedText('the link', timedOut, '')).toEndWith(
      '(still waiting on build). It is a draft, not ready for review.',
    );
  });
});

describe('the brief a chat channel shows', () => {
  test('joins what happened and the choice into one sentence that ends in a question mark', () => {
    expect(briefOf('Should I try once more, or stop?', 'CI still fails.')).toBe(
      'CI still fails; should I try once more, or stop?',
    );
  });

  test('takes the first account that fits, and the choice alone when none does, never cutting it', () => {
    const long = 'x'.repeat(300);
    expect(briefOf('Should I stop?', long, 'It failed')).toBe('It failed; should I stop?');
    expect(briefOf('Should I stop?', long)).toBe('Should I stop?');
  });

  test("keeps a model's own question only when it is one line that fits and asks", () => {
    expect(ownBrief('  Keep the\nquery string? ', 'Fallback?')).toBe('Keep the query string?');
    expect(ownBrief('Keep the query string.', 'Fallback?')).toBe('Fallback?');
    expect(ownBrief(`${'y'.repeat(240)}?`, 'Fallback?')).toBe('Fallback?');
  });

  test("a held change asks the verifier's question, or names the risk when it fits", () => {
    expect(holdQuestion('It touches billing', 'Is a refund ever negative?').brief).toBe(
      'Is a refund ever negative?',
    );
    expect(holdQuestion('It touches billing').brief).toBe(
      'Before opening a pull request, I found a risk a person should judge: It touches billing; should I open the pull request anyway, or stop?',
    );
  });

  test('a catch-up names the base branch but no link, since the channel shows the card', () => {
    const question = catchUpQuestion(
      '[acme/web#13](https://github.com/acme/web/pull/13)',
      'main',
      'x',
    );
    expect(question.brief).toBe(
      'My pull request conflicts with main, and I could not merge main into it twice; should I try once more, or stop?',
    );
    expect(question.prompt).toContain('acme/web#13');
  });
});

describe('withEvidence', () => {
  const asking = holdQuestion('It touches billing');
  const shown = { mount: 'screens', section: 'Screens', files: ['a.png'] };

  test('a question with no evidence stays as it was', () => {
    expect(withEvidence(asking)).toEqual(asking);
    expect(withEvidence(asking, [{ mount: 'notes', section: 'Read it.', files: [] }])).toEqual(
      asking,
    );
  });

  test('says what there is to see before where to answer, and leaves the brief alone', () => {
    const asked = withEvidence(asking, [
      shown,
      { ...shown, mount: 'more', files: ['b.png', 'c.png'] },
    ]);
    const [question, where] = asked.prompt.split(
      "The run's page has 3 files that show the change. ",
    );
    expect(`${question}${where}`).toBe(asking.prompt);
    expect(where).not.toBe('');
    expect(asked.brief).toBe(asking.brief);
  });

  test('names every provider that gave none in one sentence, cut so the question stays short', () => {
    const many = Array.from({ length: 32 }, (_, index) => ({
      mount: `${index}-${'m'.repeat(60)}`,
      failure: 'error_evidence_late',
    }));
    const [first, second] = many;
    if (first === undefined || second === undefined) throw new Error('the list is empty');
    expect(withEvidence(asking, [first, second]).prompt).toContain(
      `The evidence from ${first.mount}, ${second.mount} could not be collected. `,
    );
    expect(withEvidence(asking, many).prompt.length - asking.prompt.length).toBeLessThan(260);
  });
});

describe('plain', () => {
  test('keeps a code span the model wrote, and leaves mentions, links and markup inside and outside it inert', () => {
    expect(plain('Pass `request.orgId` to `accountBalance(db, id)`, as @alice asked.')).toBe(
      'Pass `request.orgId` to `accountBalance(db, id)`, as `@alice` asked.',
    );
    expect(plain('Read [the docs](https://example.com) and `@bob` *now*.')).toBe(
      'Read \\[the docs\\](https://example.com) and `@bob` \\*now\\*.',
    );
  });

  test('escapes a backtick with no partner, and an empty pair, so neither opens a code span', () => {
    expect(plain('A lone ` mark')).toBe('A lone \\` mark');
    expect(plain('Empty `` pair')).toBe('Empty \\`\\` pair');
  });
});
