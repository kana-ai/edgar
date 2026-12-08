import { describe, expect, test } from 'bun:test';
import type { Workflow } from '@edgar/engine';
import { z } from 'zod';
import { passMessage } from '../../src/card/history';
import { FixAnswer } from '../../src/card/loop';
import { cardToPr } from '../../src/card/workflow';
import { Reviewable, Reviewed, RoundFacts, slotFacts } from '../../src/shared/state';
import { base, drive, ports, savedHead, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'The button submits twice',
    body: 'Clicking it once sends two requests.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

const rated = { risk: 'low', riskReason: 'Only the click handler changes' };
const upheld = JSON.stringify({ upheld: ['f1'], dropped: [], ...rated });
const clean = JSON.stringify({
  upheld: [],
  dropped: [{ id: 'f1', kind: 'unreproduced', reason: 'Could not reproduce.' }],
  ...rated,
});

/** The fixer's reply with its line for the commit. */
const fixed = JSON.stringify({
  changed: 'Ignored the second submit.',
  fixes: [{ id: 'f1', message: 'Ignore a second submit while one is in flight' }],
});

/** What the change's commit and the fixes' commit read once saved. */
const changeMessage = 'Submit the form once per click';
const fixesMessage =
  'Code review fixes (pass 1)\n\n- Ignore a second submit while one is in flight';

/** The commits the fake slot holds after the two rounds. */
const saved = [
  {
    message: changeMessage,
    files: [{ path: 'src/button.ts', contents: new TextEncoder().encode('one\n') }],
  },
  {
    message: fixesMessage,
    files: [{ path: 'src/button.ts', contents: new TextEncoder().encode('two\n') }],
  },
];

/**
 * Builds the workflow over a world's fakes.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World): Workflow {
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Sets a world up for two review rounds: the first upholds a finding the fixer fixes, the second is clean.
 * @param state The world.
 * @param fix What the fix does to the world besides the next bouncer's reply.
 * @param reply The fixer's reply; one with its line for the commit when left out.
 */
function twoRounds(
  state: World,
  fix: (state: World) => void = () => undefined,
  reply: string = fixed,
): void {
  state.replies.bounce = upheld;
  state.replies.fix = reply;
  state.effects.fix = [
    (fixing) => {
      fixing.tree = { ...fixing.tree, fingerprint: { kind: 'computed', value: 'tree-2' } };
      fixing.replies.bounce = clean;
      fix(fixing);
    },
  ];
}

describe('passMessage', () => {
  const round = RoundFacts.parse({
    round: 2,
    changedPaths: ['src/button.ts'],
    diffLines: 4,
    fingerprint: { kind: 'failed' },
    upheld: [
      {
        id: 'f1',
        path: 'src/button.ts',
        summary: 'Double submit on Enter, see /srv/edgar/runs/1.',
      },
      { id: 'f2', path: 'src/form.ts', summary: 'The form forgets its state.' },
    ],
    dropped: [],
    reReviewed: true,
  });

  test("names the pass by its number and gives a line per fix in the fixer's words", () => {
    const fixes = [
      { id: 'f1', message: 'Ignore Enter while a submit runs' },
      { id: 'f2', message: 'Keep the form state' },
    ];
    expect(passMessage({ ...round, changed: 'Both fixed.', fixes }, 3)).toBe(
      'Code review fixes (pass 3)\n\n- Ignore Enter while a submit runs\n- Keep the form state',
    );
  });

  test('falls back to the upheld findings, scrubbed of internal paths, when the fixer fixed them without lines', () => {
    expect(passMessage({ ...round, changed: 'Both fixed.' }, 2)).toBe(
      'Code review fixes (pass 2)\n\n- Double submit on Enter, see\n- The form forgets its state.',
    );
  });

  test('lists no finding of a round no fixer answered, such as one whose fixer refused', () => {
    expect(passMessage(round, 2)).toBe('Code review fixes (pass 2)');
  });

  test('is the title alone for a round that upheld nothing', () => {
    expect(passMessage({ ...round, changed: 'Nothing.', upheld: [] }, 2)).toBe(
      'Code review fixes (pass 2)',
    );
  });
});

describe('the fixer reply', () => {
  test.each([
    ['not a list', 'f1 fixed'],
    ['a line with no words', [{ id: 'f1', message: '' }]],
    ['a line with no id', [{ message: 'Fix it' }]],
  ])('reads %s as no lines, keeping the reply', (_name, fixes) => {
    expect(FixAnswer.parse({ changed: 'Fixed it.', fixes })).toEqual({
      changed: 'Fixed it.',
      fixes: [],
    });
  });
});

describe('the commits of the review rounds', () => {
  test('saves the change, then the review fixes, and pushes every saved commit in one move of the branch', async () => {
    const state = world();
    twoRounds(state);
    state.history = saved;
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.saves).toEqual([
      { message: changeMessage, after: base },
      { message: fixesMessage, after: savedHead(1) },
    ]);
    expect(state.log).toContain(`history:${savedHead(2)}`);
    expect(state.commits).toHaveLength(1);
    expect(state.commits[0]).toMatchObject({
      expectedHead: base,
      message: fixesMessage,
      files: saved[1]?.files,
      history: [saved[0]],
    });
  });

  test('a retry from the checks takes its checkout over before any check reads it, then goes on from the last saved round', async () => {
    const first = world();
    twoRounds(first);
    await drive(flow(first), first, team);
    const retry = world();
    retry.history = saved;
    const driven = await drive(flow(retry), retry, first.stored.get('verify'), 'verify');
    expect(driven.failure).toBeUndefined();
    expect(retry.checkout.slice(0, 2)).toEqual(['borrow', 'checks']);
    expect(retry.saves).toEqual([{ message: fixesMessage, after: savedHead(1) }]);
    expect(retry.commits[0]?.history).toEqual(saved.slice(0, 1));
  });

  test('saves no round under a sandbox that does not protect the checkout history, so the push sends one scanned commit', async () => {
    const state = world();
    state.protectsCheckoutHistory = false;
    twoRounds(state);
    state.history = saved;
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.saves).toEqual([]);
    expect(state.log.filter((entry) => entry.startsWith('history:'))).toEqual([]);
    expect(state.log).toContain('scan');
    expect(state.commits).toHaveLength(1);
    expect(state.commits[0]?.history ?? []).toEqual([]);
    expect(state.commits[0]?.files.map((file) => file.path)).toEqual([
      'src/button.ts',
      'tests/button.test.ts',
    ]);
  });

  test('numbers a pass after the passes the run saved, not after its round, across a plan made again', async () => {
    const first = world();
    twoRounds(first);
    await drive(flow(first), first, team);
    const stored = z.looseObject({ slot: slotFacts }).parse(first.stored.get('stage-review'));
    const retry = world();
    const again = { ...stored, slot: { ...stored.slot, passes: 2 } };
    expect((await drive(flow(retry), retry, again, 'stage-review')).failure).toBeUndefined();
    expect(retry.saves[0]?.message).toBe(fixesMessage.replace('pass 1', 'pass 3'));
  });

  test('saves only the paths the checks recorded, or put back as the base has them, leaving a later reproduction out', async () => {
    const state = world();
    twoRounds(state, (fixing) => {
      const recorded = ['src/button.ts', 'tests/button.test.ts'];
      fixing.tree = { ...fixing.tree, recorded, changed: [...recorded, 'repro.test.ts'] };
      const since = ['src/button.ts', 'src/old.ts', 'repro.test.ts'];
      fixing.trees.set(savedHead(1), { ...fixing.tree, recorded, changed: since });
    });
    await drive(flow(state), state, team);
    expect(state.staged[1]).toEqual(['src/button.ts', 'src/old.ts']);
  });

  test('sends the change as one commit, as before, when the saved commits cannot be read', async () => {
    const state = world();
    twoRounds(state, () => undefined, state.replies.fix);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.history ?? []).toEqual([]);
    expect(state.commits[0]?.files.map((file) => file.path)).toEqual([
      'src/button.ts',
      'tests/button.test.ts',
    ]);
  });

  test('a history something rewrote stops the run at the round with its code, and nothing is pushed', async () => {
    const state = world();
    state.save = {
      ok: false,
      error: {
        code: 'error_history_rewritten',
        kind: 'conflict',
        message: 'The checkout no longer holds the commit the last review round saved.',
        fix: 'Retry the run from its start.',
        retry: 'permanent',
        progress: 'not_sent',
      },
    };
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.at(-1)).toBe('round');
    expect(driven.failure?.code).toBe('error_history_rewritten');
    expect(state.log).not.toContain('forge:branch');
  });

  test('a credential a round added and a later round removed is still caught, before it is saved', async () => {
    const state = world();
    const leaked = [...state.tree.changed, 'src/key.ts'];
    state.tree = { ...state.tree, recorded: leaked, changed: leaked };
    state.secretPaths = ['src/key.ts'];
    const fix = (fixing: World): void => {
      const kept = leaked.filter((path) => path !== 'src/key.ts');
      fixing.tree = { ...fixing.tree, recorded: kept, changed: kept };
    };
    twoRounds(state, fix, state.replies.fix);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_scan_refused');
    expect(state.saves).toEqual([]);
    expect(state.log).not.toContain('forge:commit');
  });

  test('a protected path only an earlier saved commit touched, which no person cleared, stops the push', async () => {
    const state = world();
    state.project = { ...state.project, protected: ['ci/**'] };
    const touched = { path: 'ci/deploy.yml', contents: new TextEncoder().encode('x\n') };
    state.history = [{ message: changeMessage, files: [touched] }];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toMatchObject({ code: 'error_protected_path', kind: 'denied' });
    expect(state.log).not.toContain('forge:commit');
  });
});

