import { describe, expect, test } from 'bun:test';
import type { Workflow } from '@edgar/engine';
import { cardToPr } from '../../src/card/workflow';
import { ports, drive, run, world, type World } from '../shared/world';

/** The requirements file both runs change. */
const requirements = 'worker/app/blocks/datacrafter/requirements.txt';

/** A scanner finding about two packages of the requirements file. */
const finding = {
  trust: 'team',
  item: {
    upstreamId: 'scanner/finding-77',
    key: 'scanner/finding-77',
    version: '1',
    authorId: 'member-1',
    title: 'Vulnerable docling and pypdf in the datacrafter worker',
    body: 'docling and pypdf need their fixed releases.',
    labels: [],
    url: 'https://example.com/scanner/finding-77',
    state: 'open',
    findings: ['scanner/finding-77'],
    targets: ['octo/example|pypi|docling', 'octo/example|pypi|pypdf'],
  },
};

/** The earlier run's card, which fixes the same packages in the same file and has opened no pull request yet. */
const earlier = {
  title: 'Upgrade docling, docling-slim and pypdf',
  key: 'ACME-3020',
  url: 'https://example.com/tracker/ACME-3020',
  targets: [
    'octo/example|pypi|docling',
    'octo/example|pypi|docling-slim',
    'octo/example|pypi|pypdf',
  ],
  paths: [requirements],
};

/**
 * Builds the workflow over a world whose planner plans the same upgrade of the requirements file.
 * @param state The world.
 * @param reason Triage's reason for its "nothing".
 * @returns The workflow.
 */
function flow(state: World, reason: string): Workflow {
  state.others = [earlier];
  state.replies.triage = JSON.stringify({ decision: 'nothing', reason, facts: [] });
  state.replies.plan = JSON.stringify({
    title: 'Raise the docling and pypdf floors',
    type: 'security-fix',
    paths: [requirements],
    tests: [],
    risk: 'low',
    riskReason: 'Only package floors change',
    summary: 'Raise the docling and pypdf floors past the advisories.',
  });
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

describe('the check after the plan against earlier open runs', () => {
  test('ends as covered, before any checkout or implementer, a plan an earlier run triage named already makes', async () => {
    const state = world();
    const driven = await drive(
      flow(
        state,
        'My run for ACME-3020 already upgrades docling, docling-slim and pypdf in that file.',
      ),
      state,
      finding,
    );
    expect(driven.cancelled?.code).toBe('error_change_covered');
    expect(driven.reached.slice(-3)).toEqual(['planned', 'plan-overlap', 'ended']);
    expect(driven.reached).not.toContain('implement');
    const ended = state.owed.find((write) => write.slot === `comment:ended:${run}`)?.desired;
    expect(ended).toContain('ACME-3020');
  });

  test('waits silently for an earlier run that plans the same file and has no pull request yet, then goes on once it opened one', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [
          {
            ...earlier,
            pull: { title: earlier.title, url: 'https://example.com/octo/example/pull/9' },
          },
        ];
      },
    ];
    const driven = await drive(flow(state, 'Raise the floors.'), state, finding);
    expect(driven.cancelled).toBeUndefined();
    const wait = driven.reached.indexOf('plan-overlap-wait');
    expect(driven.reached.slice(wait - 1, wait + 4)).toEqual([
      'plan-overlap',
      'plan-overlap-wait',
      'plan-overlap-again',
      'plan-overlap',
      'slot',
    ]);
  });

  test('an earlier run triage did not name that already opened its pull request neither covers nor holds the plan', async () => {
    const state = world();
    const workflow = flow(state, 'Raise the floors.');
    const pull = { title: earlier.title, url: 'https://example.com/octo/example/pull/9' };
    state.others = [{ ...earlier, pull }];
    const driven = await drive(workflow, state, finding);
    expect(driven.reached).not.toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
  });

  test('after 3 days of waiting goes on to its checkout', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 4 * 24 * 3600 * 1000);
      },
    ];
    const driven = await drive(flow(state, 'Raise the floors.'), state, finding);
    expect(driven.reached.filter((step) => step === 'plan-overlap-wait')).toHaveLength(1);
    expect(driven.reached).toContain('slot');
  });
});
