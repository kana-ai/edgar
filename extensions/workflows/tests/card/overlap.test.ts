import { describe, expect, test } from 'bun:test';
import { ok, type OpenPull } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { cardToPr } from '../../src/card/workflow';
import { Planned } from '../../src/shared/state';
import { ports, drive, world, type World } from '../shared/world';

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

/** The earlier run's pull request, once it opened one. */
const earlierPull = { title: earlier.title, url: 'https://example.com/octo/example/pull/9' };

/** What triage answers: "nothing", naming the earlier run in its own "run" when given. */
interface Answer {
  readonly reason: string;
  readonly run?: string;
  readonly decision?: 'nothing' | 'wait' | 'work';
}

/**
 * Builds the workflow over a world whose planner plans the same upgrade of the requirements file.
 * @param state The world.
 * @param answer What triage answers.
 * @param paths The paths the plan changes.
 * @returns The workflow.
 */
function flow(state: World, answer: Answer, paths: readonly string[] = [requirements]): Workflow {
  state.others = [earlier];
  const { decision = 'nothing', ...rest } = answer;
  state.replies.triage = JSON.stringify({ decision, ...rest, facts: [] });
  state.replies.plan = JSON.stringify({
    title: 'Raise the docling and pypdf floors',
    type: 'security-fix',
    paths,
    tests: [],
    risk: 'low',
    riskReason: 'Only package floors change',
    summary: 'Raise the docling and pypdf floors past the advisories.',
  });
  const built = cardToPr(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/** Triage's "wait" naming the earlier run by its link, which Edgar works since that run already planned. */
const named: Answer = {
  reason: 'My run for ACME-3020 already upgrades docling, docling-slim and pypdf in that file.',
  run: earlier.url,
  decision: 'wait',
};

describe('the check after the plan against earlier open runs', () => {
  test('never ends a run as covered before its checkout, even for the run triage waited for whose plan holds every path and which opened its pull request, leaving every cover to the line checks', async () => {
    const state = world();
    const workflow = flow(state, named);
    state.others = [{ ...earlier, pull: earlierPull }];
    const driven = await drive(workflow, state, finding);
    expect(driven.reached).toContain('plan-overlap');
    expect(driven.reached).not.toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
  });

  test('waits for the run triage waited for until it opened its pull request, even when their plans share no path or target, then goes on', async () => {
    const state = world();
    const elsewhere = {
      ...earlier,
      targets: ['octo/example|npm|left-pad'],
      paths: ['web/package.json'],
    };
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [{ ...elsewhere, pull: earlierPull }];
      },
    ];
    const workflow = flow(state, named);
    state.others = [elsewhere];
    const driven = await drive(workflow, state, finding);
    expect(driven.cancelled).toBeUndefined();
    const wait = driven.reached.indexOf('plan-overlap-wait');
    expect(driven.reached.slice(wait - 1, wait + 5)).toEqual([
      'plan-overlap',
      'plan-overlap-wait',
      'plan-overlap-again',
      'plan-open',
      'plan-overlap',
      'slot',
    ]);
  });

  test('never ends as covered on what triage wrote in its reason, a key that only begins the earlier one, its short title, or a plan path outside its plan', async () => {
    const answers: [Answer, readonly string[]][] = [
      [{ reason: 'Already covered by that run.', run: earlier.url }, [requirements]],
      [
        {
          reason:
            'This is new work, not a duplicate of ACME-3020 or https://example.com/tracker/ACME-3020.',
        },
        [requirements],
      ],
      [{ reason: 'Covered elsewhere.', run: 'ACME-302', decision: 'wait' }, [requirements]],
      [{ reason: 'Covered elsewhere.', run: 'Upgrade', decision: 'wait' }, [requirements]],
      [
        { reason: 'Covered.', run: 'https://example.com/tracker/ACME-3020', decision: 'wait' },
        [requirements, 'worker/app/main.py'],
      ],
      [
        { reason: 'Covered.', run: 'https://example.com/tracker/ACME-3020', decision: 'work' },
        [requirements],
      ],
    ];
    for (const [answer, paths] of answers) {
      const state = world();
      const workflow = flow(state, answer, paths);
      state.others = [{ ...earlier, title: 'Upgrade', pull: earlierPull }];
      const driven = await drive(workflow, state, finding);
      expect(driven.cancelled).toBeUndefined();
      expect(driven.reached).toContain('slot');
    }
  });

  test('a "nothing" Edgar refused as unproven never comes back as a cover, even naming an earlier run with its pull request on the same file', async () => {
    const interfacer = 'worker/app/blocks/interfacer/requirements.txt';
    const numpy = {
      trust: 'team',
      item: {
        ...finding.item,
        upstreamId: 'scanner/finding-91',
        key: 'scanner/finding-91',
        title: 'Vulnerable numpy in the interfacer worker',
        body: 'numpy needs its fixed release.',
        url: 'https://example.com/scanner/finding-91',
        findings: ['scanner/finding-91'],
        targets: ['octo/example|pypi|numpy'],
      },
    };
    const pyav = {
      title: 'Upgrade PyAV',
      key: 'ACME-610',
      url: 'https://example.com/tracker/ACME-610',
      targets: ['octo/example|pypi|av'],
      paths: [interfacer],
      pull: { title: 'Upgrade PyAV', url: 'https://example.com/octo/example/pull/610' },
    };
    const state = world();
    const answer = { reason: 'My run for ACME-610 already changes that file.', run: pyav.url };
    const workflow = flow(state, answer, [interfacer]);
    state.others = [pyav];
    const driven = await drive(workflow, state, numpy);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached).toContain('plan-overlap');
    expect(driven.reached).toContain('slot');
  });

  test('waits silently for an earlier run that plans the same file and has no pull request yet, then goes on once it opened one', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [{ ...earlier, pull: earlierPull }];
      },
    ];
    const driven = await drive(flow(state, { reason: 'Raise the floors.' }), state, finding);
    expect(driven.cancelled).toBeUndefined();
    const wait = driven.reached.indexOf('plan-overlap-wait');
    expect(driven.reached.slice(wait - 1, wait + 5)).toEqual([
      'plan-overlap',
      'plan-overlap-wait',
      'plan-overlap-again',
      'plan-open',
      'plan-overlap',
      'slot',
    ]);
  });

  test('records on its wait each earlier run that holds it, by its card title and link, why, and when it checks again, and keeps no record once it goes on', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [{ ...earlier, pull: earlierPull }];
      },
    ];
    await drive(flow(state, { reason: 'Raise the floors.' }), state, finding);
    expect(state.stored.get('plan-overlap-wait')).toMatchObject({
      holding: {
        until: '2026-01-02T03:34:05.000Z',
        by: [{ title: earlier.title, link: earlier.url, why: 'paths' }],
      },
    });
    expect(state.stored.get('slot')).not.toHaveProperty('holding');
  });

  test('records at most 10 holders with each title cut to 1000 characters and their full count, and still waits', async () => {
    const state = world();
    const many = Array.from({ length: 11 }, (_unused, index) => ({
      ...earlier,
      title: index === 0 ? 'x'.repeat(1001) : `Upgrade ${index}`,
      key: `ACME-${index}`,
      url: `https://example.com/tracker/ACME-${index}`,
    }));
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [];
      },
    ];
    const workflow = flow(state, { reason: 'Raise the floors.' });
    state.others = many;
    const driven = await drive(workflow, state, finding);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
    const holding = Planned.parse(state.stored.get('plan-overlap-wait')).holding;
    expect(holding?.by).toHaveLength(10);
    expect(holding?.by[0]?.title).toBe('x'.repeat(1000));
    expect(holding?.total).toBe(11);
  });

  test('records the run triage waited for as named, and a run that shares only a fix target by that target', async () => {
    const named = world();
    const elsewhere = {
      ...earlier,
      targets: ['octo/example|npm|left-pad'],
      paths: ['web/package.json'],
    };
    named.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [{ ...elsewhere, pull: earlierPull }];
      },
    ];
    const first = flow(named, { reason: 'Covered.', run: earlier.url, decision: 'wait' });
    named.others = [elsewhere];
    await drive(first, named, finding);
    expect(named.stored.get('plan-overlap-wait')).toMatchObject({
      holding: { by: [{ title: earlier.title, link: earlier.url, why: 'named' }] },
    });
    const target = world();
    target.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [];
      },
    ];
    const second = flow(target, { reason: 'Raise the floors.' });
    target.others = [{ ...earlier, paths: ['web/package.json'] }];
    await drive(second, target, finding);
    expect(target.stored.get('plan-overlap-wait')).toMatchObject({
      holding: { by: [{ title: earlier.title, link: earlier.url, why: 'targets' }] },
    });
  });

  test('goes on at its next wake once the only earlier run that held it parks or ends, and names it on the log once', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.others = [];
      },
    ];
    const driven = await drive(flow(state, { reason: 'Raise the floors.' }), state, finding);
    expect(driven.cancelled).toBeUndefined();
    const wait = driven.reached.indexOf('plan-overlap-wait');
    expect(driven.reached.slice(wait - 1, wait + 5)).toEqual([
      'plan-overlap',
      'plan-overlap-wait',
      'plan-overlap-again',
      'plan-open',
      'plan-overlap',
      'slot',
    ]);
    expect(state.log.filter((line) => line === 'unheld:error_wait_released')).toHaveLength(1);
  });

  test('keeps waiting while the earlier run that holds it is still listed, and names nothing when its days run out', async () => {
    const state = world();
    const later = (hours: number) => (now: World) => {
      now.now = new Date(now.now.getTime() + hours * 3600 * 1000);
    };
    state.effects['plan-overlap-wait'] = [later(1), later(4 * 24)];
    const driven = await drive(flow(state, { reason: 'Raise the floors.' }), state, finding);
    expect(driven.reached.filter((step) => step === 'plan-overlap-wait')).toHaveLength(2);
    expect(driven.reached).toContain('slot');
    expect(state.log).not.toContain('unheld:error_wait_released');
  });

  test('an earlier run triage did not name that already opened its pull request neither covers nor holds the plan', async () => {
    const state = world();
    const workflow = flow(state, { reason: 'Raise the floors.' });
    state.others = [{ ...earlier, pull: earlierPull }];
    const driven = await drive(workflow, state, finding);
    expect(driven.reached).not.toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
  });

  test('after 3 days of waiting goes on to its checkout, and a later overlap wait shares those days', async () => {
    const state = world();
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.now = new Date(now.now.getTime() + 4 * 24 * 3600 * 1000);
      },
    ];
    const driven = await drive(flow(state, { reason: 'Raise the floors.' }), state, finding);
    expect(driven.reached.filter((step) => step === 'plan-overlap-wait')).toHaveLength(1);
    expect(driven.reached).toContain('slot');
    expect(state.stored.get('slot')).toMatchObject({ overlapWaited: 4 * 24 * 3600 });
  });
});

