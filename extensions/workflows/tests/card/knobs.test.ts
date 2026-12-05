import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { knobProblems, knobsOf } from '../../src/card/knobs';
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

/** The bouncer's verdict that keeps the reviewer's finding, so every round has one left to fix. */
const upheld = JSON.stringify({
  upheld: ['f1'],
  dropped: [],
  risk: 'low',
  riskReason: 'Only the click handler changes',
});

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
 * Builds a world whose every fix grows the change from 20 to 25 lines and leaves a finding.
 * @returns The world.
 */
function growing(): World {
  const state = world();
  state.replies.bounce = upheld;
  state.effects.fix = [2, 3, 4].map((round) => (next) => {
    next.tree = {
      ...next.tree,
      diffLines: 25,
      fingerprint: { kind: 'computed', value: `tree-${round}` },
    };
    next.replies.review = JSON.stringify({
      findings: [{ id: 'f1', path: 'src/button.ts', summary: `Problem ${round}.` }],
    });
  });
  return state;
}

/**
 * Counts the review rounds a run took before its review loop first sent the plan back to the planner.
 * @param reached The steps the run reached.
 * @returns The reviews before the first replan.
 */
function reviewsBeforeReplan(reached: readonly string[]): number {
  const replan = reached.indexOf('plan', reached.indexOf('review'));
  return reached.slice(0, replan).filter((step) => step === 'review').length;
}

describe('knobProblems', () => {
  test('lets a file set the knobs card.to-pr takes, in range', () => {
    const workflows = { 'card.to-pr': { review_growth_ratio: 2, review_extra_files: 0 } };
    expect(knobProblems('edgar.toml', workflows)).toEqual([]);
  });

  test.each([
    ['an unknown knob', { 'card.to-pr': { branch_prefix: 'bot/' } }, 'branch_prefix'],
    ['a knob out of range', { 'card.to-pr': { review_growth_ratio: 0.5 } }, 'review_growth_ratio'],
    [
      'a knob of the wrong type',
      { 'card.to-pr': { review_extra_files: 'two' } },
      'review_extra_files',
    ],
    ['a knob of a workflow that takes none', { 'card.revise': { rounds: 2 } }, 'rounds'],
  ])('refuses %s, naming its key', (_name, workflows, key) => {
    const found = knobProblems('edgar.toml', workflows);
    expect(found.map((entry) => entry.code)).toEqual(['error_workflow_knob_invalid']);
    expect(found[0]?.message).toContain(key);
  });

  test('refuses an empty table of a workflow that takes no knobs', () => {
    const found = knobProblems('edgar.toml', { 'card.revise': {} });
    expect(found.map((entry) => entry.code)).toEqual(['error_workflow_knob_invalid']);
  });
});

describe('knobsOf', () => {
  test("keeps the workflow's own knobs when no file sets any", () => {
    expect(knobsOf('web', {}, {})).toEqual({
      ok: true,
      value: {
        growthRatio: 1.5,
        extraFiles: 2,
        bounceWithoutFindings: true,
        bounceReadsFirst: false,
        fullFirstReview: false,
      },
    });
  });

  test("lets a project file's knob win over edgar.toml's, knob by knob", () => {
    const workspace = {
      'card.to-pr': {
        review_growth_ratio: 2,
        review_extra_files: 4,
        bounce_without_findings: false,
        bounce_reads_first: true,
      },
    };
    const own = { 'card.to-pr': { review_extra_files: 1, full_first_review: true } };
    expect(knobsOf('web', workspace, own)).toEqual({
      ok: true,
      value: {
        growthRatio: 2,
        extraFiles: 1,
        bounceWithoutFindings: false,
        bounceReadsFirst: true,
        fullFirstReview: true,
      },
    });
  });

  test('refuses a knob the start check would have refused', () => {
    const own = { 'card.to-pr': { review_extra_files: -1 } };
    const read = knobsOf('web', {}, own);
    expect(read.ok ? undefined : read.error.code).toBe('error_workflow_knob_invalid');
    expect(read.ok ? undefined : read.error.message).toContain('review_extra_files');
  });
});

describe('knobs in a run', () => {
  test('a growth knob the run kept sends the plan back sooner, and a file changed during the run does not move it', async () => {
    const state = growing();
    state.project = {
      ...state.project,
      knobs: { ...state.project.knobs, growthRatio: 1.2 },
    };
    state.effects.triage = [
      (next) => {
        next.project = {
          ...next.project,
          knobs: { ...next.project.knobs, growthRatio: 1.5 },
        };
      },
    ];
    const driven = await drive(flow(state), state, team);
    expect(reviewsBeforeReplan(driven.reached)).toBe(2);
  });

  test("the workflow's own growth limit lets the same change run every review round", async () => {
    const state = growing();
    const driven = await drive(flow(state), state, team);
    expect(reviewsBeforeReplan(driven.reached)).toBe(3);
  });
});
