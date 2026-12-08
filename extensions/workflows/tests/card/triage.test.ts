import { err, ok, operationId, type Forge, type PullRequest } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { movesSpentText } from '../../src/card/move';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { drive, moves, ports, run, unexpected, world, type World } from '../shared/world';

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
 * A forge over the world that cannot read files.
 * @param built The world's ports.
 * @returns The ports with that forge.
 */
function withoutFileText(built: CardPorts): CardPorts {
  const forge = built.forges.get('github');
  if (forge === undefined) throw new Error('the world has no forge');
  const { fileText: _fileText, ...rest } = forge;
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
      proof: { repository: 'octo/api', path: 'src/build/image.go', quote: 'return push(image)' },
    });

  test('starts the run in the other project, tells the card and ends done', async () => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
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
    expect(moves(state)).toEqual([]);
  });

  test.each([
    ['a project it cannot go to', 'web', false, 'cannot be moved to the project'],
    ['no project', undefined, false, 'cannot be moved to the project'],
    ['a project that took it meanwhile', 'api', true, 'already ran it'],
  ])('works the card here when triage names %s', async (_name, project, taken, why) => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.moveTaken = taken;
    state.replies.triage = moving(project);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('plan');
    expect(JSON.stringify(state.stored.get('plan'))).toContain(why);
    expect(state.notified.map((entry) => entry.key)).not.toContain('declined');
  });

  test('a "person" whose only act is moving the card to a project it can go to moves it there, and nobody is asked or told to move it', async () => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.replies.triage = JSON.stringify({
      decision: 'person',
      reason: 'The image is built in another repository.',
      ask: 'Move this card to the api project.',
      facts: [],
    });
    const driven = await drive(flow(state), state, team);
    expect([driven.failure, driven.cancelled, driven.waiting]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(state.moves).toMatchObject([{ project: 'api' }]);
    expect(state.notified.map((entry) => entry.key)).not.toContain('declined');
    expect(state.asked).toEqual([]);
  });

  test('moves a finding moved once again, counting a run stored before moves were counted as one move', async () => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.replies.triage = moving('api');
    const before = { of: run, repository: 'octo/web', reason: 'It is not here.' };
    const driven = await drive(flow(state), state, { ...team, moved: before });
    expect(driven.reached.slice(-2)).toEqual(['triaged', 'ended']);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(state.moves).toMatchObject([
      {
        project: 'api',
        input: { moved: { of: run, repository: 'octo/example', hops: 2 } },
      },
    ]);
  });

  test('keeps the projects a finding can go to until its third move, and moves it the third time', async () => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.replies.triage = moving('api');
    const before = { of: run, repository: 'octo/web', reason: 'It is not here.', hops: 2 };
    await drive(flow(state), state, { ...team, moved: before });
    expect(JSON.stringify(state.stored.get('triage'))).toContain('"movable":["api"]');
    expect(state.moves).toMatchObject([{ project: 'api', input: { moved: { hops: 3 } } }]);
  });

  test('never moves a card to a project that lists no repository, since no proof can name one', async () => {
    const state = world();
    state.movable = ['api'];
    state.replies.triage = moving('api');
    const driven = await drive(flow(state), state, team);
    expect(state.moves).toEqual([]);
    expect(driven.reached).toContain('plan');
    expect(JSON.stringify(state.stored.get('plan'))).toContain(
      'api lists no repository with an owner and a name',
    );
  });

  test('never moves a finding that made every move it may make: no projects are offered, and a move is worked here with why', async () => {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [{ project: 'api', repository: 'octo/api' }];
    state.replies.triage = moving('api');
    const before = { of: run, repository: 'octo/web', reason: 'It is not here.', hops: 3 };
    const driven = await drive(flow(state), state, { ...team, moved: before });
    expect(driven.reached).toContain('plan');
    expect(state.moves).toEqual([]);
    expect(JSON.stringify(state.stored.get('triage'))).toContain('"movable":[]');
    expect(JSON.stringify(state.stored.get('plan'))).toContain(movesSpentText);
  });
});

