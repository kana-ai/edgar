import type { Workflow } from '@edgar/engine';
import { ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import { announceEnded } from '../../src/card/cycle';
import { planReply } from '../../src/card/parts';
import { cardToPr } from '../../src/card/workflow';
import type { HeardPart, PartEnded } from '../../src/shared/ports';
import { Drafted, type Halt as HaltState, type Vetting } from '../../src/shared/state';
import { base, drive, locally, made, moves, ports, run, world, type World } from '../shared/world';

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
  state.effects['parts-wait'] = [
    (next) => {
      next.partPulls = [mergedApi];
    },
  ];
  return state;
}

/** The api part once its pull request merged. */
const mergedApi = {
  repository: 'octo/api',
  url: 'https://example.com/octo/api/pull/3',
  ending: { ending: 'merged', reason: 'https://example.com/octo/api/pull/3' },
} as const;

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
      `place:${base}`,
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
    expect(state.drafts[0]?.body).toContain('- `octo/api`: https://example.com/octo/api/pull/3');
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
const heard: HeardPart = {
  run: 'part-run-1',
  project: 'api',
  ending: 'declined',
  reason: declined.halt.message,
};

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

  test.each<[string, Halt]>([
    [
      'as a person decided',
      {
        halt: {
          code: 'error_flow_decided',
          kind: 'rejected',
          message: 'Nothing to change, as a person decided: the fault is gone.',
          fix: 'Nothing to do.',
        },
      },
    ],
  ])(
    'tells the run that planned the change it ended declined when it ended %s',
    async (_name, halt) => {
      const state = world();
      await drive(flow(state), state, halt, 'ended');
      expect(state.endedParts).toEqual([{ ending: 'declined', reason: halt.halt.message }]);
    },
  );

  test('cuts a long reason at a word within the limit a run keeps', async () => {
    const state = world();
    const long: Halt = { halt: { ...declined.halt, message: `${'premise '.repeat(400)}gone` } };
    await drive(flow(state), state, long, 'ended');
    const reason = state.endedParts[0]?.reason ?? '';
    expect(reason.length).toBeLessThanOrEqual(2001);
    expect(reason.length).toBeGreaterThan(1900);
    expect(long.halt.message.startsWith(reason.replace(/…$/, ''))).toBe(true);
  });

  test("the run that planned the change hears a part's decline before its first agent step after the plan, and its planner judges the change again once", async () => {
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
    expect(agents.slice(0, 4)).toEqual([
      'agent:triage',
      'agent:plan',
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
    expect(state.log).not.toContain('agent:implement');
  });

  test('an ending heard during review is heard before the bouncer, so no bounce is paid for', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.effects.review = [
      (next) => {
        next.heardParts = [heard];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const agents = state.log.filter((entry) => entry.startsWith('agent:'));
    const review = agents.indexOf('agent:review');
    expect(agents.slice(review, review + 2)).toEqual(['agent:review', 'agent:plan']);
  });

  test('with no replan left, an ending heard in the review loop goes straight to the verifier, which holds the change as a draft', async () => {
    const state = spentWorld();
    state.effects.review = [
      (next) => {
        next.heardParts = [heard];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.prompts.filter((prompt) => prompt.startsWith('Triage chose'))).toHaveLength(3);
    expect(state.log).not.toContain('agent:bounce');
    expect(state.log).not.toContain('agent:fix');
    expect(state.log).toContain('agent:vet');
    expect(state.log).not.toContain('forge:ready');
    expect(state.stored.get('ready')).toMatchObject({ vetting: { verdict: 'hold' } });
  });

  test('with no replan left and nothing built yet, an ending heard before the implementer ends the run as having followed that decline, with its reason', async () => {
    const state = spentWorld();
    state.effects.plan = [
      () => undefined,
      () => undefined,
      (next) => {
        next.heardParts = [heard];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.cancelled?.code).toBe('error_flow_followed');
    expect(driven.cancelled?.message).toContain('an earlier commit already fixed the fault');
    expect(state.log.filter((entry) => entry === 'agent:implement')).toHaveLength(2);
  });

  test('the verifier and the pull request body see how every other part ended, and Edgar holds the change itself, whatever the verifier answers', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.partPulls = [declinedApi];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const vet = state.prompts.find((prompt) =>
      prompt.startsWith('Read the change in the checkout'),
    );
    expect(vet).toContain(`- octo/api: declined: ${heard.reason}`);
    expect(vet).toContain('Edgar holds this change, named as open before merge,');
    expect(vet).not.toContain('asking whether this pull request is still needed');
    expect(state.drafts[0]?.body).toContain(`- \`octo/api\`: declined: ${heard.reason}`);
    expect(state.edits[0]?.body).toContain(`- \`octo/api\`: declined: ${heard.reason}`);
    expect(state.edits[0]?.body).not.toContain('is this pull request still needed?');
    expect(state.log).not.toContain('forge:ready');
  });

  test('a hold for a check only a person can run and a hold for a declined part compose: the draft keeps both, and its question asks both', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.partPulls = [declinedApi];
    state.replies.review = JSON.stringify({
      findings: [
        {
          id: 'f1',
          path: 'src/store.ts',
          severity: 'blocker',
          summary: 'No live run against a real database server.',
          personCheck: true,
          personNeeds: 'environment',
        },
      ],
    });
    state.replies.bounce = JSON.stringify({
      upheld: [
        {
          id: 'f1',
          evidence: 'The session has no database server.',
          personCheck: true,
          personNeeds: 'environment',
        },
      ],
      dropped: [],
      risk: 'low',
      riskReason: 'One handler changes.',
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('forge:ready');
    const held = state.stored.get('ready');
    expect(held).toMatchObject({
      vetting: {
        verdict: 'hold',
        recommendation: 'stop',
        personChecks: ['No live run against a real database server (src/store.ts)'],
        partEndings: [`octo/api: declined: ${heard.reason}`],
      },
    });
    const question = state.edits.at(-1)?.body ?? '';
    expect(question).toContain('No live run against a real database server');
    expect(question).not.toContain('is this pull request still needed?');
  });

  test('an ending heard during the review is taken when the verifier starts, so it is judged once and never again after the pull request opens', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.effects.bounce = [
      (next) => {
        next.heardParts = [heard];
        next.partPulls = [declinedApi];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.prompts.filter((prompt) => prompt.startsWith('Triage chose'))).toHaveLength(1);
    expect(state.log).not.toContain('agent:revet');
    expect(state.stored.get('ready')).toMatchObject({ vetting: { verdict: 'hold' } });
  });

  test('a pull request already open is held as a draft with its question when a part declines after it opened, with no second look paid for, once', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.effects.vet = [
      (next) => {
        next.heardParts = [heard];
        next.partPulls = [declinedApi];
      },
    ];
    const workflow = flow(state);
    const driven = await drive(workflow, state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('agent:revet');
    expect(state.log).not.toContain('forge:ready');
    expect(state.edits.at(-1)?.body).toContain(`- \`octo/api\`: declined: ${heard.reason}`);
    expect(state.edits.at(-1)?.body).not.toContain('is this pull request still needed?');
    expect(state.stored.get('ready')).toMatchObject({
      vetting: { verdict: 'hold', recommendation: 'stop', risk: 'medium' },
    });
    state.log.length = 0;
    await drive(workflow, state, state.stored.get('ready'), 'revet-gate');
    expect(state.log).not.toContain('agent:revet');
    expect(state.log).not.toContain('forge:ready');
  });

  test('an ending heard after CI stopped holds the draft with no second look, so nothing claims CI passed', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.limits = { ...state.limits, ciWaitMinutes: 0 };
    state.checks = [[{ id: '1', name: 'build', verdict: 'pending' }]];
    state.effects.vet = [
      (next) => {
        next.heardParts = [heard];
        next.partPulls = [declinedApi];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_ci_stopped');
    expect(driven.failure?.message).toContain('timed_out');
    expect(state.log).not.toContain('agent:revet');
    expect(state.log).not.toContain('forge:ready');
    expect(state.edits.at(-1)?.body).not.toContain('is this pull request still needed?');
  });

  test('a run held for a declined part still repairs a real CI failure, then rests on its draft with the part question in the merge wait', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    const failed = { id: '1', name: 'build', verdict: 'failed' } as const;
    const passed = { ...failed, verdict: 'passed' } as const;
    state.checks = [[failed], [failed], [failed], [passed], [failed]];
    state.effects.vet = [
      (next) => {
        next.heardParts = [heard];
        next.partPulls = [declinedApi];
      },
    ];
    state.effects['ci-fix'] = [
      (next) => {
        next.checks = [[passed]];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log.filter((entry) => entry === 'agent:ci-fix')).toHaveLength(1);
    expect(driven.reached).toContain('merge');
    expect(state.log).not.toContain('forge:ready');
    expect(state.edits.at(-1)?.body).not.toContain('is this pull request still needed?');
  });

  test('a ready pull request waiting for its merge hears a part decline once: it stays ready, the body is written again, and the card is told the part is open before merge', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.partPulls = [{ ...openApi, ready: true }];
    const workflow = flow(state);
    await drive(workflow, state, team);
    expect(state.open?.draft).toBe(false);
    state.log.length = 0;
    state.heardParts = [heard];
    state.partPulls = [declinedApi];
    const word = { ...partWord, draft: false };
    const driven = await drive(workflow, state, word, 'merged');
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('forge:toDraft');
    expect(state.edits.at(-1)?.body).not.toContain('is this pull request still needed?');
    const told = state.owed.filter((write) => write.slot.startsWith('comment:part_ended_'));
    expect(told).toHaveLength(1);
    expect(told[0]?.desired).toContain('It stays ready for review, with this open before merge.');
    state.log.length = 0;
    await drive(workflow, state, word, 'merged');
    expect(state.log).not.toContain('forge:toDraft');
    expect(state.owed.filter((write) => write.slot.startsWith('comment:part_ended'))).toHaveLength(
      1,
    );
  });

  test('a second ending at the merge wait is told on its own, and a draft a person made of the ready pull request stays a draft', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    const workflow = flow(state);
    await drive(workflow, state, team);
    state.partPulls = [declinedApi];
    state.heardParts = [heard];
    await drive(workflow, state, { ...partWord, draft: false }, 'merged');
    state.heardParts = [{ ...heard, run: 'part-run-2', reason: 'Declined again on retry.' }];
    await drive(workflow, state, { ...partWord, draft: true }, 'merged');
    const told = state.owed.filter((write) => write.slot.startsWith('comment:part_ended_'));
    expect(told.map((write) => write.desired)).toHaveLength(2);
    expect(told[1]?.desired).toContain('A person made it a draft, so I left it a draft.');
    expect(state.log).not.toContain('forge:ready');
  });

  test('a held pull request stays ready when a part ends at the merge wait, and the card names the part as open before merge', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.replies.vet = JSON.stringify({
      untested: [],
      risk: 'medium',
      riskReason: 'The retry path has no test',
      verdict: 'hold',
      question: 'Should a person try the retry path?',
      recommendation: 'ship',
    });
    const workflow = flow(state);
    await drive(workflow, state, team);
    state.open = {
      number: 7,
      url: partWord.url,
      head: `edgar/${run}`,
      headSha: made,
      draft: false,
      state: 'open',
    };
    state.log.length = 0;
    state.partPulls = [declinedApi];
    state.heardParts = [heard];
    await drive(workflow, state, { ...partWord, draft: false }, 'merged');
    expect(state.log).not.toContain('forge:toDraft');
    const told = state.owed.filter((write) => write.slot.startsWith('comment:part_ended_'));
    expect(told[0]?.desired).toContain('It stays ready for review, with this open before merge.');
  });
});

/** The merge wait's word that another part of the change ended. */
const partWord = {
  number: 7,
  state: 'part_ended',
  url: 'https://example.com/octo/example/pull/7',
  head: made,
} as const;

/** The input of a run that is the web part of a change, beside an api part and the run that planned it. */
const webPart = {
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
    siblings: ['octo/home', 'octo/api'],
  },
} as const;

