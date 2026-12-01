import {
  callKey,
  ok,
  untrusted,
  upstreamId,
  type FeedComment,
  type Forge,
  type PullRequest,
} from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { pullReview } from '../../src/pull/workflow';
import type { TreeFacts } from '../../src/shared/ports';
import { base, drive, made, ports, run, world, type World } from '../shared/world';

/** The head of the pull request under review. */
const head = 'c'.repeat(40);

/** A team member's labelled pull request, as the review feeder offers it. */
const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    version: '2026-01-02T03:04:05Z',
    authorId: 'member-1',
    title: 'Move the button',
    body: 'Moves it to the left.',
    labels: ['edgar-review'],
    url: 'https://github.com/octo/example/pull/12',
    state: 'open',
  },
};

/** The bouncer's verdicts: the finding upheld, or dropped. */
const rated = { risk: 'low', riskReason: 'Only the button moves' };
const upheld = JSON.stringify({ upheld: ['f1'], dropped: [], ...rated });
const clean = JSON.stringify({
  upheld: [],
  dropped: [{ id: 'f1', reason: 'Not real.' }],
  ...rated,
});

/** The comments a test's forge lists on the pull request, by world; none when a test sets none. */
const conversations = new WeakMap<World, FeedComment[]>();

/**
 * A comment on the pull request under review, as a forge lists it.
 * @param index Which comment it is, oldest first.
 * @param body What it says.
 * @returns The comment.
 */
function comment(index: number, body: string): FeedComment {
  return {
    commentId: `c${index}`,
    on: upstreamId.parse(team.item.upstreamId),
    onUrl: team.item.url,
    author: { id: 'member-2', email: undefined },
    body: untrusted(body),
    url: `${team.item.url}#comment-${index}`,
    createdAt: '2026-01-02T03:04:05Z',
    source: 'pull',
  };
}

/**
 * The data blocks of a prompt, each with the source it names and its text.
 * @param prompt The prompt.
 * @returns Each block's source and text.
 */
function blocks(prompt: string): { readonly from: string; readonly text: string }[] {
  return [
    ...prompt.matchAll(/<<<data-([0-9a-f]+)\nData from ([^.]*)\.[^\n]*\n([\s\S]*?)\ndata-\1>>>/g),
  ].map((match) => ({ from: match[2] ?? '', text: match[3] ?? '' }));
}

/**
 * The prompt pr.review's reviewer got last.
 * @param state The world.
 * @returns The prompt.
 */
function reviewerPrompt(state: World): string {
  return state.prompts.findLast((prompt) => prompt.startsWith('Review this pull request')) ?? '';
}

/** What the forge must never be asked to do for a review. */
const forbidden = [
  'approve',
  'merge',
  'ready',
  'openDraft',
  'branch',
  'rerun',
  'label',
  'editBody',
];

/**
 * Builds a forge over the world that answers the pull request and fails the test on any approval, merge or other write but the push.
 * @param state The world.
 * @param shape Changes what the forge says of the pull request.
 * @param protectedHeads The branches the forge protects.
 * @param dropped The optional forge calls this forge leaves out.
 * @returns The forge.
 */
function guarded(
  state: World,
  shape: (pull: PullRequest) => PullRequest,
  protectedHeads: readonly string[],
  dropped: readonly Optional[],
): Forge {
  const inner = ports(state).forges.get('github');
  if (inner === undefined) throw new Error('the world has no forge');
  const pull: PullRequest = {
    number: 12,
    url: team.item.url,
    head: 'move-button',
    headSha: head,
    headRepository: 'octo/example',
    author: 'member-1',
    base: 'main',
    draft: false,
    state: 'open',
  };
  const refused = Object.fromEntries(
    forbidden.map((name) => [
      name,
      () => {
        throw new Error(`pr.review asked the forge to ${name}`);
      },
    ]),
  );
  const forge = {
    ...inner,
    pull: async () => {
      state.log.push('forge:pull');
      return ok(shape(pull));
    },
    ...(dropped.includes('branchProtected')
      ? {}
      : {
          branchProtected: async (_repository: string, branch: string) =>
            ok(protectedHeads.includes(branch)),
        }),
    ...(dropped.includes('commitOf')
      ? {}
      : { commitOf: async (_repository: string, sha: string) => ok(commitAt(state, sha)) }),
    ...(dropped.includes('comments')
      ? {}
      : { comments: async () => ok(conversations.get(state) ?? []) }),
    ...refused,
  };
  return forge;
}

