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
  });
});
