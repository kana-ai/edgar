import { ok } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { planReply } from '../../src/card/parts';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { Deciding, Triaged } from '../../src/shared/state';
import { drive, moves, ports, run, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'Bump tar past the advisory',
    body: 'tar before 7.5.3 lets an archive write outside its folder.',
    labels: ['security'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** The planner's question, as a dependency bump that needs a person's call asks it. */
const asked = JSON.stringify({
  ask: 'The fixed tar is a rewrite that the build tools cannot use yet. Which should I do? I recommend waiting for a fixed tar 7.',
  options: [
    { id: 'wait-for-a-fix', label: 'Wait for a fixed tar 7' },
    { id: 'dismiss', label: 'Dismiss the alert as not reachable' },
    { id: 'force', label: 'Force tar 8 everywhere' },
  ],
});

/** A question whose recommended option Edgar can carry out with nothing more from a person. */
const ownChoice = JSON.stringify({
  ask: 'The newest npm cannot run the fixed tar. Which should I do? I recommend removing npm from the image.',
  options: [
    { id: 'remove-npm', label: 'Remove npm from the image', needs: 'nothing' },
    { id: 'accept', label: 'Keep npm and accept the risk', needs: 'risk' },
  ],
  recommended: 'remove-npm',
});

/** A question that asks a person to type the version Edgar could look up itself. */
const typed = JSON.stringify({
  ask: 'Which release fixes both advisories? I recommend pinning the fixed release I name.',
  options: [
    { id: 'pin-named', label: 'Pin the fixed release I name', needs: 'input' },
    { id: 'accept', label: 'Accept the risk until a fix ships', needs: 'risk' },
  ],
  recommended: 'pin-named',
});

/**
 * Builds card.to-pr over the world's ports, with any port replaced.
 * @param state The world.
 * @param changed The ports that differ from the world's.
 * @returns The workflow.
 */
function flow(state: World, changed: Partial<CardPorts> = {}): Workflow {
  const built = cardToPr({ ...ports(state), ...changed });
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * A world whose planner asks first, then answers the reply it is given after the person's decision.
 * @param after The planner's reply once a person decided.
 * @returns The world.
 */
function asking(after: string): World {
  const state = world();
  state.effects.plan = [
    (next) => {
      next.replies.plan = asked;
    },
    (next) => {
      next.replies.plan = after;
    },
  ];
  return state;
}

/**
 * The state a run stored at the planner's question before Edgar stopped asking, as a legacy run still waits there.
 * @param options The options the stored question offered.
 * @returns The stored state the wait carries.
 */
function waitingAt(
  options: readonly { optionId: string; label: string; needs?: string }[],
): Record<string, unknown> {
  return {
    input: team,
    project: world().project,
    reason: 'tar before 7.5.3 lets an archive write outside its folder.',
    replan: null,
    question: {
      text: 'The fixed tar is a rewrite that the build tools cannot use yet. Which should I do? I recommend waiting for a fixed tar 7.',
      options,
    },
  };
}

/** The options of the legacy question, as a run stored them. */
const storedOptions = [
  { optionId: 'wait-for-a-fix', label: 'Wait for a fixed tar 7' },
  { optionId: 'dismiss', label: 'Dismiss the alert as not reachable' },
];

describe("the planner's question is settled by Edgar, never asked", () => {
  test('a question whose every option needs a person goes back to the planner once to plan without asking, then ends with what a person must do, and nobody is asked', async () => {
    const state = world();
    state.replies.plan = asked;
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.asked).toEqual([]);
    expect(state.decided).toEqual([]);
    expect(state.notified.filter((entry) => entry.notice.kind === 'question')).toEqual([]);
    expect(state.owed.map((write) => write.slot)).not.toContain(
      `comment:question:${run}:plan-ask:1`,
    );
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1];
    expect(again).toContain('Nobody is asked in this run');
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
    expect(ended).toContain('Every way forward needs what only a person can give');
    expect(ended).toContain('Wait for a fixed tar 7 (needs a person)');
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(plan).toContain('Edgar never asks a person');
  });

  test("an outside author's card never reaches a person's question: the planner's question is its read-only answer and the run ends there", async () => {
    const state = asking('');
    const driven = await drive(flow(state), state, { ...team, trust: 'outside' });
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.cancelled?.code).toBe('error_flow_read_only');
    expect(state.asked).toEqual([]);
    expect(state.notified).toEqual([]);
    expect(state.owed.map((write) => [write.slot, write.desired])).toEqual([
      ['reaction:seen', 'eyes'],
      [
        `comment:answer:${run}`,
        'The fixed tar is a rewrite that the build tools cannot use yet. Which should I do? I recommend waiting for a fixed tar 7.',
      ],
    ]);
  });

  test('the recommended option that needs nothing from a person is taken without asking anyone, and the planner plans with it', async () => {
    const state = asking(world().replies.plan ?? '');
    state.effects.plan = [
      (next) => {
        next.replies.plan = ownChoice;
      },
      (next) => {
        next.replies.plan = world().replies.plan ?? '';
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.reached).toContain('verify');
    expect(state.asked).toEqual([]);
    expect(state.notified.filter((entry) => entry.notice.kind === 'question')).toEqual([]);
    const replanned = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1];
    expect(replanned).toContain(
      'Question: The newest npm cannot run the fixed tar. Which should I do? I recommend removing npm from the image.\nDecision: Remove npm from the image (Edgar took its own recommendation; no person was asked)',
    );
    expect(state.drafts[0]?.body).toContain('- Remove npm from the image\n');
    expect(state.drafts[0]?.body).not.toContain('nobody was asked');
    const vet = state.prompts.find((prompt) => prompt.includes('list what no check proved')) ?? '';
    expect(vet).toContain('Edgar took these options itself, without asking a person');
    expect(vet).toContain('Remove npm from the image');
  });

  test('a recommended option that needs a person, such as accepting a risk, is passed over for the option Edgar can carry out itself', async () => {
    const state = world();
    state.effects.plan = [
      (next) => {
        next.replies.plan = JSON.stringify({ ...JSON.parse(ownChoice), recommended: 'accept' });
      },
      (next) => {
        next.replies.plan = world().replies.plan ?? '';
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.reached).toContain('verify');
    expect(state.asked).toEqual([]);
    const replanned = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1];
    expect(replanned).toContain('Decision: Remove npm from the image');
  });

  test('an option that asks a person to type a value goes back to the planner once to look it up, once more to plan without asking, then ends with what a person must do', async () => {
    const state = world();
    state.replies.plan = typed;
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(3);
    const prompts = state.prompts.filter((prompt) => prompt.includes('Plan the change.'));
    expect(prompts[1]).toContain(
      'Your last question offered an option that needs a person to type a value',
    );
    expect(prompts[2]).toContain('Nobody is asked in this run');
    expect(state.asked).toEqual([]);
  });

  test('Edgar takes its own option at most three times in a run; then the planner plans once more without asking, and a question after that ends the run, never a person', async () => {
    const state = world();
    state.replies.plan = ownChoice;
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBeUndefined();
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(5);
    expect(state.asked).toEqual([]);
  });

  test('every way a planner question goes back to the planner counts toward one limit, so a planner that keeps asking stops after five plans, and nobody is asked', async () => {
    const options = [
      { id: 'acme-cli', label: 'Move it to acme-cli', needs: 'nothing' },
      { id: 'pin-named', label: 'Pin the fixed release I name', needs: 'input' },
      { id: 'remove-npm', label: 'Remove npm from the image', needs: 'nothing' },
    ];
    const every = JSON.stringify({ ask: 'Which should I do?', options, recommended: 'remove-npm' });
    const state = movableWorld(every);
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBeUndefined();
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(5);
    expect(state.asked).toEqual([]);
  });

  test('the planner hears that a tool, a service or a database its checkout lacks is never a reason to ask', async () => {
    const state = world();
    await drive(flow(state), state, team);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(plan).toContain('A tool, a service, a database or a credential your checkout lacks');
  });

  test("a decline after Edgar's own decision ends declined, never as a person's decision", async () => {
    const state = asking('');
    state.effects.plan = [
      (next) => {
        next.replies.plan = ownChoice;
      },
      (next) => {
        next.replies.plan = JSON.stringify({ decline: 'Nothing in this image runs npm' });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
  });
});

describe('a run that still waits at the planner question it asked before Edgar stopped asking', () => {
  test('a deploy that closes the wait sends the planner back to plan without asking, and nobody is asked', async () => {
    const state = world();
    state.answers.push(null);
    const driven = await drive(flow(state), state, waitingAt(storedOptions), 'plan-ask');
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.reached).toContain('verify');
    expect(state.asked).toEqual([]);
    expect(moves(state)).toContain('working:edgar');
    const replanned = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(replanned).toContain('Nobody is asked in this run');
  });

  test("a person's answer goes back to the planner with it, and the run builds the plan", async () => {
    const state = world();
    state.answers.push({
      answer: 'wait-for-a-fix',
      text: 'Pin tar 7.4 in the lockfile meanwhile.',
    });
    const driven = await drive(flow(state), state, waitingAt(storedOptions), 'plan-ask');
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('plan-answered');
    expect(driven.reached).toContain('verify');
    const replanned = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(replanned).toContain('Decision: Wait for a fixed tar 7\n\nPin tar 7.4 in the lockfile');
    expect(replanned).toContain('Question: The fixed tar is a rewrite');
    const vet = state.prompts.find((prompt) => prompt.includes('list what no check proved')) ?? '';
    expect(vet).not.toBe('');
    expect(vet).not.toContain('Edgar took these options itself');
  });

  test('an answer to change nothing ends the run as the person decided, never as declined', async () => {
    const state = world();
    state.replies.plan = JSON.stringify({ decline: 'The alert is dismissed as not reachable' });
    state.answers.push({ answer: 'dismiss' });
    const driven = await drive(flow(state), state, waitingAt(storedOptions), 'plan-ask');
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(-2)).toEqual(['planned', 'ended']);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(moves(state).at(-1)).toBe('done');
    expect(
      state.owed
        .filter((write) => write.slot === `comment:ended:${run}`)
        .map((write) => write.desired),
    ).toEqual(['Nothing to change, as a person decided. The alert is dismissed as not reachable.']);
  });

  test('an option that needs a typed value, picked with no words, tells the planner no value came, so it does not ask for it again', async () => {
    const state = world();
    state.answers.push({ answer: 'pin-named' });
    const options = [
      { optionId: 'pin-named', label: 'Pin the fixed release I name', needs: 'input' },
    ];
    const driven = await drive(flow(state), state, waitingAt(options), 'plan-ask');
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).toContain('verify');
    const last = state.prompts.filter((prompt) => prompt.includes('Plan the change.')).at(-1);
    expect(last).toContain(
      'Decision: Pin the fixed release I name\n\nThe person picked this option but gave no value. Do not ask for it again: look it up, or plan without it.',
    );
  });

  test('a decline stored before the planner could ask still reads, and a stored state with no decisions still parses', () => {
    const reply = planReply(world().project);
    expect(reply.safeParse({ decline: 'The change belongs in another repository' }).success).toBe(
      true,
    );
    expect(reply.safeParse(JSON.parse(asked)).success).toBe(true);
    expect(reply.safeParse({ ask: 'Which one?', options: [] }).success).toBe(false);
    const stored = {
      input: team,
      project: world().project,
      reason: 'The button submits twice.',
      replan: null,
    };
    expect(Triaged.safeParse(stored).success).toBe(true);
    expect(
      Deciding.safeParse({ ...stored, question: { text: 'Which?', options: [] } }).success,
    ).toBe(true);
    const own = { question: 'Which?', answer: 'Remove npm', by: 'edgar' };
    expect(
      Triaged.safeParse({ ...stored, decisions: [own], typedValueRefused: true }).success,
    ).toBe(true);
    expect(reply.safeParse(JSON.parse(ownChoice)).success).toBe(true);
    expect(reply.safeParse({ ...JSON.parse(ownChoice), recommended: 'other' }).success).toBe(false);
  });
});