/** An optional forge call a test forge can leave out. */
type Optional = 'branchProtected' | 'commitOf' | 'comments';

/** A forge with every optional call. */
const every: readonly Optional[] = [];

/** A forge that cannot describe a commit. */
const undescribed: readonly Optional[] = ['commitOf'];

/**
 * Reads a commit as the forge would: the one the run pushed with its own parents and message, and any other as a person's commit on the head the run checked out.
 * @param state The world.
 * @param sha The commit.
 * @returns Its parents and message.
 */
function commitAt(state: World, sha: string): { parents: readonly string[]; message: string } {
  const pushed = sha === made ? state.commits.at(-1) : undefined;
  if (pushed === undefined) return { parents: [head], message: 'Move the button again' };
  const merged = pushed.merge === undefined ? [] : [pushed.merge];
  return { parents: [pushed.expectedHead, ...merged], message: pushed.message };
}

/**
 * Leaves the pull request as the forge said it.
 * @param pull The pull request.
 * @returns The same pull request.
 */
function same(pull: PullRequest): PullRequest {
  return pull;
}

/**
 * Says the pull request comes from a fork.
 * @param pull The pull request.
 * @returns The pull request from a fork.
 */
function forked(pull: PullRequest): PullRequest {
  return { ...pull, headRepository: 'outsider/example' };
}

/**
 * Leaves out the repository the pull request's head is in.
 * @param pull The pull request.
 * @returns The pull request without it.
 */
function headless(pull: PullRequest): PullRequest {
  const { headRepository: _headRepository, ...rest } = pull;
  return rest;
}

/**
 * Says another person opened the pull request.
 * @param pull The pull request.
 * @returns The pull request by another author.
 */
function stranger(pull: PullRequest): PullRequest {
  return { ...pull, author: 'member-2' };
}

/**
 * Leaves out who opened the pull request.
 * @param pull The pull request.
 * @returns The pull request without its author.
 */
function nameless(pull: PullRequest): PullRequest {
  const { author: _author, ...rest } = pull;
  return rest;
}

/**
 * Says the pull request goes into another branch than the default one.
 * @param pull The pull request.
 * @returns The pull request into a release branch.
 */
function retargeted(pull: PullRequest): PullRequest {
  return { ...pull, base: 'release/1.x' };
}

/**
 * Leaves out the branch the pull request goes into.
 * @param pull The pull request.
 * @returns The pull request without its base.
 */
function baseless(pull: PullRequest): PullRequest {
  const { base: _base, ...rest } = pull;
  return rest;
}

/**
 * Builds pr.review over a world's fakes, with the guarded forge.
 * @param state The world.
 * @param shape Changes what the forge says of the pull request.
 * @param protectedHeads The branches the forge protects.
 * @param dropped The optional forge calls the forge leaves out.
 * @returns The workflow.
 */
