import { describe, expect, test } from 'bun:test';
import { err, ok, type ClosedPull, type Forge, type ProviderError } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { changeHash, likeness } from '../../src/card/claim';
import { patchLines } from '../../src/card/landed';
import { cardToPr } from '../../src/card/workflow';
import { Implemented, Seen, Vetted, type ChangedLines } from '../../src/shared/state';
import { base, drive, moves, ports, run, unexpected, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'Upgrade minimatch past the advisory',
    body: 'The scanner flags minimatch 3.0.4.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The same card, which a team member asked Edgar to work on again with an instruction. */
const askedAgain = {
  ...team,
  instruction: 'Upgrade minimatch again; #33 was closed by mistake.',
  instructedAt: '2026-01-02T04:00:00Z',
};

/** The patch of an upgrade of minimatch in package.json, as the forge sends it. */
const upgrade = [
  '@@ -40,7 +40,7 @@',
  '   "dependencies": {',
  '     "express": "^4.18.2",',
  '-    "minimatch": "^3.0.4",',
  '+    "minimatch": "^3.1.2",',
  '     "semver": "^7.5.4",',
  '     "tar": "^6.2.0",',
  '     "zod": "^3.22.4"',
].join('\n');

/** The patch of an upgrade of semver in the same file, on other lines. */
const otherUpgrade = upgrade
  .replace('-    "minimatch": "^3.0.4",', '     "minimatch": "^3.0.4",')
  .replace('+    "minimatch": "^3.1.2",', '-    "semver": "^7.5.4",')
  .replace('     "semver": "^7.5.4",', '+    "semver": "^7.6.0",');

/** The same upgrade to another version: the same line, other content. */
const otherVersion = upgrade.replace('+    "minimatch": "^3.1.2",', '+    "minimatch": "^3.1.1",');

/** The pull request of an open run that changes the same line to another version, then merges. */
const mergedNear = 'https://example.com/octo/example/pull/39';

/** The merge commit of the merged pull request. */
const mergeCommit = 'c'.repeat(40);

/**
 * A pull request the forge lists as merged or closed lately, changing package.json.
 * @param number Its number.
 * @param state Merged, or closed without merging.
 * @param title Its title.
 * @returns The pull request.
 */
function closedPull(
  number: number,
  state: ClosedPull['state'],
  title = 'Bump minimatch to 3.1.2',
): ClosedPull {
  return {
    number,
    url: `https://example.com/octo/example/pull/${number}`,
    title,
    state,
    closedAt: new Date('2026-01-02T03:04:05Z'),
    closedBy: 'acme-maintainer',
    ...(state === 'merged' ? { mergeCommit } : {}),
    paths: ['package.json'],
  };
}

/** A rate limit the forge answers with. */
const limited: ProviderError = {
  ...unexpected,
  code: 'error_github_rate_limited',
  kind: 'rate_limited',
  retry: 'temporary',
};

/**
 * Builds the workflow over a world's fakes, its change being the minimatch upgrade.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World, forge?: (real: Forge) => Forge): Workflow {
  const own: ChangedLines[] = [patchLines({ path: 'package.json', patch: upgrade })];
  state.tree = { ...state.tree, recorded: ['package.json'], changed: ['package.json'], hunks: own };
  const faked = ports(state);
  const real = faked.forges.get('github');
  const forges =
    forge === undefined || real === undefined ? faked.forges : new Map([['github', forge(real)]]);
  const built = cardToPr({ ...faked, forges });
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * The same forge, with no way to tell whether one commit holds another.
 * @param real The forge.
 * @returns The forge without `contains`.
 */
function withoutContains(real: Forge): Forge {
  const { contains, ...rest } = real;
  return contains === undefined ? real : rest;
}

/**
 * The comment the run's card got when the run ended.
 * @param state The world.
 * @returns The comment.
 */
function endedComment(state: World): unknown {
  return state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
}

describe('patchLines', () => {
  test('reads a replaced line as the base line it replaces, named with the lines around it and the lines it removes and adds', () => {
    const added = changeHash({
      before: '    "express": "^4.18.2",',
      removed: ['    "minimatch": "^3.0.4",'],
      added: ['    "minimatch": "^3.1.2",'],
      after: '    "semver": "^7.5.4",',
    });
    expect(patchLines({ path: 'package.json', patch: upgrade })).toEqual({
      path: 'package.json',
      ranges: [{ start: 42, count: 1, added }],
    });
  });

  test('reads an insertion as lines added after the line before it, and a file with no patch as whole', () => {
    const inserted = patchLines({ path: 'list.txt', patch: '@@ -10,3 +10,4 @@\n a\n b\n+c\n d' });
    const added = changeHash({ before: 'b', removed: [], added: ['c'], after: 'd' });
    expect(inserted.ranges).toEqual([{ start: 11, count: 0, added }]);
    expect(patchLines({ path: 'logo.png' })).toEqual({ path: 'logo.png', ranges: [] });
  });
});

describe('a change another change holds', () => {
  const own = (patch: string) => [patchLines({ path: 'package.json', patch })];

  test('the very same upgrade 5 lines lower, after a commit above it, is the same', () => {
    expect(
      likeness(own(upgrade), own(upgrade.replace('@@ -40,7 +40,7 @@', '@@ -45,7 +45,7 @@'))),
    ).toBe('same');
  });

  test('a run whose new test file the other change does not have is never held', () => {
    const tested = [...own(upgrade), { path: 'tests/minimatch.test.ts', ranges: [] }];
    expect(likeness(tested, own(upgrade))).not.toBe('same');
  });

  test('a closing brace changed the same way 850 lines away is never the same', () => {
    const brace = (line: number) => `@@ -${line},3 +${line},3 @@\n run();\n-}\n+};\n stop();`;
    expect(likeness(own(brace(10)), own(brace(860)))).not.toBe('same');
    expect(likeness(own(brace(10)), own(brace(10)))).not.toBe('same');
  });

  test('two ranges each found in the other change but moved by different offsets are not the same', () => {
    const two = (first: number, second: number) =>
      [
        `@@ -${first},3 +${first},3 @@`,
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        ' const c = 4;',
        `@@ -${second},3 +${second},3 @@`,
        ' const x = 1;',
        '-const y = 2;',
        '+const y = 3;',
        ' const z = 4;',
      ].join('\n');
    expect(likeness(own(two(10, 50)), own(two(15, 55)))).toBe('same');
    expect(likeness(own(two(10, 50)), own(two(15, 60)))).not.toBe('same');
  });

  test('the same new line with other lines around it is not the same', () => {
    const moved = upgrade.replace('     "express": "^4.18.2",', '     "chalk": "^5.3.0",');
    expect(likeness(own(upgrade), own(moved))).not.toBe('same');
  });
});

describe('the check against pull requests merged or closed lately', () => {
  test('ends a change a pull request merged since the base already makes as covered before any review, pushing nothing and naming it', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(31, 'merged')]);
    state.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-4)).toEqual(['checked', 'early-landed', 'early-overlap', 'ended']);
    expect(state.log).not.toContain('agent:review');
    expect(state.log).not.toContain('forge:branch');
    expect(state.drafts).toEqual([]);
    expect(endedComment(state)).toContain(
      'already merged in https://example.com/octo/example/pull/31',
    );
    expect(moves(state).at(-1)).toBe('testing');
  });

  test('still ends a change at the claim when a pull request that makes it merges during the review loop', async () => {
    const state = world();
    state.effects['review'] = [
      (now) => {
        now.closedPulls = ok([closedPull(31, 'merged')]);
        now.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-3)).toEqual(['landed', 'claim', 'ended']);
    expect(endedComment(state)).toContain(
      'already merged in https://example.com/octo/example/pull/31',
    );
  });

  test('pushes a change whose merged twin is already in the base, and one that changes other lines', async () => {
    const inBase = world();
    inBase.closedPulls = ok([closedPull(31, 'merged')]);
    inBase.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    inBase.holds.add(`${base}>${mergeCommit}`);
    expect((await drive(flow(inBase), inBase, team)).cancelled).toBeUndefined();
    expect(inBase.drafts).toHaveLength(1);
    const other = world();
    other.closedPulls = ok([closedPull(32, 'merged', 'Bump semver to 7.6.0')]);
    other.patches.set(32, [{ path: 'package.json', patch: otherUpgrade }]);
    expect((await drive(flow(other), other, team)).cancelled).toBeUndefined();
    expect(other.drafts).toHaveLength(1);
  });

  test('ends a change a pull request closed without merging made as covered, naming it and who closed it', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(33, 'closed')]);
    state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(state.log).not.toContain('forge:branch');
    expect(moves(state)).not.toContain('testing');
    expect(endedComment(state)).toContain('https://example.com/octo/example/pull/33');
    expect(endedComment(state)).toContain('`acme-maintainer`');
  });

  test('opens a change closed without merging again when a person asked for it again, linking the closed one', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(33, 'closed')]);
    state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
    const driven = await drive(flow(state), state, askedAgain);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.failure).toBeUndefined();
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]?.body).toContain('https://example.com/octo/example/pull/33');
  });

  test.each([
    [
      'the list',
      (state: World) => {
        state.closedPulls = err(limited);
      },
    ],
    [
      'the patches',
      (state: World) => {
        state.patchFailure = limited;
      },
    ],
  ])(
    'a rate limit on %s never ends the run as covered or fails it, and is noted on the run log',
    async (_which, limit) => {
      const state = world();
      state.closedPulls = ok([closedPull(33, 'closed')]);
      state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
      limit(state);
      const driven = await drive(flow(state), state, team);
      expect(driven.cancelled).toBeUndefined();
      expect(driven.failure).toBeUndefined();
      expect(state.drafts).toHaveLength(1);
      expect(state.log).toContain('unchecked:error_github_rate_limited');
    },
  );

  test('reads the forge as background work, so a low quota refuses it before any step', async () => {
    const state = world();
    await drive(flow(state), state, team);
    expect(state.closedReads.map((read) => read.background)).toEqual([true, true, true, true]);
  });
});

