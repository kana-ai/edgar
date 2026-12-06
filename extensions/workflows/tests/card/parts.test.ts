import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import { cardToPr } from '../../src/card/workflow';
import type { HeardPart, PartEnded } from '../../src/shared/ports';
import type { Halt as HaltState } from '../../src/shared/state';
import { base, drive, ports, run, world, type World } from '../shared/world';

/** A halt a run ends with. */
type Halt = z.infer<typeof HaltState>;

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

/**
 * Builds card.to-pr over the world's ports.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World): Workflow {
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * A world whose workspace has an api project beside the run's own.
 * @returns The world.
 */
function twoProjects(): World {
  const state = world();
  state.project = {
    ...state.project,
    neighbours: [{ project: 'api', repository: 'octo/api' }],
  };
  return state;
}

/**
 * The planner's reply for the world's card with parts.
 * @param state The world.
 * @param parts The parts the plan names.
 * @returns The reply text.
 */
function planWith(state: World, parts: readonly { readonly project: string }[]): string {
  return JSON.stringify({
    ...JSON.parse(state.replies.plan ?? ''),
    parts: parts.map((part) => ({
      ...part,
      paths: ['src/routes/submit.ts'],
      summary: 'Accept one submit per request id.',
    })),
  });
}

describe('a change across repositories', () => {
  test('a plan that names another project starts one linked run for it with its own plan, and goes on in its own repository', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log.filter((entry) => !entry.startsWith('forge:head')).slice(0, 6)).toEqual([
      'owe:reaction:seen',
      'agent:triage',
      'owe:status',
      'agent:plan',
      'part:api',
      `slot:${base}`,
    ]);
    const [started] = state.started;
    expect(state.started).toHaveLength(1);
    expect(started?.project).toBe('api');
    expect(started?.input.item.url).toBe(team.item.url);
    expect([started?.input.trust, started?.input.riders, started?.input.base]).toEqual([
      'team',
      [],
      null,
    ]);
    expect(started?.input.part).toEqual({
      of: run,
      reason: 'The button submits twice.',
      plan: {
        title: 'Submit the form once per click',
        type: 'bug-fix',
        paths: ['src/routes/submit.ts'],
        tests: [],
        risk: 'low',
        riskReason: "Only the button's click handler changes",
        summary: 'Accept one submit per request id.',
      },
      siblings: ['octo/example'],
    });
    const implement = state.prompts.find((prompt) => prompt.startsWith('Implement the plan'));
    expect(implement).toContain(
      'This is one part of a change across repositories. The other parts change octo/api',
    );
  });

  test('the plan prompt lists the other projects, and a workspace with one project names none', async () => {
    const state = twoProjects();
    await drive(flow(state), state, team);
    const alone = world();
    await drive(flow(alone), alone, team);
    const plan = (prompts: readonly string[]) =>
      prompts.find((prompt) => prompt.startsWith('Triage chose'));
    expect(plan(state.prompts)).toContain(
      'This workspace has other projects, each with its own repository:\n- api: octo/api',
    );
    expect(plan(alone.prompts)).not.toContain('other projects');
    expect(state.started).toEqual([]);
  });

  test('a part that names no other project of the workspace goes back to the planner once, and starts nothing', async () => {
    const state = twoProjects();
    const good = planWith(state, [{ project: 'api' }]);
    state.replies.plan = planWith(state, [{ project: 'billing' }]);
    state.effects.plan = [
      () => undefined,
      (next) => {
        next.replies.plan = good;
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const plans = state.prompts.filter((prompt) => prompt.startsWith('Triage chose'));
    expect(plans[1]).toContain(
      '- parts.0.project: is not another project of this workspace; one of: api',
    );
    expect(state.started.map((part) => part.project)).toEqual(['api']);
  });

  test('a part run goes from seen straight to its checkout with the plan it was given, and links the other part when the body is written at ready', async () => {
    const state = world();
    state.partPulls = [
      { repository: 'octo/api', url: 'https://example.com/octo/api/pull/3', ending: null },
    ];
    const part = {
      ...team,
      part: {
        of: run,
        reason: 'The button submits twice.',
        plan: {
          title: 'Submit the form once per click',
          type: 'bug-fix',
          paths: ['src/button.ts'],
          tests: [],
          risk: 'low',
          riskReason: "Only the button's click handler changes",
          summary: 'Submit the form once per click.',
        },
        siblings: ['octo/api'],
      },
    };
    const driven = await drive(flow(state), state, part);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(0, 2)).toEqual(['seen', 'slot']);
    expect(state.log).not.toContain('agent:triage');
    expect(state.log).not.toContain('agent:plan');
    expect(state.log).not.toContain('owe:reaction:seen');
    expect(state.started).toEqual([]);
    expect(state.drafts[0]?.body).toContain('- `octo/api`: not opened yet');
    expect(state.edits[0]?.body).toContain('- `octo/api`: https://example.com/octo/api/pull/3');
  });
});