describe('a move carries a proof Edgar checks', () => {
  const line = 'return push(image)';
  const proven = (path: string | undefined, repository = 'octo/api', quote = line) =>
    JSON.stringify({
      decision: 'move',
      reason: 'The image is built in octo/api.',
      facts: [],
      project: 'api',
      ...(path === undefined ? {} : { proof: { repository, path, quote } }),
    });

  /**
   * Builds a world whose card may move to the api project, which works on two repositories, with triage's replies in order.
   * @param replies Triage's replies, the last one repeated.
   * @returns The world.
   */
  function movable(...replies: readonly string[]): World {
    const state = world();
    state.movable = ['api'];
    state.project.neighbours = [
      { project: 'api', repository: 'octo/api', repositories: ['octo/api', 'octo/api-workers'] },
    ];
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

  /**
   * The forge reads the run asked for.
   * @param state The world.
   * @returns Each read, as repository:path.
   */
  const reads = (state: World) =>
    state.log.flatMap((entry) =>
      entry.startsWith('forge:fileText:') ? [entry.slice('forge:fileText:'.length)] : [],
    );

  test('a file that holds the quoted line, whatever its spacing, moves the card at once', async () => {
    const state = movable(proven('src/build/image.go', 'octo/api', '  return   push(image) '));
    const driven = await drive(flow(state), state, team);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(reads(state)).toEqual(['octo/api:src/build/image.go']);
    expect([triages(state), driven.failure]).toEqual([1, undefined]);
  });

  test('a proof in any repository of the target project counts', async () => {
    const state = movable(proven('cmd/worker.go', 'Octo/API-Workers'));
    await drive(flow(state), state, team);
    expect(reads(state)).toEqual(['octo/api-workers:cmd/worker.go']);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
  });

  test.each([
    ['/src/build/image.go', 'src/build/image.go'],
    ['./src//build/', 'src/build'],
  ])('reads the path %p as %p', async (written, read) => {
    const state = movable(proven(written));
    await drive(flow(state), state, team);
    expect(reads(state)[0]).toBe(`octo/api:${read}`);
  });

  test('a file without the quoted line goes back to triage once with why, and a proof that holds then moves the card', async () => {
    const state = movable(proven('README.md'), proven('src/build/image.go'));
    state.fileRead = ok('# api\n');
    state.effects['triage']?.splice(1, 1, (current) => {
      current.replies.triage = proven('src/build/image.go');
      current.fileRead = ok(`  ${line}\n`);
    });
    const driven = await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.prompts[1]).toContain('README.md in octo/api does not hold the quoted line');
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
    expect(driven.failure).toBeUndefined();
  });

  test.each([
    ['no proof', proven(undefined), 'The move names no proof'],
    ['a folder or missing file', proven('src'), 'src is not a file of at most 1 MiB'],
    [
      'another repository',
      proven('main.go', 'octo/web'),
      'but api works on octo/api, octo/api-workers',
    ],
  ])(
    'a move with %s goes back to triage once, and is worked here when it does not hold again',
    async (_name, reply, why) => {
      const state = movable(reply);
      if (reply.includes('"src"')) state.fileRead = ok(undefined);
      const driven = await drive(flow(state), state, team);
      expect(triages(state)).toBe(2);
      expect(state.prompts[1]).toContain(why);
      expect(state.moves).toEqual([]);
      expect(driven.reached).toContain('plan');
      expect(JSON.stringify(state.stored.get('plan'))).toContain(
        'could not prove the code is there',
      );
    },
  );

  test('a moved finding moves again only with a proof that holds: a file without the quote goes back once, and is worked here when it fails again', async () => {
    const before = { of: run, repository: 'octo/web', reason: 'It is not here.', hops: 2 };
    const failing = movable(proven('README.md'));
    failing.fileRead = ok('# api\n');
    const driven = await drive(flow(failing), failing, { ...team, moved: before });
    expect(triages(failing)).toBe(2);
    expect(failing.prompts[0]).toContain('With "move", also add "proof"');
    expect(failing.moves).toEqual([]);
    expect(driven.reached).toContain('plan');
    const holding = movable(proven('src/build/image.go'));
    await drive(flow(holding), holding, { ...team, moved: before });
    expect(holding.moves).toMatchObject([{ project: 'api', input: { moved: { hops: 3 } } }]);
  });

  test('a move after a reply that was sent back for its format is checked too, and worked here when its proof fails', async () => {
    const state = movable('not json', proven('README.md'));
    state.fileRead = ok('# api\n');
    const driven = await drive(flow(state), state, team);
    expect(triages(state)).toBe(2);
    expect(state.moves).toEqual([]);
    expect(driven.reached).toContain('plan');
  });

  test('a quote of fewer than 12 characters besides spaces proves nothing, even when the file holds it', async () => {
    const state = movable(proven('src/build/image.go', 'octo/api', 'return  pu'));
    await drive(flow(state), state, team);
    expect(state.moves).toEqual([]);
    expect(state.prompts[1]).toContain('The quote is too short to prove anything');
  });

  test('a path the forge refuses is no proof, and the move is not carried out', async () => {
    const state = movable(proven('src/build/image.go'));
    state.fileRead = err({ ...unexpected, kind: 'rejected' as const, retry: 'permanent' as const });
    await drive(flow(state), state, team);
    expect(state.moves).toEqual([]);
    expect(state.prompts[1]).toContain('Edgar could not read src/build/image.go in octo/api');
  });

  test.each([
    [
      'the forge is out',
      err({ ...unexpected, kind: 'unavailable' as const, retry: 'temporary' as const }),
    ],
    ['the forge cannot read files', undefined],
  ])('a check that cannot be made lets the move go when %s', async (_name, answer) => {
    const state = movable(proven('src/build/image.go'));
    if (answer !== undefined) state.fileRead = answer;
    const change = answer === undefined ? withoutFileText : (built: CardPorts) => built;
    await drive(flow(state, change), state, team);
    expect(triages(state)).toBe(1);
    expect(state.stored.get('ended')).toEqual({ moved: { project: 'api' } });
  });
});