/** What the planner said in production before it declined a card whose fix lives in another project. */
const elsewhere =
  'No change is needed in acme-api. As decided, the fix belongs in the acme-cli project.';

/** A proof that the dev container is started in acme-cli, which the world's forge finds. */
const proof = { repository: 'octo/acme-cli', path: 'cmd/up.go', quote: 'return push(image)' };

/**
 * A world where the card's work can go to the acme-cli project, whose planner replies with each reply given in turn, the last one from then on.
 * @param replies The planner's replies, in order.
 * @returns The world.
 */
function movableWorld(...replies: readonly string[]): World {
  const state = world();
  state.movable = ['acme-cli'];
  state.project.neighbours = [{ project: 'acme-cli', repository: 'octo/acme-cli' }];
  state.effects.plan = replies.map((reply) => (next: World) => {
    next.replies.plan = reply;
  });
  return state;
}

/**
 * The comments the run owed on its card.
 * @param state The world.
 * @returns Each comment's text, in order.
 */
function comments(state: World): readonly string[] {
  return state.owed
    .filter((write) => write.slot.startsWith('comment:'))
    .map((write) => write.desired);
}

/**
 * Checks that the run handed the card to acme-cli and ended done, never cancelled, and nobody was asked.
 * @param state The world after the run.
 * @param driven What driving the run reached.
 * @param reason The reason the move carries.
 */