describe('what every bouncer reads of the change', () => {
  test('each round, the one after a fix too, names the base to read the change against, its files and size on that tree, and the checks with their verdicts', async () => {
    const state = world();
    twoRounds(state, (fixing) => {
      const second = 'diff --git a/src/form.ts b/src/form.ts\n@@ -1 +1 @@\n-a\n+b\n';
      fixing.tree = { ...fixing.tree, text: `${fixing.tree.text}${second}` };
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const bounces = state.prompts.filter((prompt) => prompt.startsWith('Reproduce each finding'));
    expect(bounces).toHaveLength(2);
    for (const prompt of bounces) {
      expect(prompt).toContain(`read it with \`git diff ${base}\``);
      expect(prompt).toContain('- unit: `bun test`: passed');
    }
    expect(bounces[0]).toContain('Files changed: 1. Lines added: 0. Lines removed: 0.');
    expect(bounces[1]).toContain('Files changed: 2. Lines added: 1. Lines removed: 1.');
    expect(bounces[1]).toContain('- src/button.ts\n- src/form.ts\n');
  });
});

describe('the paths the last fix changed', () => {
  /**
   * The rounds a driven run recorded, as the verifier's gate read them.
   * @param state The world after the run.
   * @returns The rounds.
   */
  function roundsOf(state: World): z.infer<typeof Reviewed>['rounds'] {
    return Reviewed.parse(state.stored.get('stage-vet')).rounds;
  }

  test('the verify after a fix reads them against the saved commit and the round keeps them, never the first round nor the verifier', async () => {
    const state = world();
    twoRounds(state);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const [first, second] = roundsOf(state);
    expect(first).not.toHaveProperty('fixedPaths');
    expect(second?.fixedPaths).toEqual(['src/button.ts', 'tests/button.test.ts']);
    expect(Reviewable.parse(state.stored.get('review')).fixedPaths).toEqual(second?.fixedPaths);
    expect(state.stored.get('stage-vet')).not.toHaveProperty('fixedPaths');
  });

  test('none when nothing was saved', async () => {
    const state = world();
    state.protectsCheckoutHistory = false;
    twoRounds(state);
    expect((await drive(flow(state), state, team)).failure).toBeUndefined();
    expect(roundsOf(state).map((round) => round.fixedPaths)).toEqual([undefined, undefined]);
  });

  test.each([
    [
      'the read fails',
      (state: World) => {
        state.treeFailures.push(savedHead(1));
      },
    ],
    [
      'the fix changed more than 100 paths',
      (state: World) => {
        const changed = Array.from({ length: 101 }, (_, index) => `src/f${index}.ts`);
        state.trees.set(savedHead(1), { ...state.tree, changed });
      },
    ],
  ])('none when %s', async (_case, arrange) => {
    const state = world();
    twoRounds(state);
    arrange(state);
    expect((await drive(flow(state), state, team)).failure).toBeUndefined();
    expect(roundsOf(state).map((round) => round.fixedPaths)).toEqual([undefined, undefined]);
  });

  test('a finding re-run from its recorded command keeps the new output as its evidence', async () => {
    const state = world();
    const form = { path: 'src/form.ts', summary: 'The form loses its state.' };
    const answers = [
      [[{ id: 'f1', ...form }], [{ id: 'f1', evidence: 'Ran the form test: old output.' }]],
      [
        [
          { id: 'f7', ...form, summary: 'the form loses its state' },
          { id: 'f8', path: 'src/button.ts', summary: 'Extra.' },
        ],
        [
          { id: 'f7', evidence: 'Ran the form test: new output.' },
          { id: 'f8', evidence: 'Seen.' },
        ],
      ],
      [[], []],
    ] as const;
    state.effects.review = answers.map(([findings, upheld]) => (next) => {
      next.replies.review = JSON.stringify({ findings });
      next.replies.bounce = JSON.stringify({ upheld, dropped: [], ...rated });
    });
    state.effects.fix = [2, 3].map((tree) => (next) => {
      next.tree = { ...next.tree, fingerprint: { kind: 'computed', value: `tree-${tree}` } };
    });
    expect((await drive(flow(state), state, team)).failure).toBeUndefined();
    const bounces = state.prompts.filter((prompt) => prompt.includes('{"upheld": ['));
    expect(bounces[1]).toContain('- f7 (last round f1): Ran the form test: old output.');
    expect(roundsOf(state)[1]?.upheld[0]?.evidence).toBe('Ran the form test: new output.');
    const fixes = state.prompts.filter((prompt) => prompt.startsWith('Fix each review finding'));
    expect(fixes[1]).toContain('Ran the form test: new output.');
    expect(fixes[1]).not.toContain('old output');
  });
});