describe('every member of a change across repositories hears the others', () => {
  test("a sibling's cover speaks only for its own slice: a part carries on to a pull request ready for its change that lists it", async () => {
    const state = world();
    state.heardParts = [
      { ...heard, ending: 'covered', reason: 'Another pull request already makes it.' },
    ];
    state.partPulls = [
      {
        repository: 'octo/api',
        url: null,
        ending: { ending: 'covered', reason: 'Another pull request already makes it.' },
      },
    ];
    const driven = await drive(flow(state), state, webPart);
    expect(driven.failure).toBeUndefined();
    expect(driven.cancelled).toBeUndefined();
    expect(state.log).toContain('agent:implement');
    expect(state.endedParts.map((told) => told.ending)).toContain('ready');
    expect(state.edits.at(-1)?.body).toContain(
      '- `octo/api`: covered: Another pull request already makes it.',
    );
  });

  test("a part's cover never sends the run that planned the change back to its planner, nor holds it", async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.heardParts = [
      { ...heard, ending: 'covered', reason: 'Another pull request already makes it.' },
    ];
    state.partPulls = [
      {
        repository: 'octo/api',
        url: null,
        ending: { ending: 'covered', reason: 'Another pull request already makes it.' },
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.prompts.filter((prompt) => prompt.startsWith('Triage chose'))).toHaveLength(1);
    expect(state.open?.draft).toBe(false);
    expect(state.log).not.toContain('forge:toDraft');
  });

  test('a part that follows a decline says so, so it tells the others it followed rather than a new premise', async () => {
    const state = world();
    state.heardParts = [heard];
    const driven = await drive(flow(state), state, webPart);
    expect(driven.cancelled?.code).toBe('error_flow_followed');
    expect(moves(state)).toEqual([]);
    expect(state.endedParts.map(({ ending, followed }) => ({ ending, followed }))).toEqual([
      { ending: 'declined', followed: true },
    ]);
    expect(state.endedParts[0]?.reason).toContain('an earlier commit already fixed the fault');
  });

  test('the run that planned the change judges again once for a decline, and never for a part that followed it', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.heardParts = [heard];
    state.effects.plan = [
      () => undefined,
      (next) => {
        next.heardParts = [{ ...heard, run: 'part-run-2', project: 'docs', followed: true }];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.prompts.filter((prompt) => prompt.startsWith('Triage chose'))).toHaveLength(2);
    expect(state.log).toContain('agent:implement');
  });

  test("a part hears a sibling's decline before its implementer and, since a part never plans, ends as having followed that decline, with its reason", async () => {
    const state = world();
    state.heardParts = [heard];
    const driven = await drive(flow(state), state, webPart);
    expect(driven.cancelled?.code).toBe('error_flow_followed');
    expect(driven.cancelled?.message).toContain('an earlier commit already fixed the fault');
    expect(state.log).not.toContain('agent:implement');
    expect(state.log).not.toContain('agent:plan');
  });

  test('a part that hears the decline of the run that planned it during review goes straight to the verifier, held as a draft', async () => {
    const state = world();
    state.effects.review = [
      (next) => {
        next.heardParts = [{ ...heard, project: 'home' }];
        next.partPulls = [
          {
            repository: 'octo/home',
            url: null,
            ending: { ending: 'declined', reason: 'Not needed.' },
          },
        ];
      },
    ];
    const driven = await drive(flow(state), state, webPart);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('agent:plan');
    expect(state.log).not.toContain('agent:fix');
    expect(state.log).toContain('agent:vet');
    expect(state.log).not.toContain('forge:ready');
    expect(state.stored.get('ready')).toMatchObject({ vetting: { verdict: 'hold' } });
  });

  test('a run in one repository never reads what parts told it, nor how they stand', async () => {
    const state = world();
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.partReads).toBe(0);
  });
});

