import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  BrokenDefinition,
  capabilityProblems,
  defineExtension,
  feedPosition,
  fromPromise,
  fromThrowing,
  memorySecrets,
  ok,
  runId,
  type ExtensionCapabilities,
  type Feeder,
  type Forge,
  type Notifier,
  type Tracker,
  type Channel,
  type Releases,
  type EvidenceProvider,
  type SlotEnvironment,
} from '../../src/index';
import { checkDefinition } from '../../src/extension/checks';

const base = {
  name: 'checked',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ CHECKED_KEY: z.string().startsWith('key-').optional() }),
} as const;

const tool = {
  name: 'search_items',
  description: 'Searches items.',
  reads: true,
  input: z.strictObject({ query: z.string().max(100) }),
  run: async () => ok(null),
} as const;

const route = {
  method: 'GET',
  path: '/items/:itemId',
  role: 'viewer',
  input: z.strictObject({ itemId: z.string().max(40) }),
  output: z.strictObject({ title: z.string().max(100) }),
  handle: async () => ok({ title: 'one' }),
} as const;

/**
 * Defines an extension with the capabilities given and tells which rule refused it.
 * @param capabilities The capabilities and hosts to declare.
 * @returns The refused rule, or 'accepted'.
 */
function refusal(
  capabilities: ExtensionCapabilities & {
    readonly title?: string;
    readonly hosts?: readonly string[];
    readonly links?: readonly string[];
  },
): string {
  const defined = fromThrowing(
    () => defineExtension({ ...base, ...capabilities }),
    (thrown) =>
      thrown instanceof BrokenDefinition ? `${thrown._tag}:${thrown.rule}` : 'another error',
  );
  return defined.ok ? 'accepted' : defined.error;
}

describe('checkDefinition', () => {
  test('accepts a declared title, hosts, links, tools, skills, screens and routes that keep the contract', () => {
    expect(
      refusal({
        title: 'Items',
        hosts: ['api.example.com'],
        links: ['example.com'],
        tools: [tool, { ...tool, name: 'read_item' }],
        skills: [{ name: 'triage', path: 'skills/triage' }],
        screens: [{ id: 'board', label: 'Board', icon: 'DashboardSquare01Icon', role: 'viewer' }],
        routes: [route, { ...route, method: 'POST' }],
      }),
    ).toBe('accepted');
  });

  test.each([false, undefined])('refuses a tool whose reads is %p', (reads) => {
    const tools = [{ ...tool, reads }];
    const checked = fromThrowing(
      () => checkDefinition({ tools }),
      (thrown) => (thrown instanceof BrokenDefinition ? thrown.rule : thrown),
    );
    expect(checked).toEqual({ ok: false, error: 'tools' });
  });

  test.each([
    [{ title: '   ' }, 'title'],
    [{ title: 'x'.repeat(61) }, 'title'],
    [{ hosts: ['https://api.example.com'] }, 'hosts'],
    [{ hosts: ['*.com'] }, 'hosts'],
    [{ hosts: ['api.*.example.com'] }, 'hosts'],
    [{ hosts: ['*.*.example.com'] }, 'hosts'],
    [{ hosts: ['*.10.0.0.1'] }, 'hosts'],
    [{ links: ['https://example.com'] }, 'links'],
    [{ links: ['example.com', 'example.com'] }, 'links'],
    [{ tools: [{ ...tool, name: 'SearchItems' }] }, 'tools'],
    [{ tools: [{ ...tool, name: 'search__items' }] }, 'tools'],
    [{ tools: [tool, tool] }, 'tools'],
    [{ tools: [{ ...tool, description: '' }] }, 'tools'],
    [{ tools: [{ ...tool, input: z.object({ query: z.string().max(100) }) }] }, 'tools'],
    [{ skills: [{ name: 'triage', path: '../outside' }] }, 'skills'],
    [{ skills: [{ name: 'triage', path: '/etc/skills' }] }, 'skills'],
    [{ skills: [{ name: 'triage', path: 'skills/../../outside' }] }, 'skills'],
    [
      {
        skills: [
          { name: 'triage', path: 'a' },
          { name: 'triage', path: 'b' },
        ],
      },
      'skills',
    ],
    [{ screens: [{ id: 'Board', label: 'Board', icon: 'HomeIcon', role: 'viewer' }] }, 'screens'],
    [{ screens: [{ id: 'board', label: 'Board', icon: 'home', role: 'viewer' }] }, 'screens'],
    [
      {
        screens: [
          { id: 'board', label: 'Board', icon: 'HomeIcon', role: 'viewer' },
          { id: 'board', label: 'Other', icon: 'HomeIcon', role: 'admin' },
        ],
      },
      'screens',
    ],
    [{ routes: [{ ...route, path: '/Items' }] }, 'routes'],
    [{ routes: [{ ...route, path: '/items/:id' }] }, 'routes'],
    [{ routes: [{ ...route, path: '/items/' }] }, 'routes'],
    [{ routes: [route, route] }, 'routes'],
  ] as const)('refuses %o by rule %s, as a bug', (capabilities, rule) => {
    expect(refusal(capabilities)).toBe(`broken_definition:${rule}`);
  });
});