describe('the check after the plan against the open pull requests of its repository', () => {
  /**
   * An open pull request of the run's repository, from a run that ended, as the forge lists it.
   * @param fields Its fields, when they differ.
   * @returns The pull request.
   */
  function stranded(fields: Partial<OpenPull> = {}): OpenPull {
    return {
      number: 610,
      url: 'https://example.com/octo/example/pull/610',
      title: 'Raise av past 19.0.2',
      head: 'edgar/ended-run',
      headSha: 'c'.repeat(40),
      base: 'main',
      fork: false,
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      body: 'av==19.0.2 -> av>19.0.2',
      paths: [requirements],
      filesCut: false,
      ...fields,
    };
  }

  /**
   * A world with no earlier open run, whose repository holds the given open pull request.
   * @param pull The open pull request.
   * @returns The world.
   */
  function holding(pull: OpenPull): World {
    const state = world();
    state.openLists.set('octo/example', ok({ pulls: [pull], complete: true }));
    return state;
  }

  test('waits before its checkout for an open pull request of an ended run that changes every planned path, and goes on once it closed', async () => {
    const state = holding(stranded());
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.openLists.set('octo/example', ok({ pulls: [], complete: true }));
      },
    ];
    const workflow = flow(state, { reason: 'Raise the floors.' });
    state.others = [];
    const driven = await drive(workflow, state, finding);
    expect(driven.cancelled).toBeUndefined();
    expect(driven.reached.filter((step) => step === 'plan-overlap-wait')).toHaveLength(1);
    expect(driven.reached.indexOf('plan-overlap-wait')).toBeLessThan(
      driven.reached.indexOf('slot'),
    );
  });

  test('records on its wait the pull request that may make the change, by its title and link', async () => {
    const state = holding(stranded());
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.openLists.set('octo/example', ok({ pulls: [], complete: true }));
      },
    ];
    const workflow = flow(state, { reason: 'Raise the floors.' });
    state.others = [];
    await drive(workflow, state, finding);
    expect(state.stored.get('plan-overlap-wait')).toMatchObject({
      holding: {
        until: '2026-01-02T03:34:05.000Z',
        by: [{ title: stranded().title, link: stranded().url, why: 'change' }],
      },
    });
  });

  test('never waits for one a run of its own card opened, which a retry takes over instead', async () => {
    const state = holding(stranded());
    state.family = [stranded().url];
    const workflow = flow(state, { reason: 'Raise the floors.' });
    state.others = [];
    const driven = await drive(workflow, state, finding);
    expect(driven.reached).not.toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
  });

  test('waits for one that shares a planned path and names a package the card fixes', async () => {
    const pull = stranded({ title: 'Bump docling', paths: [requirements, 'worker/app/other.txt'] });
    const state = holding(pull);
    state.effects['plan-overlap-wait'] = [
      (now) => {
        now.openLists.set('octo/example', ok({ pulls: [], complete: true }));
      },
    ];
    const workflow = flow(state, { reason: 'Raise the floors.' }, [
      requirements,
      'worker/app/main.py',
    ]);
    state.others = [];
    const driven = await drive(workflow, state, finding);
    expect(driven.reached).toContain('plan-overlap-wait');
    expect(driven.reached).toContain('slot');
  });

  test('never waits for a person or a bot that changes every planned path without naming a package of the card, nor for a live run pull request, which the run rules weigh', async () => {
    const people = holding(
      stranded({ head: 'feature/refactor', title: 'Tidy requirements', body: '' }),
    );
    const workflow = flow(people, { reason: 'Raise the floors.' });
    people.others = [];
    expect((await drive(workflow, people, finding)).reached).not.toContain('plan-overlap-wait');
    const live = holding(stranded({ head: 'edgar/live-run', title: 'Bump docling' }));
    const second = flow(live, { reason: 'Raise the floors.' });
    const pull = { title: 'Bump docling', url: 'https://example.com/octo/example/pull/610' };
    live.others = [{ title: 'Another card', key: 'ACME-1', paths: ['other.txt'], pull }];
    expect((await drive(second, live, finding)).reached).not.toContain('plan-overlap-wait');
  });

  test('never waits for one into another branch, from a fork, not updated in 14 days, or that shares a path but names no package of the card', async () => {
    const pulls = [
      stranded({ title: 'Bump docling', base: 'release/2' }),
      stranded({ title: 'Bump docling', fork: true, head: 'main' }),
      stranded({ title: 'Bump docling', updatedAt: new Date('2025-12-01T00:00:00Z') }),
      stranded({ title: 'Tidy comments', body: '', paths: [requirements, 'worker/app/other.txt'] }),
    ];
    for (const pull of pulls) {
      const state = holding(pull);
      const workflow = flow(state, { reason: 'Raise the floors.' }, [
        requirements,
        'worker/app/main.py',
      ]);
      state.others = [];
      const driven = await drive(workflow, state, finding);
      expect(driven.reached).not.toContain('plan-overlap-wait');
    }
  });
});