/** The api part's outcome once its planner declined. */
const declinedApi = {
  repository: 'octo/api',
  url: null,
  ending: { ending: 'declined', reason: heard.reason },
} as const;

/**
 * A world whose run that planned a change with an api part plans again twice, for an implementer that found the plan wrong, so no replan is left.
 * @returns The world.
 */
function spentWorld(): World {
  const state = twoProjects();
  state.replies.plan = planWith(state, [{ project: 'api' }]);
  state.partPulls = [declinedApi];
  const good = state.replies.implement ?? '';
  const wrong = JSON.stringify({ replan: 'The plan names the wrong handler.' });
  state.replies.implement = wrong;
  state.effects.implement = [
    () => undefined,
    () => undefined,
    (next) => {
      next.replies.implement = good;
    },
  ];
  return state;
}

describe('the hearing of part endings', () => {
  test.each<[string, Partial<z.infer<typeof Vetting>>]>([
    ['what review left open', { leftOpen: [{ what: 'Double submit', why: 'Still upheld.' }] }],
    ['a check only a person can run', { personChecks: ['No live run (src/store.ts)'] }],
    ['a declined part', { partEndings: [`octo/api: declined: ${heard.reason}`] }],
  ])(
    'a change held for %s still goes on to the CI repair and the catch-up',
    async (_name, hold) => {
      const state = twoProjects();
      state.replies.plan = planWith(state, [{ project: 'api' }]);
      const workflow = flow(state);
      await drive(workflow, state, team);
      const ready = Drafted.parse(state.stored.get('ready'));
      const held = { ...ready, vetting: { ...ready.vetting, verdict: 'hold', ...hold } };
      state.heardParts = [heard];
      state.partPulls = [declinedApi];
      for (const agent of ['ci-fix', 'catch-up']) {
        const driven = await drive(workflow, state, held, `hear-${agent}`);
        expect(driven.reached.slice(0, 2)).toEqual([`hear-${agent}`, agent]);
      }
    },
  );

  test('every agent step a run that planned a change can reach after its plan is heard first, and nothing jumps past its hearing', () => {
    const steps = flow(world()).steps;
    const before = new Set(['triage', 'analyze', 'plan']);
    const agents = steps.filter((step) => step.kind === 'agent' && !before.has(step.name));
    expect(agents.map((step) => step.name).sort()).toEqual(
      ['bounce', 'catch-up', 'ci-fix', 'fix', 'implement', 'review', 'revet', 'vet'].sort(),
    );
    for (const agent of agents) {
      const index = steps.findIndex((step) => step.name === agent.name);
      expect(steps[index - 1]?.name).toBe(`hear-${agent.name}`);
      const past = steps.filter(
        (step) => step.kind === 'local' && (step.jumps ?? []).includes(agent.name),
      );
      expect(past.map((step) => step.name)).toEqual([]);
    }
  });
});

