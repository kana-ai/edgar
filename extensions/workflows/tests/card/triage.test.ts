import { err, ok, operationId, type Forge, type PullRequest } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { drive, ports, run, unexpected, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'Review the button fix',
    body: 'Please review octo/example#7.',
    labels: [],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The pull request the card asks Edgar to review, as the forge reads it. */
const asked: PullRequest = {
  number: 7,
  url: 'https://example.com/octo/example/pull/7',
  head: 'fix-button',
  headSha: 'c'.repeat(40),
  draft: false,
  state: 'open',
};

/**
 * Builds the card workflow over the world's ports, changed as a test needs.
 * @param state The world.
 * @param change Changes the ports.
 * @returns The workflow.
 */
function flow(state: World, change: (built: CardPorts) => CardPorts = (built) => built): Workflow {
  const built = cardToPr(change(ports(state)));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Sets the world's triage reply to a review of one pull request.
 * @param state The world.
 * @param repository The pull request's repository.
 * @param number Its number.
 */
function reviewing(state: World, repository: string, number: number): void {
  state.replies.triage = JSON.stringify({
    decision: 'review',
    reason: `The card asks only for a review of ${repository}#${number}.`,
    facts: [],
    pull: { repository, number },
  });
  state.pullRead = ok({
    ...asked,
    number,
    url: `https://example.com/${repository}/pull/${number}`,
  });
}

/**
 * The comments the run owes the card.
 * @param state The world.
 * @returns Each comment's text.
 */
function comments(state: World): readonly string[] {
  return state.owed
    .filter((write) => write.slot.startsWith('comment:'))
    .map((write) => write.desired);
}

/**
 * A forge over the world that cannot be asked for a review.
 * @param built The world's ports.
 * @returns The ports with that forge.
 */
function withoutReview(built: CardPorts): CardPorts {
  const forge = built.forges.get('github');
  if (forge === undefined) throw new Error('the world has no forge');
  const { requestReview: _requestReview, ...rest } = forge;
  const without: Forge = rest;
  return { ...built, forges: new Map([['github', without]]) };
}

/**
 * A forge over the world that cannot tell whether a path is on a default branch.
 * @param built The world's ports.
 * @returns The ports with that forge.
 */
function withoutPathCheck(built: CardPorts): CardPorts {
  const forge = built.forges.get('github');
  if (forge === undefined) throw new Error('the world has no forge');
  const { hasPath: _hasPath, ...rest } = forge;
  const without: Forge = rest;
  return { ...built, forges: new Map([['github', without]]) };
}

describe('triaged with a review', () => {
  test("asks the forge to review a pull request of the project's own repository, tells the card and ends the run done with the pull request's link", async () => {
    const state = world();
    reviewing(state, 'octo/example', 7);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.slice(-3)).toEqual(['confirmed', 'triaged', 'ended']);
    expect([driven.failure, driven.cancelled]).toEqual([undefined, undefined]);
    expect(state.stored.get('ended')).toEqual({ handed: { link: asked.url } });
    expect(state.reviewsAsked).toEqual([
      { repository: 'octo/example', number: 7, operation: operationId(`${run}:review-request`, 0) },
    ]);
    expect(state.log).toEqual([
      'owe:reaction:seen',
      'agent:triage',
      'forge:requestReview',
      `owe:comment:ended:${run}`,
    ]);
    expect(comments(state)).toHaveLength(1);
    expect(comments(state)[0]).toContain(`[octo/example#7](${asked.url})`);
    expect(state.notified).toEqual([]);
  });

  test("asks for a review in another project's repository of the workspace", async () => {
    const state = world();
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    reviewing(state, 'Octo/API', 3);
    const driven = await drive(flow(state), state, team);
    expect([driven.failure, driven.cancelled]).toEqual([undefined, undefined]);
    expect(state.reviewsAsked).toEqual([
      { repository: 'Octo/API', number: 3, operation: operationId(`${run}:review-request`, 0) },
    ]);
    expect(state.notified).toEqual([]);
  });

  test('a pull request outside the workspace goes to a person, and the forge is never asked', async () => {
    const state = world();
    reviewing(state, 'acme/other', 3);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.reviewsAsked).toEqual([]);
    expect(state.notified.map((entry) => entry.key)).toEqual(['declined']);
  });

  test('a forge that cannot be asked for a review goes to a person', async () => {
    const state = world();
    reviewing(state, 'octo/example', 7);
    const driven = await drive(flow(state, withoutReview), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log).not.toContain('forge:requestReview');
    expect(state.notified.map((entry) => entry.key)).toEqual(['declined']);
  });

  test.each([
    ['a pull request that is no longer open', { closed: true, refused: false }],
    ['a pull request the forge cannot read', { closed: false, refused: false }],
    ['a review the forge refuses', { closed: false, refused: true }],
  ])('%s goes to a person', async (_name, shape) => {
    const state = world();
    reviewing(state, 'octo/example', 7);
    if (shape.closed) state.pullRead = ok({ ...asked, state: 'merged' });
    else if (!shape.refused) state.pullRead = err(unexpected);
    if (shape.refused) state.reviewAsked = err(unexpected);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.notified.map((entry) => entry.key)).toEqual(['declined']);
  });

  test('a temporary forge failure fails the step so it is tried again', async () => {
    const state = world();
    reviewing(state, 'octo/example', 7);
    state.reviewAsked = err({ ...unexpected, retry: 'temporary' });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toMatchObject({ code: 'error_unexpected', retry: 'temporary' });
    expect(driven.reached.at(-1)).toBe('confirmed');
  });

  test('a work decision that names a pull request still works the card and asks for no review', async () => {
    const state = world();
    state.replies.triage = JSON.stringify({
      decision: 'work',
      reason: 'The button submits twice.',
      facts: [],
      pull: { repository: 'octo/example', number: 7 },
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('plan');
    expect(state.reviewsAsked).toEqual([]);
  });
});

describe('triaged with a move', () => {
  const moving = (project?: string) =>
    JSON.stringify({
      decision: 'move',
      reason: 'The image is built in octo/api.',
      facts: [],
      ...(project === undefined ? {} : { project }),
    });

  test('starts the run in the other project, tells the card and ends done', async () => {
    const state = world();
    state.movable = ['api'];
    state.replies.triage = moving('api');
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.slice(-2)).toEqual(['triaged', 'ended']);
    expect([driven.failure, driven.cancelled]).toEqual([undefined, undefined]);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(state.moves).toMatchObject([
      {
        project: 'api',
        input: {
          trust: 'team',
          item: team.item,
          moved: {
            of: run,
            repository: 'octo/example',
            reason: 'The image is built in octo/api.',
          },
        },
      },
    ]);
    expect(comments(state)).toEqual([
      'I moved this to api, where a new run works on it. The image is built in octo/api.',
    ]);
    expect(state.notified).toEqual([]);
  });

  test.each([
    ['a project it cannot go to', 'web', false, 'cannot be moved to the project'],
    ['no project', undefined, false, 'cannot be moved to the project'],
    ['a project that took it meanwhile', 'api', true, 'already ran it'],
  ])('works the card here when triage names %s', async (_name, project, taken, why) => {
    const state = world();
    state.movable = ['api'];
    state.moveTaken = taken;
    state.replies.triage = moving(project);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('plan');
    expect(JSON.stringify(state.stored.get('plan'))).toContain(why);
    expect(state.notified.map((entry) => entry.key)).not.toContain('declined');
  });

  test('never moves a finding twice', async () => {
    const state = world();
    state.movable = ['api'];
    state.replies.triage = moving('api');
    const before = { of: run, repository: 'octo/web', reason: 'It is not here.' };
    const driven = await drive(flow(state), state, { ...team, moved: before });
    expect(driven.reached).toContain('plan');
    expect(state.moves).toEqual([]);
    expect(JSON.stringify(state.stored.get('triage'))).toContain('"movable":[]');
    expect(JSON.stringify(state.stored.get('plan'))).toContain('from octo/web before');
  });
});