/** The decline a part's planner ended with, once it found the shared premise wrong. */
const declined: Halt = {
  halt: {
    code: 'error_flow_declined',
    kind: 'rejected',
    message:
      'Edgar declined the card at plan: the premise is wrong, an earlier commit already fixed the fault',
    fix: 'Nothing to do; a card that needs work starts a new run when it changes.',
  },
};

/** What the run that planned the change hears of its api part's decline. */
const heard: HeardPart = { project: 'api', ending: 'declined', reason: declined.halt.message };

describe('a part that ends without a pull request', () => {
  test.each<[PartEnded['ending'], Halt]>([
    ['declined', declined],
    [
      'covered',
      {
        halt: {
          code: 'error_change_covered',
          kind: 'conflict',
          message: '"Submit once" already makes the same change to the same lines.',
          fix: 'Nothing to do; read that pull request.',
        },
      },
    ],
  ])('tells the run that planned the change it ended %s, and why', async (ending, halt) => {
    const state = world();
    const driven = await drive(flow(state), state, halt, 'ended');
    expect(driven.cancelled?.code).toBe(halt.halt.code);
    expect(state.endedParts).toEqual([{ ending, reason: halt.halt.message }]);
  });

  test('a run that failed tells nothing, so only a decline or a cover makes the planning run judge again', async () => {
    const state = world();
    const failed: Halt = {
      halt: {
        code: 'error_checks_missing',
        kind: 'invalid',
        message: 'No check.',
        fix: 'Add one.',
      },
    };
    await drive(flow(state), state, failed, 'ended');
    expect(state.endedParts).toEqual([]);
  });

  test("the run that planned the change hears a part's decline before its next agent step, and its planner judges the change again once", async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.heardParts = [heard];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const plans = state.prompts.filter((prompt) => prompt.startsWith('Triage chose'));
    expect(plans).toHaveLength(2);
    expect(plans[1]).toContain('Another part of this change, in api, ended declined');
    expect(plans[1]).toContain('an earlier commit already fixed the fault');
    expect(plans[1]).toContain('the premise this change shares with it is wrong, already fixed');
    const agents = state.log.filter((entry) => entry.startsWith('agent:'));
    expect(agents.slice(0, 5)).toEqual([
      'agent:triage',
      'agent:plan',
      'agent:implement',
      'agent:plan',
      'agent:implement',
    ]);
  });

  test("the planner may decline the run that planned the change with the part's reason, and nothing more is paid for", async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.heardParts = [heard];
    state.effects.plan = [
      () => undefined,
      (next) => {
        next.replies.plan = JSON.stringify({
          decline: 'The api part found that an earlier commit already fixed the fault.',
        });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.log).not.toContain('agent:review');
  });

  test('the verifier and the pull request body see how every other part ended, and the verifier is told to hold when a part disproved the premise', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.partPulls = [
      { repository: 'octo/api', url: null, ending: { ending: 'declined', reason: heard.reason } },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const vet = state.prompts.find((prompt) =>
      prompt.startsWith('Read the change in the checkout'),
    );
    expect(vet).toContain(`- octo/api: declined: ${heard.reason}`);
    expect(vet).toContain('choose "hold"');
    expect(state.edits[0]?.body).toContain(`- \`octo/api\`: declined: ${heard.reason}`);
  });

  test('a pull request already open is judged again by the verifier when a part declines after it opened, held as a draft with its question, once', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.effects.vet = [
      (next) => {
        next.heardParts = [heard];
        next.partPulls = [
          {
            repository: 'octo/api',
            url: null,
            ending: { ending: 'declined', reason: heard.reason },
          },
        ];
      },
    ];
    state.replies.revet = JSON.stringify({
      untested: [],
      risk: 'medium',
      riskReason: 'The api part found the fault already fixed',
      verdict: 'hold',
      question: 'The api part found the fault already fixed: is this pull request still needed?',
      recommendation: 'stop',
    });
    const workflow = flow(state);
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log.filter((entry) => entry === 'agent:revet')).toHaveLength(1);
    expect(state.prompts.at(-1)).toContain(`- octo/api: declined: ${heard.reason}`);
    expect(state.log).not.toContain('forge:ready');
    expect(state.edits.at(-1)?.body).toContain('is this pull request still needed?');
    state.log.length = 0;
    await drive(workflow, state, state.stored.get('ready'), 'revet-gate');
    expect(state.log).not.toContain('agent:revet');
  });
});