describe("the planner's wait", () => {
  test('a wait reads with an ISO time to wait until, and never without one', () => {
    const reply = planReply(world().project);
    const wait = { wait: 'The fixed release is not a day old yet.', until: '2026-01-03T04:00:00Z' };
    expect(reply.safeParse(wait).success).toBe(true);
    expect(reply.safeParse({ wait: wait.wait }).success).toBe(false);
    expect(reply.safeParse({ ...wait, until: 'tomorrow' }).success).toBe(false);
  });
});

/** The pull request the world's run opens, as the card links it. */
const ownPull = 'https://example.com/octo/example/pull/7';

/** The api and docs parts with their pull requests open. */
const openApi = {
  repository: 'octo/api',
  url: 'https://example.com/octo/api/pull/3',
  ending: null,
} as const;
const openDocs = {
  repository: 'octo/docs',
  url: 'https://example.com/octo/docs/pull/4',
  ending: null,
} as const;

/** The api and docs parts once each told the run that planned the change that its pull request, on the world's forge, is ready. */
const readyApi = { ...openApi, number: 3, mount: 'github', ready: true } as const;
const readyDocs = { ...openDocs, number: 4, mount: 'github', ready: true } as const;

/**
 * A part's pull request as the forge shows it, still a draft.
 * @param number Its number.
 * @param url Its address.
 * @returns The pull request.
 */
