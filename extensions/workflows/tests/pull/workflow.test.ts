import {
  callKey,
  err,
  ok,
  untrusted,
  upstreamId,
  type FeedComment,
  type EvidenceRequest,
  type Forge,
  type Problem,
  type PullRequest,
  type ReviewLevel,
} from '@edgar/core';
import { adoptable, type RecordedStep, type Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { authorOnlyText, doneText, movedText, unlinkedText } from '../../src/pull/answers';
import { Posted } from '../../src/pull/state';
import { performedText } from '../../src/shared/messages';
import { unjudged } from '../../src/card/revet';
import { pullReview } from '../../src/pull/workflow';
import type { TreeFacts } from '../../src/shared/ports';
import { recorded } from '../fixtures/registries';
import {
  bouncerFindingLimit,
  diffLimit,
  reviewerFindingLimit,
  upheldLimit,
} from '../../src/shared/state';
import {
  base,
  drive,
  made,
  moves,
  ports,
  run,
  unexpected,
  world,
  type World,
} from '../shared/world';
import { pushSeconds } from '../../src/shared/define';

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

/** The bouncer's verdict that upholds the finding. */
const rated = { risk: 'low', riskReason: 'Only the button moves' };
const upheld = JSON.stringify({ upheld: ['f1'], dropped: [], ...rated });

/** The comments a test's forge lists on the pull request, by world; none when a test sets none. */
const conversations = new WeakMap<World, FeedComment[]>();

/** What a world becomes when the run checks out a head, by world and head. */
const checkouts = new WeakMap<World, Map<string, (state: World) => void>>();

/** A commit the pull request's author pushes after the review, and the one after it. */
const newer = 'e'.repeat(40);
const newest = 'f'.repeat(40);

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
 * A comment on the pull request written after every question the run asked so far.
 * @param author Who wrote it.
 * @param body What it says.
 * @returns The comment.
 */
function later(author: string, body: string): FeedComment {
  const at = new Date(Date.now() + 60_000).toISOString();
  return { ...comment(9, body), author: { id: author, email: undefined }, createdAt: at };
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
const forbidden = ['approve', 'merge', 'ready', 'open', 'branch', 'rerun', 'label', 'editBody'];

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
      return ok(shape({ ...pull, headSha: state.pullHead ?? head }));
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
 * Builds pr.review over a world's fakes, with the guarded forge, at the level that asks the author about every finding before it fixes any, unless a level is given.
 * @param state The world.
 * @param shape Changes what the forge says of the pull request.
 * @param protectedHeads The branches the forge protects.
 * @param dropped The optional forge calls the forge leaves out.
 * @param level The level of the pull request's author.
 * @returns The workflow.
 */
function flow(
  state: World,
  shape: (pull: PullRequest) => PullRequest = same,
  protectedHeads: readonly string[] = [],
  dropped: readonly Optional[] = [],
  level: ReviewLevel = 'ask_everything',
): Workflow {
  const forges = new Map([['github', guarded(state, shape, protectedHeads, dropped)]]);
  state.levels.set(team.item.authorId, level);
  const faked = ports(state);
  const merge: typeof faked.merge = async (context, repository, commits, signal) => {
    checkouts.get(state)?.get(commits.head)?.(state);
    return faked.merge(context, repository, commits, signal);
  };
  const built = pullReview({ ...faked, merge, forges });
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Builds pr.review over a world's fakes at the default level, Just fix it.
 * @param state The world.
 * @returns The workflow.
 */
function fixing(state: World): Workflow {
  return flow(state, same, [], every, 'just_fix_it');
}

/**
 * Builds a fixer turn that leaves the tree at a fingerprint.
 * @param fingerprint The tree's fingerprint after the fix.
 * @returns The effect.
 */
function fixTo(fingerprint: string): (state: World) => void {
  return (state) => {
    const tree: TreeFacts = {
      ...state.tree,
      fingerprint: { kind: 'computed', value: fingerprint },
    };
    state.tree = tree;
  };
}

/**
 * An answer from the pull request's author, as a comment carries it.
 * @param answer The option, or none for words alone.
 * @param text The words beside it.
 * @returns The answer.
 */
function byAuthor(answer?: string, text?: string): Record<string, string> {
  return {
    ...(answer === undefined ? {} : { answer }),
    ...(text === undefined ? {} : { text }),
    by: 'member-1',
  };
}

/** A diff of the pull request whose one hunk shows lines 10 to 14 of src/button.ts. */
const hunked = [
  'diff --git a/src/button.ts b/src/button.ts',
  'index 1111111..2222222 100644',
  '--- a/src/button.ts',
  '+++ b/src/button.ts',
  '@@ -10,4 +10,5 @@ export function click() {',
  '   const busy = state.busy;',
  '+  if (busy) return;',
  '   submit();',
  '   done();',
  '   return;',
].join('\n');

/**
 * Sets the reviewer's findings and lets the bouncer uphold them all, with the diff that has one hunk, a pull request that changes each finding's file, and a checkout whose files read as the pull request's head.
 * @param state The world.
 * @param findings The reviewer's findings.
 */
function reviewing(state: World, findings: readonly Record<string, unknown>[]): void {
  state.replies.review = JSON.stringify({ findings });
  const ids = findings.map((finding) => finding.id);
  state.replies.bounce = JSON.stringify({ upheld: ids, dropped: [], ...rated });
  const paths = findings.flatMap((finding) =>
    typeof finding.path === 'string' ? [finding.path] : [],
  );
  const changed = [...new Set([...state.tree.changed, ...paths])];
  const recorded = [...new Set([...state.tree.recorded, ...paths])];
  state.tree = { ...state.tree, text: hunked, changed, recorded };
  state.trees.set(head, { ...state.tree, changed: [] });
}

/** A finding on lines the diff shows, with a one-click suggestion. */
const onHunk = {
  id: 'a',
  path: 'src/button.ts',
  line: { start: 11, end: 11 },
  severity: 'major',
  summary: 'Double submit on Enter.',
  why: 'A second Enter submits twice; ask @octocat.',
  suggestion: '  if (busy || locked) return;',
};

/**
 * A finding with a suggestion on one line the diff shows, under its own id.
 * @param line The line, from 10 to 14.
 * @returns The finding.
 */
function onLine(line: number): typeof onHunk {
  return { ...onHunk, id: `line-${line}`, line: { start: line, end: line } };
}

/** A finding on lines outside every hunk. */
const offHunk = { ...onHunk, id: 'b', line: { start: 40, end: 42 }, severity: 'suggestion' };

/** The second commit a test's forge makes. */
const second = 'd'.repeat(40);

/** When the author wrote during a fix, and the time after it, when the run reads the comments again. */
const during = '2026-01-02T03:10:00Z';
const after = '2026-01-02T03:20:00Z';

/**
 * The author's `Apply` under a finding's note, as a comment carries it.
 * @param thread The note's id.
 * @returns The answer.
 */
function underNote(thread: string): Record<string, string> {
  return { answer: 'discuss', text: 'Apply', by: 'member-1', thread };
}

/**
 * A fixer turn that changes the tree, after which the pull request's head reads as a commit, such as the one Edgar pushes next.
 * @param at The head the pull request reads as after the fix.
 * @returns The effect.
 */
function ownPush(at: string): (state: World) => void {
  return (state) => {
    fixTo('tree-2')(state);
    state.pullHead = at;
  };
}

/** The forge's refusal of a push onto a head the branch is no longer at. */
const refusedPush: World['commit'] = { ok: false, error: { ...unexpected, kind: 'conflict' } };

/**
 * The author pushes a commit, so the branch moves and the forge refuses a push onto the head before it, until the run checks the new head out, which drops what the fixer left in the tree.
 * @param to The commit.
 * @param found What else the checkout of that commit holds.
 * @returns The effect.
 */
function authorPush(
  to: string,
  found: (state: World) => void = () => undefined,
): (state: World) => void {
  return (state) => {
    state.pullHead = to;
    state.commit = refusedPush;
    const known = checkouts.get(state) ?? new Map<string, (state: World) => void>();
    known.set(to, (each) => {
      fixTo(`tree-${to.slice(0, 7)}`)(each);
      each.commit = ok({ sha: made });
      found(each);
    });
    checkouts.set(state, known);
  };
}

/**
 * Runs several effects in order.
 * @param effects The effects.
 * @returns One effect.
 */
function all(...effects: ((state: World) => void)[]): (state: World) => void {
  return (state) => {
    for (const effect of effects) effect(state);
  };
}

/**
 * Keeps the fingerprint of the tree the fixer found.
 * @param found Where it is kept.
 * @returns The effect.
 */
function seen(found: unknown[]): (state: World) => void {
  return (state) => {
    found.push(state.tree.fingerprint);
  };
}

/**
 * The heads the run checked out, in order.
 * @param state The world.
 * @returns The commits.
 */
function checkedOutAt(state: World): readonly string[] {
  return state.log.flatMap((entry) =>
    entry.startsWith('merge:') ? [entry.split(':')[1] ?? ''] : [],
  );
}

/**
 * The prompts the fixer got, in order.
 * @param state The world.
 * @returns The prompts.
 */
function fixPrompts(state: World): readonly string[] {
  return state.prompts.filter((prompt) => prompt.startsWith('Apply these review findings'));
}

/**
 * The sentence that says which commit the review read and which newer ones it did not.
 * @param to The newest commit the run caught up with.
 * @returns The sentence.
 */
function unread(to: string): string {
  return `I reviewed ${head.slice(0, 7)} and did not review the newer commits up to ${to.slice(0, 7)}.`;
}

/** A finding about a whole file. */
const wholeFile = { id: 'c', path: 'src/form.ts', severity: 'blocker', summary: 'Drops the data.' };

/** A finding on a path every review protects. */
const workflowFile = {
  id: 'w',
  path: '.github/workflows/ci.yml',
  severity: 'major',
  summary: 'Runs on every branch.',
};

/**
 * The diff of a requirements file whose second line a change writes in place of av's pin.
 * @param line The line written.
 * @returns The diff.
 */
function pinned(line: string): string {
  return `diff --git a/requirements.txt b/requirements.txt\n--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1,2 +1,2 @@\n numpy==2.1.0\n-av==19.0.1\n+${line}\n`;
}

/** The refusal the checks hand the step after them, as the run stored it. */
const RefusedRound = z.object({ refusal: z.object({ code: z.string(), message: z.string() }) });

/**
 * A fixer turn after which the project's checks fail.
 * @param state The world.
 */
function brokenFix(state: World): void {
  state.verifyExit = { exitCode: 1, timedOut: false };
  fixTo('tree-2')(state);
}

/**
 * The first line of each commit the forge was asked to make.
 * @param state The world.
 * @returns The subjects.
 */
function subjects(state: World): readonly string[] {
  return state.commits.map((each) => each.message.split('\n')[0] ?? '');
}

/**
 * The comments the run owed on the pull request, by slot.
 * @param state The world.
 * @returns The slots.
 */
function commented(state: World): readonly string[] {
  return state.owed.map((write) => write.slot).filter((slot) => slot.startsWith('comment:'));
}

/**
 * Expects that a stopped review told whoever asked for it why, once, and told no channel anything.
 * @param state The world.
 * @param why What the reason holds.
 */
function expectStopped(state: World, why: string): void {
  expect(state.unfinished).toHaveLength(1);
  expect(state.unfinished[0]).toContain(why);
  expect(state.notified).toEqual([]);
}

describe('pullReview', () => {
  test('at the default level it fixes and pushes every finding with no question and no wait, then posts one review that names the fixing commit', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(state.asked).toEqual([]);
    expect(commented(state)).toEqual([]);
    expect(subjects(state)).toEqual(['Apply the review suggestions F1 F2']);
    expect(Posted.parse(state.stored.get('replied')).review).toMatchObject({
      pushed: made,
      held: ['src/button.ts', 'tests/button.test.ts'],
    });
    expect(state.log.indexOf('forge:review')).toBeGreaterThan(state.log.indexOf('forge:commit'));
    expect(state.reviews).toHaveLength(1);
    const [review] = state.reviews;
    const fixed = `Fixed in ${made.slice(0, 7)}.`;
    expect(review?.body).toContain(`\`src/button.ts:11\` Double submit on Enter. ${fixed}`);
    expect(review?.body).toContain(`\`src/button.ts:40-42\` Double submit on Enter. ${fixed}`);
    expect(review?.body).toEndWith(doneText);
    expect(review?.notes).toEqual([]);
    expect(review?.verdict).toBe('comment');
    expect(state.notified.at(-1)).toMatchObject({
      key: `review_done:${run}`,
      notice: { summary: `I applied F1 and F2 in ${made.slice(0, 7)}. ${performedText}` },
    });
    expect(state.unfinished).toEqual([]);
  });

  /**
   * Mounts a provider that shows one image, named anew each time it is asked.
   * @param state The world.
   * @returns The requests it heard.
   */
  function pictured(state: World): EvidenceRequest[] {
    const asked: EvidenceRequest[] = [];
    const shot = { name: 'desktop-light.png', contents: new Uint8Array([137, 80, 78, 71]) };
    state.publicAddress = 'https://edgar.example.com';
    state.evidence.set('screens', {
      collect: async (request) => {
        asked.push(request);
        state.keep = ok({ 'desktop-light.png': `${String(asked.length).repeat(32)}.png` });
        return ok({ section: '![desktop](evidence:desktop-light.png)', files: [shot] });
      },
    });
    return asked;
  }

  const picture = (time: number): string =>
    `https://edgar.example.com/pub/${String(time).repeat(32)}.png`;

  test("a review that fixes first takes the pictures once, of the fixes it pushes to a person's branch, which the one review shows", async () => {
    const state = world();
    const asked = pictured(state);
    reviewing(state, [onHunk]);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(state.kept.at(-1)).toEqual({
      mount: 'screens',
      names: ['desktop-light.png'],
      take: made,
    });
    const [review] = state.reviews;
    expect(review?.body).toContain(`![desktop](${picture(1)})`);
    expect(review?.body).toContain(`Taken at \`${made.slice(0, 7)}\`.`);
  });

  test('takes no pictures of a pull request a run of a card holds, whether the review posts at once or after its push, since that run shows its own', async () => {
    const pushing = world();
    const asked = pictured(pushing);
    reviewing(pushing, [onHunk]);
    pushing.effects.fix = [fixTo('tree-2')];
    pushing.writers = ['claimed'];
    pushing.held = true;
    const pushed = await drive(fixing(pushing), pushing, team);
    expect(pushed.failure).toBeUndefined();
    expect(pushing.handed).toHaveLength(1);
    const posting = world();
    const heard = pictured(posting);
    posting.held = true;
    reviewing(posting, [onHunk]);
    await drive(flow(posting), posting, team);
    expect([asked, heard]).toEqual([[], []]);
    expect(pushing.reviews[0]?.body).not.toContain('![desktop]');
    expect(posting.reviews[0]?.body).not.toContain('![desktop]');
  });

  test.each(['posted', 'threaded'])(
    'a run recorded up to %s before pictures were taken goes on under the steps that take them',
    (next) => {
      const workflow = flow(world());
      const pictures = new Set(['collect', 'retake']);
      const before = workflow.steps.filter((step) => !pictures.has(step.name));
      const upTo = before.findIndex((step) => step.name === next);
      const steps = before.slice(0, upTo + 1).map((step): RecordedStep => ({
        name: step.name,
        stage: step.stage,
        kind: step.kind,
        status: step.name === next ? 'pending' : 'succeeded',
        jumpTo: null,
      }));
      expect(steps.map((step) => step.name)).toContain('round');
      expect(adoptable(workflow, { steps, waitingOn: null, waitSignal: null })).toBe(true);
    },
  );

  test('a review that fixes first and pushes nothing shows the pictures of the head it read, or says why when its checkout holds the unpushed fix', async () => {
    const refused = world();
    const asked = pictured(refused);
    reviewing(refused, [onHunk]);
    refused.replies.fix = JSON.stringify({ refusal: 'The edit was refused.' });
    await drive(fixing(refused), refused, team);
    expect(asked).toHaveLength(1);
    expect(refused.reviews[0]?.body).toContain(`![desktop](${picture(1)})`);
    expect(refused.reviews[0]?.body).toContain(`Taken at \`${head.slice(0, 7)}\`.`);
    const broken = world();
    const heard = pictured(broken);
    reviewing(broken, [onHunk]);
    broken.effects.fix = [
      (next) => {
        brokenFix(next);
        next.tree = { ...next.tree, text: `${next.tree.text}+  edited();\n` };
      },
    ];
    await drive(fixing(broken), broken, team);
    expect(heard).toEqual([]);
    expect(broken.reviews[0]?.body).toContain(
      'The evidence from `screens` could not be collected: `error_evidence_unshown`.',
    );
  });

  test('moves its card as before when it takes pictures: to review after the fixes it pushed and pictured, to waiting on whoever asked when it stops before pushing', async () => {
    const pushing = world();
    pictured(pushing);
    reviewing(pushing, [onHunk]);
    pushing.effects.fix = [fixTo('tree-2')];
    expect((await drive(fixing(pushing), pushing, team)).failure).toBeUndefined();
    expect(moves(pushing)).toEqual(['working', 'review']);
    const stopping = world();
    pictured(stopping);
    reviewing(stopping, [onHunk]);
    stopping.replies.fix = JSON.stringify({ refusal: 'The edit was refused.' });
    await drive(fixing(stopping), stopping, team);
    expect(stopping.reviews[0]?.body).toContain(`![desktop](${picture(1)})`);
    expect(moves(stopping)).toEqual(['working', 'waiting:requester']);
  });

  test('a review that fixes first and pushes nothing takes no pictures it cannot prove show the head it read: a diff cut to its limit, or a checkout it cannot read, says why', async () => {
    const cut = world();
    const asked = pictured(cut);
    reviewing(cut, [onHunk]);
    cut.tree = { ...cut.tree, text: `${cut.tree.text}${'+  line();\n'.repeat(diffLimit / 10)}` };
    cut.replies.fix = JSON.stringify({ refusal: 'The edit was refused.' });
    await drive(fixing(cut), cut, team);
    expect(asked).toEqual([]);
    expect(cut.reviews[0]?.body).toContain(
      'The evidence from `screens` could not be collected: `error_evidence_unshown`.',
    );
    const unreadable = world();
    const heard = pictured(unreadable);
    reviewing(unreadable, [onHunk]);
    unreadable.replies.fix = JSON.stringify({ refusal: 'The edit was refused.' });
    unreadable.effects.fix = [
      (next) => {
        next.treeFailures.push(base);
      },
    ];
    await drive(fixing(unreadable), unreadable, team);
    expect(heard).toEqual([]);
    expect(unreadable.reviews[0]?.body).toContain(
      'The evidence from `screens` could not be collected: `error_evidence_unread`.',
    );
  });

  test('a review whose check of the run holding the pull request fails posts without pictures and says why', async () => {
    const state = world();
    const asked = pictured(state);
    state.held = 'unread';
    reviewing(state, [onHunk]);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(asked).toEqual([]);
    expect(state.reviews[0]?.body).toContain(
      'The evidence from `screens` could not be collected: `error_evidence_unread`.',
    );
  });

  test("reads the level of the pull request's author once, for the pictures and the plan", async () => {
    const state = world();
    pictured(state);
    let reads = 0;
    const read = state.levels.get.bind(state.levels);
    state.levels.get = (account) => {
      reads += 1;
      return read(account);
    };
    reviewing(state, [onHunk]);
    await drive(flow(state), state, team);
    expect(reads).toBe(1);
  });

  test('a review posted before the fix shows the first pictures, and its summary the pictures of the push', async () => {
    const state = world();
    const asked = pictured(state);
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    state.onMain.add(base);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(asked).toHaveLength(2);
    expect(state.reviews[0]?.body).toContain(`![desktop](${picture(1)})`);
    expect(state.reviews[0]?.body).toContain(`Taken at \`${head.slice(0, 7)}\`.`);
    expect(state.owed.at(-1)?.desired).toStartWith(
      `I applied F1 in ${made.slice(0, 7)}. ${doneText}\n\n`,
    );
    expect(state.owed.at(-1)?.desired).toContain(`![desktop](${picture(2)})`);
  });

  test('a finding only a person can check is posted open beside the others and never sent to the fixer', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    const person = {
      id: offHunk.id,
      evidence: 'The session has no database.',
      personCheck: true,
      personNeeds: 'environment',
    };
    state.replies.bounce = JSON.stringify({ upheld: [onHunk.id, person], dropped: [], ...rated });
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(subjects(state)).toEqual(['Apply the review suggestions F1']);
    const [review] = state.reviews;
    const fixed = `Fixed in ${made.slice(0, 7)}.`;
    expect(review?.body).toContain(`\`src/button.ts:11\` Double submit on Enter. ${fixed}`);
    expect(review?.body).toContain('`src/button.ts:40-42` Double submit on Enter.');
    expect(review?.body).not.toContain(`\`src/button.ts:40-42\` Double submit on Enter. ${fixed}`);
  });

  test('a fix that puts a file the pull request changed back as the base has it pushes that file too', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.onMain.add(base);
    state.effects.fix = [
      (fixing) => {
        fixTo('tree-2')(fixing);
        fixing.tree = { ...fixing.tree, recorded: ['src/button.ts'], changed: ['src/button.ts'] };
      },
    ];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(
      state.commits.map((commit) => [commit.merge, commit.files.map((file) => file.path)]),
    ).toEqual([[undefined, ['src/button.ts', 'tests/button.test.ts']]]);
    expect(Posted.parse(state.stored.get('replied')).review.held).toEqual(['src/button.ts']);
  });

  test("reads the author's own level when it plans: Ask me about everything fixes nothing and asks about every finding", async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.levels.set(team.item.authorId, 'ask_everything');
    const forges = new Map([['github', guarded(state, same, [], every)]]);
    const built = pullReview({ ...ports(state), forges });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.commits).toEqual([]);
    expect(state.reviews).toHaveLength(1);
    expect(Posted.parse(state.stored.get('apply')).review.asks).toEqual(['F1', 'F2']);
  });

  test("reads the author's own level when it plans: Review only pushes nothing and asks nothing", async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.levels.set(team.item.authorId, 'review_only');
    const forges = new Map([['github', guarded(state, same, [], every)]]);
    const built = pullReview({ ...ports(state), forges });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(state.commits).toEqual([]);
    expect(state.asked).toEqual([]);
    expect(commented(state)).toEqual([]);
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]?.body).toContain('`src/button.ts:40-42` Double submit on Enter.');
    expect(state.reviews[0]?.body).not.toContain('Fixed in');
  });

  test('at the default level a finding on a protected path is never fixed or pushed, nobody is asked about it, and the review says it is left as found', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }, workflowFile]);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(state.asked).toEqual([]);
    const prompt = state.prompts.findLast((entry) => entry.startsWith('Apply these review'));
    expect(prompt).not.toContain('.github/workflows/ci.yml');
    const [review] = state.reviews;
    expect(review?.body).toContain(`Double submit on Enter. Fixed in ${made.slice(0, 7)}.`);
    expect(review?.body).toContain('`.github/workflows/ci.yml` Runs on every branch. Open.');
    expect(review?.body).toContain(
      'F2 is on a path this project marks protected, so I left it for you as found.',
    );
    expect(state.owed.filter((write) => write.slot.startsWith('comment:question'))).toEqual([]);
  });

  test('a finding in a file the pull request does not change is reported to its author and never fixed, beside the real defects a check failing the same way on the base commit shows outside it', async () => {
    const state = world();
    const elsewhere = {
      id: 'b',
      path: 'src/date.ts',
      severity: 'major',
      summary: 'The date is parsed in local time.',
    };
    const old = { id: 'c', path: 'src/legacy.ts', summary: 'The cache never expires.' };
    const red = { exitCode: 1, timedOut: false, output: 'Error: src/legacy.ts:3 fails to parse' };
    state.verifyExit = red;
    state.baseline = red;
    reviewing(state, [onHunk]);
    state.replies.review = JSON.stringify({ findings: [onHunk, elsewhere, old] });
    const unrelated = { id: 'c', kind: 'unrelated', reason: 'Code the change never calls.' };
    state.replies.bounce = JSON.stringify({ upheld: ['a', 'b'], dropped: [unrelated], ...rated });
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    const prompt = fixPrompts(state).at(-1) ?? '';
    expect(prompt).toContain('src/button.ts');
    expect(prompt).not.toContain('src/date.ts');
    const [review] = state.reviews;
    expect(review?.body).toContain('The date is parsed in local time. Open.');
    expect(review?.body).toContain(
      'F2 is in code this pull request calls but does not change, so I did not change it on your branch.',
    );
    expect(review?.body).toContain('- The cache never expires (src/legacy.ts)');
  });

  test('a finding whose path is written another way than a changed file is fixed on its branch, never reported as outside it', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, path: './src/button.ts', severity: 'blocker' }]);
    state.tree = { ...state.tree, changed: ['src/button.ts'], recorded: ['src/button.ts'] };
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(fixPrompts(state).at(-1) ?? '').toContain('src/button.ts');
    const [review] = state.reviews;
    expect(review?.body).toContain(`Double submit on Enter. Fixed in ${made.slice(0, 7)}.`);
    expect(review?.body).not.toContain('calls but does not change');
  });

  test('a finding in a file past the first 200 the pull request changes is fixed on its branch, never reported as outside it', async () => {
    const state = world();
    const many = Array.from({ length: 200 }, (_, index) => `src/filler/${index}.ts`);
    state.tree = { ...state.tree, changed: many, recorded: many };
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(fixPrompts(state).at(-1) ?? '').toContain('src/button.ts');
    const [review] = state.reviews;
    expect(review?.body).toContain(`Double submit on Enter. Fixed in ${made.slice(0, 7)}.`);
    expect(review?.body).not.toContain('calls but does not change');
  });

  test('a fix that would leave the pull request with no change at all pushes nothing and the run goes on', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.effects.fix = [
      (fixing) => {
        fixTo('tree-2')(fixing);
        fixing.tree = { ...fixing.tree, changed: [] };
      },
    ];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits).toEqual([]);
    expect(state.log).not.toContain('forge:commit');
    expect(state.reviews).toHaveLength(1);
  });

  test("a fix that asks for a dependency version no release satisfies pushes nothing, and the one review says why, while the pull request's own lines were never judged", async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    const asked = 'https://pypi.org/simple/av/';
    const releases = await recorded('pypi.json');
    state.registry.set(asked, [() => new Response(releases)]);
    state.tree = { ...state.tree, text: `${hunked}\n${pinned('av==19.0.2')}` };
    state.effects.fix = [
      (next) => {
        fixTo('tree-2')(next);
        next.contents.set('requirements.txt', 'numpy==2.1.0\nav>19.0.2\n');
        next.tree = { ...next.tree, text: `${hunked}\n${pinned('av>19.0.2')}` };
        next.trees.set(head, { ...next.tree, text: pinned('av>19.0.2') });
      },
    ];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.registryCalls).toEqual([asked]);
    expect(state.commits).toEqual([]);
    expect(state.reviews).toHaveLength(1);
    const { refusal } = RefusedRound.parse(state.stored.get('passed'));
    expect(refusal.code).toBe('error_dependency_unresolved');
    expect(state.reviews[0]?.body).toContain(refusal.message);
  });

  test("a fix judges only the lines it added: a version the pull request's author wrote stays the author's, and the fix is pushed", async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    const releases = await recorded('pypi.json');
    state.registry.set('https://pypi.org/simple/av/', [() => new Response(releases)]);
    state.contents.set('requirements.txt', 'numpy==2.1.0\nav>19.0.2\n');
    state.tree = { ...state.tree, text: `${hunked}\n${pinned('av>19.0.2')}` };
    state.effects.fix = [
      (next) => {
        fixTo('tree-2')(next);
        next.trees.set(head, { ...next.tree, text: hunked });
      },
    ];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.registryCalls).toEqual([]);
    expect(state.log).toContain('forge:commit');
  });

  test('at the default level a fix whose checks fail pushes nothing, and the one review says so with every finding open', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    state.effects.fix = [brokenFix];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(state.commits).toEqual([]);
    expect(commented(state)).toEqual([]);
    expect(state.reviews).toHaveLength(1);
    const [review] = state.reviews;
    expect(review?.body).toContain('Double submit on Enter. Open.');
    expect(review?.body).toContain(
      'I fixed F1, but these checks did not pass after the fix, so I pushed nothing: unit.',
    );
    expect(review?.verdict).toBe('changes');
    expectStopped(
      state,
      'I fixed F1, but these checks did not pass after the fix, so I pushed nothing: unit. F1 is still open.',
    );
  });

  test('at the default level a fixer that will not fix the findings posts the review with them open and says why', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.replies.fix = JSON.stringify({ refusal: 'The edit was refused.' });
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(state.commits).toEqual([]);
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]?.body).toContain('I did not fix F1: The edit was refused.');
    const why = 'I did not fix F1: The edit was refused. I pushed nothing. F1 is still open.';
    expectStopped(state, why);
    expect(state.unfinished).toEqual([why]);
  });

  test.each([
    [
      'a refusal',
      (state: World) => {
        state.replies.fix = JSON.stringify({ refusal: '*'.repeat(1000) });
      },
    ],
    [
      'the names of the checks that failed after the fix',
      (state: World) => {
        const unit = state.project.checks[0];
        if (unit === undefined) throw new Error('the world has no check');
        const named = (letter: string) => ({ ...unit, name: letter.repeat(90) });
        state.project = { ...state.project, checks: 'abcdefghijkl'.split('').map(named) };
        state.effects.fix = [brokenFix];
      },
    ],
  ] as const)(
    'at the default level %s too long to keep still posts the review, cut',
    async (_name, set) => {
      const state = world();
      reviewing(state, [onHunk]);
      set(state);
      const driven = await drive(fixing(state), state, team);
      expect(driven.failure).toBeUndefined();
      expect(state.reviews).toHaveLength(1);
      expect(state.commits).toEqual([]);
      expectStopped(state, 'F1 is still open.');
    },
  );

  test('the push of the fixes gets minutes, since a push sends every file and commit one request after another', () => {
    const push = flow(world()).steps.find((step) => step.name === 'push');
    expect(push?.kind === 'remote' ? [push.delivery, push.runSeconds] : []).toEqual([
      'lookup',
      pushSeconds,
    ]);
  });

  test('an unanswered question closes after 24 hours, and the review ends with what it asked still open', async () => {
    const state = world();
    reviewing(state, [onHunk, { ...workflowFile, severity: 'blocker' }]);
    state.effects.fix = [fixTo('tree-2')];
    state.answers.push(null);
    const workflow = flow(state, same, [], every, 'ask_blockers');
    const driven = await drive(workflow, state, team);
    const wait = workflow.steps.find((step) => step.name === 'apply');
    const limit =
      wait?.kind === 'wait' ? [wait.timeoutSeconds, wait.closes, wait.outlivesDeadline] : [];
    expect(limit).toEqual([86_400, true, true]);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(state.asked).toHaveLength(1);
    expect(subjects(state)).toEqual(['Apply the review suggestions F1']);
    const fixed = `I applied F1 in ${made.slice(0, 7)}.`;
    expect(state.owed.at(-1)?.desired).toBe(
      `${fixed} No answer came within 24 hours. F2 is still open. ${doneText}`,
    );
    expect(state.notified.at(-1)).toMatchObject({
      key: `review_done:${run}`,
      notice: { summary: `${fixed} No answer came within 24 hours. F2 is still open.` },
    });
    expect(state.unfinished).toEqual([]);
  });

  test('a run stored before fix-first, waiting at apply with its review posted, still finishes under the new code', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    const old = await drive(flow(state), state, team);
    expect(old.waiting).toBe('apply');
    const stored = Posted.parse(state.stored.get('apply'));
    const { asks: _asks, ...review } = stored.review;
    const waiting = { ...stored, review };
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, waiting, 'apply');
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(subjects(state)).toEqual(['Apply the review suggestions F1']);
    expect(state.reviews).toHaveLength(1);
    expect(state.noteReplies.map((reply) => reply.body)).toEqual([
      `Applied in ${made.slice(0, 7)}.`,
    ]);
    expect(state.owed.at(-1)?.desired).toBe(`I applied F1 in ${made.slice(0, 7)}. ${doneText}`);
  });

  test("posts a review, and pushes what the author applies onto the pull request's own head", async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    state.onMain.add(base);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).toContain(`merge:${head}:${base}`);
    expect(state.reviews.map(({ commit, verdict }) => [commit, verdict])).toEqual([
      [head, 'comment'],
    ]);
    expect(
      state.commits.map(({ branch, expectedHead, merge }) => [branch, expectedHead, merge]),
    ).toEqual([['move-button', head, undefined]]);
    expect(state.commits[0]?.message).toBe(`Apply the review suggestions F1\n\nEdgar-Run: ${run}`);
    expect(state.owed.at(-1)?.desired).toBe(`I applied F1 in ${made.slice(0, 7)}. ${doneText}`);
    expect(state.toSource.at(-1)).toBe(state.owed.at(-1)?.slot);
    expect(state.notified.at(-1)).toMatchObject({
      key: `review_done:${run}`,
      notice: {
        kind: 'review_done',
        summary: `I applied F1 in ${made.slice(0, 7)}. ${performedText}`,
        risk: undefined,
        pulls: [
          { repository: 'octo/example', number: 12, url: team.item.url, title: 'Move the button' },
        ],
      },
    });
    expect(state.notified.at(-1)?.notice).not.toHaveProperty('change');
  });

  test('moves its card to working when it starts and to review once the review is done, handing it over to no one', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(moves(state)).toEqual(['working', 'review']);
    expect(moves(state)).not.toContain('done');
  });

  test('moves its card to waiting on the author while it asks, back to working on their answer, and to review at the end', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(moves(state)).toEqual(['working', 'waiting:requester', 'working', 'review']);
  });

  test('moves the card of a pull request it cannot review to waiting on whoever asked, and never to working', async () => {
    const state = world();
    state.conflicts = ['src/button.ts'];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_pull_unreviewable');
    expect(moves(state)).toEqual(['waiting:requester-or-nobody']);
  });

  test('pushes the fixes as a merge commit with the base when the head does not hold it yet', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    await drive(flow(state), state, team);
    expect(state.commits.map(({ expectedHead, merge }) => [expectedHead, merge])).toEqual([
      [head, base],
    ]);
  });

  test.each([
    ['a non-ASCII name', 'src/caf\\303\\251.ts', 'src/café.ts'],
    ['a name with a tab', 'src/one\\ttwo.ts', 'src/one\ttwo.ts'],
  ])(
    'a finding on lines a hunk shows of a file git quotes for %s becomes a note on its real path',
    async (_case, quoted, path) => {
      const state = world();
      reviewing(state, [{ ...onHunk, path }]);
      const text = hunked
        .replace(
          'diff --git a/src/button.ts b/src/button.ts',
          `diff --git "a/${quoted}" "b/${quoted}"`,
        )
        .replace('--- a/src/button.ts', `--- "a/${quoted}"`)
        .replace('+++ b/src/button.ts', `+++ "b/${quoted}"`);
      state.tree = { ...state.tree, text };
      state.trees.set(head, { ...state.tree, changed: [] });
      await drive(flow(state), state, team);
      expect(state.reviews[0]?.notes.map((note) => [note.path, note.start])).toEqual([[path, 11]]);
    },
  );

  test('a finding on lines a hunk shows becomes a note with its suggestion, one outside a hunk, with no lines, or on a file the base changed does not, and the text lists them all', async () => {
    const state = world();
    const elsewhere = { ...onHunk, id: 'd', path: 'src/menu.ts' };
    reviewing(state, [onHunk, offHunk, wholeFile, elsewhere]);
    state.trees.set(head, { ...state.tree, changed: ['src/menu.ts'] });
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    const [review] = state.reviews;
    expect(review?.notes).toEqual([
      {
        path: 'src/button.ts',
        start: 11,
        end: 11,
        body: '**F1 · major** Double submit on Enter.\n\nA second Enter submits twice; ask `@octocat`.',
        suggestion: '  if (busy || locked) return;',
      },
    ]);
    expect(review?.body).toBe(
      [
        `Reviewed ${head.slice(0, 7)}: 1 blocker, 2 major, 1 suggestion.`,
        '- **F1 · major** `src/button.ts:11` Double submit on Enter.\n- **F2 · suggestion** `src/button.ts:40-42` Double submit on Enter.\n- **F3 · blocker** `src/form.ts` Drops the data.\n- **F4 · major** `src/menu.ts:11` Double submit on Enter.',
        'These checks had not finished when I reviewed: `build`.',
        'Tell me in a reply to my question below which of these I should apply.',
      ].join('\n\n'),
    );
    expect(review?.verdict).toBe('changes');
  });

  test('places a note from the whole diff when the diff the reviewer read is cut', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    const padding = Array.from({ length: 1500 }, (_, index) => `+line ${index} ${'x'.repeat(40)}`);
    const text = [
      'diff --git a/src/big.ts b/src/big.ts',
      '--- /dev/null',
      '+++ b/src/big.ts',
      '@@ -0,0 +1,1500 @@',
      ...padding,
      hunked,
    ].join('\n');
    state.tree = { ...state.tree, text };
    state.trees.set(head, { ...state.tree, changed: [] });
    await drive(flow(state), state, team);
    expect(reviewerPrompt(state)).toContain('The diff is cut at a line');
    expect(state.reviews[0]?.notes.map((note) => note.path)).toEqual(['src/button.ts']);
  });

  test('a review with no blocker only comments, and one with no upheld finding says there is nothing to change, asks nothing and pushes nothing', async () => {
    const state = world();
    reviewing(state, [offHunk]);
    await drive(flow(state), state, team);
    expect(state.reviews[0]?.verdict).toBe('comment');
    const clean = world();
    const driven = await drive(flow(clean), clean, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(-5)).toEqual(['posted', 'noted', 'offered', 'replied', 'ended']);
    expect(clean.reviews.map(({ verdict, body, notes }) => [verdict, body, notes])).toEqual([
      [
        'comment',
        `Reviewed ${head.slice(0, 7)}: nothing to change.\n\nThese checks had not finished when I reviewed: \`build\`.`,
        [],
      ],
    ]);
    expect([clean.asked, clean.commits]).toEqual([[], []]);
    expect(clean.owed.some((write) => write.slot.startsWith('comment:reviewed'))).toBe(false);
    expect(clean.notified.at(-1)?.notice).toMatchObject({
      summary: 'Reviewed it and found nothing to change.',
    });
  });

  test('a reviewer that could not read the change says why in the review, escaped, and asks nothing', async () => {
    const state = world();
    state.replies.review = JSON.stringify({ unreviewed: 'The *diff* is binary.' });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.reviews[0]?.body.split('\n\n')[0]).toBe(
      `I could not review ${head.slice(0, 7)}: The \\*diff\\* is binary.`,
    );
    expect(state.asked).toEqual([]);
    expect(state.notified.at(-1)?.notice).toMatchObject({ summary: 'Could not review it.' });
  });

  test('the review names the checks that did not pass', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false };
    await drive(flow(state), state, team);
    expect(state.reviews[0]?.body).toBe(
      `Reviewed ${head.slice(0, 7)}: nothing to change.\n\nThese checks did not pass: \`unit\` (failed).\n\nThese checks had not finished when I reviewed: \`build\`.`,
    );
  });

  test.each([
    [
      'the same way, so it fails on the base branch too',
      'Error: refused at port 4101',
      'fails on the base branch too',
    ],
    [
      'another way, so the check environment is broken',
      'Error: refused at port 4102',
      'fails without this change too: the check environment',
    ],
  ])(
    'a check that fails on the base commit %s is named so to the reviewer and in the review',
    async (_name, output, said) => {
      const state = world();
      state.verifyExit = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4101' };
      state.baseline = { exitCode: 1, timedOut: false, output };
      await drive(flow(state), state, team);
      expect(state.reviews[0]?.body).toContain(`\`unit\` (failed, ${said})`);
      const prompt = reviewerPrompt(state);
      expect(prompt).toContain('- unit: failed, and fails ');
      expect(prompt).toContain('never report a finding from a check that also fails on the base');
    },
  );

  test('a check that fails only on the pull request is named as failed, as before', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4101' };
    await drive(flow(state), state, team);
    expect(state.reviews[0]?.body).toContain('`unit` (failed).');
    expect(reviewerPrompt(state)).toContain('- unit: failed\n');
  });

  test('a check the pull request fails before any fix is stored as failed, never as passed, while the review goes on', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4101' };
    await drive(flow(state), state, team);
    expect(state.stored.get('passed')).toMatchObject({ verify: { verdict: 'failed' } });
    expect(state.reviews).toHaveLength(1);
  });

  test('checks that all pass are stored as passed', async () => {
    const state = world();
    await drive(flow(state), state, team);
    expect(state.stored.get('passed')).toMatchObject({ verify: { verdict: 'passed' } });
  });

  test('a lost answer to the review posts no second one, since its operation is the same', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    const workflow = flow(state);
    await drive(workflow, state, team);
    const step = workflow.steps.find((entry) => entry.name === 'posted');
    if (step?.kind !== 'remote') throw new Error('posted is not remote');
    const again = await step.call(
      { runId: run, step: 'posted' },
      state.stored.get('posted'),
      callKey.parse('d'.repeat(64)),
      new AbortController().signal,
    );
    expect(again.ok).toBe(true);
    expect(state.log.filter((entry) => entry === 'forge:review')).toHaveLength(2);
    expect(state.reviews).toHaveLength(1);
  });

  test('asks the author once in full, with how to answer, and after that in one line, offering only Apply all and Skip as buttons', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.answers.push(byAuthor(undefined, 'Why does Enter matter?'));
    state.replies.discuss = JSON.stringify({ reply: 'It submits twice.', revised: [] });
    await drive(flow(state), state, team);
    const questions = state.owed.filter((write) => write.slot.startsWith('comment:question'));
    expect(questions.map((write) => write.desired)).toEqual([
      [
        'Which of my findings should I apply? Reply with one of these on the first line:',
        '',
        '- `Apply all` to apply every finding.',
        '- `Apply` and the finding ids, such as `Apply F1 F3`, to apply only those.',
        '- `Skip` to apply none.',
        '',
        "Or reply `fix it` or `skip` under a finding's note to apply or leave only that one.",
        '',
        'Ask me anything about a finding in a reply, and I will answer here. Only the author of this pull request or a workspace Admin can approve changes.',
        '',
        'If you commit a suggestion yourself with its "Commit suggestion" button, the branch moves: what you choose after it goes on top of the new commit, which this review does not read.',
      ].join('\n'),
      'When you are ready, reply `Apply all`, `Apply` and the finding ids, or `Skip`.',
    ]);
    expect(state.asked[0]?.options.map((option) => option.label)).toEqual(['Apply all', 'Skip']);
    expect(state.asked[0]?.recommendation).toBeUndefined();
  });

  test.each([
    ['Apply and ids on the next line', byAuthor('apply', 'f2\nKeep the old name.'), 'F2'],
    [
      'Apply with ids on its own line, in the order of the findings',
      byAuthor(undefined, 'Apply F2, F1'),
      'F1 F2',
    ],
    ['Apply after a mention', byAuthor(undefined, '@edgar Apply F2.'), 'F2'],
    ['Apply with a colon', byAuthor(undefined, 'Apply: F2'), 'F2'],
  ])('%s applies only the findings named', async (_name, answer, ids) => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.answers.push(answer);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.message.split('\n')[0]).toBe(`Apply the review suggestions ${ids}`);
    const prompt =
      state.prompts.findLast((entry) => entry.startsWith('Apply these review findings')) ?? '';
    expect(prompt).toContain('F2 src/button.ts:40-42');
    expect(prompt.includes('F1 src/button.ts:11 ')).toBe(ids.includes('F1'));
  });

  test.each([
    ['Apply with ids joined by and', 'Apply F1 and F3', 'F1 F3'],
    ['Apply with ids joined by &', 'Apply F3 & F1', 'F1 F3'],
    ['Apply all with words after it', 'Apply all, thanks', 'F1 F2 F3'],
    ['Apply all with please', 'apply all please', 'F1 F2 F3'],
  ])('%s, as a comment carries it, applies with no discussion', async (_name, text, ids) => {
    const state = world();
    reviewing(state, [onHunk, onLine(12), onLine(13)]);
    state.answers.push({ answer: 'discuss', text, by: 'member-1' });
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(state.log).not.toContain('agent:discuss');
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.message.split('\n')[0]).toBe(`Apply the review suggestions ${ids}`);
  });

  test.each([
    ['an id the review does not have', 'Apply F9'],
    ['Apply all that takes a finding out', 'Apply all but F2'],
  ])(
    'an Apply with %s is told the ids it can name and asked again, with no discussion',
    async (_name, text) => {
      const state = world();
      reviewing(state, [onHunk, onLine(12)]);
      state.answers.push(
        { answer: 'discuss', text, by: 'member-1' },
        { answer: 'discuss', text: 'Apply F1', by: 'member-1' },
      );
      state.effects.fix = [fixTo('tree-2')];
      const driven = await drive(flow(state), state, team);
      expect(state.log).not.toContain('agent:discuss');
      expect(driven.failure).toBeUndefined();
      const again = state.owed.find((write) => write.slot === `comment:question:${run}:apply:2`);
      expect(again?.desired).toStartWith('I could not tell which findings to apply.');
      expect(again?.desired).toContain('F1, F2');
      expect(state.asked).toHaveLength(3);
      expect(state.commits[0]?.message.split('\n')[0]).toBe('Apply the review suggestions F1');
    },
  );

  test.each([
    ['a refused approval from another team member', { answer: 'apply_all', by: 'member-2' }],
    ['an unclear Apply from the author', { answer: 'discuss', text: 'Apply F9', by: 'member-1' }],
  ])("the author's Apply written in the same moment as %s still counts", async (_name, answer) => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(answer);
    state.effects.apply = [
      (each) => {
        conversations.set(each, [later('member-1', 'Apply all')]);
      },
    ];
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits).toHaveLength(1);
    expect(state.asked).toHaveLength(1);
  });

  test('Skip from the author applies nothing and says so', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('skip'));
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('agent:fix');
    expect(state.commits).toEqual([]);
    expect(state.owed.at(-1)?.desired).toBe(`I applied nothing, as you asked. ${doneText}`);
  });

  test.each([
    ['another team member', { answer: 'apply_all', by: 'member-2' }, authorOnlyText],
    ['the web app, which names nobody', { answer: 'apply_all' }, unlinkedText],
    ['a skip from another team member', { answer: 'skip', by: 'member-2' }, authorOnlyText],
  ])(
    'an approval from %s is refused in the one comment that asks again',
    async (_name, answer, why) => {
      const state = world();
      reviewing(state, [onHunk]);
      state.answers.push(answer);
      const driven = await drive(flow(state), state, team);
      expect(driven.waiting).toBe('apply');
      const slot = `comment:question:${run}:apply:2`;
      const again = state.owed.find((write) => write.slot === slot);
      expect(again?.desired).toStartWith(`${why} When you are ready, reply`);
      expect(state.toSource).toContain(slot);
      expect(state.owed.filter((write) => write.slot.includes('refused'))).toEqual([]);
      expect(state.asked).toHaveLength(2);
      expect(state.log).not.toContain('agent:fix');
    },
  );

  test("a workspace Admin's web Apply all on another person's pull request applies the findings", async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.admins.add('admin-1');
    state.answers.push({ answer: 'apply_all', by: 'admin-1' });
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.asked).toHaveLength(1);
    expect(state.commits.map((each) => each.message.split('\n')[0])).toEqual([
      'Apply the review suggestions F1',
    ]);
    expect(state.owed.at(-1)?.desired).toBe(`I applied F1 in ${made.slice(0, 7)}. ${doneText}`);
  });

  test('a refused web answer starts the next question notice with why in its text, and keeps its brief one question', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push({ answer: 'apply_all' });
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    const again = state.notified.find((entry) => entry.key === 'question:apply:2')?.notice;
    const said = again?.kind === 'question' ? again : undefined;
    expect(said?.question).toStartWith(`${unlinkedText} I posted my review.`);
    const brief = said?.brief ?? '';
    expect(brief).not.toMatch(/[.!?]\s+\S/);
    expect(brief.length).toBeLessThanOrEqual(240);
    expect(brief).toEndWith('which findings should I apply?');
  });

  test('a discussion from anyone on the team is answered on the pull request, escaped, and a revised suggestion goes into its note thread', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push({ text: 'Is Enter really a problem?', by: 'member-2' });
    state.replies.discuss = JSON.stringify({
      reply: 'Yes: @octocat saw it.\n\nIt submits twice.',
      revised: [{ id: 'F1', suggestion: '  if (busy) return false;', why: 'Return a value.' }],
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    const prompt = state.prompts.findLast((entry) => entry.startsWith('You reviewed')) ?? '';
    expect(blocks(prompt)).toContainEqual({
      from: 'the person',
      text: 'Is Enter really a problem?',
    });
    const answered = state.owed.find((write) => write.slot === `comment:discussed-1:${run}`);
    expect(answered?.desired).toBe('Yes: `@octocat` saw it.\n\nIt submits twice.');
    expect(state.toSource).toContain(`comment:discussed-1:${run}`);
    expect(state.noteReplies).toMatchObject([
      {
        note: '1',
        body: 'Here is a new suggestion for F1. Return a value.',
        suggestion: '  if (busy) return false;',
      },
    ]);
    expect(state.asked).toHaveLength(2);
  });

  test('a discussion with no revised suggestion posts nothing in a thread', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor(undefined, 'Why?'));
    state.replies.discuss = JSON.stringify({ reply: 'It submits twice.', revised: [] });
    await drive(flow(state), state, team);
    expect(state.noteReplies).toEqual([]);
  });

  test('a revised suggestion for a finding with no note is shown in the answer, in a fence longer than any backtick run in it', async () => {
    const state = world();
    reviewing(state, [offHunk]);
    state.answers.push(byAuthor(undefined, 'Can it be shorter?'));
    state.replies.discuss = JSON.stringify({
      reply: 'Yes.',
      revised: [{ id: 'F1', suggestion: 'const fence = "```";', why: 'Shorter.' }],
    });
    await drive(flow(state), state, team);
    const answered = state.owed.find((write) => write.slot === `comment:discussed-1:${run}`);
    expect(answered?.desired).toBe(
      'Yes.\n\nHere is a new suggestion for F1. Shorter.\n\n````\nconst fence = "```";\n````',
    );
    expect(state.noteReplies).toEqual([]);
  });

  test('pairs a placed note only with the finding sent as that note, by its path and both lines', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, id: 'x', line: { start: 11, end: 40 } }, onHunk]);
    state.answers.push(byAuthor(undefined, 'Shorter?'));
    state.replies.discuss = JSON.stringify({
      reply: 'Yes.',
      revised: [
        { id: 'F1', suggestion: 'a', why: 'One.' },
        { id: 'F2', suggestion: 'b', why: 'Two.' },
      ],
    });
    await drive(flow(state), state, team);
    expect(state.noteReplies.map(({ note, body }) => [note, body])).toEqual([
      ['1', 'Here is a new suggestion for F2. Two.'],
    ]);
  });

  test('a note deleted on the pull request skips its reply in the thread instead of failing the run', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor(undefined, 'Shorter?'), byAuthor('apply_all'));
    state.replies.discuss = JSON.stringify({
      reply: 'Yes.',
      revised: [{ id: 'F1', suggestion: '  if (busy) return;', why: 'Shorter.' }],
    });
    state.noteReply = { ok: false, error: { ...unexpected, kind: 'not_found' } };
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits).toHaveLength(1);
    expect(state.log.filter((entry) => entry === 'forge:replyNote')).toHaveLength(1);
    expect(state.log.filter((entry) => entry === 'forge:replyNotes')).toHaveLength(1);
  });

  test('the discussion ends the run declined past its limit, with nothing pushed', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.replies.discuss = JSON.stringify({ reply: 'It submits twice.', revised: [] });
    state.answers.push(...Array.from({ length: 11 }, () => byAuthor(undefined, 'Why?')));
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:discuss')).toHaveLength(10);
    expect(state.commits).toEqual([]);
    expect(state.owed.at(-1)?.slot).toStartWith('comment:ended:');
  });

  test('a branch that moved since the review is caught up with before the fix the author chose: the same findings are fixed on the new head, checked there before and after, and pushed onto it with one review and one summary', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all', 'Keep the old name.'));
    state.effects.apply = [authorPush(newer)];
    const found: unknown[] = [];
    state.effects.fix = [all(seen(found), fixTo('tree-2'))];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.slice(driven.reached.indexOf('chosen'))).toEqual([
      'chosen',
      'noted',
      'offered',
      'catch-up',
      'caught-up',
      'verify',
      'passed',
      'fix',
      'fixed',
      'verify',
      'passed',
      'writer',
      'push',
      'handed',
      'retake',
      'threaded',
      'replied',
      'ended',
    ]);
    expect(checkedOutAt(state)).toEqual([head, newer]);
    expect(found).toEqual([{ kind: 'computed', value: `tree-${newer.slice(0, 7)}` }]);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer]);
    expect(subjects(state)).toEqual(['Apply the review suggestions F1']);
    expect(state.log.filter((entry) => entry === 'agent:review')).toHaveLength(1);
    expect(state.reviews.map((review) => review.commit)).toEqual([head]);
    expect(state.noteReplies.map((reply) => reply.body)).toEqual([
      `Applied in ${made.slice(0, 7)}.`,
    ]);
    const [prompt = ''] = fixPrompts(state);
    expect(prompt).toContain(
      `The review read commit ${head}, and newer commits were pushed since.`,
    );
    expect(prompt).toContain('F1 src/button.ts:11');
    expect(prompt).toContain('Keep the old name.');
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 in ${made.slice(0, 7)}. ${unread(newer)} ${doneText}`,
    );
    expect(state.owed.filter((write) => write.slot.startsWith('comment:reviewed'))).toHaveLength(1);
  });

  test('a branch that moved during the review is caught up with before the fix made first, and the one review names the commit it read and the newer ones it did not', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    state.effects.bounce = [authorPush(newer)];
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(checkedOutAt(state)).toEqual([head, newer]);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer]);
    expect(state.reviews).toHaveLength(1);
    const [review] = state.reviews;
    expect(review?.commit).toBe(newer);
    expect(review?.body).toStartWith(`Reviewed ${head.slice(0, 7)}: 1 blocker.`);
    expect(review?.body).toContain(`Fixed in ${made.slice(0, 7)}.`);
    expect(review?.body).toContain(unread(newer));
    expect(review?.verdict).toBe('comment');
    expect(commented(state)).toEqual([]);
    expect(state.notified.at(-1)?.notice).toMatchObject({
      summary: `I applied F1 in ${made.slice(0, 7)}. ${unread(newer)}`,
    });
  });

  test("a branch that moved during the fix refuses the push, and the run catches up: the first fix's edits are gone, the fixer runs again on the new head with no earlier problem in its prompt, and nothing is said twice", async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    const answer = state.replies.fix ?? '';
    const found: unknown[] = [];
    state.effects.fix = [
      (each) => {
        each.replies.fix = 'not JSON';
      },
      all(fixTo('tree-2'), authorPush(newer), (each) => {
        each.replies.fix = answer;
      }),
      all(seen(found), fixTo('tree-2')),
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(driven.cancelled).toBeUndefined();
    expect(state.commits.map((each) => each.expectedHead)).toEqual([head, newer]);
    expect(found).toEqual([{ kind: 'computed', value: `tree-${newer.slice(0, 7)}` }]);
    expect(fixPrompts(state)).toHaveLength(3);
    expect(fixPrompts(state)[1]).toContain('not JSON');
    expect(fixPrompts(state)[2]).not.toContain('not JSON');
    expect(state.reviews).toHaveLength(1);
    expect(state.noteReplies).toHaveLength(1);
    expect(commented(state).filter((slot) => !slot.includes('question'))).toEqual([
      `comment:reviewed:${run}`,
    ]);
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 in ${made.slice(0, 7)}. ${unread(newer)} ${doneText}`,
    );
  });

  test('a branch that moved during a fix made first is caught up with, and the review is posted once, after the push that landed', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.effects.fix = [all(fixTo('tree-2'), authorPush(newer)), fixTo('tree-2')];
    const driven = await drive(fixing(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(state.commits.map((each) => each.expectedHead)).toEqual([head, newer]);
    expect(state.reviews).toHaveLength(1);
    expect(state.log.filter((entry) => entry === 'forge:review')).toHaveLength(1);
    expect(state.log.lastIndexOf('forge:commit')).toBeLessThan(state.log.indexOf('forge:review'));
    expect(state.reviews[0]?.body).toContain(`Fixed in ${made.slice(0, 7)}.`);
    expect(state.reviews[0]?.body).toContain(unread(newer));
  });

  test('a branch that moved before the fix and again during it is caught up with twice', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [authorPush(newer)];
    state.effects.fix = [all(fixTo('tree-2'), authorPush(newest)), fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(checkedOutAt(state)).toEqual([head, newer, newest]);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer, newest]);
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 in ${made.slice(0, 7)}. ${unread(newest)} ${doneText}`,
    );
  });

  test.each([
    ['ends the run declined when the author chose the fix', 'ask_everything'],
    ['posts the review with the finding open when the fix came first', 'just_fix_it'],
  ] as const)('a branch that moves again after three catch-ups %s', async (_name, level) => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    const heads = ['1', '2', '3', '4'].map((digit) => digit.repeat(40));
    state.effects.fix = heads.map((to) => all(fixTo('tree-2'), authorPush(to)));
    const driven = await drive(flow(state, same, [], every, level), state, team);
    const said = `${movedText} ${unread('3'.repeat(40))}`;
    expect(checkedOutAt(state)).toEqual([head, ...heads.slice(0, 3)]);
    expect(state.commits).toHaveLength(4);
    expect(state.reviews).toHaveLength(1);
    expect(state.noteReplies).toEqual([]);
    if (level === 'ask_everything') {
      expect(driven.cancelled?.code).toBe('error_flow_declined');
      expect(state.owed.at(-1)?.desired).toBe(said);
      expect(state.toSource).toContain(`comment:ended:${run}`);
      return;
    }
    expect(driven.cancelled).toBeUndefined();
    expect(state.reviews[0]?.body).toContain('Double submit on Enter. Open.');
    expect(state.reviews[0]?.body).toContain(movedText);
    expect(state.reviews[0]?.body).toContain(unread('3'.repeat(40)));
    expectStopped(state, movedText);
  });

  test('a finding the newer commits already fixed is applied with nothing to change: no commit is pushed, also when the tree the fixer left is not the one the review read, and a review that fixed first and pushed nothing shows the pictures of the newest head', async () => {
    const chosen = world();
    reviewing(chosen, [onHunk]);
    chosen.answers.push(byAuthor('apply_all'));
    chosen.effects.apply = [authorPush(newer)];
    await drive(flow(chosen), chosen, team);
    expect(chosen.commits).toEqual([]);
    expect(chosen.owed.at(-1)?.desired).toBe(
      `I found nothing to change for F1. ${unread(newer)} ${doneText}`,
    );
    const first = world();
    pictured(first);
    reviewing(first, [{ ...onHunk, severity: 'blocker' }]);
    first.effects.bounce = [authorPush(newer)];
    await drive(fixing(first), first, team);
    expect(first.commits).toEqual([]);
    expect(first.reviews).toHaveLength(1);
    expect(first.reviews[0]?.body).toContain(`Taken at \`${newer.slice(0, 7)}\`.`);
    expect(first.reviews[0]?.body).toContain('Nothing left to change on the newer commits.');
    expect(first.reviews[0]?.verdict).toBe('comment');
  });

  test('a fix on the new head that leaves the tree as the review first read it is still pushed', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [
      authorPush(newer, (each) => {
        each.tree = { ...each.tree, fingerprint: { kind: 'failed' } };
      }),
    ];
    state.effects.fix = [fixTo('tree-1')];
    await drive(flow(state), state, team);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer]);
  });

  test('what the checks write on the new head is not pushed as a fix the fixer did not make', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [authorPush(newer)];
    const faked = ports(state);
    const merge: typeof faked.merge = async (context, repository, commits, signal) => {
      checkouts.get(state)?.get(commits.head)?.(state);
      return faked.merge(context, repository, commits, signal);
    };
    const checks: typeof faked.checks = () => async () => {
      fixTo('tree-checked')(state);
      return ok(state.verifyExit);
    };
    state.levels.set(team.item.authorId, 'ask_everything');
    const forges = new Map([['github', guarded(state, same, [], every)]]);
    const built = pullReview({ ...faked, merge, checks, forges });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(checkedOutAt(state)).toEqual([head, newer]);
    expect(state.commits).toEqual([]);
  });

  test("withdraws its request for changes with its own commit once the author's newer commit left nothing to change for the last blocker", async () => {
    const state = world();
    const blocking = { severity: 'blocker' };
    reviewing(state, [
      { ...onHunk, ...blocking },
      { ...onLine(12), ...blocking },
    ]);
    state.answers.push(underNote('1'), underNote('2'));
    state.effects.fix = [ownPush(made)];
    state.effects.apply = [() => undefined, authorPush(newer)];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(state.commits).toHaveLength(1);
    expect(state.dismissed.map((each) => each.message)).toEqual([
      `The blockers are applied in ${made.slice(0, 7)}.`,
    ]);
  });

  test("a check the author's newer commit fails is not blamed on the fix, which is pushed", async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [
      authorPush(newer, (each) => {
        each.verifyExit = { exitCode: 1, timedOut: false };
      }),
    ];
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer]);
  });

  test("a check the reviewed head failed and the author's newer commit mended is the fix's fault when it fails after it", async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false };
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [
      authorPush(newer, (each) => {
        each.verifyExit = { exitCode: 0, timedOut: false };
      }),
    ];
    state.effects.fix = [brokenFix];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_verify_failed');
    expect(state.commits).toEqual([]);
    expect(state.owed.at(-1)?.slot).toStartWith('comment:ended:');
    expect(state.owed.at(-1)?.desired).toBe(
      `I made the changes, but these checks did not pass after them: unit. I pushed nothing. ${unread(newer)}`,
    );
  });

  test('checks whose program the host lacks on the new head stop nothing: the chosen fix is made, and a review of a fix made first is posted', async () => {
    const missing = (each: World) => {
      each.verifyExit = { exitCode: 127, timedOut: false };
    };
    const chosen = world();
    reviewing(chosen, [onHunk]);
    chosen.answers.push(byAuthor('apply_all'));
    chosen.effects.apply = [authorPush(newer, missing)];
    const driven = await drive(flow(chosen), chosen, team);
    expect(driven.failure).toBeUndefined();
    expect(chosen.log).toContain('agent:fix');
    const first = world();
    reviewing(first, [onHunk]);
    first.effects.bounce = [authorPush(newer, missing)];
    expect((await drive(fixing(first), first, team)).failure).toBeUndefined();
    expect(first.reviews).toHaveLength(1);
    expect(first.reviews[0]?.body).toContain('These checks did not pass: `unit` (unavailable).');
  });

  test.each([
    ['was closed', (pull: PullRequest): PullRequest => ({ ...pull, state: 'closed' }), 'closed'],
    ['was merged', (pull: PullRequest): PullRequest => ({ ...pull, state: 'merged' }), 'merged'],
    ['comes from a fork now', forked, 'comes from outsider/example'],
    ['goes into another branch now', retargeted, 'goes into release/1.x'],
    ['is named by another author now', stranger, 'was not opened by the author'],
  ])(
    'a pull request that moved and %s is not checked out again, and the run says why',
    async (_name, changed, why) => {
      const shape = (pull: PullRequest): PullRequest =>
        pull.headSha === newer ? changed(pull) : same(pull);
      const chosen = world();
      reviewing(chosen, [onHunk]);
      chosen.answers.push(byAuthor('apply_all'));
      chosen.effects.apply = [authorPush(newer)];
      const driven = await drive(flow(chosen, shape), chosen, team);
      expect(driven.cancelled?.code).toBe('error_flow_declined');
      expect(driven.cancelled?.message).toContain(why);
      expect(chosen.owed.at(-1)?.desired).toStartWith(
        `The branch moved since my review of ${head.slice(0, 7)}, and I could not apply F1 to its new head: `,
      );
      expect(checkedOutAt(chosen)).toEqual([head]);
      const first = world();
      reviewing(first, [onHunk]);
      first.effects.bounce = [authorPush(newer)];
      const level = 'just_fix_it';
      const after = await drive(flow(first, shape, [], every, level), first, team);
      expect(after).toMatchObject({ failure: undefined, waiting: undefined });
      expect(first.reviews).toHaveLength(1);
      expect(first.reviews[0]?.commit).toBe(head);
      expect(first.reviews[0]?.body).toContain('Double submit on Enter. Open.');
      expect(first.reviews[0]?.body).toContain('and I could not apply F1 to its new head: ');
      expect([chosen.commits, first.commits]).toEqual([[], []]);
      expectStopped(first, 'and I could not apply F1 to its new head: ');
      expect([...chosen.log, ...first.log]).not.toContain('agent:fix');
    },
  );

  test('a head branch the forge protects since the review is never checked out again or pushed to', async () => {
    const state = world();
    const protectedHeads: string[] = [];
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [
      all(authorPush(newer), () => {
        protectedHeads.push('move-button');
      }),
    ];
    const driven = await drive(flow(state, same, protectedHeads), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(driven.cancelled?.message).toContain('a branch the forge protects');
    expect(checkedOutAt(state)).toEqual([head]);
    expect(state.commits).toEqual([]);
  });

  test('a new head that conflicts with its base is not fixed, and the run says which path', async () => {
    const conflicting = (each: World) => {
      each.conflicts = ['src/button.ts'];
    };
    const chosen = world();
    reviewing(chosen, [onHunk]);
    chosen.answers.push(byAuthor('apply_all'));
    chosen.effects.apply = [authorPush(newer, conflicting)];
    const driven = await drive(flow(chosen), chosen, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(chosen.owed.at(-1)?.desired).toContain('it conflicts with main in src/button.ts');
    const first = world();
    reviewing(first, [onHunk]);
    first.effects.bounce = [authorPush(newer, conflicting)];
    await drive(fixing(first), first, team);
    expect(first.reviews).toHaveLength(1);
    expect(first.reviews[0]?.body).toContain('it conflicts with main in src/button.ts');
    expect([...chosen.log, ...first.log]).not.toContain('agent:fix');
    expect([chosen.commits, first.commits]).toEqual([[], []]);
  });

  test('a checkout of the new head that fails outside the workflow fails the run with that problem', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [authorPush(newer)];
    const faked = ports(state);
    const merge: typeof faked.merge = async (context, repository, commits, signal) =>
      commits.head === newer ? err(unexpected) : faked.merge(context, repository, commits, signal);
    state.levels.set(team.item.authorId, 'ask_everything');
    const forges = new Map([['github', guarded(state, same, [], every)]]);
    const built = pullReview({ ...faked, merge, forges });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.failure?.code).toBe('error_unexpected');
    expect(state.commits).toEqual([]);
  });

  test.each([
    ['the fixer left as the newer commits wrote it goes through', false],
    ['the fixer changed after the newer commits wrote it is refused', true],
  ])('a protected path %s', async (_name, edited) => {
    const path = '.github/workflows/ci.yml';
    const changed = ['src/button.ts', path];
    const state = world();
    reviewing(state, [onHunk]);
    state.tree = { ...state.tree, recorded: changed, changed };
    state.answers.push(byAuthor('apply_all'));
    state.effects.apply = [
      authorPush(newer, (each) => {
        each.contents.set(path, 'the author wrote this');
      }),
    ];
    const edit = (each: World) => {
      if (edited) each.contents.set(path, 'the fixer wrote this');
    };
    state.effects.fix = [all(edit, fixTo('tree-2'))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe(edited ? 'error_protected_path' : undefined);
    expect(state.commits.map((each) => each.expectedHead)).toEqual(edited ? [] : [newer]);
  });

  test.each([
    ['still reads as the review read it', 'src/form.ts', 1],
    ['the newer commits changed', 'src/menu.ts', 0],
  ])(
    'after a catch-up, an open finding is a note only when its file %s',
    async (_name, differs, notes) => {
      const state = world();
      reviewing(state, [onHunk, { ...onHunk, id: 'm', path: 'src/menu.ts', severity: 'blocker' }]);
      const text = `${hunked}\n${hunked.replaceAll('src/button.ts', 'src/menu.ts')}`;
      state.tree = { ...state.tree, text };
      state.effects.bounce = [
        authorPush(newer, (each) => {
          each.trees.set(head, { ...each.tree, changed: ['src/button.ts', differs] });
          each.trees.set(newer, { ...each.tree, changed: ['src/button.ts'] });
        }),
      ];
      state.effects.fix = [fixTo('tree-2')];
      const driven = await drive(flow(state, same, [], every, 'ask_blockers'), state, team);
      expect(driven.waiting).toBe('apply');
      expect(state.reviews[0]?.notes).toHaveLength(notes);
    },
  );

  test("after a catch-up, Edgar's own push does not count as a move, and the next round goes onto it", async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'), underNote('2'));
    state.effects.apply = [authorPush(newer)];
    state.effects.fix = [
      ownPush(made),
      all(fixTo('tree-3'), (each) => {
        each.commit = ok({ sha: second });
      }),
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled).toBeUndefined();
    expect(checkedOutAt(state)).toEqual([head, newer]);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([newer, made]);
  });

  test("the author's Apply under another note written while the run caught up is still read and applied", async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'));
    state.effects.fix = [
      all(fixTo('tree-2'), authorPush(newer), (each) => {
        conversations.set(each, [
          { ...later('member-1', 'Apply'), createdAt: during, replyTo: '2' },
        ]);
        each.now = new Date(after);
      }),
      ownPush(made),
      all(fixTo('tree-3'), (each) => {
        each.commit = ok({ sha: second });
      }),
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(state.asked).toHaveLength(1);
    expect(state.commits.map((each) => each.expectedHead)).toEqual([head, newer, made]);
    expect(state.noteReplies.map(({ note, body }) => [note, body])).toEqual([
      ['1', `Applied in ${made.slice(0, 7)}.`],
      ['2', `Applied in ${second.slice(0, 7)}.`],
    ]);
  });

  test.each([
    ['the commit the run pushed', made, 'found', ['src/button.ts', 'tests/button.test.ts']],
    ['the head the run caught up with', newer, 'absent', undefined],
    ['the head the run first checked out', head, 'moved', undefined],
    ['a commit the author pushed since', newest, 'moved', undefined],
  ])(
    'after a catch-up, a lost push answer with the branch at %s is read right',
    async (_name, at, expected, held) => {
      const state = world();
      reviewing(state, [onHunk]);
      state.answers.push(byAuthor('apply_all'));
      state.effects.apply = [authorPush(newer)];
      state.effects.fix = [fixTo('tree-2')];
      const workflow = flow(state);
      expect((await drive(workflow, state, team)).cancelled).toBeUndefined();
      state.heads.set('move-button', at);
      const step = workflow.steps.find((entry) => entry.name === 'push');
      if (step?.kind !== 'remote' || step.delivery !== 'lookup')
        throw new Error('push has no lookup');
      const found = await step.lookup(
        { runId: run, step: 'push' },
        callKey.parse('d'.repeat(64)),
        new AbortController().signal,
      );
      if (!found.ok) throw new Error(found.error.kind);
      const review = Posted.safeParse(found.value).data?.review;
      const read = review?.moved === true ? 'moved' : 'found';
      expect(found.value === 'absent' ? 'absent' : read).toBe(expected);
      expect(review?.held).toEqual(held);
    },
  );

  test.each([
    ['waiting for its author', 'apply'],
    ['after a push the branch refused', 'replied'],
  ])(
    'a run an earlier release stored %s, with no field of a catch-up, catches up under this one',
    async (_name, from) => {
      const state = world();
      reviewing(state, [onHunk]);
      await drive(flow(state), state, team);
      const { review, ...stored } = Posted.parse(state.stored.get('apply'));
      expect(Object.keys(review)).not.toContain('reviewed');
      expect(Object.keys(review)).not.toContain('catchUps');
      const refused = { ...review, chosen: ['F1'], moved: true };
      const input = { ...stored, review: from === 'apply' ? review : refused };
      authorPush(newer)(state);
      state.answers.push(byAuthor('apply_all'));
      state.effects.fix = [fixTo('tree-2')];
      const driven = await drive(flow(state), state, input, from);
      expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
      expect(driven.cancelled).toBeUndefined();
      expect(state.commits.map((each) => each.expectedHead)).toEqual([newer]);
      expect(state.reviews).toHaveLength(1);
    },
  );

  test.each([
    ['the author is applied', 'member-1', 1, 1],
    ['another team member is not', 'member-2', 0, 2],
  ])(
    'an Apply posted while the reviewer answered, so no question waited: from %s',
    async (_name, author, commits, asked) => {
      const state = world();
      reviewing(state, [onHunk]);
      state.answers.push(byAuthor(undefined, 'Why?'));
      state.replies.discuss = JSON.stringify({ reply: 'It submits twice.', revised: [] });
      state.effects.discuss = [
        (each) => {
          conversations.set(each, [later(author, 'Why?'), later(author, '@edgar Apply F1')]);
        },
      ];
      state.effects.fix = [fixTo('tree-2')];
      await drive(flow(state), state, team);
      expect(state.commits).toHaveLength(commits);
      expect(state.asked).toHaveLength(asked);
    },
  );

  test.each([
    ['as a reply reads it', { text: 'Apply !', by: 'member-1', thread: '2' }],
    ['as an answer stored before', { answer: 'apply', by: 'member-1', thread: '2' }],
  ])("an Apply in the thread of F2's note, %s, applies only F2", async (_name, answer) => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(answer);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.message.split('\n')[0]).toBe('Apply the review suggestions F2');
  });

  test.each([
    ['Apply all', { answer: 'apply_all', by: 'member-1', thread: '1' }, 'F1 F2 F3'],
    [
      'Apply all with words after it',
      { answer: 'discuss', text: 'Apply all, thanks', by: 'member-1', thread: '1' },
      'F1 F2 F3',
    ],
    [
      'Apply and ids',
      { answer: 'discuss', text: 'Apply F2 F3', by: 'member-1', thread: '1' },
      'F2 F3',
    ],
  ])("%s under F1's note reads as it does in the conversation", async (_name, answer, ids) => {
    const state = world();
    reviewing(state, [onHunk, onLine(12), onLine(13)]);
    state.answers.push(answer);
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(state.log).not.toContain('agent:discuss');
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.message.split('\n')[0]).toBe(`Apply the review suggestions ${ids}`);
  });

  test('"fix it" in a finding\'s thread approves that finding, and "skip F2" leaves F2 with no discussion', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12), onLine(13)]);
    state.answers.push(
      { answer: 'discuss', text: 'skip F2', by: 'member-1' },
      { answer: 'discuss', text: 'Fix it!', by: 'member-1', thread: '1' },
    );
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(state.log).not.toContain('agent:discuss');
    expect(driven.waiting).toBe('apply');
    expect(state.commits.map((each) => each.message.split('\n')[0])).toEqual([
      'Apply the review suggestions F1',
    ]);
    const question = state.owed.findLast((write) => write.slot.startsWith('comment:question'));
    expect(question?.desired).toEndWith(
      'F3 is still open. Reply `Apply F3` to apply it, or `Skip` to leave it open.',
    );
  });

  test("Skip under a finding's note applies nothing", async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push({ answer: 'skip', by: 'member-1', thread: '1' });
    const driven = await drive(flow(state), state, team);
    expect(state.log).not.toContain('agent:discuss');
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('agent:fix');
    expect(state.commits).toEqual([]);
  });

  test('an Apply in one thread that wakes the run joins the Applies the author wrote in the other threads meanwhile, in the order of the findings', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12), onLine(13)]);
    conversations.set(state, [
      { ...later('member-1', 'Apply'), commentId: 'c10', replyTo: '2' },
      { ...later('member-1', '@edgar apply!'), commentId: 'c11', replyTo: '1' },
      { ...later('member-2', 'Apply'), commentId: 'c12', replyTo: '1' },
    ]);
    state.answers.push({ text: 'Apply', by: 'member-1', thread: '3' });
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits[0]?.message.split('\n')[0]).toBe('Apply the review suggestions F1 F2 F3');
  });

  test.each([
    ['under F2 goes to the reviewer about F2', '2', 'About F2: Why here?'],
    ['under a note that is no finding is an ordinary discussion', '99', 'Why here?'],
  ])('a question in a thread %s', async (_name, thread, said) => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push({ text: 'Why here?', by: 'member-2', thread });
    state.replies.discuss = JSON.stringify({ reply: 'It submits twice.', revised: [] });
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    const prompt = state.prompts.findLast((entry) => entry.startsWith('You reviewed')) ?? '';
    expect(blocks(prompt)).toContainEqual({ from: 'the person', text: said });
  });

  test('an Apply in a thread from someone other than the author is refused and asked again', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push({ answer: 'apply', by: 'member-2', thread: '1' });
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    const again = state.owed.find((write) => write.slot === `comment:question:${run}:apply:2`);
    expect(again?.desired).toStartWith(authorOnlyText);
    expect(state.commits).toEqual([]);
  });

  test('a fixer that will not apply the findings says why and ends declined', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    state.replies.fix = JSON.stringify({ refusal: 'It would break the *API*.' });
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.owed.at(-1)?.desired).toBe(
      'I did not apply them: It would break the \\*API\\*. I pushed nothing.',
    );
    expect(state.toSource).toContain(`comment:ended:${run}`);
    expect(state.commits).toEqual([]);
  });

  test('replies in the thread of each applied note with the commit, names what stays open and waits for the author again', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.answers.push(byAuthor('apply', 'F1'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.noteReplies.map(({ note, body }) => [note, body])).toEqual([
      ['1', `Applied in ${made.slice(0, 7)}.`],
    ]);
    expect(
      state.owed.find((write) => write.slot === `comment:question:${run}:apply:2`)?.desired,
    ).toBe(
      `I applied F1 in ${made.slice(0, 7)}. F2 is still open. Reply \`Apply F2\` to apply it, or \`Skip\` to leave it open.`,
    );
  });

  test('replies in the threads of every note a round applied with one call, so the forge can post them as one review', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log.filter((entry) => entry === 'forge:replyNotes')).toHaveLength(1);
    expect(state.log).not.toContain('forge:replyNote');
    expect(state.noteReplies.map(({ note, body }) => [note, body])).toEqual([
      ['1', `Applied in ${made.slice(0, 7)}.`],
      ['2', `Applied in ${made.slice(0, 7)}.`],
    ]);
  });

  test('withdraws its request for changes once a push applied every blocker, naming the commit', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }, offHunk]);
    state.answers.push(byAuthor('apply', 'F1'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.reviews[0]?.verdict).toBe('changes');
    expect(state.dismissed).toEqual([
      {
        repository: 'octo/example',
        pull: 12,
        review: 'r1',
        message: `The blockers are applied in ${made.slice(0, 7)}.`,
      },
    ]);
  });

  test('keeps its request for changes while a blocker is still open', async () => {
    const state = world();
    reviewing(state, [
      { ...onHunk, severity: 'blocker' },
      { ...onLine(12), severity: 'blocker' },
    ]);
    state.answers.push(byAuthor('apply', 'F1'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.commits).toHaveLength(1);
    expect(state.dismissed).toEqual([]);
  });

  test('carries on and says nothing when the forge refuses to withdraw the request for changes', async () => {
    const state = world();
    reviewing(state, [{ ...onHunk, severity: 'blocker' }]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    state.dismissal = { ok: false, error: { ...unexpected, kind: 'denied', retry: 'permanent' } };
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.dismissed).toHaveLength(1);
    expect(state.owed.at(-1)?.desired).toBe(`I applied F1 in ${made.slice(0, 7)}. ${doneText}`);
  });

  test('an Apply under another note written during the fix is applied in a second round, pushed onto the commit Edgar pushed', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'));
    state.effects.fix = [
      (each) => {
        fixTo('tree-2')(each);
        conversations.set(each, [
          { ...later('member-1', 'Apply'), createdAt: during, replyTo: '2' },
        ]);
        each.now = new Date(after);
        each.pullHead = made;
      },
      (each) => {
        fixTo('tree-3')(each);
        each.commit = ok({ sha: second });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(driven.cancelled).toBeUndefined();
    expect(state.asked).toHaveLength(1);
    expect(state.commits.map((each) => [each.expectedHead, each.message.split('\n')[0]])).toEqual([
      [head, 'Apply the review suggestions F1'],
      [made, 'Apply the review suggestions F2'],
    ]);
    expect(state.noteReplies.map(({ note, body }) => [note, body])).toEqual([
      ['1', `Applied in ${made.slice(0, 7)}.`],
      ['2', `Applied in ${second.slice(0, 7)}.`],
    ]);
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 in ${made.slice(0, 7)}. I applied F2 in ${second.slice(0, 7)}. ${doneText}`,
    );
  });

  test("a workspace Admin's Apply under another note written during the fix counts, and anyone else's is left", async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12), onLine(20)]);
    state.admins.add('admin-1');
    state.answers.push(underNote('1'));
    state.effects.fix = [
      (each) => {
        fixTo('tree-2')(each);
        conversations.set(each, [
          { ...later('admin-1', 'Apply'), createdAt: during, replyTo: '2' },
          { ...later('stranger-1', 'Apply'), createdAt: during, replyTo: '3' },
        ]);
        each.now = new Date(after);
        each.pullHead = made;
      },
      (each) => {
        fixTo('tree-3')(each);
        each.commit = ok({ sha: second });
      },
    ];
    await drive(flow(state), state, team);
    expect(state.commits.map((each) => each.message.split('\n')[0])).toEqual([
      'Apply the review suggestions F1',
      'Apply the review suggestions F2',
    ]);
  });

  test('an Apply after the push wakes the review that waits again, and is applied from the commit Edgar pushed', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'), underNote('2'));
    state.effects.fix = [ownPush(made), fixTo('tree-3')];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBeUndefined();
    expect(
      state.owed.find((write) => write.slot === `comment:question:${run}:apply:2`)?.desired,
    ).toBe(
      `I applied F1 in ${made.slice(0, 7)}. F2 is still open. Reply \`Apply F2\` to apply it, or \`Skip\` to leave it open.`,
    );
    expect(state.commits.map((each) => each.expectedHead)).toEqual([head, made]);
    expect(state.commits[1]?.message.split('\n')[0]).toBe('Apply the review suggestions F2');
  });

  test('a web Apply from an unlinked account after a fix round is told so in the one comment that names what is still open', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'), { answer: 'apply_all' });
    state.effects.fix = [ownPush(made)];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.commits).toHaveLength(1);
    expect(
      state.owed.find((write) => write.slot === `comment:question:${run}:apply:3`)?.desired,
    ).toBe(
      `${unlinkedText} F2 is still open. Reply \`Apply F2\` to apply it, or \`Skip\` to leave it open.`,
    );
    expect(state.owed.filter((write) => write.slot.includes('refused'))).toEqual([]);
  });

  test('a second Apply of a finding already applied is told so, with its commit, and fixes nothing more', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'), underNote('1'));
    state.effects.fix = [ownPush(made)];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('apply');
    expect(state.log.filter((entry) => entry === 'agent:fix')).toHaveLength(1);
    expect(state.commits).toHaveLength(1);
    expect(
      state.owed.find((write) => write.slot === `comment:question:${run}:apply:3`)?.desired,
    ).toBe(
      `F1 is already applied in ${made.slice(0, 7)}. F2 is still open. Reply \`Apply F2\` to apply it, or \`Skip\` to leave it open.`,
    );
  });

  test.each([
    ["Edgar's own push", made, [head], made, []],
    ["the author's push on top of it", newer, [head, newer], newer, [unread(newer)]],
  ])(
    'a later round goes onto the head it finds after %s',
    async (_name, moved, checked, onto, said) => {
      const state = world();
      reviewing(state, [onHunk, onLine(12)]);
      state.answers.push(underNote('1'), underNote('2'));
      state.effects.fix = [
        ownPush(moved),
        all(fixTo('tree-3'), (each) => {
          each.commit = ok({ sha: second });
        }),
      ];
      const driven = await drive(flow(state), state, team);
      expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
      expect(driven.cancelled).toBeUndefined();
      expect(checkedOutAt(state)).toEqual(checked);
      expect(state.commits.map((each) => each.expectedHead)).toEqual([head, onto]);
      expect(state.owed.at(-1)?.desired).toBe(
        [
          `I applied F1 in ${made.slice(0, 7)}. I applied F2 in ${second.slice(0, 7)}.`,
          ...said,
          doneText,
        ].join(' '),
      );
    },
  );

  test('Skip after some findings were applied ends the review, leaving the rest open', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(underNote('1'), byAuthor('skip'));
    state.effects.fix = [ownPush(made)];
    const driven = await drive(flow(state), state, team);
    expect(driven).toMatchObject({ failure: undefined, waiting: undefined });
    expect(driven.cancelled).toBeUndefined();
    expect(state.asked).toHaveLength(2);
    expect(state.commits).toHaveLength(1);
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 in ${made.slice(0, 7)}. F2 is still open. ${doneText}`,
    );
  });

  test('a review waits for its author up to 24 hours, and once every finding is applied it ends saying a later answer needs a new review', async () => {
    const state = world();
    reviewing(state, [onHunk, onLine(12)]);
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const workflow = flow(state);
    const driven = await drive(workflow, state, team);
    const wait = workflow.steps.find((step) => step.name === 'apply');
    expect(wait?.kind === 'wait' ? wait.timeoutSeconds : 'none').toBe(86_400);
    expect(driven.waiting).toBeUndefined();
    expect(state.owed.at(-1)?.desired).toBe(
      `I applied F1 and F2 in ${made.slice(0, 7)}. ${doneText}`,
    );
    expect(state.notified.at(-1)).toMatchObject({
      notice: { summary: `I applied F1 and F2 in ${made.slice(0, 7)}. ${performedText}` },
    });
  });

  test('a fixer that changed nothing pushes nothing', async () => {
    const state = world();
    reviewing(state, [onHunk]);
    state.answers.push(byAuthor('apply_all'));
    await drive(flow(state), state, team);
    expect(state.commits).toEqual([]);
    expect(state.noteReplies).toEqual([]);
    expect(state.owed.at(-1)?.desired).toBe(`I found nothing to change for F1. ${doneText}`);
    expect(state.notified.at(-1)).toMatchObject({
      notice: { summary: 'I found nothing to change for F1.' },
    });
  });

  test("an outside author's pull request is never checked out, reviewed or pushed to, and the run says why on it", async () => {
    const state = world();
    const driven = await drive(flow(state), state, { ...team, trust: 'outside' });
    expect(driven.reached).toEqual(['slot', 'checked-out', 'ended']);
    expect(driven.failure?.code).toBe('error_pull_unreviewable');
    const ended = `comment:ended:${run}`;
    expect([state.log, state.commits, state.notified]).toEqual([[`owe:${ended}`], [], []]);
    expect(state.toSource).toEqual([ended]);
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
    const driven = await drive(flow(state, same, ['move-button']), state, team);
    expect(driven.reached).toEqual(['slot']);
    expect(driven.failure?.code).toBe('error_pull_head_protected');
    expect(state.commits).toEqual([]);
  });

  test('a forge that cannot post a review stops the run before it asks anything', async () => {
    const state = world();
    const { review: _review, ...plain } = guarded(state, same, [], every);
    const built = pullReview({ ...ports(state), forges: new Map([['github', plain]]) });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.failure?.code).toBe('error_forge_review_unsupported');
    expect(state.asked).toEqual([]);
  });

  test.each([
    '.github/workflows/ci.yml',
    '.edgar/notes.md',
    'edgar.toml',
    'edgar.config.ts',
    'CODEOWNERS',
    'docs/CODEOWNERS',
    'tools/edgar.toml',
    'tools/edgar.config.ts',
  ])(
    'refuses a fixer edit of %s, which a review always protects, while the pull request may change it',
    async (path) => {
      const changed = ['src/button.ts', path];
      const state = world();
      state.tree = { ...state.tree, recorded: changed, changed };
      state.replies.bounce = upheld;
      state.answers.push(byAuthor('apply_all'));
      const edited = (each: World) => {
        each.contents.set(path, 'the fixer wrote this');
      };
      state.effects.fix = [(each) => [edited, fixTo('tree-2')].forEach((effect) => effect(each))];
      const driven = await drive(flow(state), state, team);
      expect(driven.failure?.code).toBe('error_protected_path');
      expect(state.commits).toEqual([]);
      const kept = world();
      kept.tree = { ...kept.tree, recorded: changed, changed };
      kept.replies.bounce = upheld;
      kept.answers.push(byAuthor('apply_all'));
      kept.effects.fix = [fixTo('tree-2')];
      expect((await drive(flow(kept), kept, team)).failure).toBeUndefined();
      expect(kept.commits.map(({ branch }) => branch)).toEqual(['move-button']);
    },
  );

  test('protects only what the project and Edgar name when the forge names no configuration of its own', async () => {
    const path = '.github/workflows/ci.yml';
    const changed = ['src/button.ts', path];
    const state = world();
    state.tree = { ...state.tree, recorded: changed, changed };
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const { configuration: _configuration, ...plain } = guarded(state, same, [], every);
    const built = pullReview({ ...ports(state), forges: new Map([['github', plain]]) });
    if (!built.ok) throw new Error(built.error.code);
    expect((await drive(built.value, state, team)).failure).toBeUndefined();
    expect(state.commits.map(({ branch }) => branch)).toEqual(['move-button']);
  });

  test('refuses to check out a pull request when the forge cannot tell whether its head branch is protected', async () => {
    const state = world();
    const driven = await drive(flow(state, same, [], ['branchProtected']), state, team);
    expect(driven.reached).toEqual(['slot']);
    expect(driven.failure?.code).toBe('error_pull_head_unchecked');
  });

  test.each([
    ['the commit the run pushed', made, every, 'found'],
    ['the head the run checked out', head, every, 'absent'],
    ['a commit a person pushed', 'e'.repeat(40), every, 'moved'],
    ['a commit the forge cannot describe', made, undescribed, 'moved'],
  ])(
    'a lost push answer with the branch at %s is read right',
    async (_name, at, dropped, expected) => {
      const state = world();
      state.replies.bounce = upheld;
      state.answers.push(byAuthor('apply_all'));
      state.effects.fix = [fixTo('tree-2')];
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
          : Posted.safeParse(found.value).data?.review.moved === true
            ? 'moved'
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
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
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
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits.map(({ branch }) => branch)).toEqual(['move-button']);
  });

  test('refuses a protected path the fixer changed after the pull request wrote it', async () => {
    const state = world();
    state.project = { ...state.project, protected: ['src/**'] };
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    const edited = (each: World) => {
      each.contents.set('src/button.ts', 'the fixer wrote this');
    };
    state.effects.fix = [(each) => [edited, fixTo('tree-2')].forEach((effect) => effect(each))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_protected_path');
    expect(state.commits).toEqual([]);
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

  test('the review reads the newest comments of a pull request whose comments fill more than the page a forge lists, oldest first', async () => {
    const state = world();
    const now = state.now.getTime();
    const all = Array.from({ length: 150 }, (_, index) => ({
      ...comment(index, String(index)),
      createdAt: new Date(now - (150 - index) * (index < 120 ? 86_400_000 : 60_000)).toISOString(),
    }));
    const paged: Forge['comments'] = async (_repository, _number, since) =>
      ok(all.filter((each) => Date.parse(each.createdAt) >= since.getTime()).slice(0, 100));
    const forge = { ...guarded(state, same, [], every), comments: paged };
    const built = pullReview({ ...ports(state), forges: new Map([['github', forge]]) });
    if (!built.ok) throw new Error(built.error.code);
    await drive(built.value, state, team);
    const read = blocks(reviewerPrompt(state)).filter(
      (block) => block.from === 'a comment on the pull request',
    );
    expect(read.map((block) => block.text)).toEqual(
      Array.from({ length: 30 }, (_, index) => String(index + 120)),
    );
  });

  test('posts and stores a review of the most findings a round can uphold: every one the reviewer lists and every one the bouncer adds', async () => {
    const state = world();
    const listed = Array.from({ length: reviewerFindingLimit }, (_, index) =>
      onLine(10 + (index % 5)),
    );
    const findings = listed.map((finding, index) => ({ ...finding, id: `r${index}` }));
    reviewing(state, findings);
    const own = Array.from({ length: bouncerFindingLimit }, (_, index) => ({
      ...wholeFile,
      id: `o${index}`,
    }));
    const ids = findings.map((finding) => finding.id);
    state.replies.bounce = JSON.stringify({ upheld: ids, dropped: [], own, ...rated });
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('noted');
    expect(Posted.parse(state.stored.get('noted')).review.findings).toHaveLength(upheldLimit);
  });

  test('a check whose program the host lacks does not stop the review: it is posted, and nothing is pushed', async () => {
    const state = world();
    state.verifyExit = { exitCode: 127, timedOut: false };
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.reviews).toHaveLength(1);
    expect(state.commits).toEqual([]);
  });

  test('a check environment the run cannot get stops the review with that problem, not as failing checks', async () => {
    const state = world();
    const unavailable: Problem = {
      code: 'error_slot_environment_failed',
      kind: 'unavailable',
      message: 'Every stack slot of the project is leased to another run.',
      fix: 'Free a stack slot.',
    };
    const forges = new Map([['github', guarded(state, same, [], [])]]);
    const built = pullReview({
      ...ports(state),
      forges,
      checks: () => async () => err(unavailable),
    });
    if (!built.ok) throw new Error(built.error.code);
    const driven = await drive(built.value, state, team);
    expect(driven.failure?.code).toBe('error_slot_environment_failed');
    expect(state.log).not.toContain('agent:review');
    expect(state.commits).toEqual([]);
  });

  test('a check the applied fix made fail stops the run, says so, and nothing is pushed', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    const broke = (each: World) => {
      each.verifyExit = { exitCode: 1, timedOut: false };
    };
    state.effects.fix = [(each) => [broke, fixTo('tree-2')].forEach((effect) => effect(each))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_verify_failed');
    expect(state.owed.at(-1)?.desired).toBe(
      'I made the changes, but these checks did not pass after them: unit. I pushed nothing.',
    );
    expect(state.commits).toEqual([]);
  });

  test('a check the pull request fails on the base commit too still goes on to the review', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4101' };
    state.baseline = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4102' };
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).toContain('agent:review');
    expect(state.log.filter((entry) => entry === 'base:check')).toHaveLength(1);
  });

  test('a check the applied fix fails on the base commit too stops the run with the environment code, and nothing is pushed', async () => {
    const state = world();
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    const broke = (each: World) => {
      each.verifyExit = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4101' };
      each.baseline = { exitCode: 1, timedOut: false, output: 'Error: refused at port 4102' };
    };
    state.effects.fix = [(each) => [broke, fixTo('tree-2')].forEach((effect) => effect(each))];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_checks_environment');
    expect(state.owed.at(-1)?.desired).toStartWith(
      'I could not run the checks, so I stopped the review:',
    );
    expect(state.commits).toEqual([]);
  });

  test('a check the pull request already failed does not hold back the push of a fix', async () => {
    const state = world();
    state.verifyExit = { exitCode: 1, timedOut: false };
    state.replies.bounce = upheld;
    state.answers.push(byAuthor('apply_all'));
    state.effects.fix = [fixTo('tree-2')];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.commits.map(({ branch }) => branch)).toEqual(['move-button']);
  });

  test('a review runs no fix round and no decision before the author answers', () => {
    const names = flow(world()).steps.map((step) => step.name);
    expect(names.filter((name) => ['decided', 'park', 'answered'].includes(name))).toEqual([]);
    expect(names.slice(names.indexOf('round'))).toEqual([
      'round',
      'collect',
      'posted',
      'noted',
      'offered',
      'apply',
      'chosen',
      'discuss',
      'discussed',
      'catch-up',
      'caught-up',
      'fix',
      'fixed',
      'writer',
      'writer-wait',
      'writer-again',
      'push',
      'handed',
      'retake',
      'threaded',
      'replied',
      'ended',
    ]);
  });

  test.each([
    ['a clean review', team, (_state: World) => undefined, 'ended'],
    [
      'an applied review',
      team,
      (state: World) => {
        state.replies.bounce = upheld;
        state.answers.push(byAuthor('apply_all'));
        state.effects.fix = [fixTo('tree-2')];
      },
      'ended',
    ],
    [
      'a skipped review',
      team,
      (state: World) => {
        state.replies.bounce = upheld;
        state.answers.push(byAuthor('skip'));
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
    ['an outside author', { ...team, trust: 'outside' }, (_state: World) => undefined, 'ended'],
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

describe("a review's push to a pull request", () => {
  test('is handed over by its pull request, held and with no check of Edgar run on it, so the run that opened it, if any, waits for CI and judges the new head again', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    const workflow = flow(
      state,
      (pull) => ({ ...pull, head: 'move-button' }),
      [],
      [],
      'just_fix_it',
    );
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.handed).toEqual([
      {
        pushed: {
          repository: 'octo/example',
          number: 12,
          state: 'pushed',
          url: team.item.url,
          head: made,
          vetting: unjudged,
        },
      },
    ]);
    expect(state.log.indexOf('forge:commit')).toBeLessThan(
      state.log.indexOf(`handOver:${team.item.url}`),
    );
  });

  test('waits while the run that opened the pull request is busy, five minutes at a time, and pushes once it claims the branch', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.writers = [...Array.from({ length: 12 }, (): 'opener' => 'opener'), 'claimed'];
    const workflow = flow(
      state,
      (pull) => ({ ...pull, head: 'move-button' }),
      [],
      [],
      'just_fix_it',
    );
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((name) => name === 'writer-wait')).toHaveLength(12);
    expect(driven.reached.filter((name) => name === 'writer')).toHaveLength(1);
    expect(state.log.filter((line) => line === 'claimWriter')).toHaveLength(13);
    expect(state.log.lastIndexOf('claimWriter')).toBeLessThan(state.log.indexOf('forge:commit'));
    expect(state.commits).toHaveLength(1);
    expect(state.handed).toHaveLength(1);
    expect(workflow.steps.find((step) => step.name === 'writer-wait')).toMatchObject({
      kind: 'wait',
      on: 'time',
      timeoutSeconds: 300,
      outlivesDeadline: true,
      stage: 6,
    });
    expect(workflow.steps.find((step) => step.name === 'writer')).toMatchObject({ show: true });
    expect(workflow.steps.find((step) => step.name === 'writer-again')).not.toMatchObject({
      show: true,
    });
  });

  test('records on its wait the pull request it waits to write to, why and when it tries again, and keeps no record once it pushes', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.writers = ['revision', 'claimed'];
    const workflow = flow(
      state,
      (pull) => ({ ...pull, head: 'move-button' }),
      [],
      [],
      'just_fix_it',
    );
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.stored.get('writer-wait')).toMatchObject({
      holding: { by: [{ title: team.item.title, link: team.item.url, why: 'revision' }] },
    });
    expect(JSON.stringify(state.stored.get('writer-wait'))).toContain('"until":"');
    expect(state.stored.get('push')).not.toHaveProperty('holding');
  });

  test('gives the fixes up with why after an hour of a busy run, and pushes nothing', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.writers = Array.from({ length: 13 }, (): 'opener' => 'opener');
    const workflow = flow(
      state,
      (pull) => ({ ...pull, head: 'move-button' }),
      [],
      [],
      'just_fix_it',
    );
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((name) => name === 'writer-wait')).toHaveLength(12);
    expect(driven.reached).not.toContain('push');
    expect(state.commits).toEqual([]);
    expect(state.handed).toEqual([]);
    expect(state.reviews.at(-1)?.body).toContain(
      'I did not push my fixes: the run that opened this pull request kept working on it for an hour.',
    );
  });

  test.each<['revision' | 'review', string]>([
    ['revision', 'a revision of this pull request kept pushing to it'],
    ['review', 'another review of this pull request kept pushing to it'],
  ])(
    'names a %s that kept the branch when it gives the fixes up, never the run that opened it',
    async (kind, words) => {
      const state = world();
      reviewing(state, [onHunk, offHunk]);
      state.effects.fix = [fixTo('tree-2')];
      state.writers = Array.from({ length: 13 }, () => kind);
      const workflow = flow(
        state,
        (pull) => ({ ...pull, head: 'move-button' }),
        [],
        [],
        'just_fix_it',
      );
      await drive(workflow, state, team);
      expect(state.commits).toEqual([]);
      const body = state.reviews.at(-1)?.body ?? '';
      expect(body).toContain(`I did not push my fixes: ${words} for an hour.`);
      expect(body).not.toContain('the run that opened this pull request');
    },
  );

  test('releases the claim at the hand-over, after the push, so the branch is free while the review waits on a person', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.effects.fix = [fixTo('tree-2')];
    state.writers = ['claimed'];
    await drive(
      flow(state, (pull) => ({ ...pull, head: 'move-button' }), [], [], 'just_fix_it'),
      state,
      team,
    );
    expect(state.log.indexOf('forge:commit')).toBeLessThan(state.log.indexOf('releaseWriter'));
    expect(state.log.indexOf('releaseWriter')).toBeLessThan(
      state.log.indexOf(`handOver:${team.item.url}`),
    );
  });

  test('a round that pushed nothing hands nothing over, and still releases its claim', async () => {
    const state = world();
    reviewing(state, [onHunk, offHunk]);
    state.writers = ['claimed'];
    await drive(
      flow(state, (pull) => pull, [], [], 'just_fix_it'),
      state,
      team,
    );
    expect(state.log).not.toContain('forge:commit');
    expect(state.handed).toEqual([]);
    expect(state.log.filter((line) => line === 'releaseWriter')).toHaveLength(1);
  });
});