describe('a move carries a proof Edgar checks', () => {
  const proven = (path: string | undefined, repository = 'octo/api') =>
    JSON.stringify({
      decision: 'move',
      reason: 'The image is built in octo/api.',
      facts: [],
      project: 'api',
      ...(path === undefined ? {} : { proof: { repository, path } }),
    });

  /**
   * Builds a world whose card may move to the api project, with triage's replies in order.
   * @param replies Triage's replies, the last one repeated.
   * @returns The world.
   */
  function movable(...replies: readonly string[]): World {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.effects['triage'] = replies.map((reply) => (current) => {
      current.replies.triage = reply;
    });
    return state;
  }

  /**
   * Counts the triage sessions a run had.
   * @param state The world.
   * @returns How many.
   */
  const triages = (state: World) => state.log.filter((entry) => entry === 'agent:triage').length;

  test('a proof the forge finds on the default branch moves the card at once', async () => {
    const state = movable(proven('src/build/image.go'));
    const driven = await drive(flow(state), state, team);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(state.log).toContain('forge:hasPath:octo/api:src/build/image.go');
    expect([triages(state), driven.failure]).toEqual([1, undefined]);
  });

  test('a proof the forge does not find goes back to triage once with why, and a found one then moves the card', async () => {
    const state = movable(proven('src/wrong.go'), proven('src/build/image.go'));
    state.pathFound = ok(false);
    state.effects['triage']?.splice(1, 1, (current) => {
      current.replies.triage = proven('src/build/image.go');
      current.pathFound = ok(true);
    });
    const driven = await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.prompts.at(-1)).toContain('src/wrong.go is not on the default branch of octo/api');
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(driven.failure).toBeUndefined();
  });

  test('a move without a proof goes back to triage once, and the same move a second time stands', async () => {
    const state = movable(proven(undefined));
    await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.prompts.at(-1)).toContain('The move names no proof');
    expect(state.log.filter((entry) => entry.startsWith('forge:hasPath'))).toEqual([]);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
  });

  test('a proof that fails twice lets the second decision stand, with no third triage', async () => {
    const state = movable(proven('src/wrong.go'), proven('src/still-wrong.go'));
    state.pathFound = ok(false);
    await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
  });

  test('a proof in another repository than the target project goes back to triage once', async () => {
    const state = movable(proven('src/build/image.go', 'octo/web'));
    await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.prompts.at(-1)).toContain('but api works on octo/api');
  });

  test.each([
    ['the forge fails', err(unexpected)],
    ['the forge cannot tell', undefined],
  ])('a check that cannot be made lets the move go when %s', async (_name, answer) => {
    const state = movable(proven('src/build/image.go'));
    if (answer !== undefined) state.pathFound = answer;
    const change = answer === undefined ? withoutPathCheck : (built: CardPorts) => built;
    await drive(flow(state, change), state, team);
    expect(triages(state)).toBe(1);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
  });
});

