import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { approveQuestion } from '../../src/shared/messages';
import { stageProblems } from '../../src/card/settings';
import { Findings, type StageSettings } from '../../src/shared/state';
import { cardToPr } from '../../src/card/workflow';
import { drive, ports, world, type World } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'The button submits twice',
    body: 'Clicking it once sends two requests.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

/** How the bounce prompt opens when the project turns `bounce_reads_first` on. */
const readFirst =
  'Decide each finding by reading the code and the diff first, and reproduce it in a throwaway copy only when reading cannot decide it. Do not edit the checkout.';

/** A stage as a project names it with nothing changed. */
const running: StageSettings = { approval: 'none', enabled: true };

/**
 * Builds the workflow over a world's fakes.
 * @param state The world.
 * @returns The workflow.
 */
function flow(state: World): Workflow {
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * Builds a world whose project names these stage settings.
 * @param stages The stages, by step name.
 * @returns The world.
 */
function staged(stages: Readonly<Record<string, StageSettings>>): World {
  const state = world();
  state.project = { ...state.project, stages };
  return state;
}

describe('stageProblems', () => {
  const agents = new Set(['reviewer', 'careful-reviewer']);

  test('lets a project turn off triage, review, bounce and vet, and ask approval before implement', () => {
    const stages = {
      triage: { ...running, enabled: false },
      review: { ...running, enabled: false },
      bounce: { ...running, enabled: false },
      vet: { ...running, enabled: false },
      implement: { ...running, approval: 'before', agent: 'careful-reviewer' },
    } as const;
    expect(stageProblems('acme', stages, agents)).toEqual([]);
  });

  test('refuses to turn off a stage every run needs', () => {
    const codes = stageProblems('acme', { implement: { ...running, enabled: false } }, agents);
    expect(codes.map((found) => found.code)).toEqual(['error_stage_required']);
  });

  test('refuses bounce without review', () => {
    const stages = { review: { ...running, enabled: false } };
    expect(stageProblems('acme', stages, agents).map((found) => found.code)).toEqual([
      'error_stage_needs',
    ]);
  });

  test('refuses an approval before a stage that cannot wait for one', () => {
    const stages = { plan: { ...running, approval: 'before' } } as const;
    expect(stageProblems('acme', stages, agents).map((found) => found.code)).toEqual([
      'error_stage_approval_unsupported',
    ]);
  });

  test('refuses an agent no AGENT.md defines', () => {
    const stages = { review: { ...running, agent: 'ghost' } };
    expect(stageProblems('acme', stages, agents).map((found) => found.code)).toEqual([
      'error_stage_agent_unknown',
    ]);
  });
});

describe('stage settings in a run', () => {
  test('settings the first step kept beat a project file changed during the run', async () => {
    const state = world();
    state.effects.triage = [
      (next) => {
        next.project = {
          ...next.project,
          stages: {
            implement: { ...running, approval: 'before' },
            bounce: { ...running, enabled: false },
          },
        };
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.waiting).toBeUndefined();
    expect(driven.reached).toContain('bounce');
    expect(driven.reached).not.toContain('approve-implement');
  });

  test('a disabled bounce is skipped, and every finding is upheld as the reviewer gave it', async () => {
    const state = staged({ bounce: { ...running, enabled: false } });
    state.effects.fix = [
      (next) => {
        next.replies.review = JSON.stringify({ findings: [] });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).toContain('stage-bounce');
    expect(driven.reached).not.toContain('bounce');
    expect(state.stored.get('fix')).toMatchObject({
      rounds: [{ upheld: [{ id: 'f1' }], dropped: [] }],
    });
    expect(state.log).toContain('forge:openDraft');
  });

  test.each([
    [true, true],
    [false, false],
  ])(
    'with bounce_without_findings = %p, a review that raised nothing is bounced: %p',
    async (knob, bounced) => {
      const state = world();
      state.project = {
        ...state.project,
        knobs: { ...state.project.knobs, bounceWithoutFindings: knob },
      };
      state.replies.review = JSON.stringify({ findings: [] });
      const driven = await drive(flow(state), state, team);
      expect(driven.failure).toBeUndefined();
      expect(driven.reached.includes('bounce')).toBe(bounced);
      expect(state.log).toContain('forge:openDraft');
    },
  );

  test('with bounce_without_findings off, a review that raised findings is still bounced', async () => {
    const state = world();
    state.project = {
      ...state.project,
      knobs: { ...state.project.knobs, bounceWithoutFindings: false },
    };
    state.effects.fix = [
      (next) => {
        next.replies.review = JSON.stringify({ findings: [] });
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'bounce')).toHaveLength(1);
  });

  test('with bounce_reads_first on, the bouncer is told to read before it reproduces, with the base and the size of the diff', async () => {
    const state = world();
    state.project = {
      ...state.project,
      knobs: { ...state.project.knobs, bounceReadsFirst: true },
    };
    await drive(flow(state), state, team);
    const bounce = state.prompts.find((prompt) => prompt.includes('{"upheld": [')) ?? '';
    const { base } = Findings.parse(state.stored.get('bounce')).slot;
    expect(bounce.startsWith(readFirst)).toBe(true);
    expect(bounce).toContain(
      `The change is the checkout against its base commit; read it with \`git diff ${base}\` instead of building it again. Files changed: 1. Lines added: 1. Lines removed: 0.`,
    );
    expect(bounce).not.toContain('Reproduce each finding in a throwaway copy');
  });

  test('with bounce_reads_first off, the bouncer is told to reproduce every finding as before', async () => {
    const state = world();
    await drive(flow(state), state, team);
    const bounce = state.prompts.find((prompt) => prompt.includes('{"upheld": [')) ?? '';
    expect(
      bounce.startsWith('Reproduce each finding in a throwaway copy before you uphold it.'),
    ).toBe(true);
    expect(bounce).not.toContain(readFirst);
    expect(bounce).not.toContain('Files changed:');
  });

  test('a disabled review is skipped, and the pull request says no reviewer read the change', async () => {
    const state = staged({
      review: { ...running, enabled: false },
      bounce: { ...running, enabled: false },
    });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).not.toContain('review');
    expect(driven.reached).toContain('vet');
    expect(state.drafts[0]?.body).toContain(
      'Review is turned off for this project, so no reviewer read this change.',
    );
  });

  test('a disabled triage works the card without a triage agent', async () => {
    const state = staged({ triage: { ...running, enabled: false } });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.slice(0, 3)).toEqual(['seen', 'stage-triage', 'plan']);
  });

  test('a disabled vet opens the pull request, and an approval the project asks still holds it first', async () => {
    const state = staged({ vet: { ...running, enabled: false } });
    const driven = await drive(flow(state), state, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).not.toContain('vet');
    expect(state.log).toContain('forge:openDraft');
    const held = staged({ vet: { ...running, enabled: false } });
    held.project = { ...held.project, approvals: ['open_pr'] };
    expect((await drive(flow(held), held, team)).waiting).toBe('hold');
  });

  test('an approval before implement parks on a person, then implements once they say go', async () => {
    const parked = staged({ implement: { ...running, approval: 'before' } });
    const waiting = await drive(flow(parked), parked, team);
    expect(waiting.waiting).toBe('approve-implement');
    expect(parked.log).not.toContain('agent:implement');
    expect(parked.asked.map((question) => question.prompt)).toEqual([
      approveQuestion('implement').prompt,
    ]);
    const approved = staged({ implement: { ...running, approval: 'before' } });
    approved.answers.push({ answer: 'go' });
    const driven = await drive(flow(approved), approved, team);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'approve-implement')).toEqual([
      'approve-implement',
    ]);
    expect(approved.log).toContain('agent:implement');
    expect(approved.log).toContain('forge:openDraft');
  });

  test('a stop before an approved stage ends the run without it', async () => {
    const state = staged({ review: { ...running, approval: 'before' } });
    state.answers.push({ answer: 'stop' });
    const driven = await drive(flow(state), state, team);
    expect(driven.reached).not.toContain('review');
    expect(driven.reached.at(-1)).toBe('ended');
  });

  test("a stage's agent comes from the settings the run kept", async () => {
    const state = staged({ review: { ...running, agent: 'careful-reviewer' } });
    const workflow = flow(state);
    await drive(workflow, state, team);
    const review = workflow.steps.find((step) => step.name === 'review');
    const plan = workflow.steps.find((step) => step.name === 'plan');
    if (review?.kind !== 'agent' || plan?.kind !== 'agent') throw new Error('no agent steps');
    expect(review.task(review.input.parse(state.stored.get('review'))).agent).toBe(
      'careful-reviewer',
    );
    expect(plan.task(plan.input.parse(state.stored.get('plan'))).agent).toBe('planner');
  });

  test("a stage's timeout comes from the settings the run kept, so a project file changed during the run does not move it", async () => {
    const state = staged({ implement: { ...running, timeoutMinutes: 30 } });
    state.effects.triage = [
      (next) => {
        next.project = {
          ...next.project,
          stages: { implement: { ...running, timeoutMinutes: 200 } },
        };
      },
    ];
    const workflow = flow(state);
    await drive(workflow, state, team);
    const implement = workflow.steps.find((step) => step.name === 'implement');
    if (implement?.kind !== 'agent') throw new Error('no implement step');
    const task = implement.task(implement.input.parse(state.stored.get('implement')));
    expect(task.timeoutMinutes).toBe(30);
  });

  test('a stage with no table when the run started keeps the default timeout, so a table added during the run does not move it', async () => {
    const state = staged({});
    state.effects.triage = [
      (next) => {
        next.project = {
          ...next.project,
          stages: { implement: { ...running, timeoutMinutes: 30 } },
        };
      },
    ];
    const workflow = flow(state);
    await drive(workflow, state, team);
    const implement = workflow.steps.find((step) => step.name === 'implement');
    if (implement?.kind !== 'agent') throw new Error('no implement step');
    const task = implement.task(implement.input.parse(state.stored.get('implement')));
    expect(task.timeoutMinutes).toBe(240);
  });

  test('a run kept before stage timeouts names none, so its session reads the project file', async () => {
    const state = staged({ implement: running });
    const workflow = flow(state);
    await drive(workflow, state, team);
    const implement = workflow.steps.find((step) => step.name === 'implement');
    if (implement?.kind !== 'agent') throw new Error('no implement step');
    const task = implement.task(implement.input.parse(state.stored.get('implement')));
    expect('timeoutMinutes' in task).toBe(false);
  });

  test('the fingerprint does not change with the settings', () => {
    const changed = staged({
      review: { ...running, enabled: false, agent: 'careful-reviewer' },
      implement: { ...running, approval: 'before' },
    });
    expect(flow(changed).fingerprint).toBe(flow(world()).fingerprint);
  });
});
