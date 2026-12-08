import { untrusted } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  evidenceLines,
  pullText,
  pullTitle,
  reviewComment,
  type BodyInput,
} from '../../src/card/body';
import type { RoundFacts } from '../../src/verdicts/review';

const doubleSubmit = { id: 'f1', path: 'src/button.ts', summary: 'Double submit on Enter.' };
const styling = { id: 'f2', path: 'src/button.css', summary: 'The colour is off.' };

/**
 * Builds one review round with defaults for what a case does not care about.
 * @param round The round number.
 * @param facts The facts that differ from the defaults.
 * @returns The round's facts.
 */
function round(round: number, facts: Partial<RoundFacts> = {}): RoundFacts {
  return {
    round,
    changedPaths: ['src/button.ts', 'tests/button.test.ts'],
    diffLines: 20,
    fingerprint: { kind: 'computed', value: `tree-${round}` },
    upheld: [],
    dropped: [],
    reReviewed: true,
    unreviewed: null,
    ...facts,
  };
}

const input: BodyInput = {
  plan: {
    title: 'Stop the button from submitting twice',
    type: 'bug-fix',
    paths: ['src/button.ts', 'src/form.ts'],
    tests: ['the button submits once'],
    risk: 'low',
    riskReason: "Only the button's click handler changes",
    summary:
      'Stop the button from submitting twice.\n\nThe handler now ignores a second click while a request is in flight.',
  },
  cardTitle: untrusted('The save button submits the form twice'),
  verify: {
    verdict: 'passed',
    checks: [{ name: 'test', verdict: 'passed', exitCode: 0, problem: undefined }],
  },
  ci: { kind: 'running' },
  ran: { text: 'My checks ran on this change: test passed.', any: true },
  test: { name: 'test' },
  proof: 'fails_on_base',
  rounds: [
    round(1, {
      upheld: [doubleSubmit],
      dropped: [{ finding: styling, reason: 'Not reproduced.' }],
    }),
    round(2),
  ],
  untested: [],
  closes: null,
  alsoFixes: [],
  largeDiffLines: 200,
  notes: null,
  proofSkipped: null,
  cause: 'The handler sends a request on every click.',
  vetting: { risk: 'low', riskReason: "Only the button's click handler changes" },
  card: undefined,
  parts: [],
  evidence: [],
  publicAddress: null,
  reviewOff: false,
  decisions: [],
  held: null,
  left: null,
};

const rendered = [
  'Bug-fix',
  '',
  'Stop the button from submitting twice.',
  '',
  '<details>',
  '<summary>Code review - 2 rounds: 1 fixed, 1 dropped</summary>',
  '',
  '2 review rounds: 1 finding upheld, 1 fixed, 1 dropped.',
  '',
  'Fixed after review:',
  '- `src/button.ts`: Double submit on Enter.',
  '',
  'Dropped by a second reading, reason not recorded:',
  '- `src/button.css`: The colour is off.',
  '',
  '</details>',
  '',
  '<details>',
  '<summary>Verified - 2 things</summary>',
  '',
  '- **The fault was reproduced before the change, and is gone after it.**',
  '- **test** passed',
  '',
  '</details>',
  '',
  '<details>',
  '<summary>More details</summary>',
  '',
  '**Why.** This change answers the request `The save button submits the form twice`.',
  '',
  '**Cause.** The handler sends a request on every click.',
  '',
  '**What changed.** The handler now ignores a second click while a request is in flight.',
  '',
  '- `src/button.ts`',
  '- `tests/button.test.ts`',
  '',
  '**How it was checked.** My checks ran on this change: test passed.',
  '',
  "Edgar marks this pull request ready for review only after the repository's CI passes.",
  '',
  "**Risk.** Low: Only the button's click handler changes.",
  '',
  '**What a reviewer should look at.**',
  '',
  '- The new test: the button submits once',
  '',
  '</details>',
].join('\n');

const opening = [
  '[ABC-123](https://tracker.example.com/issue/ABC-123/save) (Bug-fix)',
  '',
  'Stop the button from submitting twice.',
  '',
  '<details>',
  '<summary>Code review - 2 rounds: 1 fixed, 1 dropped</summary>',
  '',
  '2 review rounds: 1 finding upheld, 1 fixed, 1 dropped.',
  '',
  'Fixed after review:',
  '- `src/button.ts`: Double submit on Enter.',
  '',
  'Dropped by a second reading, reason not recorded:',
  '- `src/button.css`: The colour is off.',
  '',
  '</details>',
  '',
  '<details>',
  '<summary>Verified - 2 things</summary>',
  '',
  '- **The fault was reproduced before the change, and is gone after it.**',
  '- **test** passed',
  '',
  '</details>',
  '',
  '<details>',
  '<summary>Not verified - 1 thing</summary>',
  '',
  '- **The retry after a timeout.**',
  '  No test makes the request time out.',
  '',
  '</details>',
  '',
  '<details>',
  '<summary>More details</summary>',
  '',
].join('\n');