describe('triage waits for an earlier run of the project to plan', () => {
  const earlier = 'https://example.com/octo/example/issues/9';
  const unplanned = {
    title: 'Move minimatch past 3.0.5',
    url: earlier,
    targets: ['api|npm|minimatch'],
  };
  const finding = { ...team, item: { ...team.item, targets: ['api|npm|minimatch'] } };
  const reason = 'The earlier minimatch card may cover this one, and its run has not planned yet.';
  const waiting = (named = earlier) =>
    JSON.stringify({ decision: 'wait', reason, facts: [], run: named });

  /**
   * Builds a world whose triage waits for the earlier unplanned run.
   * @returns The world.
   */
  function waited(): World {
    const state = world();
    state.others = [unplanned];
    state.replies.triage = waiting();
    return state;
  }

  test('waits on time, then reads the other cards again and triages once more', async () => {
    const state = waited();
    state.effects['triage-wait'] = [
      (next) => {
        next.others = [{ ...unplanned, paths: ['package-lock.json'] }];
        next.replies.triage = JSON.stringify({
          decision: 'work',
          reason: 'Only Dockerfile.base is left.',
          facts: [],
        });
      },
    ];
    const workflow = flow(state);
    const driven = await drive(workflow, state, finding);
    const from = driven.reached.indexOf('triage');
    expect(driven.reached.slice(from, from + 9)).toEqual([
      'triage',
      'confirmed',
      'triaged',
      'triage-wait',
      'triage-again',
      'triage',
      'confirmed',
      'triaged',
      'plan',
    ]);
    expect(workflow.steps.find((step) => step.name === 'triage-wait')).toMatchObject({
      kind: 'wait',
      on: 'time',
      timeoutSeconds: 600,
      stage: 0,
    });
    expect(state.prompts[0]).toContain('decide "wait"');
    expect(state.prompts[1]).toContain('plans to change: package-lock.json');
    expect(state.stored.get('plan')).toMatchObject({
      reason: 'Only Dockerfile.base is left.',
      waits: 1,
    });
  });

  test('once the earlier run planned, triage decides as it always does', async () => {
    const state = waited();
    state.effects['triage-wait'] = [
      (next) => {
        next.others = [{ ...unplanned, paths: ['package-lock.json', 'Dockerfile.base'] }];
        next.replies.triage = JSON.stringify({
          decision: 'nothing',
          reason: 'Its run fixes every copy.',
          facts: [],
        });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((name) => name === 'triage-wait')).toHaveLength(1);
    expect(driven.reached.at(-1)).toBe('ended');
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.prompts[1]).toContain('"wait" is no longer allowed');
  });

  test('waits at most six times, and reads the seventh wait as work with its reason kept', async () => {
    const state = waited();
    const driven = await drive(flow(state), state, finding);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((name) => name === 'triage-wait')).toHaveLength(6);
    expect(driven.reached.filter((name) => name === 'triage')).toHaveLength(7);
    expect(driven.reached).toContain('plan');
    expect(state.stored.get('plan')).toMatchObject({ waits: 6 });
    expect(JSON.stringify(state.stored.get('plan'))).toContain(reason);
    expect(state.prompts[6]).toContain('"wait" is no longer allowed');
    expect(state.prompts[5]).not.toContain('"wait" is no longer allowed');
  });

  test.each([
    [
      'a run that is not among the other cards',
      [unplanned],
      'https://example.com/octo/example/issues/3',
    ],
    ['a run that ended', [], earlier],
    ['a run that planned', [{ ...unplanned, paths: ['package-lock.json'] }], earlier],
    [
      'a run that opened its pull request',
      [
        {
          ...unplanned,
          pull: { title: 'Move minimatch', url: 'https://example.com/octo/example/pull/4' },
        },
      ],
      earlier,
    ],
  ])('reads a wait for %s as work', async (_name, others, named) => {
    const state = world();
    state.others = others;
    state.replies.triage = waiting(named);
    const driven = await drive(flow(state), state, finding);
    expect(driven.reached).not.toContain('triage-wait');
    expect(driven.reached).toContain('plan');
    expect(JSON.stringify(state.stored.get('plan'))).toContain(reason);
  });

  test('the wait tells nobody: no comment on the card, no notice', async () => {
    const state = waited();
    const seen: { slots: readonly string[]; notices: number }[] = [];
    state.effects.triage = [
      () => undefined,
      (next) => {
        seen.push({ slots: next.owed.map((write) => write.slot), notices: next.notified.length });
        next.replies.triage = JSON.stringify({
          decision: 'work',
          reason: 'Only Dockerfile.base is left.',
          facts: [],
        });
      },
    ];
    const driven = await drive(flow(state), state, finding);
    expect(driven.reached.filter((name) => name === 'triage-wait')).toHaveLength(1);
    expect(seen).toEqual([{ slots: ['reaction:seen'], notices: 0 }]);
    expect(state.asked).toEqual([]);
  });
});
