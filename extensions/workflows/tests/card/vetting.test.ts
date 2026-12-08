import { describe, expect, test } from 'bun:test';
import { onlyEdgarHolds, stillHeld, VetReply, vouched } from '../../src/card/vetting';
import { recordedRuns } from '../../src/verdicts/review';
import { RoundFacts, Vetting } from '../../src/shared/state';

/** A check only a person can run, rated major, as a bouncer upholds it. */
const check = {
  id: 'f1',
  path: 'src/store.ts',
  summary: 'No live run against a real database server.',
  severity: 'major',
  personCheck: true,
};

/** The check as a verdict lists it. */
const line = 'No live run against a real database server (src/store.ts)';

/**
 * A review round that upheld the given checks only a person can run.
 * @param personChecks The checks.
 * @returns The round.
 */
function roundWith(personChecks: readonly object[]) {
  return RoundFacts.parse({
    round: 1,
    changedPaths: ['src/store.ts'],
    diffLines: 2,
    fingerprint: { kind: 'computed', value: 'tree-1' },
    upheld: [],
    dropped: [],
    reReviewed: false,
    personChecks,
  });
}

/** A second look that ships. */
const ship = Vetting.parse({
  untested: [],
  risk: 'low',
  riskReason: 'CI ran every test of the changed files.',
  verdict: 'ship',
});

/** A hold the verifier gave for its own reason, with a check only a person can run beside it. */
const ownHold = Vetting.parse({
  untested: [],
  risk: 'high',
  riskReason: 'The lock file lines were written without a download.',
  verdict: 'hold',
  question: 'Were the lock file lines downloaded',
  recommendation: 'stop',
  personChecks: [line],
});

/** A second look that holds for a reason of its own. */
const rehold = Vetting.parse({
  untested: [],
  risk: 'medium',
  riskReason: 'A migration no check runs.',
  verdict: 'hold',
  question: 'Was the migration run',
  recommendation: 'ship',
});

describe('stillHeld', () => {
  test('a second look that ships keeps every hold only Edgar sets and the recommendation the earlier verdict gave', () => {
    const held = stillHeld(ship, ownHold, { rounds: [roundWith([check])] });
    expect(held).toMatchObject({ verdict: 'hold', recommendation: 'stop', personChecks: [line] });
    expect(held.riskReason).not.toBe(ownHold.riskReason);
  });

  test('a second look that holds keeps its own reason and recommendation when holds only Edgar sets exist', () => {
    const held = stillHeld(rehold, ownHold, { rounds: [roundWith([check])] });
    expect(held).toMatchObject({
      verdict: 'hold',
      riskReason: rehold.riskReason,
      recommendation: 'ship',
      personChecks: [line],
    });
  });

  test('a check no round rates recommends stop', () => {
    expect(stillHeld(rehold, ownHold, { rounds: [] }).recommendation).toBe('stop');
  });

  test('a verdict stored before person checks were kept finds them in the rounds', () => {
    const { personChecks: _personChecks, ...older } = ownHold;
    const held = stillHeld(ship, older, { rounds: [roundWith([check])] });
    expect(held).toMatchObject({ verdict: 'hold', personChecks: [line] });
  });

  test('a left-open item the second look lists reworded only in case and punctuation is listed once', () => {
    const leftOpen = [
      { what: 'Double submit on Enter (src/button.ts)', why: 'Upheld.', path: 'src/button.ts' },
    ];
    const earlier = { ...ownHold, personChecks: [], leftOpen };
    const reply = {
      ...ship,
      untested: [{ what: 'double submit on enter: src/button.ts', why: 'Still upheld.' }],
    };
    const held = stillHeld(reply, earlier, { rounds: [] });
    expect(held.untested).toHaveLength(1);
    expect(held).toMatchObject({ verdict: 'hold', leftOpen });
  });

  test('with no hold only Edgar sets, the second look stands as it answered', () => {
    const { personChecks: _personChecks, ...earlier } = ownHold;
    expect(stillHeld(ship, earlier, { rounds: [] })).toEqual(ship);
  });
});

describe('onlyEdgarHolds', () => {
  test("is true only for a hold whose reason and question are Edgar's own, with nothing left unjudged", () => {
    const edgar = stillHeld(ship, ownHold, { rounds: [roundWith([check])] });
    expect([
      onlyEdgarHolds(edgar),
      onlyEdgarHolds(ownHold),
      onlyEdgarHolds({ ...edgar, unjudged: true }),
      onlyEdgarHolds(ship),
    ]).toEqual([true, false, false, false]);
  });
});

describe('VetReply', () => {
  /** A choice between behaviours the verifier met, as it lists it. */
  const decision = {
    what: 'Refuse visitor writes while a test layer is up',
    why: 'It keeps the goal and loses no data.',
  };

  test('a hold that rests only on choices between behaviours is read as ship, keeping the decisions', () => {
    const read = VetReply.parse({
      untested: [],
      risk: 'medium',
      riskReason: 'Visitor writes are refused while a test layer is up.',
      verdict: 'hold',
      question: 'Should visitor writes be refused while a test layer is up?',
      recommendation: 'stop',
      decisions: [decision],
    });
    expect(read).toMatchObject({ verdict: 'ship', decisions: [decision] });
    expect(read).not.toHaveProperty('question');
    expect(read).not.toHaveProperty('recommendation');
  });

  test('a hold for something no check proved stays a hold beside its decisions', () => {
    const read = VetReply.parse({
      untested: [{ what: 'The migration', why: 'No test runs it.' }],
      risk: 'medium',
      riskReason: 'No test runs the migration.',
      verdict: 'hold',
      question: 'Did a person run the migration?',
      recommendation: 'stop',
      decisions: [decision],
    });
    expect(read).toMatchObject({ verdict: 'hold', decisions: [decision] });
  });
});

describe('runs a second look may cite', () => {
  /** Edgar's own checks, one passed and one failed, as verify recorded them. */
  const verify = {
    verdict: 'passed' as const,
    checks: [
      { name: 'unit', verdict: 'passed' as const, exitCode: 0 },
      { name: 'lint', verdict: 'failed' as const, exitCode: 1, advisory: true as const },
    ],
  };

  /** The project's commands for them. */
  const project = { checks: [{ name: 'unit', run: './run-tests' }] };

  /** A round whose bouncer reproduced the check with a run. */
  const evidenced = {
    ...roundWith([{ ...check, evidence: 'Ran ./run-tests against a real server: green.' }]),
  };

  test('are the checks that passed and what the bouncer ran in the last round, each under its id', () => {
    const runs = recordedRuns({ verify, project, rounds: [evidenced] }, true);
    expect([...runs.keys()]).toEqual(['verify:unit', 'bounce:1:f1']);
  });

  test('are none once the tree changed since', () => {
    expect(recordedRuns({ verify, project, rounds: [evidenced] }, false).size).toBe(0);
  });

  test('a lift that cites a recorded run lets a second look ship past the check, and one that cites none is dropped', () => {
    const runs = recordedRuns({ verify, project, rounds: [evidenced] }, true);
    const lifted = vouched({ ...ship, lifted: [{ finding: 'f1', run: 'bounce:1:f1' }] }, runs);
    expect(stillHeld(lifted, ownHold, { rounds: [evidenced] }).personChecks ?? []).toEqual([]);
    const unknown = vouched({ ...ship, lifted: [{ finding: 'f1', run: 'verify:e2e' }] }, runs);
    expect(unknown.lifted).toEqual([]);
    expect(stillHeld(unknown, ownHold, { rounds: [evidenced] })).toMatchObject({
      verdict: 'hold',
      personChecks: [line],
    });
  });
});