describe('the large-change notice', () => {
  test('sits right before what changed when the last diff is over the limit', () => {
    const { body } = pullText({ ...input, rounds: [round(1), round(2, { diffLines: 201 })] });
    expect(body).toContain(
      '**Large change.** 201 lines across 2 files. Read it in parts.\n\n**What changed.**',
    );
  });

  test('counts one changed file as one file', () => {
    const rounds = [round(1, { diffLines: 900, changedPaths: ['src/button.ts'] })];
    expect(pullText({ ...input, rounds }).body).toContain('900 lines across 1 file. Read');
  });

  test('is absent at or below the limit', () => {
    for (const diffLines of [20, 200])
      expect(pullText({ ...input, rounds: [round(1, { diffLines })] }).body).not.toContain(
        'Large change',
      );
  });

  test('is absent when the limit is 0', () => {
    const rounds = [round(1, { diffLines: 5000 })];
    expect(pullText({ ...input, rounds, largeDiffLines: 0 }).body).not.toContain('Large change');
  });
});

describe('pullText', () => {
  test('renders the kind of change, the gist, then folds with the checks, why, the files changed once, the review, the risk and the tests', () => {
    expect(pullText(input)).toEqual({
      title: 'Stop the button from submitting twice',
      body: rendered,
    });
  });

  test('lists what the verifier found untested in the Not verified fold, before the details, and leaves the fold out when empty', () => {
    const untested = [
      { what: 'The retry after a timeout', why: 'No test makes the request time out' },
    ];
    const { body } = pullText({ ...input, untested });
    expect(body).toContain(
      '<summary>Not verified - 1 thing</summary>\n\n- **The retry after a timeout.**\n  No test makes the request time out.\n\n</details>\n\n<details>\n<summary>More details</summary>',
    );
    expect(pullText(input).body).not.toContain('Not verified');
    expect(pullText(input).body).not.toContain('Notes from the implementer');
  });

  test('lists each check a person must run under its own heading, in the open, after why it stays a draft, and leaves it out when there is none', () => {
    const personChecks = ['No live run against a real database server (src/store.ts)'];
    const { body } = pullText({ ...input, vetting: { ...input.vetting, personChecks } });
    expect(body).toContain(
      'Stop the button from submitting twice.\n\n**Checks a person must run.**\n\n- No live run against a real database server (src/store.ts)\n\n',
    );
    expect(pullText(input).body).not.toContain('Checks a person must run');
  });

  test('lists each choice between behaviours Edgar decided itself, with why, under its own heading', () => {
    const decisions = [
      { what: 'Refuse writes while a test layer is up', why: 'It keeps visitor data safe.' },
    ];
    const { body } = pullText({ ...input, vetting: { ...input.vetting, decisions } });
    expect(body).toContain(
      '**Decisions EDGAR made.**\n\n- Refuse writes while a test layer is up: It keeps visitor data safe.\n\n',
    );
    expect(pullText(input).body).not.toContain('Decisions EDGAR made');
  });

  test('lists the files the last round changed, never the planned paths', () => {
    const { body } = pullText(input);
    expect(body).not.toContain('src/form.ts');
    expect(body.split('`src/button.ts`').length - 1).toBe(2);
  });

  test('says no test failed before the change when there was no base proof, with the reason when given', () => {
    const sentence = 'No test was shown to fail before the change';
    expect(pullText(input).body).not.toContain(sentence);
    expect(pullText({ ...input, proof: 'not_a_bug' }).body).toContain(
      `- **${sentence}.**\n\n</details>`,
    );
    expect(
      pullText({ ...input, proof: 'not_a_bug', proofSkipped: 'the change only renames a setting' })
        .body,
    ).toContain(`- **${sentence}.**\n  The change only renames a setting.`);
  });

  test('claims the fault is gone only when the base proof failed and the checks passed', () => {
    const sentence = 'The fault was reproduced before the change, and is gone after it.';
    expect(pullText({ ...input, proof: 'not_a_bug' }).body).not.toContain(sentence);
    expect(pullText({ ...input, verify: { verdict: 'no_checks', checks: [] } }).body).not.toContain(
      sentence,
    );
  });

  test('a review that found nothing says so, and open findings shipped as they are are named', () => {
    const clean = pullText({ ...input, rounds: [round(1)] }).body;
    expect(clean).toContain(
      '<summary>Code review - 1 round, nothing to fix</summary>\n\n1 review round: 0 findings upheld, 0 fixed, 0 dropped.\n\nThe review found nothing to fix.\n\n</details>',
    );
    const reset = { id: 'f3', path: 'src/form.ts', summary: 'The form resets early.' };
    const shipped = pullText({
      ...input,
      rounds: [
        round(1, { upheld: [reset, doubleSubmit] }),
        round(2, { upheld: [doubleSubmit], dropped: [{ finding: styling, reason: 'No.' }] }),
      ],
    }).body;
    expect(shipped).toContain(
      [
        '<summary>Code review - 2 rounds: 1 fixed, 1 still open, 1 dropped</summary>',
        '',
        '2 review rounds: 2 findings upheld, 1 fixed, 1 dropped.',
        '',
        'Fixed after review:',
        '- `src/form.ts`: The form resets early.',
        '',
        'Still open when the review stopped, not fixed:',
        '- `src/button.ts`: Double submit on Enter.',
        '',
        'Dropped by a second reading, reason not recorded:',
        '- `src/button.css`: The colour is off.',
      ].join('\n'),
    );
    const unfixed = pullText({
      ...input,
      rounds: [round(1, { upheld: [doubleSubmit] }), round(2, { upheld: [doubleSubmit] })],
    }).body;
    expect(unfixed).toContain(
      '<summary>Code review - 2 rounds: 0 fixed, 1 still open</summary>\n\n2 review rounds: 1 finding upheld, 0 fixed, 0 dropped.\n\nStill open when the review stopped, not fixed:',
    );
  });

  test('a finding a round skipped and the last round upheld again is open, never fixed, and one fixed twice counts once', () => {
    const gap = pullText({
      ...input,
      rounds: [
        round(1, { upheld: [doubleSubmit] }),
        round(2),
        round(3, { upheld: [doubleSubmit] }),
      ],
    }).body;
    expect(gap).toContain(
      '<summary>Code review - 3 rounds: 0 fixed, 1 still open</summary>\n\n3 review rounds: 1 finding upheld, 0 fixed, 0 dropped.\n\nStill open when the review stopped, not fixed:\n- `src/button.ts`: Double submit on Enter.',
    );
    const twice = pullText({
      ...input,
      rounds: [
        round(1, { upheld: [doubleSubmit] }),
        round(2),
        round(3, { upheld: [doubleSubmit] }),
        round(4),
      ],
    }).body;
    expect(twice).toContain(
      '<summary>Code review - 4 rounds: 1 fixed</summary>\n\n4 review rounds: 1 finding upheld, 1 fixed, 0 dropped.\n\nFixed after review:\n- `src/button.ts`: Double submit on Enter.\n',
    );
  });

  test('a finding the last round upholds reworded on the same lines is open, never also fixed', () => {
    const placed = { ...doubleSubmit, line: { start: 10, end: 12 } };
    const reworded = {
      id: 'f9',
      path: 'src/button.ts',
      line: { start: 12, end: 14 },
      summary: 'Enter sends the form twice.',
    };
    const elsewhere = { ...reworded, line: { start: 40, end: 41 } };
    const open = pullText({
      ...input,
      rounds: [round(1, { upheld: [placed] }), round(2, { upheld: [reworded] })],
    }).body;
    expect(open).toContain('0 fixed, 1 still open</summary>');
    expect(open).not.toContain('Fixed after review:');
    const fixed = pullText({
      ...input,
      rounds: [round(1, { upheld: [placed] }), round(2, { upheld: [elsewhere] })],
    }).body;
    expect(fixed).toContain('1 fixed, 1 still open</summary>');
  });

  test('a change no review read says so plainly, never that the review found nothing, and never quotes why', () => {
    const { body } = pullText({
      ...input,
      rounds: [round(1, { unreviewed: 'The internal-review guide was unavailable.' })],
    });
    expect(body).toContain(
      '<summary>Code review - no review read this change</summary>\n\nNo review read this change: the review could not run, and a person opened it as it is.\n\n</details>',
    );
    expect(body).not.toContain('The review found nothing to fix.');
    expect(body).not.toContain('internal-review');
  });

  test("the decisions taken before the plan are listed, Edgar's own marked as such, and none means no section", () => {
    const { body } = pullText({
      ...input,
      decisions: [
        {
          question: 'Which tar should the image keep?',
          answer: 'Remove npm from the image',
          by: 'edgar',
        },
        { question: 'Ship before the release?', answer: 'Ship it' },
      ],
    });
    expect(body).toContain(
      "**Decisions before the plan.**\n\n- Which tar should the image keep? Remove npm from the image (Edgar's own recommendation; nobody was asked)\n- Ship before the release? Ship it (a person decided)",
    );
    expect(pullText(input).body).not.toContain('Decisions before the plan');
  });

  test('a project that turns review off says no reviewer read the change, never that the review found nothing', () => {
    const { body } = pullText({ ...input, rounds: [round(1)], reviewOff: true });
    expect(body).toContain(
      '<summary>Code review - turned off for this project</summary>\n\nReview is turned off for this project, so no reviewer read this change.\n\n</details>',
    );
    expect(body).not.toContain('The review found nothing to fix.');
    expect(body).not.toContain('review round');
  });

  test('a last review that could not read the final version says an earlier round reviewed an earlier one', () => {
    const { body } = pullText({
      ...input,
      rounds: [
        round(1, { upheld: [doubleSubmit] }),
        round(2, { unreviewed: 'The review guides were missing.' }),
      ],
    });
    expect(body).toContain(
      [
        '<summary>Code review - 1 round: 1 fixed, the final version not reviewed</summary>',
        '',
        '1 review round: 1 finding upheld, 1 fixed, 0 dropped.',
        '',
        'The last review could not run on the final version, and a person opened it as it is; an earlier round reviewed an earlier version.',
        'Fixed after review:',
        '- `src/button.ts`: Double submit on Enter.',
      ].join('\n'),
    );
    expect(body).not.toContain('No review read this change');
    expect(body).not.toContain('guides');
  });

  test('a review whose findings were all dropped never says it found nothing, and names each one', () => {
    const dropped = [
      { finding: styling, reason: 'No.' },
      { finding: doubleSubmit, reason: 'No.' },
    ];
    const { body } = pullText({ ...input, rounds: [round(1, { dropped })] });
    expect(body).toContain(
      [
        '<summary>Code review - 1 round: 0 fixed, 2 dropped</summary>',
        '',
        '1 review round: 0 findings upheld, 0 fixed, 2 dropped.',
        '',
        'Nothing was fixed after review.',
        '',
        'Dropped by a second reading, reason not recorded:',
        '- `src/button.css`: The colour is off.',
        '- `src/button.ts`: Double submit on Enter.',
      ].join('\n'),
    );
    expect(body).not.toContain('found nothing');
  });

  test('drops are listed by kind, a real defect outside the change under its own heading and never counted as dropped, and an old drop as before', () => {
    const guard = { id: 'f3', path: 'lib/guard.ts', summary: 'The guard reaches another address.' };
    const naming = { id: 'f4', path: 'src/button.ts', summary: 'Rename the handler.' };
    const twin = { id: 'f5', path: 'src/button.ts', summary: 'Enter submits twice.' };
    const dropped: RoundFacts['dropped'] = [
      { finding: guard, reason: 'Code the change never calls.', kind: 'unrelated' },
      { finding: styling, reason: 'No.' },
      { finding: twin, reason: 'Same as f1.', kind: 'duplicate' },
      { finding: naming, reason: 'Taste.', kind: 'taste' },
      { finding: doubleSubmit, reason: 'The test passes.', kind: 'disproved' },
    ];
    const rounds = [round(1, { dropped })];
    const { body } = pullText({ ...input, rounds });
    const headings = [
      'Checked and not a defect:',
      'A matter of taste, not a defect:',
      'The same as another finding:',
      'Dropped by a second reading, reason not recorded:',
      'Real defects found outside this change, not fixed here:',
    ];
    const places = headings.map((heading) => body.indexOf(`\n${heading}\n`));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((one, other) => one - other));
    expect(body).not.toContain('Could not be reproduced:');
    expect(body).toContain(
      'Real defects found outside this change, not fixed here:\n- `lib/guard.ts`: The guard reaches another address.',
    );
    expect(body).toContain(
      '<summary>Code review - 1 round: 0 fixed, 4 dropped, 1 outside this change</summary>',
    );
    expect(body).toContain(
      '1 review round: 0 findings upheld, 0 fixed, 4 dropped, 1 real defect outside this change.',
    );
    expect(reviewComment({ rounds, reviewOff: false })).toStartWith(
      'Code review - 1 round: 0 fixed, 4 dropped, 1 outside this change',
    );
  });

  test('the code review is its own fold before the checks, never inside More details, and its summary counts what it did', () => {
    const { body } = pullText(input);
    const review = body.indexOf('<summary>Code review - 2 rounds: 1 fixed, 1 dropped</summary>');
    expect(review).toBeGreaterThan(-1);
    expect(review).toBeLessThan(body.indexOf('<summary>Verified'));
    expect(body.slice(body.indexOf('<summary>More details</summary>'))).not.toContain(
      'review round',
    );
    expect(body).not.toContain('**Code review.**');
  });

  test('a change with no review round never says the review found nothing, and its summary agrees', () => {
    const { body } = pullText({ ...input, rounds: [] });
    expect(body).toContain(
      '<summary>Code review - no review read this change</summary>\n\nNo review round ran on this change.\n\n</details>',
    );
    expect(body).not.toContain('found nothing');
  });

  test('the review comment of a change no review read says so in the words of the fold', () => {
    expect(reviewComment({ rounds: [], reviewOff: false })).toBe(
      'Code review - no review read this change\n\nNo review round ran on this change.',
    );
    expect(reviewComment({ rounds: [], reviewOff: true })).toBe(
      'Code review - turned off for this project\n\nReview is turned off for this project, so no reviewer read this change.',
    );
  });

  test('the review comment shows the same summary and lines as the fold', () => {
    const comment = reviewComment(input);
    expect(comment.split('\n')[0]).toBe('Code review - 2 rounds: 1 fixed, 1 dropped');
    expect(pullText(input).body).toContain(
      `<summary>Code review - 2 rounds: 1 fixed, 1 dropped</summary>\n\n${comment.split('\n').slice(2).join('\n')}\n\n</details>`,
    );
  });

  test('a finding left open with nothing fixed is counted as still open', () => {
    const { body } = pullText({ ...input, rounds: [round(1, { upheld: [doubleSubmit] })] });
    expect(body).toContain('<summary>Code review - 1 round: 0 fixed, 1 still open</summary>');
  });

  test('says plainly when the repository has no CI and readiness rests on Edgar checks', () => {
    const { body } = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing: [] },
    });
    expect(body).toContain('This repository has no CI.');
    expect(pullText({ ...input, ci: { kind: 'none' } }).body).toContain(
      'This repository has no CI.',
    );
    expect(pullText(input).body).not.toContain('no CI');
  });

  test('says plainly that no tests ran in CI when every CI check skipped, never that the repository has no CI', () => {
    const skipped = [{ name: 'scan', verdict: 'skipped' as const }];
    const { body } = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing: [], checks: skipped },
    });
    expect(body).toContain('No tests ran in CI');
    expect(body).not.toContain('no CI');
  });

  test('names each CI check that skipped beside the ones that passed', () => {
    const checks = [
      { name: 'scan', verdict: 'skipped' as const },
      { name: 'unit', verdict: 'passed' as const },
    ];
    const { body } = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'forge', flaky: [], baseFailing: [], checks },
    });
    expect(body).toContain('- `scan` did not run on the head commit: it skipped.');
  });

  test('quotes the lines a check failing on the base commit too fails with there, after what ran', () => {
    const ran =
      'My checks ran on this change: suites failed, and fails the same way on the base commit.';
    const onBase = 'On the base commit, suites prints `FAILED 1 of 12 suites`.';
    const { body } = pullText({ ...input, ran: { text: ran, any: true, onBase } });
    expect(body).toContain(`${ran} ${onBase}`);
  });

  test('with no CI and no checks, never points at checks listed above', () => {
    const { body } = pullText({
      ...input,
      verify: { verdict: 'no_checks', checks: [] },
      ran: { text: 'No check of mine ran on this change: the project lists none.', any: false },
      ci: { kind: 'none' },
    });
    expect(body).toContain(
      'This repository has no CI, and Edgar ran no checks, so nothing ran this change.',
    );
    expect(body).not.toContain('listed above');
  });

  test('with no CI, a check that could not run is no check that ran: the body says nothing ran it, from the same facts as what ran', () => {
    const { body } = pullText({
      ...input,
      verify: {
        verdict: 'passed',
        checks: [{ name: 'lint', verdict: 'unavailable', exitCode: null, problem: undefined }],
      },
      ran: { text: 'No check of mine ran on this change: lint could not run.', any: false },
      ci: { kind: 'none' },
    });
    expect(body).toContain('This repository has no CI, and Edgar ran no checks');
    expect(body).not.toContain('listed above');
  });

  test("says the fault is gone only when the fault's own test passed on the change, never from any other check", () => {
    const other = pullText({ ...input, test: { name: 'button' } }).body;
    expect(other).not.toContain('is gone after it');
    expect(other).toContain('The test written for the fault, button, failed before the change.');
    expect(pullText(input).body).toContain('is gone after it');
  });

  test('states what Edgar decided when a person set the pull request otherwise', () => {
    const left = 'A person marked this pull request ready for review after my last decision.';
    expect(pullText({ ...input, left }).body).toContain(`${left}\n\n<details>`);
  });

  test('closes the issue the change answers when it is in the same repository, and only then', () => {
    expect(pullText({ ...input, closes: 18 }).body).toContain(
      'Stop the button from submitting twice.\n\nCloses #18.\n\n<details>',
    );
    expect(pullText(input).body).not.toContain('Closes');
  });

  test('names flaky and already failing checks when CI was accepted with them', () => {
    const { body } = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'forge', flaky: ['lint'], baseFailing: ['deploy'] },
    });
    expect(body).toContain('- `lint` failed, then passed on a rerun.');
    expect(body).toContain('- `deploy` fails on the base commit too.');
  });

  test('internal text is dropped without a trace, and a card key and link are left to the forge, which drops them for a public or unknown repository and keeps them for a private one', () => {
    const title = untrusted(
      'ABC-123 run 0f8fad5b-d9cb-469f-a165-70867728950e at /srv/edgar/runs <!-- edgar:op=1 --> see https://tracker.example.com/issue/ABC-123',
    );
    const summary = 'Fix ABC-123 seen in /Users/me/repo.';
    const { body } = pullText({ ...input, cardTitle: title, plan: { ...input.plan, summary } });
    expect(body).toContain(
      'This change answers the request `ABC-123 run at see https://tracker.example.com/issue/ABC-123`.',
    );
    expect(body).toContain('Bug-fix\n\nFix ABC-123 seen in\n\n<details>');
    expect(body).not.toContain('[removed]');
    expect(body).not.toContain('<!--');
  });

  test('the plain word linear and security advisory ids stay', () => {
    const cardTitle = untrusted('Linear search is slow, see CVE-2024-3094 and GHSA-8r8j-xvfj-36f9');
    expect(pullText({ ...input, cardTitle }).body).toContain(
      '`Linear search is slow, see CVE-2024-3094 and GHSA-8r8j-xvfj-36f9`',
    );
  });

  test('a mention in the summary cannot notify anyone', () => {
    const { body } = pullText({ ...input, plan: { ...input.plan, summary: 'Thanks @someone.' } });
    expect(body).toContain('`@someone`');
  });

  test('standard names that look like card ids stay', () => {
    const { body } = pullText({ ...input, cardTitle: untrusted('Read UTF-8 and SHA-256 names') });
    expect(body).toContain('UTF-8 and SHA-256');
  });

  test('says what ran in the sentence it is given, and claims no fault gone when no check ran', () => {
    const ran = 'No check of mine ran on this change: the project lists none.';
    const { body } = pullText({
      ...input,
      ran: { text: ran, any: false },
      verify: { verdict: 'passed', checks: [] },
    });
    expect(body).toContain(ran);
    expect(body).not.toContain('is gone after it');
    expect(pullText(input).body).toContain('is gone after it');
  });

  test('a plan with no tests has no reviewer section', () => {
    const { body } = pullText({ ...input, plan: { ...input.plan, tests: [] } });
    expect(
      body.endsWith("**Risk.** Low: Only the button's click handler changes.\n\n</details>"),
    ).toBe(true);
  });
});

