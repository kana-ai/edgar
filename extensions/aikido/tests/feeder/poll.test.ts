import { describe, expect, test } from 'bun:test';
import { feedPosition, ok, err, type ProviderError, type Priority } from '@edgar/core';
import { aikidoFeeder, pageSize, type AikidoFeedContext } from '../../src/feeder/poll';
import type { Session } from '../../src/client/token';
import type { Answer } from '../../src/client/rest';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');
const app = 'https://app.aikido.dev';

/**
 * Builds one issue of Aikido's documented export, with fake ids and names.
 * @param extra Fields to override.
 * @returns The issue as Aikido sends it.
 */
function issue(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1001,
    group_id: 24,
    attack_surface: 'backend',
    status: 'open',
    severity: 'high',
    severity_score: 70,
    type: 'open_source',
    rule: null,
    rule_id: null,
    affected_package: 'lodash',
    affected_file: 'package-lock.json',
    cve_id: 'CVE-2026-12345',
    first_detected_at: 1795000000,
    actionable_at: 1795000000,
    code_repo_id: 7,
    code_repo_name: 'acme/api',
    code_repo_branch_name: 'main',
    start_line: null,
    installed_version: '4.17.20',
    patched_versions: ['4.17.21'],
    ignored_at: null,
    closed_at: null,
    snooze_until: null,
    exploitability: null,
    ...extra,
  };
}

/** A fake session that answers each read with the next JSON body or failure, and records the queries. */
function sessionOf(answers: readonly unknown[]) {
  const queries: string[] = [];
  const queue = [...answers];
  const reader: Session = {
    get: async (_call, path, query) => {
      queries.push(`${path}?${query.toString()}`);
      const next = queue.shift();
      if (isFailure(next)) return err(next);
      const answer: Answer = { json: next, headers: new Headers(), bytes: 0 };
      return ok(answer);
    },
    put: async () => ok({ json: null, headers: new Headers(), bytes: 0 }),
  };
  return { reader, queries };
}

/**
 * Tells a queued failure from a queued body.
 * @param value The queued value.
 * @returns True for a provider error.
 */
function isFailure(value: unknown): value is ProviderError {
  return typeof value === 'object' && value !== null && 'provider' in value;
}

/**
 * Polls once with the given answers.
 * @param answers The bodies or failures, in order.
 * @param position The saved position.
 * @param mount The mount's routing, floor and cap, if any.
 * @returns The result and the queries sent.
 */
async function poll(
  answers: readonly unknown[],
  position: string | null = null,
  mount: Pick<
    AikidoFeedContext,
    'placement' | 'minSeverity' | 'maxPerPoll' | 'placelessTypes'
  > = {},
) {
  const { reader, queries } = sessionOf(answers);
  const feeder = aikidoFeeder({ session: reader, app, now: () => now, ...mount });
  const result = await feeder.poll(position === null ? null : feedPosition.parse(position), signal);
  return { result, queries };
}

