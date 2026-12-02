import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { planReply } from '../../src/card/parts';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { Deciding, Triaged } from '../../src/shared/state';
import { drive, ports, run, world, type World } from '../shared/world';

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

/** Where every question tells a person to answer. */
const answerWhere = 'Answer wherever I asked this; I use the first answer.';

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

describe('the planner asks a person', () => {
  test('a planner that needs a decision asks it with its options and waits on a person', async () => {
    const state = asking('');
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(driven.waiting).toBe('plan-ask');
    expect(state.asked).toEqual([
      {
        waitStep: 'plan-ask',
        prompt: `The fixed tar is a rewrite that the build tools cannot use yet. Which should I do? I recommend waiting for a fixed tar 7. ${answerWhere}`,
        options: [
          { optionId: 'wait-for-a-fix', label: 'Wait for a fixed tar 7' },
          { optionId: 'dismiss', label: 'Dismiss the alert as not reachable' },
          { optionId: 'force', label: 'Force tar 8 everywhere' },
        ],
      },
    ]);
    expect(state.notified.map((entry) => [entry.key, entry.notice.kind])).toEqual([
      ['question:plan-ask', 'question'],
    ]);
    expect(state.owed.map((write) => write.slot)).toContain(`comment:question:${run}:plan-ask:1`);
    const plan = state.prompts.find((prompt) => prompt.includes('Plan the change.'));
    expect(plan).toContain('{"ask": string, "options"');
  });

  test('an answer that picks an option goes back to the planner with it, and the run builds the plan', async () => {
    const state = asking(world().replies.plan ?? '');
    state.answers.push({
      answer: 'wait-for-a-fix',
      text: 'Pin tar 7.4 in the lockfile meanwhile.',
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('plan-answered');
    expect(driven.reached).toContain('verify');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    const replanned = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1];
    expect(replanned).toContain('Decision: Wait for a fixed tar 7\n\nPin tar 7.4 in the lockfile');
    expect(replanned).toContain('Question: The fixed tar is a rewrite');
  });

  test('an answer to change nothing ends the run as the person decided, never as declined', async () => {
    const state = asking(JSON.stringify({ decline: 'The alert is dismissed as not reachable' }));
    state.answers.push({ answer: 'dismiss' });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(-2)).toEqual(['planned', 'ended']);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(
      state.owed
        .filter((write) => write.slot === `comment:ended:${run}`)
        .map((write) => write.desired),
    ).toEqual(['Nothing to change, as a person decided. The alert is dismissed as not reachable.']);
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
    expect(state.drafts[0]?.body).toContain(
      "Remove npm from the image (Edgar's own recommendation; nobody was asked)",
    );
    const vet = state.prompts.find((prompt) => prompt.includes('list what no check proved')) ?? '';
    expect(vet).toContain('Edgar took these options itself, without asking a person');
    expect(vet).toContain('Remove npm from the image');
    expect(vet).toContain('choose "hold" and ask the person about that decision');
  });

  test('a run whose decisions were all made by people tells the verifier of none of its own', async () => {
    const state = asking(world().replies.plan ?? '');
    state.answers.push({ answer: 'wait-for-a-fix' });
    await drive(flow(state), state, team);
    const vet = state.prompts.find((prompt) => prompt.includes('list what no check proved')) ?? '';
    expect(vet).not.toBe('');
    expect(vet).not.toContain('Edgar took these options itself');
  });

  test('a recommended option that needs a person, such as accepting a risk, is still asked', async () => {
    const state = asking('');
    state.effects.plan = [
      (next) => {
        next.replies.plan = JSON.stringify({ ...JSON.parse(ownChoice), recommended: 'accept' });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('plan-ask');
    expect(state.asked.map((question) => question.waitStep)).toEqual(['plan-ask']);
  });

  test('an option that asks a person to type a value goes back to the planner once to look it up, and a second one is asked as it stands, never a stop', async () => {
    const state = asking('');
    state.effects.plan = [
      (next) => {
        next.replies.plan = typed;
      },
      (next) => {
        next.replies.plan = typed;
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBe('plan-ask');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    const again = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[1];
    expect(again).toContain(
      'Your last question offered an option that needs a person to type a value',
    );
    expect(state.asked.map((question) => question.waitStep)).toEqual(['plan-ask']);
  });

  test('Edgar takes its own recommendation at most twice in a run; a third question goes to a person', async () => {
    const state = asking('');
    state.effects.plan = [
      (next) => {
        next.replies.plan = ownChoice;
      },
    ];
    state.replies.plan = ownChoice;
    const driven = await drive(flow(state), state, team);
    expect(driven.waiting).toBe('plan-ask');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(3);
    expect(state.asked.map((question) => question.waitStep)).toEqual(['plan-ask']);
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

  test('an option that needs a typed value, picked with no words, tells the planner no value came, so it does not ask for it again', async () => {
    const state = asking(world().replies.plan ?? '');
    state.effects.plan = [
      (next) => {
        next.replies.plan = typed;
      },
      (next) => {
        next.replies.plan = typed;
      },
      (next) => {
        next.replies.plan = world().replies.plan ?? '';
      },
    ];
    state.answers.push({ answer: 'pin-named' });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).toContain('verify');
    const last = state.prompts.filter((prompt) => prompt.includes('Plan the change.')).at(-1);
    expect(last).toContain(
      'Decision: Pin the fixed release I name\n\nThe person picked this option but gave no value. Do not ask for it again: look it up, or plan without it.',
    );
  });

  test('after two questions a person answered, a third goes back to the planner once to decide, and only a fourth reaches a person', async () => {
    const state = world();
    state.replies.plan = asked;
    state.answers.push({ answer: 'wait-for-a-fix' }, { answer: 'wait-for-a-fix' });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBe('plan-ask');
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(4);
    expect(state.asked.map((question) => question.waitStep)).toEqual([
      'plan-ask',
      'plan-ask',
      'plan-ask',
    ]);
    const third = state.prompts.filter((prompt) => prompt.includes('Plan the change.'))[3];
    expect(third).toContain('A person already answered 2 of your questions in this run');
  });

  test('with a feed that takes no comments, the question is still recorded for the run page and the chat notice', async () => {
    const state = asking('');
    const driven = await drive(flow(state, { owe: async () => undefined }), state, team);
    expect(driven.waiting).toBe('plan-ask');
    expect(state.owed).toEqual([]);
    expect(state.asked.map((question) => question.waitStep)).toEqual(['plan-ask']);
    expect(state.asked[0]?.options.map((option) => option.optionId)).toEqual([
      'wait-for-a-fix',
      'dismiss',
      'force',
    ]);
    expect(state.notified.map((entry) => entry.key)).toEqual(['question:plan-ask']);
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