describe('the deeper body', () => {
  test('gives the cause from triage, and leaves the section out when triage gave none', () => {
    const { body } = pullText({
      ...input,
      cause: 'The handler fires twice.\n\nNothing guards it.',
    });
    expect(body).toContain(
      '**Cause.** The handler fires twice.\n\nNothing guards it.\n\n**What changed.**',
    );
    expect(pullText({ ...input, cause: ' ' }).body).not.toContain('**Cause.**');
  });

  test("shows the verifier's risk when it differs from the plan's, and only then", () => {
    const vetting = { risk: 'medium', riskReason: 'The retry path has no test' } as const;
    const { body } = pullText({ ...input, plan: { ...input.plan, tests: [] }, vetting });
    expect(
      body.endsWith(
        "**Risk.** Low: Only the button's click handler changes.\n\nThe verifier rated it Medium: The retry path has no test.\n\n</details>",
      ),
    ).toBe(true);
    expect(pullText(input).body).not.toContain('The verifier rated it');
  });

  test('gives no account of rounds when no review read the change', () => {
    const { body } = pullText({ ...input, rounds: [round(1, { unreviewed: 'No guide.' })] });
    expect(body).not.toContain('review round');
  });

  test('states the CI outcome once CI finished', () => {
    const passed = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'forge', flaky: [], baseFailing: [] },
    }).body;
    expect(passed).toContain("The repository's CI passed on the head commit.");
    const late = pullText({
      ...input,
      ci: { kind: 'stopped', reason: 'timed_out', checks: ['e2e'] },
    });
    expect(late.body).toContain(
      "The repository's CI did not finish in the time this workspace allows: `e2e` still ran. The pull request stays a draft.",
    );
    const failed = pullText({
      ...input,
      ci: { kind: 'stopped', reason: 'real_failures', checks: ['build', 'lint'] },
    });
    expect(failed.body).toContain(
      "The repository's CI failed on the head commit: `build`, `lint`. The pull request stays a draft.",
    );
    const unverified = pullText({
      ...input,
      ci: { kind: 'stopped', reason: 'unverified', checks: [] },
    });
    expect(unverified.body).toContain(
      'This repository has no CI and Edgar ran no checks, so nothing tested this change. The pull request stays a draft.',
    );
    const unproved = pullText({
      ...input,
      ci: { kind: 'stopped', reason: 'unproved', checks: [] },
    });
    expect(unproved.body).toContain(
      "Edgar's own checks proved nothing about this change: each one that ran fails on the base commit too or is advisory, or none ran while the repository's CI fails only where the base commit fails too. The pull request stays a draft.",
    );
  });

  test('CI that fails only where the base commit fails too leaves readiness to my own checks, and names those checks', () => {
    const { body } = pullText({
      ...input,
      ci: { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing: ['build'], checks: [] },
    });
    expect(body).toContain(
      "The repository's CI proves nothing about this change: each check that failed fails on the base commit too. Readiness rests on Edgar's own checks listed above.\n- `build` fails on the base commit too.",
    );
  });
});