describe('aikidoFeeder', () => {
  test('reads the open issues and makes one work item per issue group, with places fenced', async () => {
    const { result, queries } = await poll([
      [
        issue(),
        issue({
          id: 1002,
          code_repo_name: 'Acme/API',
          severity: 'critical',
          severity_score: 95,
          actionable_at: 1795100000,
        }),
        issue({ id: 3001, group_id: 47, affected_package: null, cve_id: null }),
        issue({
          id: 2001,
          group_id: 31,
          type: 'sast',
          rule: 'SQL injection',
          affected_package: null,
          affected_file: 'src/db.ts',
          start_line: 42,
          cve_id: null,
        }),
      ],
    ]);
    expect(queries).toEqual([
      `/api/public/v1/issues/export?format=json&filter_status=open&per_page=${pageSize}&page=0`,
    ]);
    if (!result.ok) throw new Error(result.error.code);
    const [first, unnamed, second] = result.value.items;
    expect(unnamed).toMatchObject({
      upstreamId: '47',
      title: 'high open_source: an issue Aikido found',
    });
    expect(first).toMatchObject({
      upstreamId: '24',
      version: new Date(1795100000 * 1000).toISOString(),
      author: { id: 'finding:aikido' },
      title: 'critical open_source: lodash',
      labels: ['security', 'critical', 'open_source', 'svc:api'],
      url: 'https://app.aikido.dev/issues/24/detail',
      state: 'open',
      priority: 'urgent',
    });
    expect(unnamed?.priority).toBe('high');
    expect(first?.body).toContain('<<<data-');
    expect(first?.body).toContain(
      '- Acme/API package-lock.json lodash at 4.17.20 fixed in 4.17.21 CVE-2026-12345',
    );
    expect(first?.batch).toBe('dependencies');
    expect(first?.findings).toEqual(['24']);
    expect(second).toMatchObject({ upstreamId: '31', title: 'high sast: SQL injection' });
    expect(second?.batch).toBeUndefined();
    expect(second?.body).toContain('- acme/api src/db.ts:42');
    expect(JSON.parse(result.value.next)).toEqual({ open: [24, 47, 31] });
    expect(result.value.complete).toBe(true);
  });

  test('names each open source package with its repository and ecosystem as a fix target, and none for a code finding', async () => {
    const { result } = await poll([
      [
        issue(),
        issue({ id: 1002, affected_package: 'tar', affected_file: 'web/yarn.lock' }),
        issue({ id: 2001, group_id: 31, type: 'sast', rule: 'SQL injection' }),
      ],
    ]);
    if (!result.ok) throw new Error(result.error.code);
    const [dependencies, code] = result.value.items;
    expect(dependencies?.targets).toEqual(['api|npm|lodash', 'api|npm|tar']);
    expect(code).not.toHaveProperty('targets');
  });

  test.each([
    ['a container finding, whose system is unknown', { type: 'docker_container' }],
    ['an issue with no package', { affected_package: null }],
    ['an issue in a file of no known ecosystem', { affected_file: 'vendor/tar.tgz' }],
  ])('names no fix target for a group that holds %s', async (_case, extra) => {
    const { result } = await poll([[issue(), issue({ id: 1002, ...extra })]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items[0]).not.toHaveProperty('targets');
  });

  test('leaves out a group that names no repository, image or cloud, unless its type is placeless', async () => {
    const nowhere = { code_repo_name: null, affected_package: null, affected_file: null };
    const issues = [
      issue({ ...nowhere, id: 3001, group_id: 40, type: 'scm_security', rule: 'Branch rules' }),
      issue({ ...nowhere, id: 3002, group_id: 41, type: 'ai_pentest', rule: 'Open redirect' }),
      issue({ id: 3003, group_id: 42 }),
    ];
    const placement = { places: {}, defaultProject: 'api' };
    const { result } = await poll([issues], null, { placement });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.labels.at(-1)])).toEqual(
      [
        ['41', 'default:api'],
        ['42', 'default:api'],
      ],
    );
    expect(JSON.parse(result.value.next)).toEqual({ open: [41, 42] });
    const listed = await poll([issues], null, { placement, placelessTypes: ['scm_security'] });
    if (!listed.result.ok) throw new Error(listed.result.error.code);
    expect(listed.result.value.items.map((item) => String(item.upstreamId))).toEqual(['40', '42']);
  });

  test("makes one item per project when a group names places of several, each with only its own places and label, and lists an issue with no place once, in the group's own item", async () => {
    const { result } = await poll(
      [
        [
          issue(),
          issue({
            id: 1002,
            code_repo_name: 'acme/web',
            severity: 'critical',
            severity_score: 95,
            actionable_at: 1795100000,
          }),
          issue({ id: 1003, code_repo_name: null, affected_package: 'left-pad' }),
        ],
      ],
      JSON.stringify({ open: [24] }),
      { placement: { places: {}, defaultProject: 'api' } },
    );
    if (!result.ok) throw new Error(result.error.code);
    const [api, web, plain] = result.value.items;
    expect(api).toMatchObject({
      upstreamId: '24:api',
      title: 'high open_source: lodash',
      labels: ['security', 'high', 'open_source', 'svc:api'],
      version: new Date(1795000000 * 1000).toISOString(),
      state: 'open',
    });
    expect(api?.body).toContain('- acme/api package-lock.json');
    expect(api?.body).not.toContain('left-pad');
    expect(api?.body).not.toContain('acme/web');
    expect(web).toMatchObject({
      upstreamId: '24:web',
      title: 'critical open_source: lodash',
      labels: ['security', 'critical', 'open_source', 'svc:web'],
    });
    expect(web?.body).not.toContain('acme/api');
    expect(web?.body).not.toContain('left-pad');
    expect(plain).toMatchObject({ upstreamId: '24', state: 'open' });
    expect(plain?.body).toContain('- package-lock.json left-pad');
    expect(plain?.body).not.toContain('acme/');
    expect(JSON.parse(result.value.next)).toEqual({ open: [24], split: ['24:api', '24:web'] });
  });

  test("names its issues' files as an item's places, and none on a group's item whose ignore would reach other projects' issues", async () => {
    const { result } = await poll(
      [
        [
          issue({ affected_file: 'api/package-lock.json' }),
          issue({ id: 1002, code_repo_name: 'acme/web', affected_file: 'web/package-lock.json' }),
          issue({ id: 1003, code_repo_name: null, affected_file: 'tools/package-lock.json' }),
          issue({ id: 1004, group_id: 25, affected_file: null }),
        ],
      ],
      JSON.stringify({ open: [24, 25] }),
      { placement: { places: {}, defaultProject: 'api' } },
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.places])).toEqual([
      ['24:api', ['api/package-lock.json']],
      ['24:web', ['web/package-lock.json']],
      ['24', undefined],
      ['25', undefined],
    ]);
  });

  test('names no places on an item whose group holds an issue with no file, since a close could never quote it', async () => {
    const { result } = await poll(
      [
        [
          issue({ id: 1005, group_id: 26, affected_file: 'api/package-lock.json' }),
          issue({ id: 1006, group_id: 26, affected_file: null }),
        ],
      ],
      JSON.stringify({ open: [26] }),
      { placement: { places: {}, defaultProject: 'api' } },
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.places])).toEqual([
      ['26', undefined],
    ]);
  });

  test('says a fix exists when Aikido gives a patched version for an issue, and nothing otherwise', async () => {
    const { result } = await poll(
      [
        [
          issue(),
          issue({ id: 1002, group_id: 25, patched_versions: [] }),
          issue({ id: 1003, group_id: 26, patched_versions: null }),
        ],
      ],
      JSON.stringify({ open: [24, 25, 26] }),
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.fixable])).toEqual([
      ['24', true],
      ['25', undefined],
      ['26', undefined],
    ]);
  });

  test('closes the item of a project that drops out of a group, and every item of a group that is gone', async () => {
    const { result } = await poll(
      [[issue()]],
      JSON.stringify({ open: [], split: ['24:api', '24:web', '31:api', '31:web'] }),
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.state])).toEqual([
      ['24:api', 'open'],
      ['24:web', 'closed'],
      ['31:api', 'closed'],
      ['31:web', 'closed'],
    ]);
    expect(result.value.items[3]?.url).toBe('https://app.aikido.dev/issues/31/detail');
    expect(JSON.parse(result.value.next)).toEqual({ open: [], split: ['24:api'] });
  });

  test('closes no split item and keeps them all when the read is partial', async () => {
    const { result } = await poll(
      [[issue(), { id: 'x' }]],
      JSON.stringify({ open: [], split: ['24:web'] }),
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.state])).toEqual([
      ['24:api', 'open'],
    ]);
    expect(JSON.parse(result.value.next)).toEqual({ open: [], split: ['24:web', '24:api'] });
  });

  test.each<readonly [string, Priority | undefined]>([
    ['critical', 'urgent'],
    ['high', 'high'],
    ['medium', 'normal'],
    ['low', 'low'],
    ['severe', undefined],
  ])('gives a group of worst severity %s the card priority %s', async (severity, priority) => {
    const { result } = await poll([[issue({ severity })]], null, { minSeverity: 'low' });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items[0]?.priority).toBe(priority);
  });

  test('is machine-written, so a feeder entry may trust its findings', () => {
    expect(aikidoFeeder({ session: sessionOf([]).reader, app, now: () => now }).machine).toBe(true);
  });

  test('labels a group with the projects its places map to, and with the default project', async () => {
    const placement = { places: { 'shared-frontend': 'web' }, defaultProject: 'api' };
    const { result } = await poll(
      [
        [
          issue({ code_repo_name: 'acme/shared-frontend' }),
          issue({
            id: 3001,
            group_id: 40,
            type: 'ai_pentest',
            code_repo_name: null,
            container_repo_name: null,
          }),
        ],
      ],
      null,
      { placement },
    );
    expect(result.ok && result.value.items.map((item) => item.labels.slice(3))).toEqual([
      ['svc:web', 'default:api'],
      ['default:api'],
    ]);
  });

  test('drops issues below the severity floor, and archives a group that fell below it', async () => {
    const { result } = await poll(
      [[issue({ severity: 'low', severity_score: 20 }), issue({ id: 2001, group_id: 31 })]],
      JSON.stringify({ open: [24] }),
      { minSeverity: 'medium' },
    );
    expect(
      result.ok && result.value.items.map((item) => [String(item.upstreamId), item.state]),
    ).toEqual([
      ['31', 'open'],
      ['24', 'closed'],
    ]);
  });

  test('raises known groups and then new groups worst first up to the cap, leaving the rest for the next poll', async () => {
    const issues = [
      issue({ id: 1, group_id: 1, severity_score: 10 }),
      issue({ id: 2, group_id: 2, severity_score: 90 }),
      issue({ id: 3, group_id: 3, severity_score: 50 }),
      issue({ id: 4, group_id: 4, severity_score: 5 }),
    ];
    const first = await poll([issues], JSON.stringify({ open: [4] }), { maxPerPoll: 2 });
    if (!first.result.ok) throw new Error(first.result.error.code);
    const second = await poll([issues], first.result.value.next, { maxPerPoll: 2 });
    if (!second.result.ok) throw new Error(second.result.error.code);
    expect([
      first.result.value.items.map((item) => item.upstreamId),
      second.result.value.items.map((item) => item.upstreamId),
      JSON.parse(second.result.value.next),
    ]).toEqual([['4', '2', '3'], ['2', '3', '4', '1'], { open: [2, 3, 4, 1] }]);
  });

  test('archives a group the last poll saw open that is open no more', async () => {
    const { result } = await poll([[issue()]], JSON.stringify({ open: [24, 99] }));
    if (!result.ok) throw new Error(result.error.code);
    expect(
      result.value.items.map((item) => [String(item.upstreamId), item.state, item.version]),
    ).toEqual([
      ['24', 'open', new Date(1795000000 * 1000).toISOString()],
      ['99', 'closed', new Date(now).toISOString()],
    ]);
    expect(JSON.parse(result.value.next)).toEqual({ open: [24] });
  });

  test('reads the next page while a page is full, and archives once every page is read', async () => {
    const full = Array.from({ length: pageSize }, (_unused, index) =>
      issue({ id: index + 1, group_id: index + 1 }),
    );
    const { result, queries } = await poll([full, []], JSON.stringify({ open: [9999] }));
    expect(queries).toHaveLength(2);
    expect(queries[1]).toEndWith('page=1');
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.at(-1)).toMatchObject({ upstreamId: '9999', state: 'closed' });
    expect(result.value.next.split(',')).toHaveLength(150);
  });

  test('archives nothing when the read stops at the page bound', async () => {
    const full = Array.from({ length: pageSize }, () => issue());
    const { result, queries } = await poll(
      [full, full, full, full],
      JSON.stringify({ open: [99] }),
    );
    expect(queries).toHaveLength(4);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => item.state)).toEqual(['open']);
    expect(JSON.parse(result.value.next)).toEqual({ open: [99, 24] });
  });

  test('archives nothing when an issue does not parse', async () => {
    const { result } = await poll([[issue(), { id: 'x' }]], JSON.stringify({ open: [99] }));
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => [String(item.upstreamId), item.state])).toEqual([
      ['24', 'open'],
    ]);
  });

  test('maps an answer that is not a list to a bad answer', async () => {
    const { result } = await poll([{ issues: [] }]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_aikido_bad_answer' } });
  });

  test('passes a session failure through', async () => {
    const limited: ProviderError = {
      code: 'error_aikido_rate_limited',
      kind: 'rate_limited',
      message: 'limited',
      fix: 'wait',
      retry: 'temporary',
      progress: 'refused',
      provider: 'aikido',
      operation: 'issues.export',
      vendorCode: undefined,
      target: undefined,
      cause: undefined,
    };
    const { result } = await poll([limited]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_rate_limited', retry: 'temporary' },
    });
  });

  test('starts over from a position it did not write as from no position', async () => {
    const seen = ({ result, queries }: Awaited<ReturnType<typeof poll>>) =>
      JSON.stringify([result, queries.map((query) => query.split('?')[0])]).replaceAll(
        /data-[0-9a-f]{32}/g,
        'fence',
      );
    const fresh = await poll([[issue()]]);
    const unread = await poll([[issue()]], '{"open":"all"}');
    expect(fresh.result.ok).toBe(true);
    expect(seen(unread)).toBe(seen(fresh));
  });
});
