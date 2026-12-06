import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { err, ok, type ClosedPull, type ProviderError } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { patchLines } from '../../src/card/landed';
import { cardToPr } from '../../src/card/workflow';
import { Seen, type ChangedLines } from '../../src/shared/state';
import { base, drive, ports, run, unexpected, world, type World } from '../shared/world';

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
  instruction: 'Upgrade minimatch again; the earlier pull request was closed by mistake.',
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
    closedAt: new Date('2026-01-01T12:00:00Z'),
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
function flow(state: World): Workflow {
  const own: ChangedLines[] = [patchLines({ path: 'package.json', patch: upgrade })];
  state.tree = { ...state.tree, recorded: ['package.json'], changed: ['package.json'], hunks: own };
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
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
  test('reads a replaced line as the base line it replaces, with the hash of the line it adds', () => {
    const added = createHash('sha256').update('    "minimatch": "^3.1.2",').digest('hex');
    expect(patchLines({ path: 'package.json', patch: upgrade })).toEqual({
      path: 'package.json',
      ranges: [{ start: 42, count: 1, added: added.slice(0, 16) }],
    });
  });

  test('reads an insertion as lines added after the line before it, and a file with no patch as whole', () => {
    const inserted = patchLines({ path: 'list.txt', patch: '@@ -10,3 +10,4 @@\n a\n b\n+c\n d' });
    expect(inserted.ranges).toEqual([
      { start: 11, count: 0, added: createHash('sha256').update('c').digest('hex').slice(0, 16) },
    ]);
    expect(patchLines({ path: 'logo.png' })).toEqual({ path: 'logo.png', ranges: [] });
  });
});

describe('the check against pull requests merged or closed lately', () => {
  test('ends a change a pull request merged since the base already makes as covered, pushing nothing and naming it', async () => {
    const state = world();
    state.closedPulls = ok([closedPull(31, 'merged')]);
    state.patches.set(31, [{ path: 'package.json', patch: upgrade }]);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-3)).toEqual(['landed', 'claim', 'ended']);
    expect(state.log).not.toContain('forge:branch');
    expect(state.drafts).toEqual([]);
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
    expect(state.closedReads).toEqual([true, true]);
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