describe('a change across repositories', () => {
  test('links each other part by its pull request, says how one that ended without one ended, or says it is not opened yet, right after the gist', () => {
    const { body } = pullText({
      ...input,
      parts: [
        { repository: 'octo/api', url: 'https://example.com/octo/api/pull/3', ending: null },
        { repository: 'octo/web', url: null, ending: null },
        {
          repository: 'octo/billing',
          url: null,
          ending: { ending: 'covered', reason: 'Another pull request makes the same change.' },
        },
      ],
    });
    expect(body).toContain(
      [
        '**One change across repositories.** This pull request is one part of a change. Review and merge it together with the other parts:',
        '- `octo/api`: https://example.com/octo/api/pull/3',
        '- `octo/web`: not opened yet',
        '- `octo/billing`: covered: Another pull request makes the same change.',
      ].join('\n'),
    );
    expect(body.indexOf('**One change across repositories.**')).toBeLessThan(
      body.indexOf('<details>'),
    );
  });

  test('a change in one repository has no such section', () => {
    expect(pullText(input).body).not.toContain('One change across repositories');
  });
});

describe('pullTitle', () => {
  test('drops a type prefix and cuts a long title at a word, within 72 characters', () => {
    expect(pullTitle({ ...input.plan, title: 'fix(button): Stop double submits' })).toBe(
      'Stop double submits',
    );
    const long =
      'Stop the save button on the settings page from sending the same form twice when clicked fast';
    const title = pullTitle({ ...input.plan, title: long });
    expect(title).toBe('Stop the save button on the settings page from sending the same form');
    expect(title.length).toBeLessThanOrEqual(72);
  });
});