describe('a decline because the code is elsewhere', () => {
  const declining = (reason: string, elsewhere?: boolean) =>
    JSON.stringify({
      decision: 'nothing',
      reason,
      facts: [],
      ...(elsewhere === undefined ? {} : { elsewhere }),
    });

  /**
   * Builds a world whose card may move to api, with triage's replies in order.
   * @param replies Triage's replies.
   * @returns The world.
   */
  function declinable(...replies: readonly string[]): World {
    const state = world();
    state.movable = ['api'];
    state.effects['triage'] = replies.map((reply) => (current) => {
      current.replies.triage = reply;
    });
    return state;
  }

  test('a flagged decline goes back once asking for a move, and is worked when given again', async () => {
    const state = declinable(declining('The code is not in this repository.', true));
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(2);
    expect(state.prompts[1]).toContain(
      'a decline because the code is in another project is not allowed',
    );
    expect(driven.reached).toContain('plan');
    expect(state.notified.map((entry) => entry.key)).not.toContain('declined');
  });

  test('a decline that only names a project the card can go to stands at once, since a name is also a plain word', async () => {
    const state = declinable(declining('The API already validates this.'));
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(1);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
  });

  test('a decline that names no project the card can go to stands at once', async () => {
    const state = declinable(declining('Already fixed upstream.'));
    await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(1);
  });

  test('a flagged decline goes back once even when no project can take the card, and is worked when given again', async () => {
    const state = declinable(declining('The check lives in acme-api.', true));
    state.movable = [];
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(2);
    expect(state.prompts[1]).toContain('no other project of this workspace can take this card');
    expect(driven.reached).toContain('plan');
    expect(state.notified.map((entry) => entry.key)).not.toContain('declined');
  });

  test('a flagged decline sent back with no project to take the card is declined when triage then shows no change is needed anywhere', async () => {
    const proven = JSON.stringify({
      decision: 'nothing',
      reason: 'The check passes on the default branch of every repository.',
      facts: [],
    });
    const state = declinable(declining('The check lives in acme-api.', true), proven);
    state.movable = [];
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(2);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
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
   * Has the earlier run, which fixes the same target, open its pull request while the run waits for it after its plan, so the run goes on to its checkout.
   * @param state The world.
   */
  function opensLater(state: World): void {
    const pull = { title: 'Move minimatch', url: 'https://example.com/octo/example/pull/4' };
    state.effects['plan-overlap-wait'] = [
      (next) => {
        next.others = next.others.map((other) => ({ ...other, pull }));
      },
    ];
  }

  /**
   * Builds a world whose triage waits for the earlier unplanned run.
   * @returns The world.
   */
  function waited(): World {
    const state = world();
    state.others = [unplanned];
    state.replies.triage = waiting();
    opensLater(state);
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

  test('records on its wait the run it waits for, why and when it checks again, and keeps no record once triage reads again', async () => {
    const state = waited();
    state.effects['triage-wait'] = [
      (next) => {
        next.replies.triage = JSON.stringify({
          decision: 'work',
          reason: 'Only Dockerfile.base is left.',
          facts: [],
        });
      },
    ];
    await drive(flow(state), state, finding);
    expect(state.stored.get('triage-wait')).toMatchObject({
      holding: {
        until: '2026-01-02T03:14:05.000Z',
        by: [{ title: unplanned.title, link: earlier, why: 'named' }],
      },
    });
    expect(state.stored.get('plan')).not.toHaveProperty('holding');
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
    opensLater(state);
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

describe('a refused "nothing" on a scanner finding that names a live earlier run', () => {
  const earlier = {
    title: 'Upgrade docling and pypdf',
    key: 'ACME-3039',
    url: 'https://example.com/tracker/ACME-3039',
    targets: ['octo/example|pypi|pypdf'],
    paths: ['worker/other-requirements.txt'],
  };
  const pull = {
    title: 'Upgrade docling and pypdf',
    url: 'https://example.com/octo/example/pull/9',
  };
  const scanned = {
    ...team,
    item: {
      ...team.item,
      title: 'Vulnerable docling',
      findings: ['scanner/finding-45'],
      targets: ['octo/example|pypi|docling'],
    },
  };
  const covered = (named: { readonly run?: string; readonly link?: string }) =>
    JSON.stringify({
      decision: 'nothing',
      reason: `My run for ACME-3039 already upgrades docling${named.link === undefined ? '' : ` (${named.link}).`}`,
      facts: [],
      ...(named.run === undefined ? {} : { run: named.run }),
    });

  /**
   * Builds a world whose earlier run is live, planned and without a pull request, and whose triage declines naming it.
   * @param named How triage names the earlier run.
   * @returns The world.
   */
  function live(named: { readonly run?: string; readonly link?: string }): World {
    const state = world();
    state.others = [earlier];
    state.replies.triage = covered(named);
    return state;
  }

  test.each([
    ['in its own "run"', { run: earlier.url }],
    ['by its exact link in the reason', { link: earlier.url }],
  ])(
    'names it %s: waits on that run before any plan, silently, and triages again once it opened its pull request',
    async (_name, named) => {
      const state = live(named);
      const seen: { slots: readonly string[]; notices: number }[] = [];
      state.effects['named-wait'] = [
        (next) => {
          seen.push({ slots: next.owed.map((write) => write.slot), notices: next.notified.length });
          next.others = [{ ...earlier, pull }];
        },
      ];
      const workflow = flow(state);
      const driven = await drive(workflow, state, scanned);
      expect(driven.failure).toBeUndefined();
      const from = driven.reached.indexOf('triage');
      expect(driven.reached.slice(from, from + 9)).toEqual([
        'triage',
        'confirmed',
        'triaged',
        'named-wait',
        'named-again',
        'triage',
        'confirmed',
        'triaged',
        'plan',
      ]);
      expect(driven.reached.filter((name) => name === 'plan')).toHaveLength(1);
      expect(workflow.steps.find((step) => step.name === 'named-wait')).toMatchObject({
        kind: 'wait',
        on: 'time',
        timeoutSeconds: 1800,
        outlivesDeadline: true,
        stage: 0,
      });
      expect(state.stored.get('named-wait')).toMatchObject({
        holding: {
          until: '2026-01-02T03:34:05.000Z',
          by: [{ title: earlier.title, link: earlier.url, why: 'named' }],
        },
      });
      expect(state.stored.get('plan')).not.toHaveProperty('holding');
      expect(state.stored.get('plan')).not.toHaveProperty('namedRun');
      expect(seen).toEqual([{ slots: ['reaction:seen'], notices: 0 }]);
      expect(state.asked).toEqual([]);
    },
  );

  test('checks again every 30 minutes without triaging again, and plans once the overlap days are spent', async () => {
    const state = live({ run: earlier.url });
    const later = (hours: number) => (next: World) => {
      next.now = new Date(next.now.getTime() + hours * 3600 * 1000);
    };
    state.effects['named-wait'] = [later(1), later(4 * 24)];
    const driven = await drive(flow(state), state, scanned);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((name) => name === 'named-wait')).toHaveLength(2);
    expect(driven.reached.filter((name) => name === 'triage')).toHaveLength(2);
    expect(driven.reached).toContain('plan');
    expect(state.stored.get('plan')).toMatchObject({ overlapWaited: 3600 + 4 * 24 * 3600 });
  });

  test('goes back to triage once the named run ends during the wait, and names it on the log once', async () => {
    const state = live({ run: earlier.url });
    state.effects['named-wait'] = [
      (next) => {
        next.others = [];
      },
    ];
    const driven = await drive(flow(state), state, scanned);
    expect(driven.failure).toBeUndefined();
    const wait = driven.reached.indexOf('named-wait');
    expect(driven.reached.slice(wait, wait + 3)).toEqual(['named-wait', 'named-again', 'triage']);
    expect(driven.reached.filter((name) => name === 'named-wait')).toHaveLength(1);
    expect(driven.reached).toContain('plan');
    expect(state.log.filter((line) => line === 'unheld:error_wait_released')).toHaveLength(1);
  });

  test('keeps waiting on a named run with a long title and no link or key, checking without triaging again', async () => {
    const state = world();
    const untitled = { title: 'y'.repeat(700), targets: earlier.targets, paths: earlier.paths };
    state.others = [untitled];
    state.replies.triage = JSON.stringify({
      decision: 'nothing',
      reason: 'My earlier run already upgrades docling.',
      facts: [],
      run: 'y'.repeat(600),
    });
    state.effects['named-wait'] = [
      (next) => {
        next.now = new Date(next.now.getTime() + 3600 * 1000);
      },
      (next) => {
        next.others = [{ ...untitled, pull }];
      },
    ];
    const driven = await drive(flow(state), state, scanned);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((name) => name === 'named-wait')).toHaveLength(2);
    expect(driven.reached.filter((name) => name === 'triage')).toHaveLength(2);
  });

  test('never waits for a replay', async () => {
    const state = live({ run: earlier.url });
    state.replay = true;
    const driven = await drive(flow(state), state, scanned);
    expect(driven.reached).not.toContain('named-wait');
    expect(driven.reached).toContain('plan');
  });

  test('a "work" whose reason links the live run plans at once', async () => {
    const state = live({});
    state.replies.triage = JSON.stringify({
      decision: 'work',
      reason: `Not covered by ${earlier.url}.`,
      facts: [],
    });
    const driven = await drive(flow(state), state, scanned);
    expect(driven.reached).not.toContain('named-wait');
    expect(driven.reached).toContain('plan');
  });

  test.each([
    ['a scanner finding', () => scanned],
    ['a card that is not a scanner finding', () => team],
  ])(
    'a "nothing" on %s refused for a commit Edgar could not confirm plans, even naming the live run',
    async (_name, card) => {
      const state = live({});
      state.replies.triage = JSON.stringify({
        decision: 'nothing',
        reason: `Already fixed by ${earlier.url}.`,
        facts: [{ kind: 'commit', repository: 'octo/example', sha: 'e'.repeat(40) }],
        run: earlier.url,
      });
      const driven = await drive(flow(state), state, card());
      expect(driven.cancelled).toBeUndefined();
      expect(driven.reached).not.toContain('named-wait');
      expect(driven.reached).toContain('plan');
    },
  );

  test('a "nothing" on a card that is not a scanner finding, worked because it says the code is elsewhere, plans even naming the live run', async () => {
    const state = live({});
    const elsewhere = JSON.stringify({
      decision: 'nothing',
      reason: `The code is elsewhere; see ${earlier.url}.`,
      facts: [],
      run: earlier.url,
      elsewhere: true,
    });
    state.replies.triage = elsewhere;
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(2);
    expect(driven.reached).not.toContain('named-wait');
    expect(driven.reached).toContain('plan');
  });

  test.each([
    ['ended', []],
    ['opened its pull request', [{ ...earlier, pull }]],
  ])('plans as before when the named run %s', async (_name, others) => {
    const state = live({ run: earlier.url });
    state.others = others;
    const driven = await drive(flow(state), state, scanned);
    expect(driven.reached).not.toContain('named-wait');
    expect(driven.reached).toContain('plan');
  });
});