function flow(
  state: World,
  shape: (pull: PullRequest) => PullRequest = same,
  protectedHeads: readonly string[] = [],
  dropped: readonly Optional[] = [],
): Workflow {
  const forges = new Map([['github', guarded(state, shape, protectedHeads, dropped)]]);
  const built = pullReview({ ...ports(state), forges });
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Builds a fixer turn that leaves the tree at a fingerprint and sets what the next round's bouncer says.
 * @param fingerprint The tree's fingerprint after the fix.
 * @param bounce The bouncer's next reply.
 * @returns The effect.
 */
function fixTo(fingerprint: string, bounce: string): (state: World) => void {
  return (state) => {
    const tree: TreeFacts = {
      ...state.tree,
      fingerprint: { kind: 'computed', value: fingerprint },
    };
    state.tree = tree;
    state.replies.bounce = bounce;
  };
}

describe('pullReview', () => {
  test("reviews a labelled team pull request, fixes what the bouncer upheld and pushes onto the pull request's own head", async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    state.onMain.add(base);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).toContain(`merge:${head}:${base}`);
    expect(
      state.commits.map(({ branch, expectedHead, merge }) => [branch, expectedHead, merge]),
    ).toEqual([['move-button', head, undefined]]);
    expect(state.owed.at(-1)?.desired).toBe('Reviewed it and pushed 1 fix.');
    expect(state.toSource.at(-1)).toBe(state.owed.at(-1)?.slot);
    expect(state.notified).toMatchObject([
      {
        key: 'review_done:01900000-0000-7000-8000-000000000001',
        notice: {
          kind: 'review_done',
          summary: 'Reviewed it and pushed 1 fix.',
          pulls: [
            {
              repository: 'octo/example',
              number: 12,
              url: team.item.url,
              title: 'Move the button',
            },
          ],
        },
      },
    ]);
  });

  test('pushes the fixes as a merge commit with the base when the head does not hold it yet', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    await drive(flow(state), state, team);
    expect(state.commits.map(({ expectedHead, merge }) => [expectedHead, merge])).toEqual([
      [head, base],
    ]);
  });

  test("an outside author's pull request is never checked out, reviewed or pushed to", async () => {
    const state = world();
    const driven = await drive(flow(state), state, { ...team, trust: 'outside' });
    expect(driven.reached).toEqual(['slot']);
    expect(driven.failure?.code).toBe('error_flow_read_only');
    expect([state.log, state.commits, state.notified]).toEqual([[], [], []]);
  });

  test.each([
    ['in another repository', 'outsider/example#12', same, 'error_pull_repository_mismatch'],
    ['from a fork', team.item.upstreamId, forked, 'error_pull_fork'],
    ['from a head the forge does not name', team.item.upstreamId, headless, 'error_pull_fork'],
    ['opened by another author', team.item.upstreamId, stranger, 'error_pull_author_mismatch'],
    [
      'whose author the forge does not name',
      team.item.upstreamId,
      nameless,
      'error_pull_author_mismatch',
    ],
    [
      'into another branch than the default',
      team.item.upstreamId,
      retargeted,
      'error_pull_base_not_default',
    ],
    [
      'into a base the forge does not name',
      team.item.upstreamId,
      baseless,
      'error_pull_base_not_default',
    ],
  ])(
    'a pull request %s is never checked out or pushed to',
    async (_name, upstreamId, shape, code) => {
      const state = world();
      state.replies.bounce = upheld;
      state.effects.fix = [fixTo('tree-2', clean)];
      const input = { ...team, item: { ...team.item, upstreamId } };
      const driven = await drive(flow(state, shape), state, input);
      expect(driven.reached).toEqual(['slot']);
      expect(driven.failure?.code).toBe(code);
      expect(state.log.some((entry) => entry.startsWith('merge:'))).toBe(false);
      expect(state.commits).toEqual([]);
    },
  );

  test('a pull request from a branch the forge protects is never checked out or pushed to', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    const driven = await drive(flow(state, same, ['move-button']), state, team);
    expect(driven.reached).toEqual(['slot']);
    expect(driven.failure?.code).toBe('error_pull_head_protected');
    expect(state.commits).toEqual([]);
  });

  test.each(['.github/workflows/ci.yml', '.edgar/notes.md', 'edgar.toml', 'edgar.config.ts'])(
    'refuses a fixer edit of %s, which a review always protects, while the pull request may change it',
    async (path) => {
      const changed = ['src/button.ts', path];
      const state = world();
      state.tree = { ...state.tree, recorded: changed, changed };
      state.replies.bounce = upheld;
      const edited = (each: World) => {
        each.contents.set(path, 'the fixer wrote this');
      };
      const fixed = fixTo('tree-2', clean);
      state.effects.fix = [(each) => [edited, fixed].forEach((effect) => effect(each))];
      const driven = await drive(flow(state), state, team);
      expect(driven.failure?.code).toBe('error_protected_path');
      expect(state.commits).toEqual([]);
      const kept = world();
      kept.tree = { ...kept.tree, recorded: changed, changed };
      kept.replies.bounce = upheld;
      kept.effects.fix = [fixTo('tree-2', clean)];
      expect((await drive(flow(kept), kept, team)).failure).toBeUndefined();
      expect(kept.commits.map(({ branch }) => branch)).toEqual(['move-button']);
    },
  );

  test('refuses to check out a pull request when the forge cannot tell whether its head branch is protected', async () => {
    const state = world();
    const driven = await drive(flow(state, same, [], ['branchProtected']), state, team);
    expect(driven.reached).toEqual(['slot']);
    expect(driven.failure?.code).toBe('error_pull_head_unchecked');
  });

  test.each(['CODEOWNERS', 'docs/CODEOWNERS', 'tools/edgar.toml', 'tools/edgar.config.ts'])(
    'refuses a fixer edit of %s, which a review always protects',
    async (path) => {
      const changed = ['src/button.ts', path];
      const state = world();
      state.tree = { ...state.tree, recorded: changed, changed };
      state.replies.bounce = upheld;
      const edited = (each: World) => {
        each.contents.set(path, 'the fixer wrote this');
      };
      const fixed = fixTo('tree-2', clean);
      state.effects.fix = [(each) => [edited, fixed].forEach((effect) => effect(each))];
      const driven = await drive(flow(state), state, team);
      expect(driven.failure?.code).toBe('error_protected_path');
    },
  );

  test.each([
    ['the commit the run pushed', made, every, 'found'],
    ['the head the run checked out', head, every, 'absent'],
    ['a commit a person pushed', 'e'.repeat(40), every, 'error_pull_branch_moved'],
    ['a commit the forge cannot describe', made, undescribed, 'error_pull_branch_moved'],
  ])(
    'a lost push answer with the branch at %s is read right',
    async (_name, at, dropped, expected) => {
      const state = world();
      state.replies.bounce = upheld;
      state.effects.fix = [fixTo('tree-2', clean)];
      const workflow = flow(state, same, [], dropped);
      expect((await drive(workflow, state, team)).failure).toBeUndefined();
      state.heads.set('move-button', at);
      const step = workflow.steps.find((entry) => entry.name === 'push');
      if (step?.kind !== 'remote' || step.delivery !== 'lookup')
        throw new Error('push has no lookup');
      const key = callKey.parse('d'.repeat(64));
      const found = await step.lookup(
        { runId: run, step: 'push' },
        key,
        new AbortController().signal,
      );
      const read = found.ok
        ? found.value === 'absent'
          ? 'absent'
          : 'found'
        : 'code' in found.error
          ? found.error.code
          : found.error.kind;
      expect(read).toBe(expected);
    },
  );

  test("never pushes fixes to the project's default branch", async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    const driven = await drive(
      flow(state, (pull) => ({ ...pull, head: 'main' })),
      state,
      team,
    );
    expect(driven.failure?.code).toBe('error_pull_default_branch');
    expect(state.commits).toEqual([]);
  });

  test('lets through a protected path the pull request changes while the fixer left it as the pull request wrote it', async () => {
    const state = world();
    state.project = { ...state.project, protected: ['src/**'] };
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits.map(({ branch }) => branch)).toEqual(['move-button']);
  });

  test('refuses a protected path the fixer changed after the pull request wrote it', async () => {
    const state = world();
    state.project = { ...state.project, protected: ['src/**'] };
    state.replies.bounce = upheld;
    const edited = (each: World) => {
      each.contents.set('src/button.ts', 'the fixer wrote this');
    };
    const fixed = fixTo('tree-2', clean);
    state.effects.fix = [(each) => [edited, fixed].forEach((effect) => effect(each))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_protected_path');
    expect(state.commits).toEqual([]);
  });

  test('a clean first round pushes nothing and says so on the pull request', async () => {
    const state = world();
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits).toEqual([]);
    expect(state.owed.at(-1)?.desired).toBe('Reviewed it and found nothing to fix.');
  });

  test('a pull request that conflicts with its base is not reviewed, and the run says why', async () => {
    const state = world();
    state.conflicts = ['src/button.ts'];
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toEqual(['slot', 'checked-out', 'ended']);
    expect(driven.failure?.code).toBe('error_pull_unreviewable');
    expect(state.log).not.toContain('agent:review');
  });

  test("a check the pull request fails goes on to the review, listed for the reviewer with the forge's checks and the conversation, all fenced", async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false };
    conversations.set(state, [comment(1, 'Please keep the old label.')]);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).toContain('agent:review');
    const fenced = blocks(reviewerPrompt(state));
    expect(fenced).toContainEqual({
      from: 'the checks',
      text: '- unit: failed\n- build: pending on the forge',
    });
    expect(fenced).toContainEqual({
      from: 'a comment on the pull request',
      text: 'Please keep the old label.',
    });
    expect(fenced).toContainEqual({
      from: 'the pull request',
      text: 'Move the button\n\nMoves it to the left.',
    });
    expect(state.commits).toEqual([]);
  });

  test('the review reads the 30 newest comments, each cut to 1000 characters, and none from a forge that cannot list them', async () => {
    const state = world();
    const long = Array.from({ length: 35 }, (_, index) =>
      comment(index, `${index} ${'x'.repeat(1500)}`),
    );
    conversations.set(state, long);
    await drive(flow(state), state, team);
    const read = blocks(reviewerPrompt(state)).filter(
      (block) => block.from === 'a comment on the pull request',
    );
    expect(read.map((block) => block.text.split(' ')[0])).toEqual(
      Array.from({ length: 30 }, (_, index) => String(index + 5)),
    );
    expect(read.every((block) => block.text.length === 1000)).toBe(true);
    const silent = world();
    conversations.set(silent, long);
    expect(
      (await drive(flow(silent, same, [], ['comments']), silent, team)).failure,
    ).toBeUndefined();
    expect(reviewerPrompt(silent)).not.toContain('a comment on the pull request');
  });

  test('a check whose program is missing stops the run before the review, and nothing is pushed', async () => {
    const state = world();
    state.verifyExit = { exitCode: 127, timedOut: false };
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_check_command_missing');
    expect(state.log).not.toContain('agent:review');
    expect(state.commits).toEqual([]);
  });

  test('a check a fix made fail stops the run, and the fix is not pushed', async () => {
    const state = world();
    state.replies.bounce = upheld;
    const broke = (each: World) => {
      each.verifyExit = { exitCode: 1, timedOut: false };
    };
    const fixed = fixTo('tree-2', clean);
    state.effects.fix = [(each) => [broke, fixed].forEach((effect) => effect(each))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_verify_failed');
    expect(state.commits).toEqual([]);
  });

  test('a check the pull request already failed does not hold back the push of a fix', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false };
    state.replies.bounce = upheld;
    state.effects.fix = [fixTo('tree-2', clean)];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits.map(({ branch }) => branch)).toEqual(['move-button']);
  });

  test.each([
    ['a clean review', team, (_state: World) => undefined, 'ended'],
    [
      'a fixed review',
      team,
      (state: World) => {
        state.replies.bounce = upheld;
        state.effects.fix = [fixTo('tree-2', clean)];
      },
      'ended',
    ],
    [
      'a stuck loop a person stops',
      team,
      (state: World) => {
        state.replies.bounce = upheld;
        state.effects.fix = [fixTo('tree-2', upheld), fixTo('tree-1', upheld)];
        state.answers.push({ answer: 'stop' });
      },
      'ended',
    ],
    [
      'a stuck loop a person ships',
      team,
      (state: World) => {
        state.replies.bounce = upheld;
        state.effects.fix = [fixTo('tree-2', upheld), fixTo('tree-1', upheld)];
        state.answers.push({ answer: 'ship' });
      },
      'ended',
    ],
    [
      'a conflict',
      team,
      (state: World) => {
        state.conflicts = ['src/button.ts'];
      },
      'ended',
    ],
    ['an outside author', { ...team, trust: 'outside' }, (_state: World) => undefined, 'slot'],
  ])(
    '%s never asks the forge to approve, merge or open anything',
    async (_name, input, setUp, last) => {
      const state = world();
      setUp(state);
      const driven = await drive(flow(state), state, input);
      expect(driven.reached.at(-1)).toBe(last);
      const writes = state.log.filter((entry) =>
        forbidden.some((name) => entry === `forge:${name}`),
      );
      expect(writes).toEqual([]);
      expect(state.commits.every((commit) => commit.branch === 'move-button')).toBe(true);
    },
  );
});