function expectMoved(
  state: World,
  driven: Awaited<ReturnType<typeof drive>>,
  reason: string,
): void {
  expect([driven.failure, driven.cancelled, driven.waiting]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(driven.reached.at(-1)).toBe('ended');
  expect(state.stored.get('ended')).toEqual({ moved: { project: 'acme-cli' } });
  expect(state.moves).toMatchObject([
    {
      project: 'acme-cli',
      input: {
        trust: 'team',
        item: team.item,
        moved: { of: run, repository: 'octo/example', reason },
      },
    },
  ]);
  expect(comments(state).at(-1)).toStartWith(
    'I moved this to acme-cli, where a new run works on it.',
  );
  expect(state.asked).toEqual([]);
}

describe('work that belongs to another project of the workspace is moved there, never declined', () => {
  test('a planner reply of move to a project the card can go to moves it there, as triage does', async () => {
    const reason = 'The dev container is started by acme-cli.';
    const state = movableWorld(JSON.stringify({ move: { project: 'acme-cli', reason, proof } }));
    const driven = await drive(flow(state), state, team);
    expectMoved(state, driven, reason);
    expect(moves(state)).toEqual(['working:edgar']);
    expect(driven.reached.slice(-2)).toEqual(['planned', 'ended']);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.')) ?? '';
    expect(plan).toContain('{"move": {"project": its name, "reason": string}}');
    expect(plan).toContain('- acme-cli: octo/acme-cli');
  });

  test('a move to a project the card cannot go to sends the planner back once with where it can go, and the plan it gives then is built', async () => {
    const state = movableWorld(
      JSON.stringify({ move: { project: 'web', reason: 'The page lives in web.' } }),
      world().replies.plan ?? '',
    );
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).toContain('verify');
    expect(state.moves).toEqual([]);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1] ?? '';
    expect(again).toContain('Edgar could not move this card where you said');
    expect(again).toContain('- acme-cli');
  });

  test('a second move Edgar cannot carry out ends the run with why, and nothing moves', async () => {
    const move = JSON.stringify({ move: { project: 'web', reason: 'The page lives in web.' } });
    const state = movableWorld(move, move);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(state.moves).toEqual([]);
    expect(comments(state).at(-1)).toContain('The page lives in web.');
  });

  test('a decline with "elsewhere" sends the planner back once for a move with a proof, and a move with one then moves it', async () => {
    const reason = 'The dev container is started by acme-cli.';
    const move = JSON.stringify({ move: { project: 'acme-cli', reason, proof } });
    const state = movableWorld(JSON.stringify({ decline: elsewhere, elsewhere: true }), move);
    const driven = await drive(flow(state), state, team);
    expectMoved(state, driven, reason);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1] ?? '';
    expect(again).toContain('A card goes to another project only by a move with a proof.');
  });

  test('a decline with "elsewhere", given twice, ends the run declined and moves nothing', async () => {
    const decline = JSON.stringify({ decline: elsewhere, elsewhere: true });
    const state = movableWorld(decline, decline);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(state.moves).toEqual([]);
  });

  test('a decline with "elsewhere" goes back once even when no project can take the card, and the planner is told to plan here', async () => {
    const decline = JSON.stringify({ decline: elsewhere, elsewhere: true });
    const state = movableWorld(decline, world().replies.plan ?? '');
    state.movable = [];
    const driven = await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1] ?? '';
    expect(again).toContain('No other project of this workspace can take it');
    expect(driven.reached).toContain('verify');
    expect(state.moves).toEqual([]);
  });

  test('a decline that only names a project the card can go to stands at once, since a name is also a plain word', async () => {
    const state = movableWorld(JSON.stringify({ decline: elsewhere }));
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(1);
  });

  test('a planner move whose file does not hold the quoted line goes back once with why, and a second one ends the run declined', async () => {
    const move = JSON.stringify({
      move: { project: 'acme-cli', reason: 'It is in acme-cli.', proof },
    });
    const state = movableWorld(move, move);
    state.project.neighbours = [{ project: 'acme-cli', repository: 'octo/acme-cli' }];
    state.fileRead = ok('package main\n');
    const driven = await drive(flow(state), state, team);
    expect(state.log).toContain('forge:fileText:octo/acme-cli:cmd/up.go');
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1] ?? '';
    expect(again).toContain('cmd/up.go in octo/acme-cli does not hold the quoted line');
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.moves).toEqual([]);
  });

  test('a planner move with no proof goes back once, and is never carried out unchecked', async () => {
    const move = JSON.stringify({ move: { project: 'acme-cli', reason: 'It is in acme-cli.' } });
    const state = movableWorld(move, move);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.moves).toEqual([]);
  });

  test('a planner of a moved card moves it again only with a proof that holds: a move without one goes back once, then the run is declined, never moved', async () => {
    const from = { of: run, repository: 'octo/web', reason: elsewhere, hops: 1 };
    const move = JSON.stringify({ move: { project: 'acme-cli', reason: 'It is in acme-cli.' } });
    const state = movableWorld(move, move);
    const driven = await drive(flow(state), state, { ...team, moved: from });
    expect(driven.reached.filter((step) => step === 'plan-confirmed')).toHaveLength(2);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.moves).toEqual([]);
  });

  test('a decline that names several projects the card can go to, or a longer name that only starts with one, is declined as it stands', async () => {
    const state = movableWorld(
      JSON.stringify({ decline: 'It belongs in acme-cli or in api, not here.' }),
    );
    state.movable = ['acme-cli', 'api'];
    const several = await drive(flow(state), state, team);
    expect(several.cancelled?.code).toBe('error_flow_declined');
    const longer = movableWorld(JSON.stringify({ decline: 'It belongs in acme-cli-docs.' }));
    const driven = await drive(flow(longer), longer, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect([state.moves, longer.moves]).toEqual([[], []]);
  });

  test("an option of the planner's question that would move the card sends the planner back once for a move with a proof, and never moves the card unchecked", async () => {
    const state = movableWorld(
      JSON.stringify({
        ask: 'Move this card to the acme-cli project, or close it?',
        options: [
          {
            id: 'move-to-acme-cli',
            label: 'Move this card to the acme-cli project',
            needs: 'nothing',
          },
          { id: 'close', label: 'Close it', needs: 'nothing' },
        ],
        recommended: 'close',
      }),
    );
    const driven = await drive(flow(state), state, team);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1] ?? '';
    expect(again).toContain('which would move the card');
    expect(state.moves).toEqual([]);
    expect(driven.failure).toBeUndefined();
  });

  test('a run that waits at the planner question with a move option, and gets it as its answer, moves the card there', async () => {
    const state = world();
    state.movable = ['acme-cli'];
    state.answers.push({ answer: 'move-to-acme-cli' });
    const options = [
      { optionId: 'move-to-acme-cli', label: 'Move this card to the acme-cli project' },
      { optionId: 'close', label: 'Close it' },
    ];
    const driven = await drive(flow(state), state, waitingAt(options), 'plan-ask');
    expectMoved(state, driven, 'Move this card to the acme-cli project');
    expect(driven.reached.slice(-2)).toEqual(['plan-answered', 'ended']);
  });

  test('a run of a card Edgar moved here may move it on: its planner is told to move only with proof, and its move counts one more', async () => {
    const from = { of: run, repository: 'octo/web', reason: elsewhere };
    const reason = 'The container is stopped in cmd/delete.go of the other project.';
    const state = movableWorld(JSON.stringify({ move: { project: 'acme-cli', reason, proof } }));
    const driven = await drive(flow(state), state, { ...team, moved: from });
    expect(driven.reached.slice(-2)).toEqual(['planned', 'ended']);
    expect(state.moves).toMatchObject([{ project: 'acme-cli', input: { moved: { hops: 2 } } }]);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.')) ?? '';
    expect(plan).toContain(
      'A card moves at most 3 times and never back to a project that already ran it.',
    );
    expect(plan).toContain('{"move"');
  });

  test('a run of a card that made every move it may make never moves it: its planner is told to plan here, and a move or a decline naming another project does not move it', async () => {
    const from = { of: run, repository: 'octo/web', reason: elsewhere, hops: 3 };
    const move = JSON.stringify({ move: { project: 'acme-cli', reason: 'It is in acme-cli.' } });
    const state = movableWorld(move, world().replies.plan ?? '');
    const driven = await drive(flow(state), state, { ...team, moved: from });
    expect(driven.reached).toContain('verify');
    expect(state.moves).toEqual([]);
    const prompts = state.prompts.filter((prompt) => prompt.includes('Plan the change.'));
    expect(prompts[0]).toContain('It cannot be moved again');
    expect(prompts[0]).not.toContain('{"move"');
    const declining = movableWorld(JSON.stringify({ decline: 'The fix belongs in acme-cli.' }));
    const declined = await drive(flow(declining), declining, { ...team, moved: from });
    expect(declined.cancelled?.code).toBe('error_flow_declined');
    expect(declining.moves).toEqual([]);
  });
});