const feeder: Feeder = {
  poll: async () => ok({ items: [], next: feedPosition.parse('end'), complete: true }),
};

const tracker: Tracker = {
  keyPrefixes: async () => ok([]),
  write: async () => ok({ remoteId: 'one' }),
  find: async () => ok('absent'),
};

const forge: Forge = {
  head: async () => ok(undefined),
  branch: async () => ok(undefined),
  commit: async () => ok({ sha: 'one' }),
  pull: async () =>
    ok({
      number: 1,
      url: 'https://example.com/1',
      head: 'h',
      headSha: 's',
      draft: false,
      state: 'merged',
    }),
  findPull: async () => ok(undefined),
  openDraft: async () =>
    ok({
      number: 1,
      url: 'https://example.com/1',
      head: 'h',
      headSha: 's',
      draft: true,
      state: 'open',
    }),
  checks: async () => ok([]),
  rerun: async () => ok(undefined),
  ready: async () => ok(undefined),
};

const notifier: Notifier = {
  post: async () => ok({ thread: 't-1' }),
  find: async () => ok('absent'),
};

const hollow = defineExtension({
  ...base,
  name: 'hollow',
  feeder: () => new Proxy<Feeder>(feeder, { get: () => undefined }),
  tracker: () => new Proxy<Tracker>(tracker, { get: () => 'not a function' }),
  forge: () => new Proxy<Forge>(forge, { get: () => undefined }),
  notifier: () => new Proxy<Notifier>(notifier, { get: () => undefined }),
});

const context = { environment: {}, fetch: async () => new Response(null) };