describe('evidence', () => {
  test('puts each section at the top, before the folds, dropping what must never reach a pull request and quieting mentions', () => {
    const section = [
      '### Screens',
      '<!-- edgar:hidden -->',
      '![desktop](desktop-light.png) taken from /Users/acme/web for @octocat',
      'Mail ops@example.com.',
    ].join('\n');
    const { body } = pullText({ ...input, evidence: [{ mount: 'screens', section, files: [] }] });
    expect(body).toContain(
      '### Screens\n\n![desktop](desktop-light.png) taken from  for `@octocat`\nMail ops@example.com.\n\n<details>',
    );
    expect(body.indexOf('### Screens')).toBeLessThan(body.indexOf('<details>'));
    expect(body).not.toContain('**Evidence.**');
    expect(body).not.toContain('<!--');
    expect(body).not.toContain('/Users/');
  });

  test('a provider that gave none leaves one line at the top with its code, and an empty section leaves nothing', () => {
    const { body } = pullText({
      ...input,
      evidence: [
        { mount: 'empty', section: '  ', files: [] },
        { mount: 'screens', failure: 'error_unexpected' },
      ],
    });
    expect(body).toContain(
      'The evidence from `screens` could not be collected: `error_unexpected`.\n\n<details>',
    );
    expect(body).not.toContain('**Evidence.**');
    expect(body).not.toContain('empty');
    expect(
      pullText({ ...input, evidence: [{ mount: 'empty', section: '', files: [] }] }).body,
    ).not.toContain('could not be collected');
  });

  const name = `${'a'.repeat(32)}.png`;
  const shots = {
    mount: 'screens',
    section:
      'Before: ![desktop](evidence:desktop.png). Raw: evidence:desktop.png. Log: evidence:run.log.',
    files: ['desktop.png', 'run.log'],
    images: { 'desktop.png': name },
  };

  test("links each image a provider refers to at the server's public address, and notes a file with no public name", () => {
    const { body } = pullText({
      ...input,
      evidence: [shots],
      publicAddress: 'https://edgar.example.com',
    });
    const address = `https://edgar.example.com/pub/${name}`;
    expect(body).toContain(
      `Before: ![desktop](${address}). Raw: ${address}. Log: (image kept with the run).`,
    );
  });

  test('says an image is kept with the run when no public address is set, or the entry has no public names', () => {
    const kept = 'Before: (image kept with the run). Raw: (image kept with the run).';
    expect(pullText({ ...input, evidence: [shots] }).body).toContain(kept);
    const stored = { mount: shots.mount, section: shots.section, files: shots.files };
    const { body } = pullText({
      ...input,
      evidence: [stored],
      publicAddress: 'https://edgar.example.com',
    });
    expect(body).toContain(kept);
    expect(body).not.toContain('evidence:');
    expect(body).not.toContain('/pub/');
  });
});