/**
 * A world whose planner first says only time blocks the change, then plans; each timed wait moves the world's clock on by an hour, as the engine wakes the run.
 * @param minutes How far ahead of the world's clock the planner's `until` is.
 * @returns The world.
 */
function timeBlocked(minutes: number): World {
  const state = world();
  const until = new Date(state.now.getTime() + minutes * 60_000).toISOString();
  const waiting = JSON.stringify({
    wait: 'The card asks for a release at least a day old, and the fixed one is newer.',
    until,
  });
  state.effects.plan = [
    (next) => {
      next.replies.plan = waiting;
    },
    (next) => {
      next.replies.plan = world().replies.plan ?? '';
    },
  ];
  state.effects['plan-wait'] = Array.from({ length: 80 }, () => (next: World) => {
    next.now = new Date(next.now.getTime() + 3_600_000);
  });
  return state;
}

/**
 * What a run told anyone: each owed write's slot and words, and each notice's kind.
 * @param state The world after the run.
 * @returns The writes and notices.
 */
function told(state: World): readonly unknown[] {
  return [
    state.owed.map((write) => [write.slot, write.desired]),
    state.notified.map((entry) => entry.notice.kind),
  ];
}

describe('a planner blocked only by time waits for it, never declines', () => {
  test('a wait inside the cap takes a timed wait, then plans again and builds the change', async () => {
    const state = timeBlocked(50);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    const planning = driven.reached.filter((step) =>
      ['plan', 'planned', 'plan-wait', 'plan-again'].includes(step),
    );
    expect(planning).toEqual(['plan', 'planned', 'plan-wait', 'plan-again', 'plan', 'planned']);
    expect(driven.reached).toContain('verify');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(plan).toContain('{"wait": string, "until": string}');
  });

  test('a time still ahead after a wait waits again, and plans once it passed', async () => {
    const state = timeBlocked(150);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((step) => step === 'plan-wait')).toHaveLength(3);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(driven.reached).toContain('verify');
  });

  test('a time already passed when the planner answers plans again at once, with no timed wait', async () => {
    const state = timeBlocked(-5);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).not.toContain('plan-wait');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(driven.reached).toContain('verify');
  });

  test('a planner that keeps answering a time already passed ends declined after three waits', async () => {
    const state = timeBlocked(-5);
    state.effects.plan = [];
    state.replies.plan = JSON.stringify({
      wait: 'The fixed release is not a day old yet.',
      until: new Date(state.now.getTime() - 60_000).toISOString(),
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(driven.reached).not.toContain('plan-wait');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(4);
  });

  test('a wait past three days ends the run declined, saying the wait would exceed 3 days', async () => {
    const state = timeBlocked(3 * 24 * 60 + 1);
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(driven.reached).not.toContain('plan-wait');
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
    expect(ended).toContain('would exceed 3 days');
  });

  test('a 50 minute wait moves the deadline once, by one hour: one timed wait the engine moves it for on entry, which never outlives it', async () => {
    const state = timeBlocked(50);
    const built = flow(state);
    const wait = built.steps.find((step) => step.name === 'plan-wait');
    expect(wait?.kind).toBe('wait');
    if (wait?.kind !== 'wait') return;
    expect(wait.on).toBe('time');
    expect(wait.stage).toBe(1);
    expect(wait.outlivesDeadline).toBeUndefined();
    const driven = await drive(built, state, team);
    const entries = driven.reached.filter((step) => step === 'plan-wait').length;
    expect(entries).toBe(1);
    expect(entries * (wait.timeoutSeconds ?? 0)).toBe(3600);
  });

  test('the wait sends no chat message or email and moves no card status', async () => {
    const waited = timeBlocked(50);
    const driven = await drive(flow(waited), waited, team);
    expect(driven.reached).toContain('plan-wait');
    const straight = world();
    await drive(flow(straight), straight, team);
    expect(told(waited)).toEqual(told(straight));
    expect(moves(waited)).toEqual(moves(straight));
  });
});