/** A card of a scanner finding that fixes minimatch. */
const finding = { ...team, item: { ...team.item, targets: ['octo/example|npm|minimatch'] } };

/**
 * A pull request closed at a time, as the forge lists it.
 * @param number Its number.
 * @param state Merged, or closed without merging.
 * @param title Its title.
 * @param closedAt When it closed.
 * @returns The pull request.
 */
function closedAtTime(
  number: number,
  state: ClosedPull['state'],
  title: string,
  closedAt: string,
): ClosedPull {
  return { ...closedPull(number, state, title), closedAt: new Date(closedAt) };
}

describe('a pull request merged or closed lately covers only the very same change', () => {
  test.each(['merged', 'closed'] as const)(
    'a %s pull request that changes the same line differently never covers the run',
    async (closed) => {
      const state = world();
      state.closedPulls = ok([closedPull(34, closed, 'Bump minimatch to 3.1.1')]);
      state.patches.set(34, [{ path: 'package.json', patch: otherVersion }]);
      const driven = await drive(flow(state), state, team);
      expect(driven.cancelled).toBeUndefined();
      expect(state.drafts).toHaveLength(1);
      const pull = /https:\/\/example\.com\/octo\/example\/pull\/34(?!\d)/;
      const named = pull.test(state.drafts[0]?.body ?? '');
      expect(named).toBe(closed === 'closed');
    },
  );

  test('a file the forge sends no patch for never covers the run, and is noted on the run log', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(35, 'closed', 'Regenerate the lockfile')]);
    state.patches.set(35, [{ path: 'package.json' }]);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(state.drafts).toHaveLength(1);
    expect(state.log).toContain('unchecked:error_change_unknown');
  });

  test('lists only pull requests into the default branch, afresh, back to 30 days or the base when earlier', async () => {
    const state = world();
    await drive(flow(state), state, team);
    const [triage, check] = state.closedReads.map((read) => read.request);
    expect(check).toMatchObject({ repository: 'octo/example', base: 'main', fresh: true });
    expect(triage).toMatchObject({ base: 'main', fresh: false });
    expect(check?.since.toISOString()).toBe('2025-12-03T03:04:05.000Z');
  });

  test('a pull request closed more than 30 days ago never covers the run', async () => {
    const state = world();
    const old = { ...closedPull(36, 'closed'), closedAt: new Date('2025-12-01T00:00:00Z') };
    state.closedPulls = ok([old]);
    state.patches.set(36, [{ path: 'package.json', patch: upgrade }]);
    expect((await drive(flow(state), state, team)).cancelled).toBeUndefined();
    expect(state.drafts).toHaveLength(1);
  });

  test("a pull request its own card's runs opened that the forge's own account closed never covers the run; one a person closed, or one they merged, still does", async () => {
    const closed = world();
    closed.closedPulls = ok([{ ...closedPull(37, 'closed'), closedBySelf: true }]);
    closed.patches.set(37, [{ path: 'package.json', patch: upgrade }]);
    closed.family = ['https://example.com/octo/example/pull/37'];
    expect((await drive(flow(closed), closed, team)).cancelled).toBeUndefined();
    const merged = world();
    merged.closedPulls = ok([closedPull(38, 'merged')]);
    merged.patches.set(38, [{ path: 'package.json', patch: upgrade }]);
    merged.family = ['https://example.com/octo/example/pull/38'];
    expect((await drive(flow(merged), merged, team)).cancelled?.code).toBe('error_change_covered');
    const rejected = world();
    rejected.closedPulls = ok([closedPull(37, 'closed')]);
    rejected.patches.set(37, [{ path: 'package.json', patch: upgrade }]);
    rejected.family = ['https://example.com/octo/example/pull/37'];
    const ended = await drive(flow(rejected), rejected, team);
    expect(ended.cancelled?.code).toBe('error_change_covered');
  });

  test('a pull request merged before the run read its base never covers the run, even when the forge cannot place it', async () => {
    const state = world();
    const early = { ...closedPull(31, 'merged'), closedAt: new Date('2026-01-01T00:00:00Z') };
    state.closedPulls = ok([early]);
    state.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    expect((await drive(flow(state), state, team)).cancelled).toBeUndefined();
    expect(state.drafts).toHaveLength(1);
  });

  test.each([
    ['written before the close', { ...askedAgain, instructedAt: '2026-01-01T00:00:00Z' }],
    ['with no time', { ...team, instruction: askedAgain.instruction }],
    ['that names no pull request', { ...askedAgain, instruction: 'Please upgrade minimatch.' }],
    ['that names another pull request', { ...askedAgain, instruction: 'Redo it as in #330.' }],
  ])(
    'an instruction %s does not reopen a closed change, and the card says how to',
    async (_when, input) => {
      const state = world();
      state.closedPulls = ok([closedPull(33, 'closed')]);
      state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
      expect((await drive(flow(state), state, input)).cancelled?.code).toBe('error_change_covered');
      expect(endedComment(state)).toContain('reply on this card naming that pull request');
    },
  );

  test('an instruction written after the close that links the closed pull request reopens it', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(33, 'closed')]);
    state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
    const input = {
      ...askedAgain,
      instruction: 'Redo https://example.com/octo/example/pull/33 please.',
    };
    expect((await drive(flow(state), state, input)).cancelled).toBeUndefined();
  });

  test('a merged match ends the run even when a person asked again, and wins over a closed one listed first', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(33, 'closed'), closedPull(31, 'merged')]);
    state.patches.set(33, [{ path: 'package.json', patch: upgrade }]);
    state.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    const driven = await drive(flow(state), state, askedAgain);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(endedComment(state)).toContain(
      'already merged in https://example.com/octo/example/pull/31',
    );
    expect(state.log).not.toContain('forge:patches:33');
  });

  test('a forge that cannot tell whether the base holds a merge, or fails to, never counts it', async () => {
    const failing = world();
    failing.closedPulls = ok([closedPull(31, 'merged')]);
    failing.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    failing.containsFailure = limited;
    expect((await drive(flow(failing), failing, team)).cancelled).toBeUndefined();
    expect(failing.log).toContain('unchecked:error_github_rate_limited');
    const blind = world();
    blind.closedPulls = ok([closedPull(31, 'merged')]);
    blind.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    expect((await drive(flow(blind, withoutContains), blind, team)).cancelled).toBeUndefined();
  });

  test('a run that already claimed its branch, and a replay, read nothing before the branch', async () => {
    const claimed = world();
    await drive(flow(claimed), claimed, team);
    const again = world();
    const state = Vetted.parse(claimed.stored.get('branch'));
    await drive(flow(again), again, state, 'landed');
    expect(again.closedReads.filter(({ request }) => request.pages > 1)).toEqual([]);
    const replay = world();
    replay.replay = true;
    await drive(flow(replay), replay, team);
    expect(replay.closedReads).toEqual([]);
  });
});