function memberDraft(number: number, url: string) {
  return ok({
    number,
    url,
    head: 'edgar/part',
    headSha: made,
    draft: true,
    state: 'open',
  } as const);
}

/** The docs part once its pull request merged. */
const mergedDocs = {
  ...openDocs,
  ending: { ending: 'merged', reason: openDocs.url },
} as const;

/** The docs part once its checks failed before it opened a pull request. */
const failedDocs = {
  repository: 'octo/docs',
  url: null,
  ending: {
    ending: 'failed',
    reason: 'The checks fail without my change too.',
    fix: 'Fix the environment the checks run in, then retry the run from its page.',
  },
} as const;

/**
 * A world whose run plans a change in its own repository and in the api and docs repositories, where both parts merge while the run waits for them after its own merge.
 * @returns The world.
 */
function threeProjects(): World {
  const state = world();
  state.project = {
    ...state.project,
    neighbours: [
      { project: 'api', repository: 'octo/api' },
      { project: 'docs', repository: 'octo/docs' },
    ],
  };
  state.replies.plan = planWith(state, [{ project: 'api' }, { project: 'docs' }]);
  state.pullReads.set(3, memberDraft(3, openApi.url));
  state.pullReads.set(4, memberDraft(4, openDocs.url));
  state.effects['parts-wait'] = [
    (next) => {
      next.partPulls = [mergedApi, mergedDocs];
    },
  ];
  return state;
}