/**
 * A world whose planner answers a wait for a time that many minutes past its clock each time it is asked, never a plan.
 * @param minutes How far past the clock, at each answer, the wait's time is.
 * @returns The world.
 */
function alwaysWaiting(minutes: number): World {
  const state = timeBlocked(minutes);
  state.effects.plan = Array.from({ length: 10 }, () => (next: World) => {
    const until = new Date(next.now.getTime() + minutes * 60_000).toISOString();
    next.replies.plan = JSON.stringify({ wait: 'The fixed release is too new.', until });
  });
  return state;
}

describe("the planner's wait limits", () => {
  test('a planner that keeps answering a time ahead waits three times, then the fourth answer ends the run declined', async () => {
    const state = alwaysWaiting(30);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((step) => step === 'plan-wait')).toHaveLength(3);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(4);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
    expect(ended).toContain('already waited 3 times');
  });

  test('a time exactly now plans again at once, with no timed wait', async () => {
    const state = timeBlocked(0);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).not.toContain('plan-wait');
    expect(driven.reached).toContain('verify');
  });

  test('a wake exactly at the time plans again, without a second wait', async () => {
    const state = timeBlocked(60);
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((step) => step === 'plan-wait')).toHaveLength(1);
    expect(driven.reached).toContain('verify');
  });

  test('a time exactly three days ahead is waited for, never declined', async () => {
    const state = timeBlocked(3 * 24 * 60);
    state.effects['plan-wait'] = [
      (next) => {
        next.now = new Date(next.now.getTime() + 3 * 86_400_000);
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((step) => step === 'plan-wait')).toHaveLength(1);
    expect(driven.cancelled).toBeUndefined();
  });

  test('the three days count from the first wait: a second wait past them ends the run declined', async () => {
    const state = alwaysWaiting(2 * 24 * 60);
    state.effects['plan-wait'] = [
      (next) => {
        next.now = new Date(next.now.getTime() + 2 * 86_400_000);
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.reached.filter((step) => step === 'plan-wait')).toHaveLength(1);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
    expect(ended).toContain('would exceed 3 days');
  });

  test('the planner waits only for a clock time, never for an event, and triage works a card blocked only by time', async () => {
    const state = world();
    await drive(flow(state), state, team);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(plan).toContain('never for an event, such as a build, a deploy, a merge or a person');
    const triage = state.prompts[0];
    expect(triage).toContain('A card blocked only by time');
  });
});