describe('a run that waited for an open run changing the same lines differently', () => {
  /**
   * A world whose run, during its review, meets an open run changing the same line to 3.1.1, waits for it before the claim, and sees it merge with the given patch.
   * @param patch The merged pull request's patch.
   * @returns The world.
   */
  function waitingOn(patch: string): World {
    const state = world();
    const near = patchLines({ path: 'package.json', patch: otherVersion });
    state.effects['review'] = [
      (now) => {
        now.claims = [{ title: 'Bump minimatch to 3.1.1', pull: mergedNear, hunks: [near] }];
      },
    ];
    state.effects['overlap-wait'] = [
      (now) => {
        now.claims = [];
        now.closedPulls = ok([closedPull(39, 'merged', 'Bump minimatch to 3.1.1')]);
        now.patches.set(39, [{ path: 'package.json', patch }]);
      },
    ];
    return state;
  }

  test('records on its wait before the claim the run it waits for, why and when it checks again', async () => {
    const state = waitingOn(otherVersion);
    await drive(flow(state), state, team);
    expect(state.stored.get('overlap-wait')).toMatchObject({
      holding: { by: [{ title: 'Bump minimatch to 3.1.1', link: mergedNear, why: 'lines' }] },
    });
    expect(JSON.stringify(state.stored.get('overlap-wait'))).toContain('"until":"');
  });

  test('once that pull request merged the very same change, ends covered', async () => {
    const state = waitingOn(upgrade);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('overlap-again');
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(state.drafts).toEqual([]);
  });

  test('once that pull request merged another change, makes again on a fresh checkout only what is left, naming it', async () => {
    const state = waitingOn(otherVersion);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'slot')).toHaveLength(2);
    expect(driven.reached.filter((step) => step === 'implement')).toHaveLength(2);
    expect(state.drafts).toHaveLength(1);
    expect(state.drafts[0]?.body).toContain(mergedNear);
  });

  test('once that pull request merged another change that leaves nothing to do, ends covered as already merged there', async () => {
    const state = waitingOn(otherVersion);
    state.effects['implement'] = [
      () => undefined,
      (now) => {
        now.tree = { ...now.tree, changed: [], hunks: [] };
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(endedComment(state)).toContain(`already merged in ${mergedNear}`);
    expect(moves(state).at(-1)).toBe('testing');
    expect(state.drafts).toEqual([]);
  });

  test('starts again from a fresh checkout at most once a run, though another awaited pull request merges after it', async () => {
    const state = waitingOn(otherVersion);
    const second = 'https://example.com/octo/example/pull/40';
    const near = patchLines({ path: 'package.json', patch: otherVersion });
    state.effects['review']?.push((now) => {
      now.claims = [{ title: 'Bump minimatch to 3.1.0', pull: second, hunks: [near] }];
    });
    state.effects['overlap-wait']?.push((now) => {
      now.claims = [];
      now.closedPulls = ok([
        closedPull(40, 'merged', 'Bump minimatch to 3.1.0'),
        closedPull(39, 'merged', 'Bump minimatch to 3.1.1'),
      ]);
      now.patches.set(40, [{ path: 'package.json', patch: otherVersion }]);
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'overlap-wait')).toHaveLength(2);
    expect(driven.reached.filter((step) => step === 'slot')).toHaveLength(2);
  });

  test('once a pull request it waited for before review merged another change, makes again on a fresh checkout only what is left', async () => {
    const state = world();
    const near = patchLines({ path: 'package.json', patch: otherVersion });
    state.claims = [{ title: 'Bump minimatch to 3.1.1', pull: mergedNear, hunks: [near] }];
    state.effects['early-wait'] = [
      (now) => {
        now.claims = [];
        now.closedPulls = ok([closedPull(39, 'merged', 'Bump minimatch to 3.1.1')]);
        now.patches.set(39, [{ path: 'package.json', patch: otherVersion }]);
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    const again = driven.reached.indexOf('early-again');
    expect(driven.reached.slice(again, again + 4)).toEqual([
      'early-again',
      'early-landed',
      'early-overlap',
      'slot',
    ]);
    expect(driven.reached.filter((step) => step === 'review')).toHaveLength(1);
    expect(state.drafts[0]?.body).toContain(mergedNear);
  });

  test('starts again from its checkout reset to the new base, and records that base as the one it diffs against', async () => {
    const state = waitingOn(otherVersion);
    const newBase = 'e'.repeat(40);
    const merged = state.effects['overlap-wait']?.[0];
    state.effects['overlap-wait'] = [
      (now) => {
        merged?.(now);
        now.heads.set('main', newBase);
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(
      state.log.filter((line) => line.startsWith('slot:') || line.startsWith('place:')),
    ).toEqual([`place:${base}`, `place:${newBase}`]);
    expect(Implemented.parse(state.stored.get('base')).slot.base).toBe(newBase);
  });

  test('a run stored with a checkout that does not hold its recorded base goes back once to a fresh checkout of the base, and goes on', async () => {
    const before = waitingOn(otherVersion);
    const stale = 'e'.repeat(40);
    const fresh = 'f'.repeat(40);
    await drive(flow(before), before, team);
    const stored = Implemented.parse(before.stored.get('base'));
    const state = world();
    state.heads.set('main', fresh);
    state.offBase.push(stale);
    const input = { ...stored, slot: { ...stored.slot, base: stale } };
    const driven = await drive(flow(state), state, input, 'base');
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.slice(0, 5)).toEqual([
      'base',
      'verify',
      'checked',
      'slot',
      'stage-implement',
    ]);
    expect(state.log.filter((line) => line.startsWith('place:'))).toEqual([`place:${fresh}`]);
    expect(Implemented.parse(state.stored.get('base')).slot.base).toBe(fresh);
    expect(state.drafts).toHaveLength(1);
  });

  test('a run whose fresh checkout still does not hold its base fails with why, never going back a second time', async () => {
    const before = waitingOn(otherVersion);
    await drive(flow(before), before, team);
    const stored = Implemented.parse(before.stored.get('base'));
    const state = world();
    const stale = 'e'.repeat(40);
    state.heads.set('main', stale);
    state.offBase.push(stale);
    const input = { ...stored, slot: { ...stored.slot, base: stale } };
    const driven = await drive(flow(state), state, input, 'base');
    expect(driven.failure).toMatchObject({ code: 'error_checkout_off_base' });
    expect(driven.reached.filter((step) => step === 'slot')).toHaveLength(1);
  });

  test('a run pinned to a base commit never starts again from a fresh checkout, and goes on', async () => {
    const state = waitingOn(otherVersion);
    const driven = await drive(flow(state), state, { ...team, base });
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('overlap-again');
    expect(driven.reached.filter((step) => step === 'slot')).toHaveLength(1);
  });

  test('a check after the wait may take the list the forge kept and reads at most 3 pages', async () => {
    const state = waitingOn(otherVersion);
    await drive(flow(state), state, team);
    const again = state.closedReads
      .map((read) => read.request)
      .find((request) => request.pages === 3);
    expect(again).toMatchObject({ fresh: false, pages: 3 });
  });
});

describe('what triage reads of the pull requests merged or closed lately', () => {
  test('lists at most 10, merged in the last 7 days or closed in the last 30, that name a package the card fixes', async () => {
    const state = world();
    const named = Array.from({ length: 14 }, (_, index) =>
      closedAtTime(
        index + 40,
        index % 2 === 0 ? 'merged' : 'closed',
        'Bump minimatch',
        '2026-01-01T00:00:00Z',
      ),
    );
    state.closedPulls = ok([
      closedAtTime(20, 'merged', 'Bump minimatch to 3.1.2', '2025-12-20T00:00:00Z'),
      closedAtTime(21, 'merged', 'Bump semver to 7.6.0', '2026-01-01T00:00:00Z'),
      closedAtTime(22, 'closed', 'Bump minimatch to 3.1.1', '2025-12-10T00:00:00Z'),
      ...named,
    ]);
    await drive(flow(state), state, finding);
    const seen = Seen.parse(state.stored.get('stage-triage'));
    expect(seen.recent).toHaveLength(10);
    expect(seen.recent.map((pull) => pull.url)).toContain(
      'https://example.com/octo/example/pull/22',
    );
    expect(seen.recent.map((pull) => pull.url)).not.toContain(
      'https://example.com/octo/example/pull/20',
    );
    expect(seen.recent.map((pull) => pull.url)).not.toContain(
      'https://example.com/octo/example/pull/21',
    );
    const prompt = state.prompts.find((entry) => entry.includes('merged in the last 7 days'));
    expect(prompt).toContain('https://example.com/octo/example/pull/22');
    expect(prompt).toContain('closed without merging by acme-maintainer');
  });

  test('a forge that cannot be read leaves the list empty, noted on the run log, and triage goes on', async () => {
    const state = world();
    state.closedPulls = err(limited);
    const driven = await drive(flow(state), state, finding);
    expect(driven.failure).toBeUndefined();
    expect(Seen.parse(state.stored.get('stage-triage')).recent).toEqual([]);
    expect(state.log).toContain('unchecked:error_github_rate_limited');
    expect(state.drafts).toHaveLength(1);
  });
});