/**
 * The comments the run owed under one event.
 * @param state The world.
 * @param event The event, such as `opened`.
 * @returns What each comment says.
 */
function said(state: World, event: string): string[] {
  return state.owed
    .filter((write) => write.slot === `comment:${event}:${run}`)
    .map((write) => write.desired);
}

describe('one voice for a change across repositories', () => {
  test('a part owes nothing on the shared card: it tells the run that planned the change that its pull request is ready, then that it merged', async () => {
    const state = world();
    const driven = await drive(flow(state), state, webPart);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('forge:ready');
    expect(state.owed).toEqual([]);
    expect(state.notified).toEqual([]);
    expect(state.endedParts).toEqual([
      { ending: 'ready', reason: ownPull, head: made },
      { ending: 'merged', reason: ownPull },
    ]);
  });

  test("a part's question to a person still reaches the card, naming its repository, and moves nothing", async () => {
    const state = world();
    state.project = { ...state.project, approvals: ['open_pr'] };
    const driven = await drive(flow(state), state, webPart);
    expect(driven.waiting).toBe('hold');
    const asked = state.owed.filter((write) => write.slot.startsWith('comment:question:'));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.desired).toStartWith(
      'This question is about the octo/example part of this change.\n\n',
    );
    expect(state.owed.filter((write) => !write.slot.startsWith('comment:question:'))).toEqual([]);
    expect(moves(state)).toEqual([]);
  });

  test('a part that failed holds back the review: one comment names it with its fix and how to retry it, and the card waits on the person who asked', async () => {
    const state = threeProjects();
    state.partPulls = [openApi, failedDocs];
    state.closed = { number: 7, state: 'closed', url: ownPull };
    await drive(flow(state), state, team);
    expect(said(state, 'opened')).toEqual([]);
    const stopped = said(state, 'parts_stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toContain(`- octo/api: ${openApi.url}`);
    expect(stopped[0]).toContain(
      'The octo/docs part failed: The checks fail without my change too. Fix the environment the checks run in, then retry the run from its page. Then retry the octo/docs part from its page.',
    );
    expect(moves(state)).not.toContain('review');
    expect(moves(state)).toContain('waiting:requester');
    expect(state.notified.filter((entry) => entry.key === 'pulls_ready')).toEqual([]);
  });

  test('a part a person cancelled holds back the review the same way, with how to retry it', async () => {
    const state = threeProjects();
    state.partPulls = [
      openApi,
      {
        repository: 'octo/docs',
        url: null,
        ending: { ending: 'failed', reason: 'It was cancelled.' },
      },
    ];
    state.closed = { number: 7, state: 'closed', url: ownPull };
    await drive(flow(state), state, team);
    expect(said(state, 'opened')).toEqual([]);
    expect(said(state, 'parts_stopped')[0]).toContain(
      'The octo/docs part failed: It was cancelled. Then retry the octo/docs part from its page.',
    );
    expect(moves(state)).not.toContain('review');
    expect(moves(state)).toContain('waiting:requester');
  });

  test('once every repository has its pull request, the card gets one comment listing all three, with the repositories it did not name, and one move to review', async () => {
    const state = threeProjects();
    state.partPulls = [readyApi, readyDocs];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const opened = said(state, 'opened');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('This change spans 3 repositories. I opened its pull requests:');
    expect(opened[0]).toContain(`- octo/example: [octo/example#7](${ownPull}):`);
    expect(opened[0]).toContain(`- octo/api: ${openApi.url}: Accept one submit per request id.`);
    expect(opened[0]).toContain(`- octo/docs: ${openDocs.url}: Accept one submit per request id.`);
    expect(opened[0]).toContain('The card does not name octo/api.');
    expect(opened[0]).toContain('The card does not name octo/docs.');
    expect(moves(state).filter((move) => move === 'review')).toHaveLength(1);
    expect(state.log.filter((entry) => entry.startsWith('forge:ready'))).toEqual([
      'forge:ready:octo/api',
      'forge:ready:octo/docs',
    ]);
  });

  test('once every part opened its pull request, the change is announced once, without holding any pull request a draft until each part says it is ready', async () => {
    const state = threeProjects();
    state.partPulls = [readyApi, openDocs];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log).not.toContain('forge:toDraft');
    expect(state.open?.draft).toBe(false);
    expect(said(state, 'opened')).toHaveLength(1);
    expect(moves(state)).toContain('review');
  });

  test('the last part to be ready gets every member it planned marked ready, and the change is announced once', async () => {
    const state = threeProjects();
    state.partPulls = [readyApi, openDocs];
    state.pulls = [{ ...partWord, draft: true }];
    state.effects.merge = [
      (next) => {
        next.partPulls = [readyApi, readyDocs];
        next.heardParts = [{ ...heard, project: 'docs', ending: 'ready', reason: openDocs.url }];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(state.log.filter((entry) => entry.startsWith('forge:ready'))).toEqual([
      'forge:ready:octo/api',
      'forge:ready:octo/docs',
    ]);
    expect(said(state, 'opened')).toHaveLength(1);
    expect(moves(state)).toContain('review');
  });

  test('a part on a forge the run that planned the change cannot reach is left as its part decided, and the card says so', async () => {
    const state = threeProjects();
    state.partPulls = [readyApi, { ...readyDocs, mount: 'gitlab' }];
    await drive(flow(state), state, team);
    expect(state.log.filter((entry) => entry.startsWith('forge:ready'))).toEqual([
      'forge:ready:octo/api',
    ]);
    expect(said(state, 'opened')[0]).toContain("octo/docs's pull request is ready on its own.");
  });

  test('a ready change waits silently while a part is still on its way, and is announced once when the part tells it its pull request is open', async () => {
    const state = twoProjects();
    state.replies.plan = planWith(state, [{ project: 'api' }]);
    state.pulls = [{ ...partWord, draft: false }];
    state.effects.merge = [
      (next) => {
        next.partPulls = [openApi];
        next.heardParts = [{ ...heard, ending: 'ready', reason: openApi.url }];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    const opened = said(state, 'opened');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain(`- octo/api: ${openApi.url}`);
    expect(moves(state).filter((move) => move === 'review')).toHaveLength(1);
  });

  test('a change whose run ended with a draft nobody was told of is announced whole once a person marks it ready, and not while a part is on its way', async () => {
    const state = threeProjects();
    state.partPulls = [openApi, openDocs];
    state.replies.vet = JSON.stringify({
      untested: [],
      risk: 'high',
      riskReason: 'Every connection now requires TLS',
      verdict: 'hold',
      question: 'Does every database accept TLS',
      recommendation: 'stop',
    });
    await drive(flow(state), state, team);
    const stored = state.stored.get('watch');
    const pull = { number: 7, url: ownPull, head: `edgar/${run}`, headSha: made, draft: false };
    const waiting = world();
    waiting.partPulls = [openApi, { repository: 'octo/docs', url: null, ending: null }];
    const whole = world();
    whole.partPulls = [openApi, openDocs];
    const told = await locally('ended', async (context) => [
      await announceEnded(ports(waiting), context, stored, { ...pull, state: 'open' }),
      await announceEnded(ports(whole), context, stored, { ...pull, state: 'open' }),
    ]);
    expect(told).toEqual([false, true]);
    expect(waiting.owed).toEqual([]);
    const opened = said(whole, 'opened');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('This change spans 3 repositories. I opened its pull requests:');
    expect(moves(whole)).toEqual(['review']);
  });

  test('a merge before the parts merged tells the card nothing; once all merged, one comment lists every pull request, then testing and done', async () => {
    const state = threeProjects();
    state.partPulls = [openApi, openDocs];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(-4)).toEqual(['merged', 'parts-wait', 'parts-merged', 'ended']);
    expect(said(state, 'merged')).toEqual([
      [
        'Every pull request of this change is merged:',
        `- octo/example: [octo/example#7](${ownPull})`,
        `- octo/api: ${openApi.url}`,
        `- octo/docs: ${openDocs.url}`,
      ].join('\n'),
    ]);
    expect(moves(state).slice(-2)).toEqual(['testing', 'done']);
  });

  test('a part that merges first moves nothing, and the card waits for the rest', async () => {
    const state = threeProjects();
    state.partPulls = [mergedApi, openDocs];
    state.effects['parts-wait'] = [
      () => undefined,
      (next) => {
        next.partPulls = [mergedApi, mergedDocs];
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'parts-wait')).toHaveLength(2);
    expect(said(state, 'merged')).toHaveLength(1);
    expect(moves(state).filter((move) => move === 'testing')).toHaveLength(1);
  });

  test('a run that planned the change and ends with its pull request closed leaves the parts pull requests as they are, and its one ending comment lists each with how it stands', async () => {
    const state = threeProjects();
    state.partPulls = [openApi, mergedDocs];
    state.closed = { number: 7, state: 'closed', url: ownPull };
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_pull_closed');
    expect(said(state, 'closed')).toEqual([
      [
        `The pull request [octo/example#7](${ownPull}) was closed without a merge, so I stopped here.`,
        '',
        'The other repositories of this change keep their pull requests as they are. Do not merge them alone:',
        `- octo/api: ${openApi.url} (open)`,
        `- octo/docs: ${openDocs.url} (merged)`,
      ].join('\n'),
    ]);
    expect(state.log).not.toContain('forge:toDraft');
    expect(state.endedParts.map((told) => told.ending)).toEqual(['closed']);
  });

  test('a run that planned the change and stops before its merge says so in its one ending comment, and touches no part pull request', async () => {
    const state = threeProjects();
    state.partPulls = [openApi, openDocs];
    state.limits = { ...state.limits, ciWaitMinutes: 0 };
    state.checks = [[{ id: '1', name: 'build', verdict: 'pending' }]];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure?.code).toBe('error_ci_stopped');
    const ended = said(state, 'ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain(
      'The other repositories of this change keep their pull requests as they are. Do not merge them alone:',
    );
    expect(ended[0]).toContain(`- octo/api: ${openApi.url} (open)`);
    expect(state.log).not.toContain('forge:toDraft');
  });
});