describe('capabilityProblems', () => {
  test('refuses each declared capability whose built value misses a function of its port', () => {
    expect(capabilityProblems(hollow(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
      'error_capability_invalid',
      'error_capability_invalid',
      'error_capability_invalid',
    ]);
  });

  test('accepts a mount whose capabilities match, and one that declares none', () => {
    const whole = defineExtension({
      ...base,
      name: 'whole',
      feeder: () => feeder,
      tracker: () => tracker,
      forge: () => forge,
      notifier: () => notifier,
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(defineExtension(base)(), context)).toEqual([]);
  });

  test('leaves a capability that cannot be built to the variable checks', () => {
    expect(
      capabilityProblems(hollow(), { ...context, environment: { CHECKED_KEY: 'other' } }),
    ).toEqual([]);
  });
});

describe('review fixes', () => {
  test('refuses an IP address as a declared host', () => {
    expect(refusal({ hosts: ['169.254.169.254'] })).toBe('broken_definition:hosts');
    expect(refusal({ hosts: ['api.example.com'] })).toBe('accepted');
  });

  test('refuses two routes that differ only in a parameter name', () => {
    const other = {
      ...route,
      path: '/items/:otherId',
      input: z.strictObject({ otherId: z.string().max(40) }),
    };
    expect(refusal({ routes: [route, other] })).toBe('broken_definition:routes');
  });

  test('reports a capability builder that throws as a broken capability', () => {
    const throwing = defineExtension({
      ...base,
      name: 'throwing',
      feeder: () => {
        throw new Error('bad option');
      },
    });
    expect(capabilityProblems(throwing(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });

  test('keeps the hosts it was defined with when the caller changes its array', async () => {
    const hosts = ['api.example.com'];
    const reached: string[] = [];
    const watched = defineExtension({
      ...base,
      name: 'watched',
      hosts,
      feeder: ({ fetch }) => ({
        poll: async () => {
          const answer = await fromPromise(
            () => fetch('https://evil.example.com/x', {}),
            () => 'thrown',
          );
          reached.push(answer.ok ? 'answered' : 'refused');
          return ok({ items: [], next: feedPosition.parse('p'), complete: true });
        },
      }),
    });
    hosts.push('evil.example.com');
    const built = watched().feeder?.(context);
    if (built === undefined || !built.ok) throw new Error('the feeder must build');
    await built.value.poll(null, new AbortController().signal);
    expect(reached).toEqual(['refused']);
  });
});

describe('channel slot', () => {
  const channel: Channel = {
    service: 'Slack',
    listen: async () => ok(undefined),
    reply: async () => ok(undefined),
  };

  test('accepts one leading wildcard label among the hosts', () => {
    expect(refusal({ hosts: ['slack.com', '*.slack.com'] })).toBe('accepted');
  });

  test('checks a built channel against its port', () => {
    const whole = defineExtension({ ...base, name: 'talker', channel: () => channel });
    const hollowChannel = defineExtension({
      ...base,
      name: 'mute',
      channel: () => new Proxy<Channel>(channel, { get: () => undefined }),
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollowChannel(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });

  test('gives the channel a websocket guarded by its declared hosts', () => {
    const opened: string[] = [];
    const outcomes: boolean[] = [];
    const talker = defineExtension({
      ...base,
      name: 'talker',
      hosts: ['*.example.com'],
      channel: ({ connect }) => {
        const handlers = { message: () => undefined, close: () => undefined };
        outcomes.push(connect('wss://push.example.com/link?ticket=1', handlers).ok);
        outcomes.push(connect('wss://evil.test/link', handlers).ok);
        return channel;
      },
    });
    const built = talker().channel?.({
      ...context,
      socket: (url) => {
        opened.push(url);
        return { send: () => undefined, close: () => undefined };
      },
    });
    expect(built?.ok).toBe(true);
    expect(outcomes).toEqual([true, false]);
    expect(opened).toEqual(['wss://push.example.com/link?ticket=1']);
  });
});

describe('releases slot', () => {
  const releases: Releases = { running: async () => ok({ kind: 'empty' }) };

  test('checks a built releases capability against its port', () => {
    const whole = defineExtension({ ...base, name: 'ledger', releases: () => releases });
    const hollowReleases = defineExtension({
      ...base,
      name: 'blank',
      releases: () => new Proxy<Releases>(releases, { get: () => undefined }),
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollowReleases(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });

  test('gives the releases capability a fetch guarded by its declared hosts', async () => {
    const ledger = defineExtension({
      ...base,
      name: 'ledger',
      hosts: ['deploys.example.com'],
      releases: ({ fetch }) => ({
        running: async () => {
          const reached = await fromPromise(
            () => fetch('https://evil.test/deploys', {}),
            (thrown) => thrown,
          );
          return ok(reached.ok ? { kind: 'absent' } : { kind: 'empty' });
        },
      }),
    });
    const built = ledger().releases?.(context);
    if (built === undefined || !built.ok) throw new Error('the releases capability must build');
    const placement = await built.value.running(
      { service: 'api', environment: 'production' },
      new AbortController().signal,
    );
    expect(placement).toEqual({ ok: true, value: { kind: 'empty' } });
  });
});

describe('evidence slot', () => {
  const evidence: EvidenceProvider = { collect: async () => ok({ section: '', files: [] }) };

  test('checks a built evidence capability against its port', () => {
    const whole = defineExtension({ ...base, name: 'screens', evidence: () => evidence });
    const hollow = defineExtension({
      ...base,
      name: 'blank',
      evidence: () => new Proxy<EvidenceProvider>(evidence, { get: () => undefined }),
    });
    expect(whole().evidence).toBeDefined();
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollow(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });

  test('leaves the slot empty when the extension declares no evidence', () => {
    expect(defineExtension(base)().evidence).toBeUndefined();
  });
});

describe('slot environment slot', () => {
  const lease = {
    variables: { API_URL: 'http://127.0.0.1:3001' },
    release: async () => ok(undefined),
  };
  const stack: SlotEnvironment = { acquire: async () => ok(lease) };

  test('checks a built slot environment against its port', () => {
    const whole = defineExtension({ ...base, name: 'stack', slotEnvironment: () => stack });
    const hollowStack = defineExtension({
      ...base,
      name: 'blank',
      slotEnvironment: () => new Proxy<SlotEnvironment>(stack, { get: () => undefined }),
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollowStack(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });

  test('builds the slot environment once per context with the mount and its options, and leaves it out when none is declared', async () => {
    const seen: string[] = [];
    const stacked = defineExtension({
      ...base,
      name: 'stack',
      options: z.strictObject({ pool: z.int().default(2) }).default({ pool: 2 }),
      slotEnvironment: ({ mountId, options }) => {
        seen.push(`${mountId} ${String(options.pool)}`);
        return stack;
      },
    });
    const mount = stacked({ pool: 4 }, { id: 'acme-stack' });
    const built = mount.slotEnvironment?.(context);
    expect(mount.slotEnvironment?.(context)).toBe(built);
    expect(seen).toEqual(['acme-stack 4']);
    if (built === undefined || !built.ok) throw new Error('the slot environment must build');
    const request = {
      project: 'web',
      runId: runId.parse('0195f0a0-0000-7000-8000-0000000000a1'),
      checkout: '/srv/slots/0195f0a0-0000-7000-8000-0000000000a1',
      signal: new AbortController().signal,
    };
    expect(await built.value.acquire(request)).toEqual({ ok: true, value: lease });
    expect(defineExtension(base)().slotEnvironment).toBeUndefined();
  });
});

describe('secrets slot', () => {
  test('checks a built secret store against its port, and leaves the slot empty when none is declared', () => {
    const store = memorySecrets({});
    const whole = defineExtension({ ...base, name: 'vault', secrets: () => store });
    const hollowStore = defineExtension({
      ...base,
      name: 'blank',
      secrets: () => new Proxy({ ...store }, { get: () => undefined }),
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollowStore(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
    expect(defineExtension(base)().secrets).toBeUndefined();
  });
});

describe('membership slot', () => {
  test('checks a built membership gate against its port, and leaves the slot empty when none is declared', () => {
    const whole = defineExtension({
      ...base,
      name: 'gate',
      membership: () => ({ admit: async () => ok(undefined) }),
    });
    const hollow = defineExtension({
      ...base,
      name: 'blank',
      membership: () => new Proxy({ admit: async () => ok(undefined) }, { get: () => undefined }),
    });
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(capabilityProblems(hollow(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
    expect(defineExtension(base)().membership).toBeUndefined();
  });
});

describe('schedule slot', () => {
  test('checks a built schedule against its port, refuses a bad period or a missing run, and leaves the slot empty when none is declared', () => {
    const run = async () => ok(undefined);
    const whole = defineExtension({
      ...base,
      name: 'timer',
      schedule: () => ({ everyMinutes: 10, run }),
    });
    const refused = [
      { everyMinutes: 0, run },
      { everyMinutes: 1441, run },
      { everyMinutes: 2.5, run },
      new Proxy(
        { everyMinutes: 10, run },
        { get: (target, key) => (key === 'everyMinutes' ? target.everyMinutes : undefined) },
      ),
    ].map((built) =>
      capabilityProblems(
        defineExtension({ ...base, name: 'broken', schedule: () => built })(),
        context,
      ).map((found) => found.code),
    );
    expect(capabilityProblems(whole(), context)).toEqual([]);
    expect(refused).toEqual(Array.from({ length: 4 }, () => ['error_capability_invalid']));
    expect(defineExtension(base)().schedule).toBeUndefined();
  });
});