describe('the layout reviewers asked for', () => {
  const card = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123/save' };
  const untested = [
    { what: 'The retry after a timeout', why: 'No test makes the request time out' },
  ];

  test('opens with the linked card key and the kind of change, then the gist, then the review fold and the three folds', () => {
    const { title, body } = pullText({ ...input, card, untested });
    expect(title).toBe('ABC-123: Stop the button from submitting twice');
    expect(body.startsWith(opening)).toBe(true);
    expect(body.endsWith('\n\n</details>')).toBe(true);
  });

  test('links the source by the name in its address when the card has no key', () => {
    const finding = { key: undefined, url: 'https://app.aikido.dev/issues/30/detail' };
    const plan: BodyInput['plan'] = { ...input.plan, type: 'security-fix' };
    const { title, body } = pullText({ ...input, plan, card: finding });
    expect(body.split('\n')[0]).toBe(
      '[aikido](https://app.aikido.dev/issues/30/detail) (Security-fix)',
    );
    expect(title).toBe('Stop the button from submitting twice');
  });

  test('names the key without a link when the body may not link the card, and only the kind with no card', () => {
    expect(pullText({ ...input, card: { key: 'ABC-123', url: null } }).body.split('\n')[0]).toBe(
      'ABC-123 (Bug-fix)',
    );
    expect(pullText(input).body.split('\n')[0]).toBe('Bug-fix');
    expect(
      pullText({ ...input, card: { key: undefined, url: 'javascript:alert(1)' } }).body.split(
        '\n',
      )[0],
    ).toBe('Bug-fix');
  });

  test('leaves out a key that is not a short card key', () => {
    const odd = { key: 'see [this](https://evil.example.com)', url: null };
    const { title, body } = pullText({ ...input, card: odd });
    expect(title).toBe('Stop the button from submitting twice');
    expect(body.split('\n')[0]).toBe('Bug-fix');
  });

  test('counts one verified thing in the singular, and leaves out a fold with nothing in it', () => {
    const { body } = pullText({ ...input, proof: 'not_a_bug' });
    expect(body).toContain('<summary>Verified - 1 thing</summary>');
    expect(body).toContain('<summary>Not verified - 1 thing</summary>');
    expect(pullText(input).body).not.toContain('Not verified');
  });
});

describe('evidenceLines', () => {
  const old = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const entry = { mount: 'screens', section: 'Seen.', files: [], take: old };

  test('names the commit pictures were taken at, and whether the head still shows them', () => {
    const { take: _take, ...first } = entry;
    expect(evidenceLines([first], null, { head, shown: head, first: old })[2]).toBe(
      'Taken at `aaaaaaa`; the later pushes changed nothing these pictures show.',
    );
    expect(
      evidenceLines([{ ...entry, take: head }], null, { head, shown: head, first: old }),
    ).toEqual(['Seen.', '', 'Taken at `bbbbbbb`.', '']);
    expect(evidenceLines([entry], null, { head, shown: head, first: undefined })[2]).toBe(
      'Taken at `aaaaaaa`; the later pushes changed nothing these pictures show.',
    );
    expect(evidenceLines([entry], null, { head, shown: old, first: undefined })[2]).toBe(
      'Taken at `aaaaaaa`, before the latest push.',
    );
    expect(evidenceLines([entry], null)[2]).toBe('Taken at `aaaaaaa`.');
  });
});
